'use strict';
// Only reusable, owner-completed overview fields. Never copy identity, dates,
// tickets, contracts, payout bank details or an event's descriptive copy.
const { DistrictError, buildDraftPayload } = require('./platforms/district-publisher');
const REFERENCE = '6af33f35e286d93c36b9dc1a';
const VENUE = '21568665';
const GENRES = ['bollywood', 'hip_hop', 'electronic'];
const INSTAGRAM = 'https://www.instagram.com/hod_club/';
const BRAND = '672b6775bfec1036684be40e';
const ID = /^[a-f0-9]{24}$/;
const clone = value => JSON.parse(JSON.stringify(value));
const present = v => Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined && String(v).trim() !== '';
const tags = e => Array.isArray(e.tagsV2) ? e.tagsV2.flatMap(v => v.tags || []) : e.tagsV2?.tags || [];
function contactReady(e) {
  return Array.isArray(e.organiser_poc) && e.organiser_poc.length > 0 && e.organiser_poc.every(p =>
    typeof p.name === 'string' && p.name.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email || '') && /^\+?[\d ()-]{8,20}$/.test(p.phone || ''));
}
function missing(e) {
  const out = [];
  if (!tags(e).some(t => t.level === 0 && ID.test(t._id))) out.push('category');
  if (!tags(e).some(t => t.level === 1 && ID.test(t._id))) out.push('sub-category');
  if (!contactReady(e)) out.push('organiser contact');
  if (!e.gstin || !e.branch_id || !e.branch_account_id) out.push('saved HOD payout selection');
  const guide = (e.components || []).find(c => c.type === 'event_guide_v2' && !c.is_hidden);
  if (!guide?.content?.icon_type_heading_subheading?.length) out.push('Event Guide');
  return out;
}
function assertReference(e) {
  if (e._id !== REFERENCE || e.brand_id !== BRAND || e.venues?.length !== 1 || String(e.venues[0].restaurant_id) !== VENUE ||
      !['in_review', 'available', 'in_review_from_restaurant'].includes(e.event_state) || missing(e).length)
    throw new DistrictError('reference overview incomplete — check the completed 11 November listing');
}
function fieldsFromReference(target, reference, expected) {
  assertReference(reference);
  if (target.brand_id && target.brand_id !== BRAND || target.venues?.some(v => v.restaurant_id && String(v.restaurant_id) !== VENUE))
    throw new DistrictError('organiser or venue mismatch — no settings were copied');
  const out = {};
  // Reuse the saved selection, not bank account values. Never overwrite a
  // partial/conflicting financial selection with a different account.
  for (const key of ['gstin', 'branch_id', 'branch_account_id']) {
    if (target[key] && String(target[key]) !== String(reference[key]))
      throw new DistrictError('payout selection differs — review the existing draft in Publisher');
    if (!target[key]) out[key] = reference[key];
  }
  if (!contactReady(target)) {
    if (target.organiser_poc?.length) throw new DistrictError('organiser contact incomplete — review existing contact in Publisher');
    out.organiser_poc = clone(reference.organiser_poc);
  }
  const existing = target.components || [];
  const components = clone(existing);
  for (const kind of ['event_guide_v2', 'event_guide', 'amenities_v2']) {
    const found = components.find(c => c.type === kind);
    if (found) continue; // Do not overwrite manual guide choices, including hidden ones.
    const source = reference.components.find(c => c.type === kind);
    if (!source) continue;
    const c = { type: kind, is_hidden: false, content: clone(source.content) };
    if (kind === 'event_guide_v2') {
      // Applied separately from the owner's explicit all-event genre policy.
      c.content.icon_type_heading_subheading = c.content.icon_type_heading_subheading.filter(f => f.type !== 'music_genre');
    }
    if (kind === 'event_guide') {
      const end = buildDraftPayload({ ...expected, slug: 'duration' }).shows[0].end_date;
      const hours = (Date.parse(`${end}T${expected.endTime}:00+05:30`) - Date.parse(`${expected.date}T${expected.startTime}:00+05:30`)) / 3600000;
      c.content.icon_type_heading_subheading = (c.content.icon_type_heading_subheading || []).filter(f => f.type === 'event_duration')
        .map(f => ({ ...f, subheading: `${hours} Hours` }));
    }
    components.push(c);
  }
  if (components.length !== existing.length) out.components = components;
  return out;
}
function contentDefaults(event, config) {
  const genre = (config?.data?.event_guide_v2 || config?.event_guide_v2 || []).find(f => f.field_id === 'music_genre');
  if (!GENRES.every(g => genre?.options?.some(o => o.value === g)))
    throw new DistrictError('music genre options changed — check District before continuing');
  const changes = {};
  if (typeof event.instagram_link !== 'string' || !event.instagram_link.trim()) changes.instagram_link = INSTAGRAM;
  const components = clone(event.components || []);
  const guide = components.find(c => c.type === 'event_guide_v2');
  if (!guide?.content?.icon_type_heading_subheading) throw new DistrictError('Event Guide missing');
  const entries = guide.content.icon_type_heading_subheading;
  const current = entries.find(f => f.type === 'music_genre');
  if (!Array.isArray(current?.value) || current.value.length !== GENRES.length || !GENRES.every(g => current.value.includes(g))) {
    const replacement = { type: 'music_genre', value: [...GENRES], sub_options: [], tags: [], icon_url: current?.icon_url || '' };
    if (current) entries[entries.indexOf(current)] = replacement;
    else entries.push(replacement);
    changes.components = components;
  }
  return changes;
}
function requiredGuideMissing(event, config) {
  const fields = config?.data?.event_guide_v2 || config?.event_guide_v2;
  // Unknown configuration must not silently count as validated.
  if (!Array.isArray(fields)) throw new DistrictError('Event Guide configuration unavailable');
  const values = (event.components || []).find(c => c.type === 'event_guide_v2')?.content?.icon_type_heading_subheading || [];
  const needed = [];
  const required = f => [f.required, f.is_required].some(v => v === true || v === 'true');
  const valid = (f, v) => {
    if (f.type === 'multiselect') return Array.isArray(v) && v.length > 0;
    if (['start_end_input', 'start_end_time_input'].includes(f.type)) return v && present(v.start) && present(v.end) && v.start < v.end;
    return present(v);
  };
  for (const f of fields) {
    const saved = values.find(v => v.type === f.field_id);
    if (required(f) && !valid(f, saved?.value)) needed.push(f.field_id);
    for (const sub of f.sub_options || []) {
      const visible = sub.show_when ? (sub.show_when.values || []).map(String).includes(String(saved?.value)) : present(saved?.value) && saved.value !== 'no';
      const value = saved?.sub_options?.find(v => v.type === sub.field_id)?.value;
      if (visible && required(sub) && !valid(sub, value)) needed.push(sub.field_id);
    }
  }
  return needed;
}
module.exports = { REFERENCE, BRAND, VENUE, tags, missing, fieldsFromReference, requiredGuideMissing, assertReference, contentDefaults };
