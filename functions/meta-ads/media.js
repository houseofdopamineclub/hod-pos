'use strict';
const crypto = require('crypto');
async function upload(admin, body) {
  const bad = () => { const e = new (require('./core').PlanError)('invalid_event_options', 'Upload a JPG or PNG image up to 5 MB.'); throw e; };
  if (!['image/jpeg', 'image/png'].includes(body.mimeType) ||
      typeof body.base64 !== 'string' || body.base64.length > 7 * 1024 * 1024 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(body.base64)) bad();
  const bytes = Buffer.from(body.base64, 'base64');
  const png = bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const jpg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (!bytes.length || bytes.length > 5 * 1024 * 1024 || !(body.mimeType === 'image/png' ? png : jpg)) bad();
  const path = `event-ad-images/${crypto.randomUUID()}.${png ? 'png' : 'jpg'}`;
  const token = crypto.randomUUID();
  const bucket = admin.storage().bucket('hod-tickets.firebasestorage.app');
  await bucket.file(path).save(bytes, { resumable: false, metadata: {
    contentType: body.mimeType, metadata: { firebaseStorageDownloadTokens: token } } });
  return { image: { storagePath: path, name: String(body.filename || 'Carousel card').slice(0,200),
    url: `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}` } };
}
const MAX_VIDEO_BYTES = 4 * 1024 * 1024 * 1024;
async function startReel(admin, body) {
  if (!Number.isSafeInteger(body.size) || body.size <= 0 || body.size > MAX_VIDEO_BYTES ||
      !/\.(mp4|mov)$/i.test(String(body.filename)) ||
      body.mimeType !== (/\.mov$/i.test(body.filename) ? 'video/quicktime' : 'video/mp4')) {
    throw new (require('./core').PlanError)('invalid_reel_upload', 'Choose an MP4 or MOV up to 4 GB.');
  }
  const storagePath = `event-reels/${crypto.randomUUID()}.${/\.mov$/i.test(body.filename) ? 'mov' : 'mp4'}`;
  const token = crypto.randomUUID();
  const bucket = admin.storage().bucket('hod-tickets.firebasestorage.app');
  const [uploadUrl] = await bucket.file(storagePath).createResumableUpload({
    origin: 'https://pos.hodclub.in',
    metadata: { contentType: body.mimeType, metadata: {
      firebaseStorageDownloadTokens: token, expectedSize: String(body.size),
    } },
  });
  return { uploadUrl, reel: { storagePath, name: String(body.filename).slice(0,200),
    url: `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(storagePath)}?alt=media&token=${token}` } };
}
async function videoSource(admin, path) {
  if (!/^event-reels\/[A-Za-z0-9_-]+\.(mp4|mov)$/.test(path)) throw new Error('Invalid reel path.');
  const bucket = admin.storage().bucket('hod-tickets.firebasestorage.app');
  const [meta] = await bucket.file(path).getMetadata();
  if (!Number(meta.size) || Number(meta.size) > MAX_VIDEO_BYTES || meta.contentType !== (path.endsWith('.mov') ? 'video/quicktime' : 'video/mp4') ||
      (meta.metadata?.expectedSize && Number(meta.metadata.expectedSize) !== Number(meta.size))) throw new Error('Reel upload is incomplete or invalid.');
  const token = String(meta.metadata?.firebaseStorageDownloadTokens || '').split(',')[0];
  if (!token) throw new Error('Reel download permission missing. Upload it again.');
  return { key: crypto.createHash('sha256').update(path + ':' + meta.generation).digest('hex'),
    url: `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${encodeURIComponent(token)}` };
}
async function startImage(admin, body) {
  if (!Number.isSafeInteger(body.size) || body.size <= 0 || body.size > 30 * 1024 * 1024 ||
      !['image/jpeg','image/png'].includes(body.mimeType)) {
    throw new (require('./core').PlanError)('invalid_event_options', 'Choose a JPG or PNG up to 30 MB.');
  }
  const storagePath = `event-ad-images/${crypto.randomUUID()}.${body.mimeType === 'image/png' ? 'png' : 'jpg'}`;
  const token = crypto.randomUUID(), bucket = admin.storage().bucket('hod-tickets.firebasestorage.app');
  const [uploadUrl] = await bucket.file(storagePath).createResumableUpload({
    origin: 'https://pos.hodclub.in', metadata: { contentType: body.mimeType,
      metadata: { firebaseStorageDownloadTokens: token, expectedSize: String(body.size) } },
  });
  return { uploadUrl, image: { storagePath, name: String(body.filename || 'Image').slice(0,200),
    url: `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(storagePath)}?alt=media&token=${token}` } };
}
async function imageBytes(admin, path) {
  const bad = () => { throw new (require('./core').PlanError)('invalid_event_options', 'Image upload is incomplete or invalid. Upload the original JPG/PNG again (up to 30 MB).'); };
  if (!require('./controls').IMAGE.test(path)) bad();
  const file = admin.storage().bucket('hod-tickets.firebasestorage.app').file(path);
  const [meta] = await file.getMetadata();
  if (!Number(meta.size) || Number(meta.size) > 30 * 1024 * 1024 ||
      !['image/jpeg','image/png'].includes(meta.contentType) ||
      (meta.metadata?.expectedSize && Number(meta.metadata.expectedSize) !== Number(meta.size))) bad();
  const [bytes] = await file.download();
  const png = bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const jpg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (bytes.length !== Number(meta.size) || !(meta.contentType === 'image/png' ? png : jpg)) bad();
  return new Uint8Array(bytes);
}
module.exports = { upload, startReel, startImage, videoSource, imageBytes, MAX_VIDEO_BYTES };
