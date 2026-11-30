'use strict';
// All public mutations are fenced by an enabled, location-bound generation.
const { ROOT, hash, SetupError, DEFAULT_FOLDERS, monthKey } = require('./core');
const { children, eligible } = require('./drive-scan');
const CFG = ROOT + '/automation', JOBS = ROOT + '/jobs/items';
const START = 0; // Owner requested ALL unanswered reviews, including older history.
const templates = {
  positive: 'Thank you for the lovely rating! We are glad you enjoyed your visit to HOD and look forward to welcoming you again.',
  neutral: 'Thank you for sharing your feedback about HOD. We would love to understand how we can make your next visit better. Please call us on 9686444906.',
  negative: 'We are sorry your experience at HOD did not meet your expectations. Thank you for bringing this to our attention. Please call us on 9686444906 so our team can understand your concerns.',
};
const data = s => s.exists ? s.data() : {};
const day = ms => new Date(ms + 19800000).toISOString().slice(0, 10);
const key = (loc, kind, id) => hash(loc + ':' + kind + ':' + id);
const folderId = require('./core').folderId;
function replyFor(review, t = templates) {
  return ['FOUR', 'FIVE'].includes(review.starRating) ? t.positive : review.starRating === 'THREE' ? t.neutral : t.negative;
}
function reviewEligible(r, now) {
  const at = Date.parse(r.createTime);
  return Number.isFinite(at) && at >= START && at <= now && !r.reviewReply?.comment;
}
function time(s) {
  const m = String(s || '').trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!m) return null;
  let h = +m[1], min = +m[2];
  if (min > 59 || (m[3] ? h < 1 || h > 12 : h > 23)) return null;
  if (m[3]) h = h % 12 + (/pm/i.test(m[3]) ? 12 : 0);
  return { hours: h, minutes: min };
}
function eventPayload(ev, image, now) {
  const start = time(ev.time), end = time(ev.endTime);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ev.date || '') || !start || !end || !ev.title)
    throw new SetupError('Event needs a title, date, start time and end time before Google posting.');
  const at = Date.parse(`${ev.date}T${String(start.hours).padStart(2,'0')}:${String(start.minutes).padStart(2,'0')}:00+05:30`);
  if (!Number.isFinite(at) || at <= now || ev.date > day(now + 4 * 86400000)) return null;
  const endDate = end.hours * 60 + end.minutes <= start.hours * 60 + start.minutes
    ? new Date(Date.parse(ev.date + 'T12:00:00Z') + 86400000).toISOString().slice(0,10) : ev.date;
  const dt = v => { const [year, month, day] = v.split('-').map(Number); return { year, month, day }; };
  return { languageCode: 'en', topicType: 'EVENT', summary: String(ev.title).slice(0,500),
    event: { title: String(ev.title).slice(0,58), schedule: { startDate: dt(ev.date), startTime: start, endDate: dt(endDate), endTime: end } },
    callToAction: { actionType: 'BOOK', url: 'https://hodclub.in/' },
    media: [{ mediaFormat: 'PHOTO', sourceUrl: image }] };
}
async function status(db) {
  const cfg = data(await db.doc(CFG).get());
  let dashboard=data(await db.doc(ROOT+'/dashboard').get()).report||null;
  // Rebuild missing reports on an explicit status request, without public writes.
  if(!dashboard||dashboard.version!==2)try{dashboard=await require('./dashboard').refresh(db,key);}catch{cfg.lastError='Saved results could not be reconstructed. No uploads were retried. Check the Functions logs.';}
  if(dashboard){const history=await db.collection(ROOT+'/sessions/items').orderBy('startedAt','desc').limit(60).get();dashboard={...dashboard,history:history.docs.map(d=>d.data()).filter(h=>!h.location||h.location===cfg.location)};}
  const activity = {docs:(dashboard?.categories||[]).flatMap(c=>c.rows||[]).sort((a,b)=>b.at-a.at).slice(0,40).map(r=>({id:r.id,data:()=>r}))};
  const q = data(await db.doc(ROOT + '/queue').get());
  const youtube=data(await db.doc('private_youtube/settings').get());
  const media=data(await db.doc(ROOT+'/mediaProgress').get());
  return { dashboard:dashboard?{...dashboard,nextRun:require('./dashboard').nextRun(Date.now())}:null, available: true, publishingEnabled: cfg.publishingEnabled === true && cfg.publishingScope === 'backlog-v2', reviewsEnabled: cfg.reviewsEnabled === true && cfg.reviewScope === 'all',
    busyUntil: cfg.busyUntil || 0, lastRun: cfg.lastRun || null, lastError: cfg.lastError || '',
    reviewStart: 'all dates', dailyPhotos: 21, reviewBatch: 5, eventLeadDays: 4,
    dailyLimits:{people:15,food:3,ambience:3,videos:2},reviewSchedule:'8:00 AM and 6:00 PM IST',
    reviewSessionLimit:50,peopleMonth:media.peopleMonth||'2026-09',
    videoFolder:cfg.videoFolder||youtube.folderUrl||'',videoUsesYoutube:!cfg.videoFolder,
    templates: { ...templates, ...cfg.templates }, activity: activity.docs.map(d => {
      const r=d.data();
      return { id:d.id,...r,...(r.state==='working'&&r.at<Date.now()-12*60000?{state:'unknown',detail:'Worker stopped without a final receipt. Check Google manually; no automatic retry.'}:{}) };
    }),
    queue: { photos: (q.photos || []).length, events: (q.posters || []).length, scanPending: !!q.pending?.length,
      month: q.month || null, detail: q.detail || 'Scan folders to prepare the publishing queue.' } };
}
async function scan(db,get,settings,month,epoch,scope='all',reuse=false) {
  if(!monthKey(month)) throw new SetupError('Choose a valid month.');
  const ref=db.doc(ROOT+'/scanLocks/items/'+month+'_'+scope),id=require('node:crypto').randomUUID(),now=Date.now();
  await db.runTransaction(async tx=>{
    const old=data(await tx.get(ref));
    if(old.until>now) throw new SetupError('A folder scan is already running. Try again shortly.');
    tx.set(ref,{id,until:now+180000});
  });
  try{return await scanInner(db,get,settings,month,epoch,scope,reuse);}
  finally{await db.runTransaction(async tx=>{const old=data(await tx.get(ref));if(old.id===id)tx.set(ref,{until:0});});}
}
async function scanInner(db, get, settings, month, epoch,scope='all',reuse=false) {
  if (!monthKey(month)) throw new SetupError('Choose a valid month.');
  const shared = data(await db.doc('private_meta_ads/settings').get()).driveFolders || {};
  let sources = { ...DEFAULT_FOLDERS, ...settings.folders, eventFolder: shared[month] || '' };
  if(scope!=='all')sources=Object.fromEntries(Object.entries(sources).filter(([k])=>scope.split(',').includes(k)));
  const fingerprint = hash(JSON.stringify({ sources, month, epoch }));
  const ref = db.doc(ROOT + '/queues/items/' + month+'_'+scope);
  const previous = data(await ref.get());
  if(reuse&&previous.fingerprint===fingerprint&&!previous.pending?.length&&previous.completedAt>Date.now()-6*3600000)return previous;
  // A completed scan restarts on request so later uploads are discovered.
  const q = previous.fingerprint === fingerprint && previous.pending?.length ? previous : {
    fingerprint, month, epoch, photos: [], posters: [], seen: [], pending: Object.entries(sources)
      .filter(([,v]) => v).map(([category, url]) => ({ category, id: folderId(url), path: '', depth: 0, token: '' })),
  };
  const started=Date.now();
  let calls = 0;
  while (q.pending.length && calls++ < 12 && Date.now()-started<65000) {
    const cur = q.pending[0];
    const page = await children(get, cur.id, 100, cur.token);
    for (const f of page.files || []) {
      if (!f.id || !f.name) continue;
      const path = cur.path ? cur.path + '/' + f.name : f.name;
      if (f.mimeType === 'application/vnd.google-apps.folder') {
        if (eligible(f.name, month) && !q.seen.includes(f.id)) {
          if (cur.depth >= 10) throw new SetupError('Folder nesting exceeds 10 levels. Move artwork to a shallower folder.');
          q.seen.push(f.id); q.pending.push({ category: cur.category, id: f.id, path, depth: cur.depth + 1, token: '' });
        }
      } else if ((scope==='videos'?['video/mp4','video/quicktime']:['image/jpeg', 'image/png']).includes(f.mimeType)) {
        const list = cur.category === 'eventFolder' ? q.posters : q.photos;
        if (!list.some(x => x.id === f.id)) list.push({ id: f.id, name: f.name, path, category: cur.category });
      }
    }
    if (page.nextPageToken) {
      if(page.nextPageToken===cur.token)throw new SetupError('Google repeated a folder cursor. Retry this scan later.');
      cur.token = page.nextPageToken;
    } else q.pending.shift();
    if (q.photos.length + q.posters.length > 1800 || q.seen.length > 1200)
      throw new SetupError('This source is too large for one monthly queue. Use a month-specific folder.');
    q.detail = q.pending.length ? 'Scan in progress. Scan again to continue; completed batches are saved.' : 'Scan complete. Only matching 1:1 event artwork is eligible for Event posts.';
    await ref.set(q);
    await db.doc(ROOT+'/queue').set(q);
  }
  if(!q.pending.length)q.completedAt=Date.now();
  await ref.set(q);await db.doc(ROOT+'/queue').set(q);
  return q;
}
async function fetchReviews(get, token = '') {
  return get('/reviews?pageSize=50&orderBy=updateTime%20desc' + (token ? '&pageToken=' + encodeURIComponent(token) : ''));
}
async function preview(db, get, now) {
  const cfg = data(await db.doc(CFG).get()), result = await fetchReviews(get);
  return { reviews: (result.reviews || []).filter(r => reviewEligible(r, now)).slice(0,10).map(r => ({
    id: r.name || r.reviewId, stars: r.starRating, created: r.createTime, text: String(r.comment || '').slice(0,1500),
    reply: replyFor(r, { ...templates, ...cfg.templates }),
  })), hasMore: !!result.nextPageToken };
}
async function reserve(db, id, row, now) {
  return db.runTransaction(async tx => {
    const ref = db.collection(JOBS).doc(id), old = data(await tx.get(ref));
    if (old.state && old.state !== 'retry') return false;
    tx.set(ref, { ...row, state: 'working', at: now }); return true;
  });
}
async function run(db, conn, requested, now, apiFactory, scheduled=false) {
  const started=Date.now();
  const session={startedAt:now,finishedAt:null,submitted:0,live:0,replied:0,failed:0,skipped:0,error:'',categories:{}};
  for(const c of requested==='reviews'?['reviews']:['people','food','ambience','videos','events'])
    session.categories[c]={submitted:0,live:0,replied:0,failed:0,skipped:0,items:[],reason:'Not reached in this session.'};
  const lane=requested||'all';
  const runId = require('node:crypto').randomUUID();
  const acquired = await db.runTransaction(async tx => {
    const cfg = data(await tx.get(db.doc(CFG)));
    if(requested==='reviews'&&cfg.reviewScope!=='all'){if(scheduled)return null;throw new SetupError('Press Start to confirm replying to all unanswered reviews.');}
    if(requested==='publishing'&&cfg.publishingScope!=='backlog-v2'){if(scheduled)return null;throw new SetupError('Press Start to confirm the new media limits and video publishing.');}
    if ((cfg.runs?.[lane]?.busyUntil || 0) > now || (!cfg.runs&&(cfg.busyUntil||0)>now)) return null;
    if (requested && !cfg[requested + 'Enabled']) {if(scheduled)return null;throw new SetupError('Start this automation first.');}
    if (!cfg.publishingEnabled && !cfg.reviewsEnabled) return null;
    tx.set(db.doc(CFG), { runs:{...(cfg.runs||{}),[lane]:{busyUntil:now+12*60000,runId}},busyUntil: now + 12 * 60000, busyKind:lane, runId, lastRun: now, lastError: '' }, { merge: true });
    return cfg;
  });
  if (!acquired) return;
  try {
    const settings = data(await db.doc(ROOT + '/settings').get());
    if (!settings.location || acquired.location !== settings.location.name) throw new SetupError('Profile changed. Confirm and restart automation.');
    const auth = data(await db.doc(ROOT + '/auth').get());
    if (!auth.token || acquired.epoch !== auth.epoch) throw new SetupError('Connection changed. Restart automation after reconnecting.');
    const client = await conn();
    const loc = settings.location.name;
    const get = suffix => client.get('https://mybusiness.googleapis.com/v4/' + loc + suffix);
    const fence = async kind => {
      const [cfg, a, s] = await Promise.all([CFG, ROOT+'/auth', ROOT+'/settings'].map(p=>db.doc(p).get()));
      const current = data(cfg);
      if (!current[kind+'Enabled'] || current.generation !== acquired.generation || current.runs?.[lane]?.runId !== runId ||
        data(a).epoch !== acquired.epoch || data(s).location?.name !== loc ||
        data(s).revision !== settings.revision) throw new SetupError('Paused or settings changed. Remaining work stopped.');
    };
    const api = apiFactory(client.token, loc, fence);
    // Refresh provider-confirmed Event post state; never relabel PROCESSING as LIVE.
    const waiting=requested==='reviews'?{docs:[]}:await db.collection(JOBS).where('state','==','processing').limit(8).get();
    for(const doc of waiting.docs) {
      const r=doc.data();
      if(r.providerName?.startsWith(loc+'/localPosts/')) {
        try{const current=await client.get('https://mybusiness.googleapis.com/v4/'+r.providerName);
          if(['LIVE','REJECTED'].includes(current.state))await doc.ref.set({state:current.state.toLowerCase(),detail:'Google status: '+current.state,at:Date.now()},{merge:true});
        }catch{/* Next scheduled batch retries only this read. */}
      }
    }
    const write = async (kind, source, title, operation, category) => {
      category=category||({event:'events',review:'reviews',video:'videos'}[kind])||'people';
      const sourceUrl=['photo','video'].includes(kind)?'https://drive.google.com/file/d/'+encodeURIComponent(source)+'/view':'';
      const id = key(loc, kind, source), row = { kind, title, location:loc,sourceUrl,sessionId:runId,at: now,category };
      if (!await reserve(db, id, row, now)) return false;
      const tally=session.categories[category]||= {submitted:0,live:0,replied:0,failed:0,skipped:0,items:[]};
      const ref = db.collection(JOBS).doc(id);
      let completed = false;
      try {
        const result = await operation();
        const metric=['live','replied','skipped'].includes(result.state)?result.state:['failed','rejected','unknown'].includes(result.state)?'failed':'submitted';
        tally[metric]++;
        tally.items.push({id,title,state:result.state,at:Date.now(),sourceUrl,detail:result.detail||'',...(result.geo?{geo:result.geo}:{})});
        if(result.state==='replied')session.replied++;
        else if(result.state==='live')session.live++;
        else if(result.state==='skipped')session.skipped++;
        else if(['failed','rejected','unknown'].includes(result.state))session.failed++;
        else session.submitted++;
        completed = true;
        await ref.set({ ...result, at: Date.now() }, { merge: true }); return true;
      } catch (e) {
        tally.failed++;
        tally.items.push({id,title,state:completed||e.ambiguous?'unknown':'failed',at:Date.now(),sourceUrl,detail:e.message||'Operation failed.'});
        session.failed++;
        await ref.set({ state: completed || e.ambiguous ? 'unknown' : 'failed', detail: e.message || 'Operation failed.', at: Date.now() }, { merge: true });
        return false;
      }
    };
    if (acquired.publishingEnabled && (!requested || requested === 'publishing')) {
      try {
      const q = await scan(db, client.get, settings, day(now).slice(0,7), auth.epoch,'eventFolder',true);
      // Never choose the first of several different matching posters.
      const evs = await db.collection('events').where('date','>=',day(now)).where('date','<=',day(now+4*86400000)).limit(30).get();
      session.categories.events.reason=evs.docs.length?'Eligible events checked; already recorded events are not posted twice.':'No events found in the next four days.';
      const nextMonth=day(now+4*86400000).slice(0,7);
      const nextQueue=nextMonth!==q.month?await scan(db,client.get,settings,nextMonth,auth.epoch,'eventFolder',true):q;
      await db.doc(CFG).set({eventCheck:{at:Date.now(),dueCount:evs.docs.filter(d=>d.data().published!==false).length,scanComplete:!q.pending.length&&!nextQueue.pending.length,
        detail:q.pending.length||nextQueue.pending.length?'Artwork scan incomplete; saved progress resumes in the next session.':evs.docs.length?'Due events are matched to one square poster each; see individual results.':'No events found in the next four days.'}},{merge:true});
      for (const doc of evs.docs) {
        if(Date.now()-started>160000)break;
        const ev = { ...doc.data(), id: doc.id }; if (ev.published === false) continue;
        const existing = data(await db.collection(JOBS).doc(key(loc,'event',doc.id)).get());
        if (existing.state && existing.state !== 'retry') continue;
        const dateDay = Number(ev.date.slice(8));
        const eq=ev.date.slice(0,7)===q.month?q:nextQueue;
        const monthName=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'][Number(ev.date.slice(5,7))-1];
        const squareName=p=>/^(?:1[\s_-]*[x:]?[\s_-]*1|square)\.(?:jpg|jpeg|png)$/i.test(p.name);
        const dated = eq.posters.filter(p => !/story|bms|highape|carousel/i.test(p.name) && p.path.split('/').slice(0,-1).some(n =>
            n.includes(ev.date) || new RegExp('(?:^|\\D)0?'+dateDay+'(?:st|nd|rd|th)?[\\s._-]*'+monthName,'i').test(n)));
        const squares=dated.filter(squareName);
        const candidates=squares.length?squares:dated.filter(p=>/^insta(?:gram)?[\s_-]*post(?:[\s_.-]|$)/i.test(p.name));
        if (eq.month !== ev.date.slice(0,7) || eq.pending.length) continue;
        await fence('publishing');
        await write('event', doc.id, ev.title || doc.id, async () => {
          if(evs.docs.filter(d=>d.data().date===ev.date&&d.data().published!==false).length!==1) throw new SetupError('Multiple events share this date; automatic poster matching is ambiguous.');
          if (candidates.length !== 1) throw new SetupError('Exactly one unambiguous INSTA POST / 1:1 image is required for this event date.');
          return api.event(ev, candidates[0], now);
        });
      }
      } catch(e) { session.error='Event posts: '+(e.message||'Source unavailable.');await db.doc(CFG).set({lastError:session.error,eventCheck:{at:Date.now(),dueCount:null,scanComplete:false,detail:session.error}},{merge:true}); }
      await require('./media-backlog').processMedia({db,get:client.get,settings,epoch:auth.epoch,loc,now,started,scan,write,api,fence,key,day,acquired,session});
    }
    if (acquired.reviewsEnabled && (!requested || requested === 'reviews')) {
      session.categories.reviews ||= {submitted:0,live:0,replied:0,failed:0,skipped:0,items:[]};
      session.categories.reviews.reason='Unanswered reviews checked; existing replies are preserved.';
      let token=acquired.reviewPage||'',sent=0,pages=0;
      while(pages++<10 && sent<50 && Date.now()-started<190000) {
      let page;
      try{page=await fetchReviews(get,token);}catch(e){if(e.status===400&&token){await db.doc(CFG).set({reviewPage:''},{merge:true});}throw e;}
      const pending = (page.reviews || []).filter(r => reviewEligible(r, now));
      let finished=true;
      for (const r of pending) {
        if(Date.now()-started>190000 || sent>=50){finished=false;break;}
        const name = r.name || loc+'/reviews/'+r.reviewId;
        const prior = data(await db.collection(JOBS).doc(key(loc,'review',name)).get());
        if (prior.state && prior.state !== 'retry') continue;
        if(sent%5===0)await fence('reviews');
        await write('review', name, 'Review '+r.starRating+' · '+r.createTime.slice(0,10), async () => {
          const latest = await client.get('https://mybusiness.googleapis.com/v4/'+name);
          if (!reviewEligible(latest, Date.now())) return { state:'skipped', detail:'Already replied or review date is invalid.' };
          const reply = await (api.generateReply||((review)=>require('./review-ai').generate(db,loc,review)))(latest);
          // Generation takes time: recheck both Pause and a concurrent manual reply.
          await fence('reviews');
          const beforeSend=await client.get('https://mybusiness.googleapis.com/v4/'+name);
          if(!reviewEligible(beforeSend,Date.now()))return {state:'skipped',detail:'Another reply appeared during generation; preserved.'};
          await api.reply(name, reply);
          return { state:'replied', reply, providerName:name, detail:'Reply accepted by Google.' };
        });
        sent++;
      }
      if(!finished)break;
      token=page.nextPageToken||'';
      await db.doc(CFG).set({reviewPage:token},{merge:true});
      if(!token)break;
      }
      // Inventory is read from Google, not inferred from the recent operation list.
      // A bounded partial count is explicitly unknown, never zero remaining.
      let cursor='',remaining=0,scanned=0,complete=false;
      const deadline=Math.min(started+240000,Date.now()+75000);
      for(let pageNo=0;pageNo<100&&Date.now()<deadline;pageNo++){
        const page=await fetchReviews(get,cursor);
        scanned+=(page.reviews||[]).length;
        remaining+=(page.reviews||[]).filter(r=>reviewEligible(r,Date.now())).length;
        cursor=page.nextPageToken||'';
        if(!cursor){complete=true;break;}
      }
      await db.doc(CFG).set({reviewCheck:{at:Date.now(),remaining:complete?remaining:null,complete,scanned}},{merge:true});
    }
  } catch (e) { session.error=e.message||'Automation failed.';await db.doc(CFG).set({lastError:session.error},{merge:true}); }
  finally {
    session.finishedAt=Date.now();
    const hour=new Date(now+19800000).getUTCHours();
    const saved={...session,id:runId,location:acquired.location,kind:lane,day:day(now),slot:scheduled?(hour<13?'08:00':'18:00'):'Manual'};
    try{await db.doc(ROOT+'/sessions/items/'+runId).set(saved);}
    catch(e){session.error='Session receipt could not be saved; individual upload records remain available.';}
    await db.runTransaction(async tx => {
      const cfg = data(await tx.get(db.doc(CFG)));
      if (cfg.runs?.[lane]?.runId === runId) {
        const runs={...cfg.runs,[lane]:{busyUntil:0,runId}};
        tx.set(db.doc(CFG),{runs,busyUntil:Math.max(0,...Object.values(runs).map(r=>r.busyUntil||0)),sessions:{...(cfg.sessions||{}),[lane]:{...session,finishedAt:Date.now(),error:session.error||''}}},{merge:true});
      }
    });
    try{await require('./dashboard').refresh(db,key);}catch(e){await db.doc(CFG).set({lastError:'Results refresh failed: '+e.message},{merge:true});}
  }
}
module.exports = { CFG, JOBS, START, templates, status, scan, preview, run, day, key, eventPayload, reviewEligible, replyFor };
