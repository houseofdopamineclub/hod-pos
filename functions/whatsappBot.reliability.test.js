const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const crypto = require("node:crypto");

const source = fs.readFileSync(require.resolve("./whatsappBot.js"), "utf8");
const extractors = source.slice(source.indexOf("function extractInstagramInboundMessages("), source.indexOf("// Only server-side Admin SDK"));
const queue = source.slice(source.indexOf("function botQueueRef("), source.indexOf("// The scheduler is the durable recovery path"));

function fixture() {
  const ctx = {};
  vm.runInNewContext(extractors + "\nglobalThis.ig = extractInstagramInboundMessages; globalThis.wa = extractWhatsAppInboundMessages;", ctx);
  return ctx;
}

test("Instagram plain text, ad postback title and quick reply text are accepted, referral alone and echoes are not", () => {
  const ctx = fixture();
  const messages = ctx.ig({ entry: [{ messaging: [
    { sender: { id: "a" }, message: { mid: "1", text: "Hi", quick_reply: { payload: "ignored" } } },
    { sender: { id: "a" }, postback: { mid: "2", title: "Can I make a reservation?", payload: "ad_untrusted" } },
    { sender: { id: "a" }, referral: { ref: "can I make a reservation?" } },
    { sender: { id: "a" }, message: { mid: "3", text: "Echo", is_echo: true } },
  ] }] });
  assert.deepEqual(Array.from(messages, (item) => item.text), ["Hi", "Can I make a reservation?"]);
});

test("WhatsApp ad referral is not interpreted as a command; button text and name remain intact", () => {
  const ctx = fixture();
  const messages = ctx.wa({ entry: [{ changes: [{ value: {
    metadata: { phone_number_id: "auto" }, contacts: [{ wa_id: "123", profile: { name: "Ravi" } }],
    messages: [
      { from: "123", id: "1", timestamp: "1700000000", text: { body: "Ravi" }, referral: { headline: "Book" } },
      { from: "123", id: "2", interactive: { button_reply: { title: "Reserve table", id: "reservation" } } },
      { from: "123", id: "3", referral: { headline: "Book" } },
    ],
  } }] }] });
  assert.deepEqual(Array.from(messages, (item) => item.text), ["Ravi", "Reserve table"]);
  assert.equal(messages[0].profileName, "Ravi");
  assert.equal(messages[0].phoneNumberId, "auto");
});

function harness({ busy = false, paused = false, failure = false, changedFence = false, unknown = false, interactive = false } = {}) {
  const data = new Map();
  const sends = [];
  const warnings = [];
  let held = false;
  let attempts = 0;
  const doc = (path) => ({
    path,
    id: path.split("/").at(-1),
    get: async () => ({ exists: data.has(path), data: () => data.get(path) }),
    set: async (value) => { data.set(path, { ...(data.get(path) || {}), ...structuredClone(value) }); },
  });
  const db = {
    collection: (collection) => ({ doc: (id) => doc(`${collection}/${id}`) }),
    runTransaction: async (work) => work({
      get: (ref) => ref.get(),
      set: (ref, value) => { data.set(ref.path, { ...(data.get(ref.path) || {}), ...structuredClone(value) }); },
    }),
  };
  const ctx = {
    crypto, console: { warn: (text) => warnings.push(text), error() {} },
    admin: { firestore: () => db }, BOT_PENDING_LIMIT: 20, BOT_QUEUE_RETENTION: 80,
    INBOX_CONVERSATIONS_COLLECTION: "whatsappInboxConversations",
    BOT_PROCESSING_STALE_MS: 120000,
    waitForConversationLease: async () => { attempts++; held = !busy; return busy ? null : "token"; },
    releaseConversationLease: async () => { held = false; },
    isWhatsAppBotPaused: async () => paused,
    configuredWhatsAppSender: (id) => id === "auto" ? { phoneId: "auto" } : null,
    sendInstagram: async (_to, text) => { if (failure) return false; sends.push(text); return true; },
    sendWhatsApp: async (_to, text) => {
      if (unknown) throw new Error("Meta response lost");
      if (failure) return false;
      sends.push(text); return true;
    },
    sendBotTextUnderLease: async (to, text, sendFn) => {
      assert.equal(held, true, "dispatch must be under lease");
      if (changedFence) return false;
      return sendFn(to, text);
    },
    processMessageUnderLease: async (key, text, sendFn, sourceInfo) => {
      assert.equal(sourceInfo.botLeaseToken, "token");
      if (interactive) {
        sourceInfo.onInteractiveDispatch();
        return true;
      }
      return sendFn(key, `reply to ${text}`);
    },
    logCorrelationId: () => "hash",
    operationalErrorCategory: () => "test",
  };
  vm.runInNewContext(queue + "\nglobalThis.enqueue = enqueueBotInbound; globalThis.drain = drainBotQueue; globalThis.ref = botQueueRef;", ctx);
  return { ...ctx, data, sends, warnings, attempts: () => attempts, held: () => held };
}

