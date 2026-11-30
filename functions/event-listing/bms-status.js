'use strict';
const norm = s => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
const LIVE = new Set(['active', 'live', 'published']);
const READY = new Set(['inactive', 'readytopublish', 'approved', 'ready']);
function mergeMatches(matches) {
  if (!matches.length) return null;
  // Draft/live tabs can contain the SAME event; unrelated matches stay ambiguous.
  for (const field of ['draftId', 'eventCode']) {
    if (new Set(matches.map(m => String(m[field] || '')).filter(Boolean)).size > 1) return null;
  }
  const ranked = [...matches].sort((a,b) => rank(b.status)-rank(a.status));
  const best = { ...ranked[0] };
  for (const field of ['draftId','eventCode','url']) best[field] ||= matches.find(m => m[field])?.[field] || '';
  return best;
}
function rank(status) { return LIVE.has(norm(status)) ? 3 : READY.has(norm(status)) ? 2 : 1; }
function effectiveStatus(listStatus, detailStatus) {
  const a = norm(listStatus), b = norm(detailStatus);
  if (['past','ended','expired','onhold','rejected','editrequired','changesrequired'].includes(a)) return a;
  if (LIVE.has(a) || LIVE.has(b)) return LIVE.has(a) ? a : b;
  if (READY.has(a) || READY.has(b)) return READY.has(a) ? a : b;
  return a || b;
}
module.exports = { norm, LIVE, READY, mergeMatches, effectiveStatus };
