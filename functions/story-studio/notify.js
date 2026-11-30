'use strict';
const c = require('./core');
const s = require('./service');
async function graph(path, token, options = {}) {
  let r;
  try { r = await fetch('https://graph.facebook.com/v25.0/' + path, { ...options,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20000) }); }
  catch { throw new c.StudioError('WhatsApp request outcome is uncertain; no automatic retry.', 502); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new c.StudioError('WhatsApp rejected the request (code ' + (data.error?.code || r.status) + '). Check sender and template setup.', 502);
  return data;
}
async function verifyTemplate(settings, token, phone) {
  const result = await graph(settings.wabaId + '/message_templates?name=' + encodeURIComponent(settings.templateName) + '&fields=name,status,language,components', token);
  const template = result.data?.find(t => t.name === settings.templateName && t.language === settings.templateLanguage && t.status === 'APPROVED');
  const body = template?.components?.find(c => c.type === 'BODY')?.text || '';
  const buttons = template?.components?.find(c => c.type === 'BUTTONS')?.buttons || [];
  if (!template || (body.match(/{{\d+}}/g) || []).join(',') !== '{{1}},{{2}}'
    || buttons.length !== 1 || buttons[0].type !== 'URL' || buttons[0].url !== s.REVIEW_URL + '#{{1}}')
    throw new c.StudioError('Approve the configured template with date/count body parameters and the exact dynamic review-link button before sending.', 409);
  const phones = await graph(settings.wabaId + '/phone_numbers?fields=id', token);
  if (!phones.data?.some(p => p.id === phone)) throw new c.StudioError('The operational WhatsApp sender does not belong to the configured business account.', 409);
}
async function notify(db, batchId, options = {}) {
  const settings = await s.getSettings(db);
  const manual = options.manual === true;
  if (!manual && !settings.notifyEnabled) throw new c.StudioError('Automatic WhatsApp notifications are off.', 409);
  if (!settings.reviewers.some(r => r.consent)) throw new c.StudioError('Add an opted-in reviewer first.', 409);
  if (manual && !/^[\w-]{16,80}$/.test(options.requestId || '')) throw new c.StudioError('Refresh the page before sending.');
  const token = process.env.META_WHATSAPP_ACCESS_TOKEN, phone = process.env.META_WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phone) throw new c.StudioError('Operational WhatsApp secrets are not configured for Story Studio.', 503);
  const batch = await s.readBatch(db, batchId); c.active(batch);
  const ref = db.doc(s.ROOT + '/notifications/attempts/' + (manual ? c.hash(batchId + ':' + options.requestId) : batch.generation));
  const previous = s.value(await ref.get());
  const existingResult = p => ({ results: p.results?.length ? p.results : [{ recipient: 'Batch', status: 'Previous attempt pending or uncertain. Not sent again.' }] });
  if (previous) return existingResult(previous);
  await (options.verifyTemplate || verifyTemplate)(settings, token, phone);
  const link = s.newLink(), batchRef = s.batchRef(db, batchId);
  const lockRef = db.doc(s.ROOT + '/notifications/locks/' + batchId);
  let already = null;
  let count = 0;
  await db.runTransaction(async tx => {
    const previous = s.value(await tx.get(ref));
    if (previous) { already = previous; return; }
    const latest = s.value(await tx.get(batchRef)), lock = s.value(await tx.get(lockRef));
    c.active(latest);
    if (manual && latest.revision !== options.revision) throw new c.StudioError('This batch changed. Refresh before sending.', 409);
    if (lock?.until > Date.now()) throw new c.StudioError('Please wait one minute before sending this batch again.', 429);
    const ids = manual ? latest.stories.filter(st => st.assetPath && !st.revising && ['approved', 'published', 'marked_posted'].includes(st.status)).map(st => st.id) : null;
    count = ids ? ids.length : latest.stories.length;
    if (!count) throw new c.StudioError('Approve at least one ready Story before sending.', 409);
    tx.create(ref, { state: 'reserved', createdAt: Date.now(), batchId, results: [] });
    tx.set(lockRef, { until: Date.now() + 60000 });
    tx.update(batchRef, { linkHash: link.linkHash, linkExpiresAt: link.linkExpiresAt });
    tx.set(db.doc(s.ROOT + '/links/tokens/' + link.linkHash), { batchId, expiresAt: link.linkExpiresAt, ...(ids ? { storyIds: ids } : {}) });
  });
  if (already) return existingResult(already);
  const results = [];
  try {
    const suffix = link.token;
    for (const reviewer of settings.reviewers) {
      if (!reviewer.consent) continue;
      // Persist intent before each external send. A crash never blindly retries.
      results.push({ recipient: reviewer.phone, status: 'uncertain' });
      await ref.update({ state: 'sending', results });
      try {
        const response = await (options.graph || graph)(phone + '/messages', token, { method: 'POST', body: JSON.stringify({
          messaging_product: 'whatsapp', to: reviewer.phone, type: 'template', template: {
            name: settings.templateName, language: { code: settings.templateLanguage }, components: [
              { type: 'body', parameters: [{ type: 'text', text: batch.date }, { type: 'text', text: String(count) }] },
              { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: suffix }] }
            ]
          }
        }) });
        results[results.length - 1].status = response.messages?.[0]?.id ? 'accepted by WhatsApp (delivery not confirmed)' : 'uncertain';
      } catch (error) { results[results.length - 1].status = error.message; }
      await ref.update({ results });
    }
    await ref.update({ state: 'complete', results });
  } catch (error) {
    await ref.update({ state: 'failed', error: error.message, results });
    throw error;
  }
  return { results };
}
module.exports = { notify, verifyTemplate };