const inbound = (id, text = "Rahul") => ({
  conversationKey: "123", messageId: id, text, senderId: "123", phoneNumberId: "auto", metaTimestampMs: 1700000000000,
});

test("persist before processing; busy lease retains name; scheduler recovery sends exactly once", async () => {
  const h = harness({ busy: true });
  assert.equal(await h.enqueue(inbound("one"), "whatsapp"), true);
  assert.equal(await h.enqueue(inbound("one"), "whatsapp"), false);
  assert.equal(await h.drain("123"), false);
  assert.equal(h.sends.length, 0);
  const saved = h.data.get(`botInboundQueues/${h.ref("123").id}`);
  assert.equal(saved.items[0].status, "pending");
  const recovered = harness();
  recovered.data.set(`botInboundQueues/${recovered.ref("123").id}`, saved);
  assert.equal(await recovered.drain("123"), true);
  assert.deepEqual(recovered.sends, ["reply to Rahul"]);
  assert.equal(await recovered.drain("123"), true);
  assert.equal(recovered.sends.length, 1);
});

test("failed send and changed takeover fence never get an automatic second dispatch", async () => {
  for (const options of [{ failure: true }, { changedFence: true }, { paused: true }]) {
    const h = harness(options);
    await h.enqueue(inbound("two", "Can I reserve?"), "whatsapp");
    await h.drain("123");
    await h.drain("123");
    assert.equal(h.sends.length, 0);
    assert.equal(h.data.get(`botInboundQueues/${h.ref("123").id}`).pendingCount, 0);
    if (!options.paused) assert.equal(h.data.get("whatsappInboxConversations/123").botFailure.unresolved, true);
    assert.equal(h.held(), false);
  }
});

test("unknown Meta send outcome is flagged without repeating dispatch", async () => {
  const h = harness({ unknown: true });
  await h.enqueue(inbound("lost", "Please reserve"), "whatsapp");
  await h.drain("123");
  await h.drain("123");
  assert.equal(h.attempts(), 2);
  const q = h.data.get(`botInboundQueues/${h.ref("123").id}`);
  assert.equal(q.pendingCount, 0);
  assert.equal(q.lastFailure.reason, "interrupted_unknown_outcome");
  assert.equal(h.data.get("whatsappInboxConversations/123").botFailure.unresolved, true);
});

test("interactive table-flow dispatch uses the same lease context and is not misreported as no reply", async () => {
  const h = harness({ interactive: true });
  await h.enqueue(inbound("flow", "table"), "whatsapp");
  await h.drain("123");
  const q = h.data.get(`botInboundQueues/${h.ref("123").id}`);
  assert.equal(q.pendingCount, 0);
  assert.equal(q.lastFailure, undefined);
});

test("Instagram failures persist an operator-readable alert rather than reporting success", async () => {
  const h = harness({ failure: true });
  await h.enqueue({
    conversationKey: "ig_456", senderId: "456", messageId: "ig1",
    metaTimestampMs: 1700000000000, text: "Can I book?",
  }, "instagram");
  await h.drain("ig_456");
  const queue = h.data.get(`botInboundQueues/${h.ref("ig_456").id}`);
  const alert = h.data.get(`botInboundFailures/${queue.lastFailure.id}`);
  assert.equal(alert.channel, "instagram");
  assert.equal(alert.conversationKey, "ig_456");
  assert.equal(alert.unresolved, true);
  assert.equal(queue.pendingCount, 0);
});

test("distinct inbound IDs with identical text are retained and processed in order", async () => {
  const h = harness();
  await h.enqueue(inbound("a", "Hi"), "whatsapp");
  await h.enqueue(inbound("b", "Hi"), "whatsapp");
  await h.drain("123");
  await h.drain("123");
  assert.deepEqual(h.sends, ["reply to Hi", "reply to Hi"]);
  assert.equal(await h.enqueue(inbound("a", "Hi"), "whatsapp"), false);
});

