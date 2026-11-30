'use strict';
const test = require('node:test'); const assert = require('node:assert');
const rv = require('./revisions');
const batch = () => ({ revision: 3, status: 'ready', generation: 'g', stories: [{ id: 's1', kind: 'education', title: 'A', body: 'One. Two.', style: 'bold', status: 'draft', assetPath: 'x' }, { id: 's2', title: 'B', body: 'b', status: 'approved', assetPath: 'y' }] });
const fake = answer => async (url) => url.includes('metadata') ? { ok: true, json: async () => ({ access_token: 't', expires_in: 3600 }) }
  : { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] }) };
test('creative instructions read answer parts, not reasoning, and tolerate JSON fences', async () => {
  rv._reset();
  const fetchImpl = async url => url.includes('metadata') ? { ok: true, json: async () => ({ access_token: 't', expires_in: 3600 }) } : {
    ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [
      { thought: true, text: 'Reasoning is not JSON' },
      { text: '```json\n{"title":"MEET AT HOD",' },
      { text: '"unsupported":[],"summary":"Headline"}\n```' },
    ] } }] }),
  };
  const r = await rv.interpret('new headline', batch().stories[0], { fetchImpl });
  assert.equal(r.edits.title, 'MEET AT HOD');
});
test('truncated, blocked and malformed answers never apply partial edits', async () => {
  for (const candidate of [
    { finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"title":"NO"}' }] } },
    { finishReason: 'SAFETY' },
    { finishReason: 'STOP', content: { parts: [{ text: 'not json' }] } },
  ]) {
    rv._reset();
    const fetchImpl = async url => url.includes('metadata') ? { ok: true, json: async () => ({ access_token: 't', expires_in: 3600 }) } : { ok: true, json: async () => ({ candidates: [candidate] }) };
    await assert.rejects(rv.interpret('headline', batch().stories[0], { fetchImpl }), /Nothing was changed/);
  }
});
test('AI edit is schema validated and applied to one story only', async () => {
  rv._reset(); const b = batch();
  const r = await rv.interpret('punchier headline', b.stories[0], { fetchImpl: fake({ title: 'FRIDAY IS YOURS', style: 'neon', extra: 1, unsupported: [], summary: 'ok' }) });
  assert.deepEqual(r.edits, { title: 'FRIDAY IS YOURS' }); assert.ok(r.unsupported.length >= 2);
  const o = rv.applyRequest(b, { revision: 3, id: 's1', note: 'punchier headline' }, 'u', r);
  assert.equal(o.queued, true); assert.equal(b.stories[0].original.assetPath, 'x'); assert.equal(b.stories[1].assetPath, 'y'); assert.equal(b.revision, 4);
});
test('event facts cannot be injected', () => {
  const r = rv.validate({ body: 'Doors 11:30 pm, Rs 999', unsupported: [], summary: '' }, batch().stories[0]);
  assert.equal(r.edits.body, undefined); assert.match(r.unsupported.join(), /facts/);
});
test('assistant outage changes nothing', async () => {
  rv._reset(); await assert.rejects(rv.interpret('x', batch().stories[0], { fetchImpl: async () => ({ ok: false }) }), /unavailable/);
});
test('unsupported recorded; stale revision, cap, restore', () => {
  const b = batch(); const r = rv.applyRequest(b, { revision: 3, id: 's1', note: 'fireworks' }, 'u', { edits: {}, unsupported: ['fireworks'] });
  assert.equal(r.queued, false); assert.equal(b.stories[0].status, 'changes_requested');
  assert.throws(() => rv.applyRequest(b, { revision: 1, id: 's1', note: 'x' }, 'u', { edits: {} }), /changed/);
  rv.applyRequest(b, { revision: 4, id: 's1', note: 't' }, 'u', { edits: { title: 'X' }, unsupported: [] });
  b.stories[0].revising = false; rv.restore(b, { revision: 5, id: 's1' }); assert.equal(b.stories[0].assetPath, 'x'); assert.equal(b.stories[0].title, 'A');
  b.stories[0].revisionCount = rv.MAX_PER_STORY; assert.throws(() => rv.applyRequest(b, { revision: 6, id: 's1', note: 'y' }, 'u', { edits: { title: 'Y' } }), /limit/);
});
