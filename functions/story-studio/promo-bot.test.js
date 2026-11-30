const test = require('node:test'), assert = require('node:assert/strict');
const B = require('./promo-bot');
const P = require('./promo-plan');

// In-memory Firestore: path-keyed docs, simple collection queries, sequential transactions.
function store(seed = {}) {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, structuredClone(v)]));
  const ref = p => ({ path: p,
    get: async () => ({ exists: docs.has(p), id: p.split('/').pop(), data: () => docs.has(p) ? structuredClone(docs.get(p)) : undefined }),
    set: async v => { docs.set(p, structuredClone(v)); }, update: async v => { docs.set(p, { ...docs.get(p), ...structuredClone(v) }); } });
  const query = (col, filters = []) => ({
    where: (f, op, v) => query(col, [...filters, [f, op, v]]), orderBy: () => query(col, filters),
    limit: () => ({ get: async () => ({ docs: [...docs].filter(([k]) => k.startsWith(col + '/') && !k.slice(col.length + 1).includes('/'))
      .filter(([, d]) => filters.every(([f, op, v]) => op === '>=' ? d[f] >= v : d[f] <= v))
      .map(([k, d]) => ({ id: k.split('/').pop(), data: () => structuredClone(d) })) }) }) });
  const db = { docs, doc: ref, collection: c => query(c),
    async runTransaction(fn) {
      const writes = [];
      const tx = { get: r => r.get(), set: (r, v) => writes.push(() => docs.set(r.path, structuredClone(v))),
        update: (r, v) => writes.push(() => { if (!docs.has(r.path)) throw new Error('missing ' + r.path); docs.set(r.path, { ...docs.get(r.path), ...structuredClone(v) }); }),
        create: (r, v) => writes.push(() => { if (docs.has(r.path)) throw new Error('exists ' + r.path); docs.set(r.path, structuredClone(v)); }) };
      const out = await fn(tx); writes.forEach(w => w()); return out;
    } };
  return db;
}
const U = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const TODAY = '2026-11-30';
function seeded() {
  const s = {
    'events/ashes': { title: 'CHRISTIN — ASHES — Live at HOD', date: '2026-12-05', time: '9:00 PM', dj: 'Christin', published: true, image: 'https://x/p.jpg' },
    'events/old': { title: 'Old night', date: '2026-11-01', published: true },
    ['private_story_studio/music/items/' + U(90)]: { name: 'Techno Drive', moods: ['techno'], state: 'ready', bpm: 128, duration: 200, suggestedStart: 40, createdAt: 1, safeForAds: true },
  };
  for (let i = 1; i <= 4; i++) s['private_story_studio/uploads/items/' + U(i)] = { uid: 'boss', purpose: 'creative', state: 'ready', storagePath: 'story-studio-uploads/' + U(i), mime: i === 4 ? 'image/jpeg' : 'video/mp4' };
  return store(s);
}
const files = (ids = [1, 2, 3, 4]) => ids.map(i => ({ id: U(i), name: 'f' + i, video: i !== 4, duration: i === 4 ? 0 : 8 }));
const base = (extra = {}) => ({ chatId: U(100), requestId: 'req-' + Math.random().toString(36).slice(2, 10), files: files(), title: '', settings: { trackId: 'auto', sound: 'music', rights: true }, ...extra });

test('factIssue rejects dates, times, phones, links, prices and addresses but allows artists and vibes', () => {
  for (const bad of ['SAT 5 DEC', '9 PM onwards', '10:30', 'Call +91 96864 44906', 'hodclub.in', '₹999 entry', 'Dec 5th', '5/12', '80 Feet Road 4th Block'.replace('80 Feet', '4th Main')])
    assert.ok(B.factIssue(bad, '2026-12-05'), bad);
  for (const ok of ['For the first time in Bengaluru', 'CHRISTIN LIVE', '2 floors. 1 night.', 'Dress to burn', 'This Saturday'])
    assert.equal(B.factIssue(ok, '2026-12-05'), '', ok);
  assert.equal(B.factIssue('This Friday', '2026-12-05'), 'days');
});

