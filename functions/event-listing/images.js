'use strict';

/**
 * Picks each platform's artwork from a Drive day folder, e.g. "31 OCT SAT":
 *   1 1.jpg            → square (HighApe/SortMyScene fallback)
 *   HIGHAPE.jpg        → HighApe cover
 *   bookmyshow H/V.jpg → BookMyShow banners (H also used by Eventbrite)
 *   INSTA POST/STORY   → SortMyScene Instagram images
 */

const core = require('../meta-ads/core');

const SLOTS = ['square', 'highape', 'bmsH', 'bmsV', 'instaPost', 'instaStory'];

function slotOf(name, mimeType) {
  if (!/^image\/(jpeg|png|webp)$/i.test(String(mimeType || ''))) return null;
  const s = String(name || '').toLowerCase().replace(/\.[a-z0-9]{2,5}$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^(1 ?[:x ]? ?1|11|square)$/.test(s)) return 'square';
  if (/high ?ape/.test(s)) return 'highape';
  if (/(book ?my ?show|bms)\b.*\bh(orizontal)?$/.test(s)) return 'bmsH';
  if (/(book ?my ?show|bms)\b.*\bv(ertical)?$/.test(s)) return 'bmsV';
  if (/insta(gram)? ?p+ost/.test(s)) return 'instaPost';
  if (/insta(gram)? ?story/.test(s)) return 'instaStory';
  return null;
}

/** files: Drive metadata rows [{id,name,mimeType,folderName}]. → { 'YYYY-MM-DD': {slot: ref} } */
function matchListingImages(files, monthKey) {
  const byDate = {};
  const sorted = [...(files || [])].sort((a, b) =>
    String(a.folderName).localeCompare(String(b.folderName)) || String(a.name).localeCompare(String(b.name)));
  for (const f of sorted) {
    const date = core.folderDate(f.folderName, monthKey);
    const slot = date && slotOf(f.name, f.mimeType);
    if (!slot) continue;
    const day = byDate[date] || (byDate[date] = {});
    if (!day[slot]) day[slot] = { fileId: f.id, name: f.name, mimeType: f.mimeType };
  }
  return byDate;
}

/** Which platforms can run with these images, and what is missing. */
function readiness(slots) {
  const s = slots || {};
  const square = s.highape || s.square;
  return {
    highape: square ? '' : 'No HIGHAPE or 1 1 image in the Drive day folder.',
    sortmyscene: s.square || s.highape ? '' : 'No 1 1 image in the Drive day folder.',
    bookmyshow: s.bmsH && s.bmsV ? '' : 'Needs "bookmyshow H" and "bookmyshow V" in the Drive day folder.',
    eventbrite: s.bmsH || s.square ? '' : 'No "bookmyshow H" or 1 1 image in the Drive day folder.',
    skillbox: s.instaPost || s.square || s.highape ? '' : 'No INSTA POST or 1 1 image in the Drive day folder.',
  };
}

module.exports = { SLOTS, slotOf, matchListingImages, readiness };