test("stale interrupted processing is flagged, not resent or used to create a second booking", async () => {
  const h = harness();
  await h.enqueue(inbound("crashed", "YES"), "whatsapp");
  const key = `botInboundQueues/${h.ref("123").id}`;
  const state = h.data.get(key);
  state.items[0].status = "processing";
  state.items[0].updatedAtMs = Date.now() - 180000;
  assert.equal(await h.drain("123"), false);
  assert.equal(h.sends.length, 0);
  assert.equal(h.data.get(key).lastFailure.reason, "interrupted_unknown_outcome");
  assert.equal(h.data.get(key).pendingCount, 0);
});

test("bounded queue refuses overflow rather than silently acknowledging lost inbound", async () => {
  const h = harness({ busy: true });
  for (let i = 0; i < 20; i++) assert.equal(await h.enqueue(inbound(`m${i}`), "whatsapp"), true);
  await assert.rejects(() => h.enqueue(inbound("m20"), "whatsapp"), /queue full/);
});

test("Gemini outage preserves customer name/history and existing draft without claiming a reservation", async () => {
  const processor = source.slice(source.indexOf("async function processMessageUnderLease("), source.indexOf("function welcomeMessage("));
  const state = { state: "idle", history: [{ user: "Can I reserve a table?", bot: "What is your name?" }],
    bookingDraft: { type: "table", date: "2026-10-01" } };
  const writes = [];
  const sends = [];
  const doc = {
    get: async () => ({ exists: true, data: () => state }),
    set: async (change, options) => {
      assert.equal(options?.merge, true, "outage must not replace draft state");
      writes.push(change);
      Object.assign(state, change);
    },
  };
  const ctx = {
    console: { error() {}, warn() {} }, MAX_HISTORY_TURNS: 16,
    admin: { firestore: Object.assign(() => ({ collection: () => ({ doc: () => doc }) }),
      { FieldValue: { serverTimestamp: () => "now" } }) },
    normalizeBookingIntentText: (text) => text,
    processBusinessEnquiry: async () => false,
    processLargeGroupEnquiry: async () => false,
    getAllKnowledgeBase: async () => [], getLiveEvents: async () => [],
    getPublishedBotInstructions: async () => "",
    shouldHandleTonightEventOnly: () => false,
    reservationEntryDecision: () => null,
    isReservationEntryRequest: () => false,
    isGuestlistBookingIntent: () => false,
    findEventMentioned: () => null,
    isLadiesComplimentaryDrinksQuestion: () => false,
    isThirdPartyTableBookingRequest: () => false,
    isMenuRequest: () => false,
    isTableFlowRequest: () => false,
    isEntryOnlyQuestion: () => false,
    deterministicVenueReply: () => "",
    buildSystemPrompt: () => "prompt",
    callGemini: async () => null,
  };
  vm.runInNewContext(processor + "\nglobalThis.run = processMessageUnderLease;", ctx);
  await ctx.run("123", "Rahul", async (_to, reply) => { sends.push(reply); return true; },
    { channel: "whatsapp", senderId: "123" });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].state, undefined);
  assert.equal(writes[0].bookingDraft, undefined);
  assert.equal(state.state, "idle");
  assert.equal(state.bookingDraft.type, "table");
  assert.equal(state.history.at(-1).user, "Rahul");
  assert.match(sends[0], /haven’t made any booking yet/);

  // An invalid AI-produced action must ask for missing information using the
  // retained name/context, not promote an unvalidated draft to a booking.
  ctx.callGemini = async () => "candidate";
  ctx.parseGeminiAction = () => ({ cleanReply: "What is your phone number?", action: { type: "table", name: "Rahul" } });
  ctx.replaceGenericHodclubLink = (value) => value;
  ctx.replyOffersSelfBookLink = () => false;
  ctx.detectsBookingLie = () => false;
  ctx.validateAction = () => "Missing phone";
  ctx.logCorrelationId = () => "test";
  await ctx.run("123", "I am Rahul", async (_to, reply) => { sends.push(reply); return true; },
    { channel: "whatsapp", senderId: "123" });
  assert.equal(state.state, "idle");
  assert.equal(state.history.at(-1).user, "I am Rahul");
  assert.equal(state.history.at(-1).bot, "What is your phone number?");
  assert.equal(state.bookingDraft.name, undefined, "invalid AI action must not become the stored draft");
  assert.equal(sends.at(-1), "What is your phone number?");
});