test('validatePlan keeps only renderer-supported fields and reports the rest', () => {
  const tracks = [{ id: U(90), state: 'ready' }];
  const { plan, unsupported } = B.validatePlan({ style: 'fast', length: 45, pace: .8, order: [3, 0, 9, 3, -1], textScale: 1.25, trackId: 'nope',
    captions: ['Ashes', 'SAT 5 DEC 9 PM', 'Call 9686444906', 'x'.repeat(80)], sound: 'loud', unsupported: ['Add fireworks'], hack: 1 }, { files: 4, tracks, eventDate: '2026-12-05' });
  assert.equal(plan.style, 'fast');
  assert.equal(plan.length, undefined);
  assert.equal(plan.pace, .8);
  assert.deepEqual(plan.order, [3, 0]);
  assert.equal(plan.textScale, 1.25);
  assert.deepEqual(plan.captions, ['Ashes', 'x'.repeat(40)]);
  assert.equal(plan.hack, undefined);
  assert.equal(plan.trackId, undefined);
  const text = unsupported.join(' | ');
  for (const w of ['15–30', 'track', 'Sound', 'dates', 'phone', 'Add fireworks']) assert.ok(text.includes(w), w + ' in ' + text);
});

test('neon timelines follow pace and planned order; captions span the footage and end with the event date', () => {
  const media = [0, 1, 2, 3].map(i => ({ i, video: i !== 3, duration: 12 }));
  const fast = P.timeline(media, { beat: 60 / 124, look: 'fast', artist: true, seed: 3, order: [3, 0, 1, 2] });
  const foot = fast.shots.filter(s => s.kind === 'footage');
  assert.equal(foot[0].source, 3);
  assert.deepEqual(foot.slice(0, 4).map(s => s.source), [3, 0, 1, 2]);
  const avg = foot.reduce((n, s) => n + s.beats * fast.beat, 0) / foot.length;
  assert.ok(avg > .4 && avg < 1.2, String(avg));
  assert.ok(!fast.shots.some(s => s.kind === 'logo'));
  const cine = P.timeline(media, { beat: 60 / 124, look: 'cinematic', seed: 3, length: 20 });
  const cAvg = cine.shots.filter(s => s.kind === 'footage').reduce((n, s, _, a) => n + s.beats * cine.beat / a.length, 0);
  assert.ok(cAvg > 1.6, String(cAvg));
  assert.ok(Math.abs(cine.duration - 20) < 2.1);
  const copy = P.copy({ artist: 'Christin', date: '2026-12-05', time: '9:00 PM', eventTitle: 'ASHES', captions: ['One', 'Two', 'Three'] }, TODAY, 1);
  const cues = P.cues(fast, copy, 'fast');
  const caps = cues.filter(c => c.type === 'caption');
  assert.deepEqual(caps.map(c => c.text), ['One', 'Two', 'Three', 'SAT · 5 DEC · 9 PM']);
  assert.ok(caps.at(-1).when);
  assert.ok(cues.some(c => c.type === 'artist') && cues.some(c => c.type === 'end'));
  for (let k = 1; k < caps.length; k++) assert.ok(caps[k].start >= caps[k - 1].end - 1e-6);
  const art = cues.find(c => c.type === 'artist');
  assert.ok(caps.every(c => c.end <= art.start + 1e-6 || c.start >= art.end - 1e-6));
});

