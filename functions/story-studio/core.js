'use strict';
const crypto = require('node:crypto');
class StudioError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const today = (now = Date.now()) => new Date(now + 19800000).toISOString().slice(0, 10);
function dateKey(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)
    || !Number.isFinite(Date.parse(s)) || new Date(s).toISOString().slice(0, 10) !== s)
    throw new StudioError('Choose a valid date.');
  return s;
}
function active(batch, now = Date.now()) {
  if (batch.date < today(now)) throw new StudioError('This batch has expired. Prepare a current batch.', 409);
  if (batch.status !== 'ready') throw new StudioError('The batch is not ready.', 409);
}
function folderId(link) {
  if (!link) return '';
  const m = /^https:\/\/drive\.google\.com\/(?:drive\/(?:u\/\d+\/)?folders\/)([A-Za-z0-9_-]{10,200})(?:[?#].*)?$/.exec(link);
  if (!m) throw new StudioError('Use a Google Drive folder link.');
  return m[1];
}
// Owner-requested reviewers. Consent is never assumed; each must be ticked.
const DEFAULT_REVIEWERS = ['919611111261', '919611111126'];
function settings(input = {}) {
  const prepareAt = String(input.prepareAt || '09:00');
  if (!/^(?:[01]\d|2[0-3]):(?:00|15|30|45)$/.test(prepareAt)) throw new StudioError('Choose an India time in 15-minute steps.');
  const count = Number(input.count ?? 7);
  if (!Number.isInteger(count) || count < 5 || count > 9) throw new StudioError('Choose 5–9 Stories.');
  const supplied = Array.isArray(input.reviewers) ? input.reviewers : DEFAULT_REVIEWERS.map(phone => ({ phone, consent: false }));
  const reviewers = supplied.map(r => {
    const phone = String(r.phone || '').replace(/[ +()-]/g, '');
    if (!/^[1-9]\d{7,14}$/.test(phone)) throw new StudioError('Reviewer numbers need a country code and 8–15 digits.');
    return { phone, consent: r.consent === true };
  });
  if (reviewers.length > 5 || new Set(reviewers.map(r => r.phone)).size !== reviewers.length)
    throw new StudioError('Use up to five different reviewer numbers.');
  const footageFolder = String(input.footageFolder || '').trim();
  folderId(footageFolder);
  const approvedClipIds = [...new Set(input.approvedClipIds || [])];
  if (approvedClipIds.length > 30 || approvedClipIds.some(id => typeof id !== 'string' || !/^[\w-]{10,200}$/.test(id)))
    throw new StudioError('Choose up to 30 clean footage clips.');
  if (approvedClipIds.length && input.rightsConfirmed !== true) throw new StudioError('Confirm footage rights. Dated promos are only used for their matching event.');
  const templateName = String(input.templateName || 'hod_story_review_ready');
  const templateLanguage = String(input.templateLanguage || 'en');
  const wabaId = String(input.wabaId || '26697741056573741');
  if (!/^[a-z0-9_]{1,100}$/.test(templateName) || !/^[a-zA-Z_]{2,12}$/.test(templateLanguage)
    || (wabaId && !/^\d{5,40}$/.test(wabaId))) throw new StudioError('Invalid WhatsApp template settings.');
  if (input.notifyEnabled && !reviewers.some(r => r.consent))
    throw new StudioError('Add at least one opted-in reviewer for automatic WhatsApp notifications.');
  return { enabled: input.enabled === true, notifyEnabled: input.notifyEnabled === true, prepareAt, count, reviewers,
    templateName, templateLanguage, wabaId, templateConfirmed: input.templateConfirmed === true,
    footageFolder, approvedClipIds, rightsConfirmed: input.rightsConfirmed === true };
}
const EDUCATION = [
  { title: 'REMIX OR MASHUP?', body: 'A remix reworks a recording. A mashup combines elements from different songs.',
    sourceLinks: ['https://en.wikipedia.org/wiki/Remix', 'https://en.wikipedia.org/wiki/Mashup_(music)'] },
  { title: 'BEFORE THE DROP.', body: 'A build-up creates anticipation. The drop brings a marked change in rhythm, bass or intensity.',
    sourceLinks: ['https://en.wikipedia.org/wiki/Drop_(music)'] },
  { title: 'BOLLYWOOD, REIMAGINED.', body: 'A familiar film song can take on a new dance-floor arrangement in a remix. The original and the remix are different recordings.',
    sourceLinks: ['https://en.wikipedia.org/wiki/Remix', 'https://en.wikipedia.org/wiki/Filmi'] },
  { title: 'WHAT IS BEATMATCHING?', body: 'DJs align the tempo and beats of two tracks to help create a smooth transition.',
    sourceLinks: ['https://en.wikipedia.org/wiki/Beatmatching'] },
  { title: 'THE DANCE FLOOR IS SHARED.', body: 'Give people room. Ask before filming someone. Respect a no. Great nights leave space for everyone.',
    sourceLinks: [], editorial: true },
  { title: 'LOVE MUSIC. PROTECT YOUR HEARING.', body: 'Take listening breaks and consider well-fitted earplugs when the music is loud.',
    sourceLinks: ['https://www.who.int/news-room/questions-and-answers/item/deafness-and-hearing-loss-safe-listening'] }
];
// Slot priority keeps every distinct format alive for counts 5-9:
// event → footage → People photo → conversation → weekly → more event days → extra creative → education.
function plan(date, count, events, clips, dayOffset = 0, media = {}) {
  const upcoming = events.filter(e => e.date >= date && e.date <= new Date(Date.parse(date) + 3 * 86400000).toISOString().slice(0, 10))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const tonight = upcoming.find(e => e.date === date);
  const promoted = tonight || upcoming[0];
  if (!promoted) throw new StudioError('No published event in the next four days. Add an event before preparing Stories.');
  const eventUrl = e => 'https://hodclub.in?event=' + encodeURIComponent(e.id);
  const common = e => ({ eventTitle: e.title, eventDate: e.date, eventUrl: eventUrl(e), audio: 'none', status: 'draft',
    sourceLinks: [], type: 'image', note: '' });
  const photos = media.photos || [], montage = media.montage || [];
  const rows = [];
  const distinctDays = upcoming.filter((e, i, a) => a.findIndex(x => x.date === e.date) === i).slice(0, 3);
  const eventRow = e => ({ ...common(e), kind: 'event', title: e.title, body: `${e.date === date ? 'TONIGHT' : e.date} · ${e.time || 'See event details'}`,
    sourceLabel: 'Published HOD event artwork', source: { kind: 'poster', url: e.image }, style: 'poster' });
  rows.push(eventRow(distinctDays[0]));
  let clip = null;
  if (clips.length) {
    clip = clips[dayOffset % clips.length];
    const dated = hasDatedFolder(clip.path);
    const matched = dated ? upcoming.filter(e => driveDate(clip.path, e.date.slice(0, 7)) === e.date) : [promoted];
    // Approved archive treatment is the conversation, not a separate footage card.
    // Keep matching event promos as their own Story.
    if (matched.length === 1 && dated) rows.push({ ...common(matched[0]), kind: 'footage', title: 'GOOD MUSIC. BETTER COMPANY.', body: matched[0].title,
      sourceLabel: (dated ? 'Dated HOD promo · ' : 'Archive HOD footage · ') + clip.name,
      source: { kind: 'drive', id: clip.id, resourceKey: clip.resourceKey || '' }, type: 'video', style: 'footage',
      // Archive clips: one 4-6 s window with the clip's own sound, labelled archive, never claiming the promoted night.
      audio: 'original', ...(dated ? {} : { motion: 'archive' }) });
    else if (matched.length !== 1) clip = null;
  } else if (montage.length >= 2) {
    rows.push({ ...common(promoted), kind: 'footage', type: 'video', style: 'footage', title: 'GOOD MUSIC. BETTER COMPANY.', body: promoted.title,
      sourceLabel: 'Montage of authorised undated HOD media · ' + montage.map(m => m.name).join(', '), source: { kind: 'montage', items: montage }, audio: 'none' });
  }
  if (photos[0]) rows.push({ ...common(promoted), kind: 'photo', type: 'video', style: 'photo', title: 'YOUR PEOPLE. YOUR NIGHT.', body: promoted.title,
    sourceLabel: 'Real HOD archive photo (not from this event) · ' + photos[0].name, source: { kind: 'drive-image', id: photos[0].id, resourceKey: photos[0].resourceKey || '' } });
  const convoMedia = clip && !hasDatedFolder(clip.path) ? { kind: 'drive', id: clip.id, resourceKey: clip.resourceKey || '' }
    : photos[1] || photos[0] ? { kind: 'drive-image', id: (photos[1] || photos[0]).id, resourceKey: (photos[1] || photos[0]).resourceKey || '' } : null;
  rows.push({ ...common(promoted), kind: 'conversation', title: '“ARE WE ACTUALLY GOING?”',
    body: 'An imagined group chat. A real plan for your next night out.', sourceLabel: 'Imagined conversation (labelled) · no real messages' + (convoMedia ? (convoMedia.kind === 'drive' ? ' · Archive HOD footage' : ' · real HOD archive photo') : ''),
    source: convoMedia, style: 'conversation', ...(convoMedia ? { type: 'video', audio: convoMedia.kind === 'drive' ? 'original' : 'none' } : {}) });
  rows.push({ ...common(promoted), kind: 'weekly', title: 'THIS WEEK AT HOD', body: 'Weekly lineup', sourceLabel: 'Confirmed published HOD weekly events', source: null, style: 'weekly' });
  for (const e of distinctDays.slice(1)) rows.push(eventRow(e));
  rows.push({ ...common(promoted), kind: 'event', title: date === promoted.date ? 'YOUR EVENING NEEDED A PLOT TWIST.' : 'YOUR NEXT NIGHT OUT.',
    body: promoted.title, sourceLabel: 'Original HOD creative using event artwork', source: { kind: 'poster', url: promoted.image }, style: 'bold' });
  let educationalIndex = 0;
  const addEducation = () => {
    const i = educationalIndex++;
    const topic = EDUCATION[(dayOffset + i) % EDUCATION.length];
    rows.push({ ...common(promoted), ...topic, kind: 'education', sourceLabel: topic.editorial ? 'HOD house etiquette · editorial' : 'Checked educational copy · review sources',
      source: null, style: (dayOffset + i) % 2 ? 'editorial' : 'bold' });
  };
  while (rows.length < count) addEducation();
  // Trim lowest-priority rows but keep the weekly slot when the count is tight.
  const kept = rows.slice(0, count);
  return kept.map((s, i) => ({ ...s, id: 's' + (i + 1) }));
}
function driveDate(path, monthKey) {
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  for (const part of String(path).split('/').reverse()) {
    const iso = part.match(/^(\d{4}-\d{2}-\d{2})(?:\b|_)/)?.[1];
    if (iso && iso.startsWith(monthKey)) { try { return dateKey(iso); } catch { continue; } }
    const m = part.trim().toLowerCase().match(/^(\d{1,2})(?:st|nd|rd|th)?[\s._-]+([a-z]{3,9})(?:\b|_)/);
    if (!m || months.indexOf(m[2].slice(0, 3)) + 1 !== Number(monthKey.slice(5))) continue;
    try { return dateKey(monthKey + '-' + m[1].padStart(2, '0')); } catch { /* invalid calendar date */ }
  }
  return null;
}
const hasDatedFolder = path => /(?:^|\/)(?:20\d{2}-\d{2}-\d{2}|\d{1,2}(?:st|nd|rd|th)?[\s._-]+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/i.test(String(path));
const archiveSafe = f => !hasDatedFolder(f.path) && !/(?:\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s._-]*\d|\b\d{1,2}(?:st|nd|rd|th)?[\s._-]*(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\b20\d{2}[-_]\d{2}|\bpromo\b|\bposter\b|\bflyer\b)/i.test(String(f.name).replace(/_/g, ' '));
function applyDriveArtwork(stories, events, files, settings) {
  const warnings = [];
  const out = stories.map(s => {
    if (s.kind !== 'event' || s.style !== 'poster') return s;
    const sameDateEvents = events.filter(e => e.date === s.eventDate);
    if (sameDateEvents.length !== 1) { warnings.push(s.eventDate + ': multiple events; used each event’s website artwork instead of guessing a Drive folder.'); return s; }
    const candidates = files.filter(f => driveDate(f.path, s.eventDate.slice(0, 7)) === s.eventDate
      && /\bstory\b/i.test(f.name.replace(/[_-]/g, ' ')) && /^image\/(?:jpeg|png|webp)$/.test(f.mimeType)
      && f.width > 0 && f.height > 0 && Math.abs(f.width / f.height - 9 / 16) < 0.04);
    if (candidates.length !== 1) {
      warnings.push(s.eventDate + ': ' + (candidates.length ? 'ambiguous' : 'missing verified 9:16') + ' Drive Story artwork; used the published event poster.');
      return s;
    }
    const f = candidates[0];
    return { ...s, sourceLabel: 'Dated HOD Drive Story artwork · ' + f.path + '/' + f.name,
      source: { kind: 'drive-image', id: f.id, resourceKey: f.resourceKey || '' }, style: 'poster' };
  });
  // An exact dated promo reel is distinct from generic archival footage. It
  // still requires the owner's clip approval; no third-party clips are selected.
  const tonight = stories.find(s => s.eventDate === stories[0]?.eventDate && s.kind === 'event');
  if (tonight && settings.rightsConfirmed) {
    const reels = files.filter(f => settings.approvedClipIds.includes(f.id) && /^video\//.test(f.mimeType)
      && driveDate(f.path, tonight.eventDate.slice(0, 7)) === tonight.eventDate);
    if (reels.length === 1 && events.filter(e => e.date === tonight.eventDate).length === 1) {
      const index = out.findIndex(s => s.kind === 'footage' && s.eventDate === tonight.eventDate && s.source?.kind !== 'upload');
      if (index >= 0) out[index] = { ...out[index], eventTitle: tonight.eventTitle, eventDate: tonight.eventDate, eventUrl: tonight.eventUrl,
        title: tonight.eventTitle, body: 'HOD · ' + tonight.eventDate, sourceLabel: 'Dated HOD event promo · ' + reels[0].path + '/' + reels[0].name,
        source: { kind: 'drive', id: reels[0].id, resourceKey: reels[0].resourceKey || '' }, style: 'footage' };
    }
  }
  return { stories: out, warnings };
}
// One-time rights consent covers HOD-owned Drive media. Picks at most one video:
// an exact-dated promo for an upcoming event that is the only event that day,
// otherwise undated (archive) footage. A dated video never matches another date.
function selectFootage(date, events, files, settings, dayOffset = 0) {
  if (!settings.rightsConfirmed) return { clip: null, reason: 'Media rights not confirmed in setup; no footage used.' };
  const end = new Date(Date.parse(date) + 3 * 86400000).toISOString().slice(0, 10);
  const upcoming = events.filter(e => e.date >= date && e.date <= end);
  const videos = files.filter(f => /^video\/(?:mp4|quicktime)$/.test(f.mimeType));
  // A later event's promo is never a substitute for the selected date.
  for (const day of [date]) {
    if (upcoming.filter(e => e.date === day).length !== 1) continue;
    const dated = videos.filter(f => driveDate(f.path, day.slice(0, 7)) === day);
    if (dated.length === 1) return { clip: dated[0], reason: 'Exact-dated promo for ' + day };
    if (dated.length > 1) return { clip: null, reason: day + ': ' + dated.length + ' dated promo videos found; none picked to avoid guessing. Keep one in that folder.' };
  }
  const undated = videos.filter(archiveSafe).sort((a, b) => a.id.localeCompare(b.id));
  // A single real clip with its own sound beats a silent montage.
  if (undated.length) return { clip: undated[dayOffset % undated.length], montage: [], reason: 'No exact-dated promo; one 4-6 s window of an undated HOD archive clip with its original sound' };
  const montage = selectMontage(files, settings, dayOffset);
  if (montage.items.length >= 2) return { clip: null, montage: montage.items, reason: 'No HOD video; silent montage of ' + montage.items.length + ' undated HOD photos' };
  return { clip: null, montage: [], reason: 'No exact-dated promo and only ' + montage.items.length + ' authorised undated HOD video/photo found (montage needs 2). Add undated footage or photos to Drive' };
}
/** 2-3 authorised undated sources (videos first, then photos). Never dated promos, never posters. */
function selectMontage(files, settings, dayOffset = 0) {
  if (!settings.rightsConfirmed) return { items: [] };
  const ok = f => archiveSafe(f) && !/\b(story|poster|flyer)\b/i.test(String(f.name).replace(/[_-]/g, ' '));
  const rot = a => a.length ? a.slice(dayOffset % a.length).concat(a.slice(0, dayOffset % a.length)) : [];
  const vids = rot(files.filter(f => /^video\/(?:mp4|quicktime)$/.test(f.mimeType) && ok(f)).sort((a, b) => a.id.localeCompare(b.id)));
  const pics = rot(files.filter(f => /^image\/(?:jpeg|png|webp)$/.test(f.mimeType) && ok(f)).sort((a, b) => a.id.localeCompare(b.id)));
  return { items: [...vids, ...pics].slice(0, 3).map(f => ({ id: f.id, resourceKey: f.resourceKey || '', name: f.name, video: f.mimeType.startsWith('video/') })) };
}
// People/Ambience are photo archives organised by month/day: those snapshots are
// honest archive photos. Dated folders elsewhere (event promos) stay excluded.
const PHOTO_ARCHIVE = /^(?:People|Ambience)(?:\/|$)/;
const archivePhoto = f => archiveSafe(f) || (PHOTO_ARCHIVE.test(String(f.path)) && !/\b(?:promo|poster|flyer|story)\b/i.test(String(f.name).replace(/[_-]/g, ' ')));
function selectStills(files, settings, n, dayOffset = 0) {
  if (!settings.rightsConfirmed) return [];
  const imgs = files.filter(f => /^image\/(?:jpeg|png|webp)$/.test(f.mimeType) && archivePhoto(f)
    && !/\b(story|poster|flyer)\b/i.test(f.name.replace(/[_-]/g, ' '))).sort((a, b) => a.id.localeCompare(b.id));
  return Array.from({ length: Math.min(n, imgs.length) }, (_, i) => imgs[(dayOffset + i) % imgs.length]);
}
function mutate(batch, action, input, now = Date.now()) {
  active(batch, now);
  if (batch.revision !== input.revision) throw new StudioError('This batch changed. Reload before reviewing.', 409);
  const next = structuredClone(batch);
  if (action === 'reorder') {
    if (!Array.isArray(input.ids) || input.ids.length !== next.stories.length
      || new Set(input.ids).size !== next.stories.length || input.ids.some(id => !next.stories.some(s => s.id === id)))
      throw new StudioError('Provide every Story once in the posting order.');
    next.stories.sort((a, b) => input.ids.indexOf(a.id) - input.ids.indexOf(b.id));
  } else if (action === 'decide') {
    if (!['approved', 'rejected', 'changes_requested'].includes(input.decision)) throw new StudioError('Invalid review decision.');
    if (!Array.isArray(input.ids) || !input.ids.length || input.ids.some(id => !next.stories.some(s => s.id === id)))
      throw new StudioError('Select existing Stories.');
    const note = String(input.note || '').trim().slice(0, 1000);
    if (input.decision === 'changes_requested' && !note) throw new StudioError('Tell us what should change.');
    next.stories.filter(s => input.ids.includes(s.id)).forEach(s => {
      if (['marked_posted', 'published', 'publishing', 'publish_unknown'].includes(s.status)) throw new StudioError('Published Stories cannot be changed.');
      if (s.revising) throw new StudioError('Wait for the rebuilt Story before deciding.', 409);
      s.status = input.decision; s.note = note;
      if (input.decision === 'approved') s.approvedAt = now; else delete s.approvedAt;
    });
  } else if (action === 'markPosted') {
    const s = next.stories.find(s => s.id === input.id);
    if (!s || s.status !== 'approved') throw new StudioError('Only approved Stories can be marked as posted.');
    s.status = 'marked_posted'; s.markedPostedAt = now;
  } else throw new StudioError('Unsupported action.');
  next.revision++; next.updatedAt = now;
  return next;
}
module.exports = { DEFAULT_REVIEWERS, selectMontage, StudioError, hash, today, dateKey, active, folderId, settings, plan, mutate, EDUCATION, driveDate, selectFootage, selectStills, applyDriveArtwork, hasDatedFolder, archivePhoto };
