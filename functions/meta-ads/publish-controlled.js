'use strict';
const crypto = require('crypto');
/** Selected creatives are all prepared before any campaign can start spending. */
async function publishControlled(event, deps, h) {
  const { graph } = deps;
  const result = { campaignId: null, adsetId: null, reelAdsetId: null, carouselAdsetId: null, ads: [], warnings: [] };
  const website = event.destination === 'website';
  const cta = website ? { type: 'LEARN_MORE', value: { link: event.websiteUrl } } :
    { type: 'WHATSAPP_MESSAGE', value: { app_destination: 'WHATSAPP', link: h.WA_LINK } };
  const copy = h.adCopy(event);
  const cached = async (kind, bytes, create) => {
    const key = kind + '_' + crypto.createHash('sha256').update(bytes).digest('hex');
    const old = deps.assetCache && await deps.assetCache.get(key);
    if (old?.value) return old.value;
    const value = await create();
    if (deps.assetCache) await deps.assetCache.set(key, { value, kind });
    return value;
  };
  const image = async (file, fallback) => {
    const bytes = file?.storagePath ? await deps.downloadStorage(file.storagePath) :
      file?.fileId ? await deps.downloadDrive(file.fileId) : await deps.downloadUrl(file?.url || fallback);
    return cached('image', bytes, () => h.uploadImage(graph, bytes, file?.name || 'poster.jpg'));
  };
  const creativeBase = { page_id: h.ASSETS.page, instagram_user_id: h.ASSETS.instagram };
  try {
    const prepared = [];
    // Two media tasks at a time bounds memory and avoids ten sequential video-processing waits.
    let cursor = 0;
    await Promise.all([0, 1].map(async () => {
      while (cursor < event.ads.length) {
        const index = cursor++; const ad = event.ads[index];
        if (ad.kind === 'post') {
          prepared[index] = { ...ad, hash: await image(ad.feed), storyHash: ad.story ? await image(ad.story) : null };
        } else if (ad.kind === 'carousel') {
          const hashes = [];
          for (const card of ad.cards) hashes.push(await image(card));
          prepared[index] = { ...ad, hashes };
        } else {
          let videoId;
          if (ad.reel.storagePath && deps.storageVideo) {
            const source = await deps.storageVideo(ad.reel.storagePath);
            // Meta downloads the original file directly; never buffer GB videos in the function.
            videoId = await cached('video-url', Buffer.from(source.key), async () =>
              String((await graph.postVideo(`${h.ASSETS.adAccount}/advideos`,
                { file_url: source.url, title: ad.reel.name })).id));
          } else {
            const bytes = ad.reel.storagePath ? await deps.downloadStorage(ad.reel.storagePath) : await deps.downloadDrive(ad.reel.fileId);
            videoId = await cached('video', bytes, () => h.uploadVideo(graph, bytes, ad.reel.name, ad.reel.mimeType || 'video/mp4'));
          }
          if (!await h.waitForVideo(graph, videoId, { ...deps, attempts: 12 })) {
            throw new h.PublishError('video', 'Meta has not marked a reel ready: it may still be processing or have failed its format checks. No campaign was activated. Check the video in Meta before retrying; uploaded media will be reused.');
          }
          const thumbs = await graph.get(`${videoId}/thumbnails`, { fields: 'uri', limit: '1' });
          const thumbnail = thumbs.data?.[0]?.uri;
          if (!thumbnail) throw new h.PublishError('video', 'Meta has not prepared a reel thumbnail. Retry later; no campaign was activated.');
          prepared[index] = { ...ad, videoId, thumbnail };
        }
      }
    }));
    const campaignParams = h.buildCampaign(event, 'OUTCOME_SALES');
    if (event.budgetMode === 'campaign') campaignParams.lifetime_budget = event.totalBudget * 100;
    else { delete campaignParams.lifetime_budget; delete campaignParams.bid_strategy; campaignParams.is_adset_budget_sharing_enabled = false; }
    result.campaignId = String((await graph.post(`${h.ASSETS.adAccount}/campaigns`, campaignParams)).id);
    if (deps.onCampaignCreated) await deps.onCampaignCreated(result.campaignId);
    const venue = await h.resolveVenueGeo(graph, deps.venueCache);
    if (venue.warning) result.warnings.push(venue.warning);
    const sets = {};
    for (const kind of [...new Set(prepared.map(a => a.kind))]) {
      const params = h.buildAdSet(event, result.campaignId, deps.now(), venue.geo,
        { kind, days: kind === 'reel' ? event.reelDays : [], sales: true });
      params.name = h.baseName(event) + ' · ' + kind.toUpperCase();
      if (event.budgetMode === 'adset') {
        params.lifetime_budget = (kind === 'post' ? event.budget : kind === 'reel' ? event.reelBudget : event.carouselBudget) * 100;
        params.bid_strategy = 'LOWEST_COST_WITHOUT_CAP';
      }
      if (website) {
        params.destination_type = 'WEBSITE'; params.optimization_goal = 'OFFSITE_CONVERSIONS';
        params.promoted_object = { pixel_id: h.ASSETS.pixel, custom_event_type: 'PURCHASE' };
        delete params.ad_set_goal;
      }
      sets[kind] = String((await h.createAdSet(graph, result, params)).id);
      // Never silently route a website choice to chat, or vice versa.
      const saved = await graph.get(sets[kind], { fields: 'destination_type,optimization_goal,promoted_object' });
      if (saved.destination_type !== params.destination_type) throw new h.PublishError('adset', 'Meta did not confirm the selected destination. Nothing was activated.');
      if (website && (saved.optimization_goal !== 'OFFSITE_CONVERSIONS' ||
          String(saved.promoted_object?.pixel_id) !== String(h.ASSETS.pixel) ||
          saved.promoted_object?.custom_event_type !== 'PURCHASE')) {
        throw new h.PublishError('adset', 'Meta did not confirm website Purchase optimization with the selected pixel. Nothing was activated.');
      }
    }
    result.adsetId = sets.post || sets.reel || sets.carousel;
    result.reelAdsetId = sets.reel || null;
    result.carouselAdsetId = sets.carousel || null;
    for (let i = 0; i < prepared.length; i++) {
      const ad = prepared[i];
      let candidates;
      if (ad.kind === 'post' && !website) {
        candidates = h.buildPostCreatives(event, ad.hash, ad.storyHash);
      } else if (ad.kind === 'post') {
        const params = ad.storyHash ? h.buildPostCreatives(event, ad.hash, ad.storyHash)[1].params : {
          name: h.baseName(event) + ' · POST',
          object_story_spec: { ...creativeBase, link_data: { link: event.websiteUrl, image_hash: ad.hash,
            message: copy.body, name: copy.title, description: copy.description, call_to_action: cta } },
        };
        if (params.asset_feed_spec) {
          delete params.asset_feed_spec.call_to_actions;
          params.asset_feed_spec.call_to_action_types = ['LEARN_MORE'];
          params.asset_feed_spec.link_urls.forEach(l => { l.website_url = event.websiteUrl; });
        }
        candidates = [{ params }];
      } else if (ad.kind === 'reel') {
        candidates = website ? [{ params: { name: h.baseName(event) + ` · REEL ${i+1}`,
          object_story_spec: { ...creativeBase, video_data: { video_id: ad.videoId, image_url: ad.thumbnail,
            message: copy.body, title: copy.title, call_to_action: cta } } } }] :
          h.buildReelCreatives(event, ad.videoId, null);
        for (const c of candidates) {
          delete c.params.object_story_spec.video_data.image_hash;
          c.params.object_story_spec.video_data.image_url = ad.thumbnail;
        }
      } else {
        candidates = [{ params: { name: h.baseName(event) + ' · CAROUSEL',
          object_story_spec: { ...creativeBase, link_data: {
            link: website ? event.websiteUrl : h.WA_LINK, message: copy.body, name: copy.title,
            call_to_action: cta, multi_share_optimized: false, multi_share_end_card: false,
            ...(!website ? { page_welcome_message: h.welcomeMessage(event) } : {}),
            child_attachments: ad.hashes.map(hash => ({ image_hash: hash, link: website ? event.websiteUrl : h.WA_LINK,
              name: copy.title, call_to_action: cta })),
          } }, ...(!website ? { asset_feed_spec: h.messagingFeed() } : {}) } }];
      }
      const creative = await h.createCreative(graph, result, candidates);
      // Never replay an ambiguous ad-creation request: that could activate two
      // copies. Abort and clean up this still-paused campaign on any failure.
      const newAd = await h.createAd(graph, result,
        h.baseName(event) + ` · ${ad.kind.toUpperCase()} ${i+1}`, String(creative.id), sets[ad.kind]);
      result.ads.push({ kind: ad.kind, id: String(newAd.id) });
    }
    const campaignReadback = await graph.get(result.campaignId, { fields: 'objective' });
    if (campaignReadback.objective !== 'OUTCOME_SALES') throw new h.PublishError('campaign', 'Meta did not confirm Sales. Nothing was activated.');
    for (const ad of result.ads) {
      const saved = await graph.get(ad.id, { fields: 'tracking_specs' });
      const list = x => Array.isArray(x) ? x.map(String) : [String(x)];
      if (!Array.isArray(saved.tracking_specs) || !saved.tracking_specs.some(s =>
          list(s.fb_pixel).includes(String(h.ASSETS.pixel)) && list(s['action.type']).includes('offsite_conversion'))) {
        throw new h.PublishError('tracking', 'Meta did not confirm website pixel tracking on every ad. Nothing was activated.');
      }
    }
    // Persist the exact ad-to-events mapping before any ad can spend.
    if (deps.onAdsPrepared) await deps.onAdsPrepared(result.ads);
    for (const id of Object.values(sets)) await graph.post(id, { status: 'ACTIVE' });
    await graph.post(result.campaignId, { status: 'ACTIVE' });
    return result;
  } catch (error) {
    let cleanupFailed = false;
    if (result.campaignId) try { await graph.del(result.campaignId); } catch { cleanupFailed = true; }
    const wrapped = new h.PublishError(error.step || 'publish', String(error.message || 'Meta refused this campaign.').slice(0, 400));
    wrapped.cleanupWarnings = cleanupFailed ? ['Could not confirm cleanup. Check the recorded campaign in Ads Manager before retrying.'] : [];
    if (cleanupFailed) wrapped.unresolvedCampaignId = result.campaignId;
    throw wrapped;
  }
}
module.exports = { publishControlled };
