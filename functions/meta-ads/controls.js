'use strict';
const REEL = /^event-reels\/[A-Za-z0-9_-]+\.(mp4|mov)$/;
const IMAGE = /^event-ad-images\/[A-Za-z0-9_-]+\.(jpg|png)$/;
function validate(input, legacy) {
  const core = require('./core');
  const fail = message => { throw new core.PlanError('invalid_event_options', message); };
  if (input.startMode != null && !['days', 'now'].includes(input.startMode)) fail('Choose days before or schedule now.');
  if (!['campaign', 'adset'].includes(input.budgetMode)) fail('Choose campaign or ad-set budget.');
  if (!['messaging', 'website'].includes(input.destination)) fail('Choose a destination.');
  let url;
  try { url = new URL(input.websiteUrl || 'https://hodclub.in'); } catch { fail('Invalid website URL.'); }
  if (url.protocol !== 'https:' || !['hodclub.in', 'www.hodclub.in'].includes(url.hostname) || url.username || url.password || url.port) fail('Use an HTTPS hodclub.in link.');
  const money = v => {
    if (!Number.isInteger(v) || v < 0 || v > 1000000) fail('Budget must be whole rupees, up to ₹10,00,000.');
    return v;
  };
  const clean = (u, regex) => {
    if (!u || typeof u.storagePath !== 'string' || !regex.test(u.storagePath)) fail('Invalid uploaded media.');
    const out = { storagePath: u.storagePath, name: String(u.name || 'Creative').slice(0, 200) };
    if (u.url) {
      let preview;
      try { preview = new URL(u.url); } catch { fail('Invalid preview URL.'); }
      if (preview.protocol !== 'https:' || preview.hostname !== 'firebasestorage.googleapis.com' ||
          !decodeURIComponent(preview.pathname).includes('/b/hod-tickets.firebasestorage.app/o/' + u.storagePath)) fail('Invalid preview URL.');
      out.url = preview.href;
    }
    return out;
  };
  const reels = input.reelUploads || [];
  const cards = input.carouselCards || [];
  if (!Array.isArray(reels) || reels.length > 6 || !Array.isArray(cards) || cards.length > 10) fail('Up to 6 reels and 10 carousel cards.');
  const reelUploads = reels.map(r => ({ ...clean(r, REEL), enabled: r.enabled !== false }));
  const carouselCards = cards.map(r => clean(r, IMAGE));
  if (new Set(reelUploads.map(r => r.storagePath)).size !== reels.length ||
      new Set(carouselCards.map(r => r.storagePath)).size !== cards.length) fail('Remove duplicate uploads.');
  return { ...legacy, startMode: input.startMode || 'days', budgetMode: input.budgetMode, destination: input.destination, websiteUrl: url.href,
    campaignBudget: money(input.campaignBudget), carouselBudget: money(input.carouselBudget || 0),
    enablePost: input.enablePost === true, enableReels: input.enableReels === true,
    enableCarousel: input.enableCarousel === true, useDriveReel: input.useDriveReel === true,
    reelUploads, carouselCards, postUpload: input.postUpload ? clean(input.postUpload, IMAGE) : null };
}
function build(plan, options, settings, now) {
  const core = require('./core');
  const o = core.validateEventOptions(options);
  const fail = message => { throw new core.PlanError('invalid_event_options', message); };
  if (!plan || plan.status === 'finished') fail('Event has finished.');
  const end = core.istMs(Number(o.endTime.slice(0, 2)) < 12
    ? new Date(Date.parse(plan.date + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10) : plan.date, o.endTime);
  const startDate = new Date(Date.parse(plan.date + 'T12:00:00Z') - o.startDaysBefore * 86400000).toISOString().slice(0, 10);
  const start = o.startMode === 'now' ? now : Math.max(core.istMs(startDate), now);
  if (end <= start + 3600000) fail('The advertising window is too short.');
  const ads = [];
  if (o.enablePost) {
    const original = plan.ads.find(a => a.kind === 'post');
    const p = o.postUpload ? { kind: 'post', feed: { ...o.postUpload, source: 'storage' },
      story: original?.story || null } : original;
    if (!p) fail('No post artwork. Disable post/story or supply artwork.');
    ads.push(p);
  }
  const reelDays = [...core.DAYS];
  if (o.enableReels) {
    const reels = [...(o.useDriveReel && plan.reel ? [plan.reel] : []),
      ...o.reelUploads.filter(r => r.enabled).map(r => ({ ...r, source: 'storage', mimeType: r.storagePath.endsWith('.mov') ? 'video/quicktime' : 'video/mp4' }))];
    if (!reels.length || reels.length > 6) fail('Select between one and six reels, including Drive.');
    for (const reel of reels) ads.push({ kind: 'reel', reel });
  }
  if (o.enableCarousel) {
    if (o.carouselCards.length < 2) fail('A carousel needs 2–10 cards.');
    ads.push({ kind: 'carousel', cards: o.carouselCards });
  }
  if (!ads.length) fail('Enable at least one creative.');
  const budgets = { post: o.enablePost ? o.postBudget : 0, reel: o.enableReels ? o.reelBudget : 0,
    carousel: o.enableCarousel ? o.carouselBudget : 0 };
  if (o.budgetMode === 'adset' && Object.keys(budgets).some(k => ads.some(a => a.kind === k) && budgets[k] < 100)) fail('Each enabled ad set needs at least ₹100.');
  if (o.budgetMode === 'campaign' && o.campaignBudget < 100) fail('Campaign budget must be at least ₹100.');
  return { ...plan, status: 'ready', controlsVersion: 2, budgetMode: o.budgetMode,
    destination: o.destination, websiteUrl: o.websiteUrl,
    totalBudget: o.budgetMode === 'campaign' ? o.campaignBudget : Object.values(budgets).reduce((a,b) => a+b, 0),
    campaignBudget: o.campaignBudget, budget: budgets.post, reelBudget: budgets.reel, carouselBudget: budgets.carousel,
    start: new Date(start).toISOString(), end: new Date(end).toISOString(), reelDays,
    copy: o.copy, ads, warnings: [] };
}
module.exports = { validate, build, IMAGE };