const entryHelpers = source.slice(source.indexOf("function reservationEntryText("), source.indexOf("function isEventPriceQuestion("));
const processor = source.slice(source.indexOf("async function processMessageUnderLease("), source.indexOf("function welcomeMessage("));

function reservationHarness({ paused = false, changedFence = false, aiReply = null } = {}) {
  const h = harness({ paused, changedFence });
  const events = [
    { id: "oct-thu", date: "2026-10-01", title: "Thursday Party" },
    { id: "oct-fri", date: "2026-10-02", title: "Friday Party" },
  ];
  const deleteValue = "__delete_field__";
  const db = h.admin.firestore();
  const originalCollection = db.collection;
  db.collection = (name) => {
    const collection = originalCollection(name);
    const originalDoc = collection.doc;
    collection.doc = (id) => {
      const ref = originalDoc(id);
      ref.set = async (value, options) => {
        const next = options?.merge ? { ...(h.data.get(ref.path) || {}) } : {};
        for (const [key, data] of Object.entries(value)) {
          if (data === deleteValue) delete next[key]; else next[key] = structuredClone(data);
        }
        h.data.set(ref.path, next);
      };
      return ref;
    };
    return collection;
  };
  h.admin.firestore.FieldValue = { serverTimestamp: () => "now", delete: () => deleteValue };
  let aiCalls = 0;
  const ctx = {
    ...h,
    MAX_HISTORY_TURNS: 16,
    console: { error() {}, warn() {} },
    normalizeBookingIntentText: (text) => text,
    processBusinessEnquiry: async () => false,
    processLargeGroupEnquiry: async () => false,
    getAllKnowledgeBase: async () => [], getLiveEvents: async () => events,
    getPublishedBotInstructions: async () => "",
    extractTableDate: (text) => /\b(today|tonight)\b/i.test(text) ? "2026-10-01"
      : /\btomorrow\b/i.test(text) ? "2026-10-02"
        : String(text).match(/\b2026-\d{2}-\d{2}\b/)?.[0] || "",
    normalizeDateToYMD: (date) => date,
    findEventMentioned: (text, live) => {
      const date = ctx.extractTableDate(text);
      const matches = live.filter((event) => event.date === date || text.includes(event.id) || text.toLowerCase().includes(event.title.toLowerCase()));
      return matches.length === 1 ? matches[0] : null;
    },
    formatBookingDateWithWeekday: (date) => date,
    eventTicketPageUrl: (id) => `https://hodclub.in/event.html?id=${id}`,
    formatEventTableRateCard: () => "Live table rates",
    shouldHandleTonightEventOnly: () => false,
    isGuestlistBookingIntent: (text) => /^join guestlist/.test(text),
    mergeGuestlistDraft: (_draft, text) => ({ type: "guestlist", date: ctx.extractTableDate(text) }),
    inferGuestRolesWithConfidence: async (draft) => draft,
    missingGuestlistFields: () => ["name", "phone", "composition"],
    guestlistMissingReply: () => "Send every guest name, lead phone and group composition. No booking has been made.",
    isLadiesComplimentaryDrinksQuestion: () => false,
    isThirdPartyTableBookingRequest: () => false,
    isMenuRequest: () => false, isTableFlowRequest: () => false,
    isEntryOnlyQuestion: () => false,
    isTableBookingIntent: () => false, isEventLinkRequest: () => false,
    isEventPriceQuestion: () => false,
    deterministicVenueReply: () => "",
    buildSystemPrompt: () => "prompt",
    callGemini: async () => { aiCalls++; return aiReply; },
    startTableFlowForConversation: async (key, ref, _conv, _text, event, sendFn, sender, leaseToken) => {
      assert.equal(sender.phoneId, "auto", "automation sender must reach form handler");
      assert.equal(leaseToken, "token");
      await ref.set({ state: "awaiting_table_flow", tableFlowSession: { eventId: event.id } }, { merge: true });
      return sendFn(key, `Please submit the table form for ${event.date}. Your table is not booked yet.`);
    },
    resolveInstagramUsername: async () => "",
  };
  // Actual text/postback extraction -> persisted queue -> state processor ->
  // mocked fenced provider dispatch. No real Firebase, Meta or AI calls.
  vm.runInNewContext(extractors + entryHelpers + processor + queue
    + "\nglobalThis.enqueue = enqueueBotInbound; globalThis.drain = drainBotQueue; globalThis.run = processMessageUnderLease; globalThis.entryDecision = reservationEntryDecision; globalThis.isEntry = isReservationEntryRequest;", ctx);
  const push = async (channel, text, id, postback = false) => {
    const input = channel === "whatsapp"
      ? { entry: [{ changes: [{ value: { metadata: { phone_number_id: "auto" }, messages: [
        { from: "123", id, timestamp: "1700000000", text: { body: text },
          referral: { headline: "Do not execute this ad text" } },
      ] } }] }] }
      : { entry: [{ messaging: [{ sender: { id: "456" }, timestamp: 1700000000000,
        ...(postback ? { postback: { mid: id, title: text, payload: "untrusted advertising payload" } }
          : { message: { mid: id, text } }),
      }] }] };
    const extracted = channel === "whatsapp" ? ctx.extractWhatsAppInboundMessages(input) : ctx.extractInstagramInboundMessages(input);
    const accepted = await ctx.enqueue(extracted[0], channel);
    await ctx.drain(extracted[0].conversationKey);
    return accepted;
  };
  return { ...h, ctx, events, push, aiCalls: () => aiCalls };
}