test('first message plans (never renders), approval queues a batch that consumes uploads, follow-ups make v2', async () => {
  const db = seeded(), calls = [];
  const ask = async ctx => { calls.push(ctx); return { reply: 'Fast cut, crowd first.', action: 'make', eventId: 'ashes',
    attachments: [{ i: 0, desc: 'crowd hands up' }], plan: { style: 'fast', order: [0, 3], captions: ['For the first time in Bengaluru', 'Ashes'], trackId: U(90) } }; };
  const r1 = await B.send(db, base({ message: 'Fast promo for Ashes', thumbs: [{ id: U(1), data: 'AAAA' }] }), 'boss', { ask, today: TODAY });
  assert.equal(r1.batchId, undefined, 'the plan is always shown before the first render');
  assert.equal(r1.chat.eventId, 'ashes');
  assert.equal(r1.chat.items[0].desc, 'crowd hands up');
  assert.equal(calls[0].thumbs.length, 1);
  assert.ok(!JSON.stringify(calls[0].data).includes('storagePath'));
  const plan = r1.chat.messages.at(-1).text;
  for (const w of ['Event set', 'Style: Fast', 'Length: about', 'Clip order: 1 crowd hands up → 4', 'On screen:', 'SAT · 5 DEC · 9 PM', 'Techno Drive', 'pinned top', 'make it']) assert.ok(plan.includes(w), w + '\n' + plan);
  assert.ok(!db.docs.get('private_story_studio/uploads/items/' + U(1)).batchId);

  const r2 = await B.send(db, base({ message: 'make it', eventId: 'ashes' }), 'boss', { ask: () => { throw new Error('approval must not call the AI'); }, today: TODAY });
  assert.equal(r2.batchId, 'promo_' + U(100) + '_v1');
  const b = db.docs.get('private_story_studio/data/batches/' + r2.batchId);
  assert.equal(b.status, 'queued');
  const st = b.stories[0];
  assert.equal(st.promo.look, 'fast');
  assert.deepEqual(st.promo.order, [0, 3]);
  assert.deepEqual(st.promo.copy.captions, ['For the first time in Bengaluru', 'Ashes']);
  assert.equal(st.promo.music.trackId, U(90));
  assert.equal(st.eventDate, '2026-12-05');
  assert.equal(st.source.items.length, 4);
  assert.equal(st.source.artist.posterUrl, 'https://x/p.jpg');
  assert.equal(db.docs.get('private_story_studio/uploads/items/' + U(2)).batchId, r2.batchId);
  assert.ok([...db.docs.keys()].some(k => k.startsWith('private_story_studio/data/jobs/')));

  // A follow-up change request renders version 2 straight away, reusing the stored files.
  const r3 = await B.send(db, base({ message: 'text bigger and slower', eventId: 'ashes' }), 'boss',
    { ask: async () => ({ reply: 'Bigger text, slower cuts.', action: 'make', plan: { textScale: 1.3, pace: 1.2 } }), today: TODAY });
  assert.equal(r3.batchId, 'promo_' + U(100) + '_v2');
  const v2 = db.docs.get('private_story_studio/data/batches/' + r3.batchId).stories[0];
  assert.equal(v2.promo.textScale, 1.3);
  assert.equal(v2.promo.pace, 1.2);
  assert.equal(v2.promo.look, 'fast');
  assert.deepEqual(r3.chat.versions.map(v => v.n), [1, 2]);

  // Same requestId twice = no duplicate message or batch.
  const again = base({ message: 'make it', eventId: 'ashes' });
  const a1 = await B.send(db, again, 'boss', { ask, today: TODAY });
  const a2 = await B.send(db, again, 'boss', { ask, today: TODAY });
  assert.equal(a1.chat.messages.length, a2.chat.messages.length);
});

test('missing essentials ask instead of planning; rights tick and other owners are enforced', async () => {
  const db = seeded();
  const ask = async () => ({ reply: 'Sure.', action: 'plan', plan: { style: 'cinematic' } });
  const r = await B.send(db, base({ message: 'make a promo', files: [] }), 'boss', { ask, today: TODAY });
  assert.ok(/Which event/.test(r.chat.messages.at(-1).text));
  assert.equal(r.chat.messages.at(-1).action, 'ask');
  const r2 = await B.send(db, base({ message: 'for ashes', files: [], eventId: 'ashes' }), 'boss', { ask, today: TODAY });
  assert.ok(/Attach the clips/.test(r2.chat.messages.at(-1).text));
  await assert.rejects(B.get(db, U(100), 'someone-else'), /not found/);
  const db2 = seeded();
  await B.send(db2, base({ message: 'plan', eventId: 'ashes', settings: { rights: false } }), 'boss', { ask, today: TODAY });
  const m = await B.send(db2, base({ message: 'make it', eventId: 'ashes', settings: { rights: false } }), 'boss', { ask, today: TODAY });
  assert.equal(m.batchId, undefined);
  assert.ok(/Tick/.test(m.chat.messages.at(-1).text));
  await assert.rejects(B.send(db2, base({ message: 'x', eventId: 'old' }), 'boss', { ask, today: TODAY }), /no longer listed/);
});

