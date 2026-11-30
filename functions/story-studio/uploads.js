'use strict';
const crypto = require('node:crypto');
const { StudioError, today, dateKey } = require('./core');
const ROOT = 'private_story_studio';
async function begin(db, bucket, input, uid) {
  const creative = input.purpose === 'creative';
  if (!creative) {
    const scan = (await db.doc(ROOT + '/sources').get()).data();
    if (!scan?.scannedAt || Date.now() - scan.scannedAt > 15 * 60000)
      throw new StudioError('Refresh Drive and check again before uploading a missing promo.');
  }
  let event = null;
  if (input.eventId || !creative) {
    if (!/^[\w-]{1,150}$/.test(input.eventId || '')) throw new StudioError('Select a published event.');
    event = (await db.doc('events/' + input.eventId).get()).data();
    if (!event || event.published !== true || event.active === false || event.date < today())
      throw new StudioError('Choose a current published event.');
  }
  const date = creative ? dateKey(input.date) : event.date;
  if (date < today() || date > today(Date.now() + 7 * 86400000) || (event && event.date !== date))
    throw new StudioError('Choose today or the next seven days and a matching event.');
  const instruction = String(input.instruction || '').trim();
  if (instruction.length > 500) throw new StudioError('Keep your direction below 500 characters.');
  const image = creative && ['image/jpeg', 'image/png'].includes(input.mime);
  if ((!['video/mp4', 'video/quicktime'].includes(input.mime) && !image) || !Number.isInteger(input.size)
    || input.size <= 0 || input.size > (image ? 12 : 180) * 1024 * 1024 || input.rightsConfirmed !== true)
    throw new StudioError(creative ? 'Use MP4/MOV videos below 180 MB or JPG/PNG photos below 12 MB, and confirm footage rights.' : 'Use an MP4/MOV below 180 MB and confirm footage rights.');
  const id = crypto.randomUUID(), storagePath = 'story-studio-uploads/' + id + '/promo';
  const [url] = await bucket.file(storagePath).createResumableUpload({
    origin: 'https://pos.hodclub.in', metadata: { contentType: input.mime },
  });
  await db.doc(ROOT + '/uploads/items/' + id).set({ uid, storagePath, eventId: input.eventId || '',
    eventDate: date, eventTitle: event?.title || '', purpose: creative ? 'creative' : 'promo', instruction,
    size: input.size, mime: input.mime, createdAt: Date.now(), state: 'pending',
    preserveAudio: input.preserveAudio === true });
  return { id, url };
}
async function finish(db, bucket, id, uid) {
  if (!/^[\w-]{36}$/.test(id || '')) throw new StudioError('Invalid upload.');
  const ref = db.doc(ROOT + '/uploads/items/' + id), record = (await ref.get()).data();
  if (!record || record.uid !== uid || Date.now() - record.createdAt > 3600000)
    throw new StudioError('Upload expired or belongs to another user.');
  const [meta] = await bucket.file(record.storagePath).getMetadata();
  if (Number(meta.size) !== record.size || meta.contentType !== record.mime)
    throw new StudioError('Uploaded video does not match its declared size or format.');
  await ref.update({ state: 'ready' });
  return { id };
}
async function create(db, id, uid, extraIds = []) {
  const ids = [id, ...(Array.isArray(extraIds) ? extraIds : [])].filter((x, i, a) => a.indexOf(x) === i);
  if (ids.length > 6 || ids.some(x => !/^[\w-]{36}$/.test(x || ''))) throw new StudioError('Invalid upload.');
  const s = require('./service');
  const ref = db.doc(ROOT + '/uploads/items/' + id);
  const refs = ids.map(x => db.doc(ROOT + '/uploads/items/' + x));
  return db.runTransaction(async tx => {
    const records = [];
    for (const r of refs) records.push((await tx.get(r)).data());
    const record = records[0];
    if (records.some(r => !r || r.uid !== uid || r.purpose !== 'creative')) throw new StudioError('Choose your uploaded files.');
    if (record.batchId) return { batchId: record.batchId };
    if (records.some(r => r.batchId || r.state !== 'ready' || r.eventDate !== record.eventDate) || record.eventDate < today()) throw new StudioError('Complete the upload for a current date first.');
    const isVideo = r => /^video\//.test(r.mime || 'video/mp4');
    if (records.length === 1 && !isVideo(record)) throw new StudioError('Add at least two files to build a collage from a photo.');
    let event = null;
    if (record.eventId) {
      event = (await tx.get(db.doc('events/' + record.eventId))).data();
      if (!event || !event.published || event.active === false || event.date !== record.eventDate)
        throw new StudioError('The selected event is no longer available.');
    }
    const batchId = 'upload_' + id, generation = crypto.randomUUID(), now = Date.now();
    const multi = records.length > 1;
    const story = { id: 's1', kind: 'footage', type: 'video', motion: multi ? 'collage' : 'uploaded', style: 'footage',
      title: 'GOOD MUSIC. YOUR PEOPLE.', body: 'Make your next night HOD.',
      eventTitle: event?.title || 'HOD · Koramangala', eventDate: record.eventDate,
      eventUrl: record.eventId ? 'https://hodclub.in?event=' + encodeURIComponent(record.eventId) : 'https://hodclub.in',
      source: multi ? { kind: 'upload-collage', items: records.map(r => ({ storagePath: r.storagePath, video: isVideo(r) })) } : { kind: 'upload', storagePath: record.storagePath },
      sourceLabel: multi ? 'Owner-uploaded collage · ' + records.filter(isVideo).length + ' video(s), ' + records.filter(r => !isVideo(r)).length + ' photo(s)' : 'Owner-uploaded video', sourceLinks: [],
      preserveAudio: multi ? false : record.preserveAudio, audio: !multi && record.preserveAudio ? 'original' : 'none', status: 'draft',
      creativeVariant: crypto.randomInt(0, 6) };
    tx.create(s.batchRef(db, batchId), { id: batchId, date: record.eventDate, generation, revision: 1,
      status: 'queued', stories: [story], createdAt: now, updatedAt: now, createdBy: uid, warnings: [],
      uploadInstruction: record.instruction || '', linkHash: '', linkExpiresAt: 0 });
    tx.create(db.doc(s.JOBS + '/' + generation), { batchId, generation, createdAt: now });
    for (const r of refs) tx.update(r, { batchId, consumedAt: now });
    return { batchId };
  });
}
module.exports = { begin, finish, create };