test("Meta reservation text and prefills reply deterministically on both channels, including IG postbacks", async () => {
  for (const channel of ["whatsapp", "instagram"]) {
    for (const text of ["Can I make a reservation?", "Hi HOD, I’d like to know more about your events / bookings."]) {
      const h = reservationHarness();
      assert.equal(await h.push(channel, text, "ad", channel === "instagram"), true);
      assert.equal(h.aiCalls(), 0);
      assert.equal(h.sends.length, 1);
      assert.match(h.sends[0], /table reservation.*entry tickets.*guestlist/);
      assert.match(h.sends[0], /No booking has been made/);
      assert.equal(await h.push(channel, text, "ad", channel === "instagram"), false);
      assert.equal(h.sends.length, 1, "Meta duplicate must not dispatch twice");
      assert.equal([...h.data.keys()].some((key) => /^(bookings|tableReservations|guestlist)\//.test(key)), false);
    }
  }
});

test("Reservation -> Today -> Table opens WA form and IG exact event page without AI or a booking", async () => {
  for (const channel of ["whatsapp", "instagram"]) {
    const h = reservationHarness();
    await h.push(channel, "Can I make a reservation?", "one");
    await h.push(channel, "Today", "two");
    assert.match(h.sends[1], /2026-10-01/);
    await h.push(channel, "Table", "three");
    assert.equal(h.aiCalls(), 0);
    const state = h.data.get(`botConversations/${channel === "whatsapp" ? "123" : "ig_456"}`);
    assert.equal(state.reservationEntry, undefined);
    if (channel === "whatsapp") {
      assert.equal(state.state, "awaiting_table_flow");
      assert.equal(state.tableFlowSession.eventId, "oct-thu");
      assert.match(h.sends.at(-1), /not booked yet/);
    } else {
      assert.match(h.sends.at(-1), /event\.html\?id=oct-thu/);
      assert.doesNotMatch(h.sends.at(-1), /WhatsApp form/);
      assert.match(h.sends.at(-1), /No booking has been made/);
    }
  }
});

test("Kind before date, YES clarification, tickets and guestlist followups cannot implicitly confirm", async () => {
  for (const kind of ["Tickets", "Guestlist"]) {
    const h = reservationHarness();
    await h.push("instagram", "Can I make a reservation?", "one");
    await h.push("instagram", "Yes", "two");
    assert.match(h.sends[1], /TABLE, TICKETS or GUESTLIST/);
    await h.push("instagram", kind, "three");
    assert.match(h.sends[2], /Which Event\/date/);
    await h.push("instagram", "Tomorrow", "four");
    assert.equal(h.aiCalls(), 0);
    if (kind === "Tickets") assert.match(h.sends.at(-1), /event\.html\?id=oct-fri/);
    else {
      const state = h.data.get("botConversations/ig_456");
      assert.equal(state.state, "collecting_guestlist");
      assert.equal(state.bookingDraft.date, "2026-10-02");
      assert.match(h.sends.at(-1), /guest name.*phone.*composition/);
    }
  }
});

test("Generic reservation routing respects staff pause and the final takeover fence", async () => {
  for (const options of [{ paused: true }, { changedFence: true }]) {
    const h = reservationHarness(options);
    await h.push("whatsapp", "Can I make a reservation?", "paused");
    assert.equal(h.sends.length, 0);
    assert.equal(h.aiCalls(), 0);
    assert.equal(h.data.has("botConversations/123"), !options.paused);
  }
});

test("Repeated ad starters preserve active confirmation, guestlist and partial drafts without AI", async () => {
  for (const state of ["idle", "awaiting_confirmation", "collecting_guestlist"]) {
    const h = reservationHarness();
    const draft = { type: state === "collecting_guestlist" ? "guestlist" : "table", name: "Retained guest", date: "2026-10-01" };
    h.data.set("botConversations/123", { state, bookingDraft: draft, history: [{ user: "earlier details" }] });
    await h.push("whatsapp", "Can I make a reservation?", "repeat");
    const saved = h.data.get("botConversations/123");
    assert.equal(saved.state, state);
    assert.deepEqual(saved.bookingDraft, draft);
    assert.equal(saved.history[0].user, "earlier details");
    assert.equal(h.aiCalls(), 0);
    assert.match(h.sends[0], /No (?:new )?booking has been made/i);
    assert.equal(saved.reservationEntry, undefined);
  }
});

test("Gemini outage reaches the guarded fallback on WA and IG, including an exact live event link", async () => {
  for (const channel of ["whatsapp", "instagram"]) {
    const h = reservationHarness();
    const key = channel === "whatsapp" ? "123" : "ig_456";
    const draft = { type: "table", name: "Retained guest", date: "2026-10-01" };
    h.data.set(`botConversations/${key}`, { state: "idle", bookingDraft: draft, history: [{ user: "earlier details" }] });
    await h.push(channel, "Please explain the dress code for Thursday Party", "outage");
    assert.equal(h.aiCalls(), 1);
    assert.equal(h.sends.length, 1, "outage must dispatch a fallback instead of throwing a reference error");
    assert.match(h.sends[0], /haven’t made any booking yet/);
    assert.match(h.sends[0], /event\.html\?id=oct-thu/);
    assert.doesNotMatch(h.sends[0], /API|billing|402|provider|secret/i);
    assert.deepEqual(h.data.get(`botConversations/${key}`).bookingDraft, draft);
    const savedQueue = h.data.get(`botInboundQueues/${h.ref(key).id}`);
    assert.equal(savedQueue.pendingCount, 0);
    assert.equal(savedQueue.lastFailure, undefined);
    assert.equal(await h.push(channel, "Please explain the dress code for Thursday Party", "outage"), false);
    assert.equal(h.sends.length, 1);
  }
});

test("Outage fallback is also blocked by final takeover fence, without a second send", async () => {
  const h = reservationHarness({ changedFence: true });
  await h.push("whatsapp", "What should I wear?", "outage-fence");
  assert.equal(h.aiCalls(), 1);
  assert.equal(h.sends.length, 0);
  await h.drain("123");
  assert.equal(h.aiCalls(), 1);
  assert.equal(h.data.get("whatsappInboxConversations/123").botFailure.unresolved, true);
});

test("Entry is narrow, never erases active drafts, and never guesses unavailable or ambiguous events", () => {
  const h = reservationHarness();
  for (const text of ["Cancel my reservation", "Can I change my reservation?", "Is my reservation confirmed?", "What is the price?", "Please refund my booking", "Can I make a reservation for 8 people tomorrow?"]) {
    assert.equal(h.ctx.isEntry(text), false, text);
  }
  for (const state of ["awaiting_confirmation", "awaiting_dupe_decision", "awaiting_table_flow", "collecting_guestlist"]) {
    assert.equal(h.ctx.entryDecision("Can I make a reservation?", { state }, h.events, "whatsapp"), null);
  }
  const draft = { type: "table", name: "Existing name", date: "2026-10-01" };
  assert.equal(h.ctx.entryDecision("Can I make a reservation?", { state: "idle", bookingDraft: draft }, h.events, "instagram"), null);
  const entry = h.ctx.entryDecision("book", { state: "idle" }, h.events, "whatsapp", 1000).entry;
  const conv = { state: "idle", reservationEntry: { ...entry, kind: "table", eventId: "oct-thu" } };
  const missing = h.ctx.entryDecision("2026-11-01", conv, h.events, "whatsapp", 2000);
  assert.equal(missing.entry.eventId, "");
  assert.equal(missing.tableEvent, undefined);
  const ambiguous = h.ctx.entryDecision("Today", conv, [...h.events, { id: "second-thu", date: "2026-10-01" }], "whatsapp", 2000);
  assert.equal(ambiguous.tableEvent, undefined);
  assert.equal(ambiguous.entry.eventId, "");
  assert.equal(h.ctx.entryDecision("Rahul", conv, h.events, "whatsapp", 2000), null);
});