test('the real Vertex call sends the rules, thumbnails and schema and parses the JSON answer', async () => {
  const R = require('./revisions');
  const old = R.vertexToken; R.vertexToken = async () => 'tok';
  let sent;
  const fetchImpl = async (url, o) => { sent = { url, body: JSON.parse(o.body), auth: o.headers.Authorization };
    return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ thought: true, text: 'hmm' }, { text: '{"reply":"ok","action":"plan"}' }] } }] }) }; };
  try {
    const out = await B.ask({ data: { TODAY }, thumbs: [{ i: 0, video: true, data: 'AAAA' }], message: 'hi' }, { fetchImpl });
    assert.deepEqual(out, { reply: 'ok', action: 'plan' });
    assert.ok(sent.url.includes(':generateContent'));
    assert.equal(sent.auth, 'Bearer tok');
    const parts = sent.body.contents[0].parts;
    assert.ok(parts[0].text.includes('NEVER write a date'));
    assert.equal(parts.filter(p => p.inline_data).length, 1);
    assert.equal(sent.body.generationConfig.responseSchema.properties.plan.properties.style.enum.includes('cinematic'), true);
    const bad = async () => ({ ok: false, status: 403 });
    await assert.rejects(B.ask({ data: {}, message: 'x' }, { fetchImpl: bad }), /Vertex AI permission/);
  } finally { R.vertexToken = old; }
});

test('index.js exposes the Promo Bot actions behind the boss check and a rate limit', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, 'index.js'), 'utf8');
  assert.match(src, /case 'promoChat':[\s\S]*?rate\(database, 'promo-chat:'[\s\S]*?promo-bot'\)\.send\(database, b, uid\)/);
  assert.match(src, /case 'promoChatGet':/);
});

