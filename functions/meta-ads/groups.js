"use strict";
const crypto = require("node:crypto");
const core = require("./core");
const context = require("./multi-event-context");
const COLLECTION = "private_meta_ads_groups";
function fail(message) { throw new core.PlanError("invalid_multi_event", message); }
function validate(input) {
  if (!input || !core.isMonthKey(input.month)) fail("Choose a month.");
  const id = input.id || `multi_${crypto.randomUUID().replace(/-/g, "")}`;
  if (!/^multi_[a-f0-9]{32}$/.test(id)) fail("Invalid campaign ID.");
  const title = context.titleKey(input.title);
  if (!/^[A-Z][A-Z0-9 &'-]{2,39}$/.test(title)) fail("Use a campaign title of 3–40 letters, numbers or spaces, starting with a letter.");
  const intro = String(input.intro || "").trim();
  if (!intro || intro.length > 300 || /[\u0000-\u0008]/.test(intro)) fail("Enter a short campaign introduction.");
  if (!Array.isArray(input.eventIds) || input.eventIds.length < 2 || input.eventIds.length > 6
    || input.eventIds.some(id => typeof id !== "string" || !id || id.length > 200)
    || new Set(input.eventIds).size !== input.eventIds.length) fail("Select 2–6 different events.");
  const time = value => typeof value === "string" && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
  if (!time(input.startAt) || !time(input.endAt) || Date.parse(input.endAt) <= Date.parse(input.startAt)) fail("Choose valid start and end times with timezone.");
  const options = core.validateEventOptions(input.options);
  if (options.budgetMode !== "campaign" || options.destination !== "messaging" || options.enablePost
    || options.enableCarousel || !options.enableReels || options.useDriveReel
    || options.reelUploads.length !== 1 || !options.reelUploads[0].enabled || options.campaignBudget < 100)
    fail("Use one uploaded reel, messaging destination and one campaign budget.");
  return { id, month: input.month, title, intro, eventIds: input.eventIds, startAt: input.startAt, endAt: input.endAt, options };
}
function build(group, plan, settings, now) {
  const selected = group.eventIds.map(id => plan.events.find(e => e.eventId === id));
  const today = new Date(now + 330 * 60000).toISOString().slice(0, 10);
  if (selected.some(e => !e || e.status === "finished" || e.date < today)) fail("A selected event is missing, unpublished or finished. Refresh the selection.");
  selected.sort((a, b) => a.date.localeCompare(b.date));
  const last = selected[selected.length - 1];
  const start = Math.max(Date.parse(group.startAt), now);
  const end = Date.parse(group.endAt);
  const latest = core.istMs(last.date, "23:59");
  if (end > latest || end <= start + 3600000) fail("End at least an hour after the start and no later than the last event date.");
  const event = core.buildPublishEvent({ ...last, eventId: group.id, title: group.title },
    { ...group.options, startMode: "now", endTime: "23:59" }, settings, now);
  return { ...event, start: new Date(start).toISOString(), end: new Date(end).toISOString(),
    groupId: group.id, groupTitle: group.title, intro: group.intro, eventIds: group.eventIds,
    groupStartDate: selected[0].date, chatLabel: group.title };
}
function preview(group, plan, event, now) {
  const events = context.eventChoices(group, plan.events, now);
  return { events, replyTable: context.reply(group, plan.events, "table", now),
    replyTicket: context.reply(group, plan.events, "ticket", now),
    iceBreakers: [`I would like to book a table | ${group.title}`, `I would like to book an event | ${group.title}`],
    start: event.start, end: event.end, totalBudget: event.totalBudget };
}
module.exports = { COLLECTION, validate, build, preview };