test('Christmas Eve: AI Santa + host + animated artist + Drive crowd/venue/drinks; consent, cost and inputs are fixed at queue time', async () => {
  const db = seeded();
  db.docs.set('private_story_studio/uploads/items/' + U(5), { uid: 'boss', purpose: 'creative', state: 'ready', storagePath: 'story-studio-uploads/' + U(5), mime: 'image/jpeg' });
  db.docs.set('private_story_studio/sources', { files: [
    ...Array.from({ length: 6 }, (_, k) => ({ id: 'crowd' + k, mimeType: 'video/mp4', size: 4e6, path: 'People' })),
    { id: 'room1', mimeType: 'image/jpeg', size: 1e6, path: 'Ambience' }, { id: 'room2', mimeType: 'video/mp4', size: 4e6, path: 'Ambience' },
    { id: 'cham', mimeType: 'image/jpeg', size: 1e6, path: 'F&B' }] });
  const plan = { style: 'fast', captions: ['THE WORLD CHAMPION TAKES OVER', 'SKIPSKER'], drive: { crowd: 3, venue: 1, drinks: 1, girls: true },
    ai: [{ kind: 'theme', prompt: 'Santa Claus DJing on glowing decks, confetti', at: 'open' }, { kind: 'venue', prompt: 'champagne sparklers arrive at the bar', at: 'mid' },
      { kind: 'artist', prompt: 'the DJ smiles and raises a hand', at: 'mid' }, { kind: 'host', line: 'Christmas Eve at HOD. Tickets on 5 Dec!', at: 'end' }] };
  const ask = async () => ({ reply: 'Planned.', action: 'plan', plan });
  // No artist photo: the artist shot is refused; the host line with a date is refused.
  const r1 = await B.send(db, base({ message: 'christmas eve promo', eventId: 'ashes', files: files([1]) }), 'boss', { ask, today: TODAY });
  const t1 = r1.chat.messages.at(-1).text;
  assert.match(t1, /artist photo/); assert.match(t1, /host line had dates/);
  for (const w of ['Real HOD footage from Drive: 3 crowd, 1 venue, 1 drinks (girls in focus)', 'AI shots (Google Veo', 'Santa Claus', 'AI cost: about ₹', 'of ₹3000 used', 'AI 1 →']) assert.ok(t1.includes(w), w + '\n' + t1);
  // With the artist photo but no approval tick, "make it" is held back.
  const plan2 = { ...plan, ai: [...plan.ai.slice(0, 3), { kind: 'host', line: 'Christmas Eve at HOD. Be there.', at: 'end' }] };
  const withArtist = { eventId: 'ashes', files: files([1]), artistId: U(5), artistPhotoName: 'skipsker.jpg' };
  await B.send(db, base({ message: 'add the artist', ...withArtist }), 'boss', { ask: async () => ({ reply: 'ok', action: 'plan', plan: plan2 }), today: TODAY });
  const held = await B.send(db, base({ message: 'make it', ...withArtist }), 'boss', { ask, today: TODAY });
  assert.equal(held.batchId, undefined); assert.match(held.chat.messages.at(-1).text, /artist approved/);
  const made = await B.send(db, base({ message: 'make it', ...withArtist, settings: { rights: true, artistConsent: true, hostLook: 'a tall host in a red dress' } }), 'boss', { ask, today: TODAY });
  assert.ok(made.batchId);
  const src = db.docs.get('private_story_studio/data/batches/' + made.batchId).stories[0].source;
  assert.ok(src.drive.length >= 5 && src.drive.every(d => !/room2|cham/.test(d.id) || d.want !== 'crowd'));
  assert.deepEqual(src.driveWant, { crowd: 3, venue: 1, drinks: 1, girls: true });
  assert.deepEqual(src.ai.map(a => a.kind + ':' + a.at), ['theme:open', 'venue:mid', 'artist:mid', 'host:end']);
  assert.equal(src.ai[1].imageRef, 'drive:room1:');
  assert.equal(src.ai[2].imageRef, 'upload:story-studio-uploads/' + U(5));
  assert.match(src.ai[3].imageRef, /^host:[a-f0-9]{16}$/);
  assert.equal(src.aiHost, 'a tall host in a red dress');
  // Over the monthly limit: plan only, with a plain explanation.
  const db2 = seeded();
  await B.send(db2, base({ message: 'plan', eventId: 'ashes' }), 'boss', { ask: async () => ({ reply: 'ok', action: 'plan', plan: { ai: [plan.ai[0]] } }), today: TODAY });
  const cap = await B.send(db2, base({ message: 'make it', eventId: 'ashes' }), 'boss', { ask, today: TODAY, aiStatus: async () => ({ spentInr: 2990, capInr: 3000 }) });
  assert.equal(cap.batchId, undefined); assert.match(cap.chat.messages.at(-1).text, /limit is left/);
});

test('owner words are applied even when the planner leaves Drive, AI and lines out of the plan', () => {
  const msg = 'Make a Christmas promo for SKIPSTER. Use my artist clip. Take everything else from Drive: crowd dancing, girls in focus, 8 crowd clips and 2 venue clips. '
    + 'AI only for the opening shot: Santa DJing on glowing decks with sparklers. No host. Lines: THE WORLD CHAMPION TAKES OVER and SKIPSTER.';
  const plan = { style: 'fast' };
  B.ownerIntent(msg, { sound: 'clip' }, plan, { eventDate: '2026-12-25' });
  assert.deepEqual(plan.drive, { crowd: 8, venue: 2, girls: true });
  assert.equal(plan.ai.length, 1); assert.equal(plan.ai[0].kind, 'theme'); assert.equal(plan.ai[0].at, 'open'); assert.match(plan.ai[0].prompt, /^Santa DJing/);
  assert.deepEqual(plan.captions, ['THE WORLD CHAMPION TAKES OVER', 'SKIPSTER']);
  assert.equal(plan.sound, 'music', 'clip sound only when the owner asks for the clips’ own sound');
  const keep = { drive: { crowd: 3 }, ai: [{ kind: 'theme', prompt: 'x', at: 'mid' }] };
  B.ownerIntent('take more from drive and AI santa', {}, keep, {});
  assert.deepEqual(keep.drive, { crowd: 3 }); assert.equal(keep.ai[0].at, 'mid');
  const clip = {}; B.ownerIntent('use the original audio of the clips', { sound: 'clip' }, clip, {}); assert.equal(clip.sound, undefined);
  const dates = {}; B.ownerIntent('Lines: FRIDAY 25 DEC 8 PM', {}, dates, { eventDate: '2026-12-25' }); assert.equal(dates.captions, undefined);
});

test('owner captions replace the canned party lines in every style', () => {
  const c = P.copy({ title: 'X', date: '2026-12-25', captions: ['THE WORLD CHAMPION TAKES OVER', 'SKIPSTER'] }, '2026-11-30', 3);
  assert.deepEqual(c.lines, ['THE WORLD CHAMPION TAKES OVER', 'SKIPSTER']);
  assert.ok(!P.LINES.some(l => c.lines.includes(l)));
});

test('Drive pick allows the big 4K crowd reels, a few per promo', () => {
  const PD = require('./promo-drive');
  const files = Array.from({ length: 12 }, (_, k) => ({ id: 'big' + k, mimeType: 'video/mp4', size: 170e6, path: 'Library/Crowd' }));
  const got = PD.pick(files, { crowd: 8 }, { seed: 4 });
  assert.equal(got.length, PD.MAX_BIG);
  assert.equal(PD.pick([{ id: 'h', mimeType: 'video/mp4', size: 3e8, path: 'People' }], { crowd: 1 }).length, 0);
});

test('owner prompt with comma lines, attached videos and a follow-up that adds drinks and moves Santa', () => {
  const m = 'Make a fast style promo for SKIPSTER. I have attached 2 videos: use both of them. Take everything else from Drive: crowd dancing, girls in focus, 8 crowd clips and 2 venue clips. '
    + 'AI only for the opening shot: Santa Claus DJing on glowing decks. No host. Use my chosen music track, not the sound of my videos. Lines: CHRISTMAS EVE AT HOD, THE WORLD CHAMPION TAKES OVER, SKIPSTER, ALL NIGHT NO BRAKES.';
  const p = {}; B.ownerIntent(m, { sound: 'clip' }, p, { eventDate: '2026-12-25' });
  assert.deepEqual(p.captions, ['CHRISTMAS EVE AT HOD', 'THE WORLD CHAMPION TAKES OVER', 'SKIPSTER', 'ALL NIGHT NO BRAKES']);
  assert.deepEqual(p.drive, { crowd: 8, venue: 2, girls: true }); assert.equal(p.ai[0].at, 'open'); assert.equal(p.sound, 'music');
  const m2 = 'Make a new version. Keep my 2 attached videos. Add 2 drinks clips from Drive. Put Santa at the end instead of the opening: AI Santa raising a glass of champagne. Lines: MERRY CHRISTMAS BANGALORE, SKIPSTER.';
  const q = structuredClone(p); B.ownerIntent(m2, {}, q, {});
  assert.deepEqual(q.drive, { crowd: 8, venue: 2, drinks: 2, girls: true });
  assert.deepEqual(q.ai.map(a => a.at), ['end']); assert.match(q.ai[0].prompt, /^Santa raising/);
  assert.deepEqual(q.captions, ['MERRY CHRISTMAS BANGALORE', 'SKIPSTER']);
});
