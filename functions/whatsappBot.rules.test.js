const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadRules() {
  const file = path.join(__dirname, "whatsappBot.js");
  const source = fs.readFileSync(file, "utf8") + `
globalThis.__botRules = {
  __env: process.env,
  getOperationalNightStr,
  mintHodRef,
  calculateTicketQuote,
  normalizeGroundTableType,
  groundTablePax,
  groundTableTypeForPax,
  normalizeEventTablePolicy,
  groundTablePaymentDecision,
  groundTableStockDecision,
  groundTableReservationSnapshot,
  groundTableRateForEvent,
  formatEventTableRateCard,
  formatEventTablePolicyPrompt,
  tableRateLineForEvent,
  eventNightJoinedAt,
  eventTicketPageUrl,
  guestlistClosedReply,
  inferGuestlistAction,
  isGuestlistClosedHourIST,
  shouldBlockGuestlistAction,
  findEventMentioned,
  extractTableDate,
  isEntryOnlyQuestion,
  normalizeBookingIntentText,
  isGuestlistBookingIntent,
  extractGuestlistNames,
  mergeGuestlistDraft,
  missingGuestlistFields,
  guestlistMissingReply,
  isTableFlowRequest,
  largeGroupPeople,
  detectLargeGroupEnquiry,
  templateParam,
  largeGroupCustomerReply,
  businessEnquiryReply,
  entryOnlyInfoReply,
  namedEventTableReply,
  namedEventLinkReply,
  isTonightEventQuestion,
  shouldHandleTonightEventOnly,
  tonightEventReply,
  replaceGenericHodclubLink,
  selectRelevantKnowledgeBase,
  buildAiHistory,
  deterministicVenueReply,
  namedEventPriceReply,
  GEMINI_MODEL,
  callGemini,
  vertexGenerateUrl,
  getAiRateDecision,
  inboundMessageClaimDecision,
  buildCompactSystemPrompt,
  buildSystemPrompt,
  normalizePublishedBotInstructions,
  publishedInstructionsPromptBlock,
  isLadiesComplimentaryDrinksQuestion,
  ladiesComplimentaryDrinksReply,
  normalizeThirdPartyBookingText,
  isThirdPartyTableBookingRequest,
  thirdPartyTableBookingReply,
  isMenuRequest,
  menuRequestReply,
  guestlistClaimId,
  guestlistClaimDecision,
  extractInstagramInboundMessages,
  extractWhatsAppInboundMessages,
  whatsappInboundInboxRecord,
  configuredWhatsAppSender,
  whatsappSenderMatches,
  conversationLeaseDecision,
  conversationLeaseOutlivesFunction,
  botFenceFailureReason,
  buildTableFlowMessage,
  getInstagramConfig,
  buildInstagramSendRequest,
  buildTableFlowDraft,
  parseTableFlowResponse,
  tableFlowInboundDisplayText,
  tableFlowSessionDecision,
  tableFlowEventForDate,
  isGroundArrivalTime,
  formatBookingDateWithWeekday,
  tableEventChoiceReply,
  validateTableFlowAction,
  isValidYmdDate,
  tableFloorDecision,
  groundTableInventoryDecision,
  tableReservationClaimId,
  bookingContextFromAction,
  validateAction,
  bookingRuleFailureReply,
  extractGuestlistComposition,
  buildGuestlistRoster,
  parseGuestRoleInference,
  classifyBusinessEnquiry,
  mergeBusinessEnquiryDraft,
  validateBusinessEnquiry,
  businessEnquiryId,
  isBusinessTokenCurrent,
  businessStatusAfterCapture,
  businessEnquiryReply,
  welcomeMessage,
  buildBusinessFlowMessage,
  parseBusinessFlowResponse,
  enquiryRequestRoute,
  publicMenuRequestRoute,
  publicMenuTab,
  ENQUIRY_CONFIRMATION,
};`;

  const fakeAdmin = {
    apps: [],
    initializeApp() { this.apps.push({}); },
    firestore() {
      throw new Error("Firestore should not be called by pure rule tests");
    },
  };
  fakeAdmin.firestore.FieldValue = {
    serverTimestamp() { return null; },
    delete() { return null; },
  };

  const context = {
    AbortController,
    Buffer,
    URL,
    URLSearchParams,
    clearTimeout,
    console,
    exports: {},
    fetch: async () => { throw new Error("fetch should not run in pure rule tests"); },
    module: { exports: {} },
    process: { env: {} },
    require(id) {
      if (id === "firebase-functions/v1") return { https: {} };
      if (id === "firebase-functions/v2/https") return { onRequest: (_options, handler) => handler };
      if (id === "firebase-functions/v2/scheduler") return { onSchedule: (_options, handler) => handler };
      if (id === "googleapis") return { google: {} };
      if (id === "firebase-admin") return fakeAdmin;
      if (id === "crypto") return require("node:crypto");
      throw new Error(`Unexpected require in test sandbox: ${id}`);
    },
    setTimeout,
  };
  context.globalThis = context;
  vm.runInNewContext(source, context, { filename: file });
  return context.__botRules;
}

const rules = loadRules();
const liveEvent = {
  id: "sunday-night",
  date: "2026-08-23",
  stagPrice: 999,
  couplePrice: 1499,
  entryOnlyPrice: 599,
};

test("one couple means two guests but one ₹1,499 package", () => {
  assert.deepEqual(
    { ...rules.calculateTicketQuote(liveEvent, "couple", 2) },
    {
      entryType: "couple",
      guestCount: 2,
      packageCount: 1,
      pricePerPackage: 1499,
      total: 1499,
    },
  );
});

test("two couples means four guests and two packages", () => {
  const quote = rules.calculateTicketQuote(liveEvent, "couple", 4);
  assert.equal(quote.packageCount, 2);
  assert.equal(quote.guestCount, 4);
  assert.equal(quote.total, 2998);
});

test("odd couple headcounts fail closed", () => {
  assert.equal(
    rules.calculateTicketQuote(liveEvent, "couple", 3).error,
    "odd_couple_headcount",
  );
});

test("entry-only uses the live entryOnlyPrice", () => {
  const quote = rules.calculateTicketQuote(liveEvent, "entryonly", 2);
  assert.equal(quote.pricePerPackage, 599);
  assert.equal(quote.packageCount, 2);
  assert.equal(quote.total, 1198);
});

test("missing live prices never fall back to invented amounts", () => {
  assert.equal(
    rules.calculateTicketQuote({ id: "event" }, "stag", 1).error,
    "missing_live_price",
  );
  assert.equal(
    rules.calculateTicketQuote({ id: "event" }, "couple", 2).error,
    "missing_live_price",
  );
});

test("all Door Mode reference families use their canonical prefixes", () => {
  const expected = {
    ticket: /^HODTIC\d{6}$/,
    table: /^HODTAB\d{6}$/,
    guestlist: /^HODGL\d{6}$/,
    entryonly: /^HODENT\d{6}$/,
  };
  for (const [category, pattern] of Object.entries(expected)) {
    for (let i = 0; i < 20; i++) assert.match(rules.mintHodRef(category), pattern);
  }
});

test("Ground table rates use Fri/Sat/Sun weekend boundaries and Mon-Thu weekdays", () => {
  const expected = [
    ["2026-08-21", 10000], // Friday
    ["2026-08-22", 10000], // Saturday
    ["2026-08-23", 10000], // Sunday
    ["2026-08-24", 8000], // Monday
    ["2026-08-25", 8000], // Tuesday
    ["2026-08-26", 8000], // Wednesday
    ["2026-08-27", 8000], // Thursday
  ];
  for (const [date, rate] of expected) {
    assert.equal(rules.groundTableRateForEvent({ id: "event", date }, "round").rate, rate);
  }
});

test("all Ground table types use their event-backed defaults and inventory", () => {
  const event = { id: "friday", date: "2026-08-21" };
  assert.deepEqual(
    ["round", "square", "vvip"].map((type) => {
      const q = rules.groundTableRateForEvent(event, type);
      return [q.type, q.rate, q.capacity, q.pax];
    }),
    [
      ["round", 10000, 6, 4],
      ["square", 15000, 1, 8],
      ["vvip", 20000, 2, 8],
    ],
  );
});

test("Ground table capacities are fixed consistently for customer and bot bookings", () => {
  assert.equal(rules.groundTablePax("round"), 4);
  assert.equal(rules.groundTablePax("Round table please"), 4);
  assert.equal(rules.groundTablePax("square"), 8);
  assert.equal(rules.groundTablePax("vvip"), 8);
  assert.equal(rules.groundTablePax(""), 0);
});

test("event overrides win and legacy table fields cannot restore stale rates", () => {
  const override = rules.normalizeEventTablePolicy({
    groundRoundWeekdayPrice: 8100,
    groundRoundWeekendPrice: 10100,
    groundSquareWeekdayPrice: 12100,
    groundSquareWeekendPrice: 15100,
    groundVvipWeekdayPrice: 16100,
    groundVvipWeekendPrice: 21100,
    groundTableRatesEnabled: false,
    groundTableRatesRedeemable: false,
    groundTablePayAtVenue: false,
    groundTableOnlinePayment: false,
  });
  assert.equal(override.rates.round.weekday, 8100);
  assert.equal(override.rates.square.weekend, 15100);
  assert.equal(override.rates.vvip.weekend, 21100);
  assert.equal(override.enabled, false);
  assert.equal(override.redeemable, false);
  assert.equal(override.payAtVenue, false);
  assert.equal(override.onlinePayment, false);

  const legacy = rules.normalizeEventTablePolicy({ table4Price: 8500, vipPrice: 17500 });
  assert.equal(legacy.rates.round.weekday, 8000);
  assert.equal(legacy.rates.round.weekend, 10000);
  assert.equal(legacy.rates.vvip.weekday, 15000);
  assert.equal(legacy.rates.vvip.weekend, 20000);
  assert.equal(legacy.rates.square.weekday, 12000);
});

test("table rate helpers are Ground-only and fail closed on missing context", () => {
  const event = { id: "event", date: "2026-08-23" };
  assert.equal(rules.tableRateLineForEvent(event, "first", "").rate, 0);
  assert.equal(rules.tableRateLineForEvent(event, "rooftop", "").rate, 0);
  assert.equal(rules.tableRateLineForEvent(event, "", "round").error, "table_floor_required");
  assert.equal(rules.tableRateLineForEvent(event, "ground", "").error, "ground_table_type_required");
  assert.equal(rules.groundTableRateForEvent(null, "round").error, "event_required");
});

test("Ground payment choices follow the event policy and never authorize online-only chat reservations", () => {
  const base = { id: "event", date: "2026-08-21" };
  assert.match(rules.groundTablePaymentDecision(base).text, /pay at the venue.*pay online/s);
  const venueOnly = rules.groundTablePaymentDecision({ ...base, groundTableOnlinePayment: false });
  assert.equal(venueOnly.allowed, true);
  assert.match(venueOnly.text, /pay at the venue/i);
  assert.doesNotMatch(venueOnly.text, /online/i);
  const onlineOnly = rules.groundTablePaymentDecision({ ...base, groundTablePayAtVenue: false });
  assert.equal(onlineOnly.error, "ground_table_online_only");
  assert.match(onlineOnly.text, /\?event=event/);
  assert.equal(
    rules.groundTablePaymentDecision({ ...base, groundTablePayAtVenue: false, groundTableOnlinePayment: false }).error,
    "ground_table_unavailable",
  );
});

test("Ground event stock decisions reject sold-out tiers and snapshot the immutable policy", () => {
  const event = { id: "event", date: "2026-08-21", gf4Stock: 1, squareStock: 0, vvipStock: 2 };
  const round = rules.groundTableStockDecision(event, "round");
  assert.equal(round.stockField, "gf4Stock");
  assert.equal(round.stockBefore, 1);
  assert.equal(round.stockAfter, 0);
  assert.equal(rules.groundTableStockDecision(event, "square").error, "ground_table_sold_out");
  const snapshot = rules.groundTableReservationSnapshot(event, round);
  assert.deepEqual(
    { type: snapshot.tableType, rate: snapshot.tableRate, before: snapshot.groundTableStockBefore, after: snapshot.groundTableStockAfter, venue: snapshot.groundTablePayAtVenue, online: snapshot.groundTableOnlinePayment },
    { type: "round", rate: 10000, before: 1, after: 0, venue: true, online: true },
  );
});

test("advance guestlist entries are indexed on the selected event night", () => {
  assert.equal(
    rules.eventNightJoinedAt("2026-08-28"),
    "2026-08-28T19:00:00+05:30",
  );
});

test("operational night changes at 7 AM IST, not noon", () => {
  assert.equal(
    rules.getOperationalNightStr(new Date("2026-08-28T01:29:00.000Z")),
    "2026-08-27",
  );
  assert.equal(
    rules.getOperationalNightStr(new Date("2026-08-28T01:30:00.000Z")),
    "2026-08-28",
  );
});

test("tonight event reply uses the exact Door Mode night", () => {
  const events = [
    { id: "agastya", date: "2026-08-27", title: "Bengaluru Tech", dj: "DJ Agastya" },
    { id: "tousif", date: "2026-08-28", title: "Friday Night", dj: "DJ Tousif" },
  ];
  const reply = rules.tonightEventReply(events, "2026-08-28");
  assert.match(reply, /Friday Night/);
  assert.match(reply, /DJ Tousif/);
  assert.match(reply, /\?event=tousif/);
  assert.doesNotMatch(reply, /Agastya/);
  assert.equal(rules.isTonightEventQuestion("Who is playing tonight?"), true);
  assert.equal(rules.isTonightEventQuestion("Book event tickets tonight"), false);
});

test("online ticket button opens the selected event page, never a booking link", () => {
  assert.equal(
    rules.eventTicketPageUrl("sunday-night"),
    "https://hodclub.in/?event=sunday-night",
  );
});

test("named Onam enquiries resolve to the exact live event", () => {
  const events = [
    { id: "sunday-night", title: "H.O.D Sunday Night", date: "2026-08-23" },
    { id: "onam-celebration", title: "Onam Celebration with DJ Zia", date: "2026-08-26" },
  ];
  assert.equal(
    rules.findEventMentioned("Please send the Onam event link", events).id,
    "onam-celebration",
  );
});

test("named-event replies contain one exact event link and no root-site link", () => {
  const event = { id: "onam-celebration", title: "Onam Celebration with DJ Zia", date: "2026-08-26" };
  const linkReply = rules.namedEventLinkReply(event);
  const tableReply = rules.namedEventTableReply(event);
  for (const reply of [linkReply, tableReply]) {
    assert.equal((reply.match(/https:\/\/hodclub\.in\/\?event=onam-celebration/g) || []).length, 1);
    assert.doesNotMatch(reply, /https:\/\/hodclub\.in\/?(?:\s|$)/);
  }
  assert.match(tableReply, /4 Pax.*₹8000/s);
  assert.match(tableReply, /8 Pax.*₹12000/s);
  assert.match(tableReply, /VVIP 8 Pax.*₹15000/s);
  assert.match(tableReply, /100% redeemable on food & drinks/i);
  assert.match(tableReply, /First\/Dining Floor and Rooftop.*₹0/s);
  assert.match(tableReply, /pay-at-venue/i);
  assert.match(tableReply, /online payment on the Event page/i);
  assert.doesNotMatch(tableReply, /after\s+\*?7 PM/i);
});

test("duplicate root homepage formatting collapses to one event link", () => {
  const event = { id: "onam-celebration" };
  const reply = rules.replaceGenericHodclubLink(
    "Book directly at hodclub.in(https://hodclub.in)",
    event,
  );
  assert.equal(reply, "Book directly at https://hodclub.in/?event=onam-celebration");
});

test("event-link cleanup preserves every non-root HOD URL", () => {
  const event = { id: "onam-celebration" };
  const urls = [
    "https://hodclub.in/about",
    "https://hodclub.in/?wallet=HODTAB123456",
    "https://hodclub.in/?b=HODTIC123456",
    "https://hodclub.in/#faq",
    "https://hodclub.in/?event=existing-event",
  ];
  for (const url of urls) {
    assert.equal(rules.replaceGenericHodclubLink(url, event), url);
  }
});

test("entry ticket explanation is always non-redeemable entry-only", () => {
  assert.equal(rules.isEntryOnlyQuestion("What is an entry ticket?"), true);
  const reply = rules.entryOnlyInfoReply({
    id: "onam-celebration",
    title: "Onam Celebration",
    entryOnlyPrice: 599,
  });
  assert.match(reply, /not redeemable/i);
  assert.match(reply, /not an F&B cover/i);
  assert.match(reply, /₹599 per person/);
  assert.doesNotMatch(reply, /100%\s+redeemable/i);
});

test("entry-only booking requests continue into the booking action flow", () => {
  assert.equal(
    rules.isEntryOnlyQuestion("Book an entry-only ticket for Onam, Asha 9876543210, 2 people"),
    false,
  );
  const action = {
    type: "ticket",
    name: "Asha",
    phone: "9876543210",
    event_id: "onam-celebration",
    guests: 2,
    entry_type: "entryonly",
  };
  assert.equal(rules.validateAction(action), null);
  assert.equal(action.entry_type, "entryonly");
});

test("misspelled guetslist still routes to guestlist booking instead of FAQ", () => {
  const message = "please add me to the guetslist for 26th august onam";
  assert.equal(
    rules.normalizeBookingIntentText(message),
    "please add me to the guestlist for 26th august onam",
  );
  assert.equal(rules.isGuestlistBookingIntent(message), true);
});

test("table booking language opens a Flow but table information questions do not", () => {
  assert.equal(rules.isTableFlowRequest("yes need a table too"), true);
  assert.equal(rules.isTableFlowRequest("Book a table for Onam"), true);
  assert.equal(rules.isTableFlowRequest("What is the table cover price?"), false);
});

test("weekday table requests resolve the matching upcoming Event", () => {
  const saturday = rules.extractTableDate("I would like to book a table for sat");
  const sunday = rules.extractTableDate("table this Sunday");
  const events = [
    { id: "sat-event", date: saturday, title: "Saturday Event" },
    { id: "sun-event", date: sunday, title: "Sunday Event" },
  ];
  assert.match(saturday, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(rules.formatBookingDateWithWeekday(saturday).startsWith("Saturday"), true);
  assert.equal(rules.findEventMentioned("I would like to book table for sat", events).id, "sat-event");
});

test("table Flow draft reuses confirmed ticket details and applies new table choices", () => {
  const draft = rules.buildTableFlowDraft(
    {
      lastBookingContext: {
        type: "ticket",
        name: "Khushi S G",
        phone: "9611111261",
        date: "2026-08-26",
        guests: 2,
      },
    },
    "same details, time would be 9pm, ground floor",
    "919611111261",
    null,
  );
  assert.equal(draft.name, "Khushi S G");
  assert.equal(draft.phone, "9611111261");
  assert.equal(draft.date, "2026-08-26");
  assert.equal(draft.guests, 2);
  assert.equal(draft.arrival_time, "9:00 PM");
  assert.equal(draft.preferred_floor, "ground");
});

test("Native WhatsApp table Flow message carries prefilled context", () => {
  const message = rules.buildTableFlowMessage(
    "919611111261",
    "flow-123",
    "session-abc",
    {
      name: "Khushi S G",
      date: "2026-08-26",
      guests: 2,
      arrival_time: "9:00 PM",
      preferred_floor: "ground",
      event_id: "onam-event",
      event_title: "Onam Celebration",
      ground_4_rate: 10000,
      ground_8_rate: 15000,
      ground_vvip_rate: 20000,
    },
  );
  assert.equal(message.type, "interactive");
  assert.equal(message.interactive.type, "flow");
  assert.equal(message.interactive.action.parameters.flow_id, "flow-123");
  assert.equal(message.interactive.action.parameters.flow_token, "session-abc");
  assert.equal(message.interactive.action.parameters.flow_action_payload.screen, "TABLE_DETAILS");
  assert.equal(message.interactive.action.parameters.flow_action_payload.data.name, "Khushi S G");
  assert.equal(message.interactive.action.parameters.flow_action_payload.data.guests, "2");
  assert.equal(message.interactive.action.parameters.flow_cta, "Open booking form");
  assert.equal(message.interactive.action.parameters.flow_action_payload.data.ground_4_label, "Ground 4 Pax · Round C1–C4 · ₹10,000");
  assert.equal(message.interactive.action.parameters.flow_action_payload.data.ground_8_label, "Ground 8 Pax · Square · ₹15,000");
  assert.equal(message.interactive.action.parameters.flow_action_payload.data.ground_vvip_label, "VVIP 8 Pax · VIP1/VIP2 · ₹20,000");
  assert.match(message.interactive.body.text, /Option A[\s\S]*onam-event[\s\S]*Option B/);
  assert.match(message.interactive.body.text, /100% redeemable on food & drinks/);
});

test("table Flow response becomes a validated table draft", () => {
  const session = {
    token: "session-abc",
    expiresAtMs: 10_000,
    draft: { name: "Khushi S G", phone: "9611111261", event_id: "onam", is_vip: false },
  };
  const parsed = rules.parseTableFlowResponse(JSON.stringify({
    flow_token: "session-abc",
    date: "2099-08-26",
    guests: "4",
    arrival_time: "9:00 PM",
    preferred_floor: "Ground Floor",
    table_type: "Round",
  }), session, "919611111261");
  assert.equal(parsed.error, null);
  assert.equal(parsed.token, "session-abc");
  assert.equal(parsed.action.name, "Khushi S G");
  assert.equal(parsed.action.phone, "9611111261");
  assert.equal(parsed.action.preferred_floor, "ground");
  assert.ok(parsed.action.idempotency_key);
  assert.equal(rules.validateTableFlowAction(parsed.action), null);
});

test("Ground Flow uses Pax as the only customer choice and enforces evening arrival", () => {
  const base = {
    token: "session-pax",
    expiresAtMs: 10_000,
    draft: {
      name: "Khushi",
      phone: "9611111261",
      event_id: "saturday-event",
      date: "2099-09-12",
    },
  };
  const four = rules.parseTableFlowResponse({
    flow_token: "session-pax",
    date: "2099-09-12",
    guests: "4",
    arrival_time: "8:00 PM",
    preferred_floor: "ground",
  }, base, "919611111261").action;
  assert.equal(four.table_type, "round");
  assert.equal(rules.validateTableFlowAction(four), null);

  const eight = rules.parseTableFlowResponse({
    flow_token: "session-pax",
    date: "2099-09-12",
    guests: "8",
    arrival_time: "9:30 PM",
    preferred_floor: "ground",
  }, base, "919611111261").action;
  assert.equal(eight.table_type, "square");
  assert.equal(rules.groundTableTypeForPax(8), "square");
  assert.equal(rules.isGroundArrivalTime("12:00 PM"), false);
  assert.equal(rules.isGroundArrivalTime("8:00 PM"), true);
  assert.equal(rules.validateTableFlowAction({ ...eight, arrival_time: "12:00 PM" }), "Ground Floor arrival starts from 8:00 PM");

  const vvip = rules.parseTableFlowResponse({
    flow_token: "session-pax",
    date: "2099-09-12",
    guests: "",
    table_type: "vvip",
    arrival_time: "10:00 PM",
    preferred_floor: "ground",
  }, base, "919611111261").action;
  assert.equal(vvip.guests, 8);
  assert.equal(vvip.table_type, "vvip");
  assert.equal(rules.validateTableFlowAction(vvip), null);

  const changedDate = rules.parseTableFlowResponse({
    flow_token: "session-pax",
    date: "2099-09-13",
    guests: "8",
    arrival_time: "9:30 PM",
    preferred_floor: "rooftop",
  }, base, "919611111261").action;
  assert.equal(changedDate.event_id, "");
});

test("published table Flow shows live-priced Ground categories without a duplicate Pax choice", () => {
  const flow = JSON.parse(fs.readFileSync(path.join(__dirname, "table-booking-flow.json"), "utf8"));
  const children = flow.screens[0].layout.children;
  const form = children.find((item) => item.type === "Form");
  const names = form.children.map((item) => item.name).filter(Boolean);
  const floorIndex = names.indexOf("preferred_floor");
  const nameIndex = names.indexOf("name");
  const guests = form.children.find((item) => item.name === "guests");
  const arrival = form.children.find((item) => item.name === "arrival_time");
  const footer = form.children.find((item) => item.type === "Footer");
  assert.ok(floorIndex >= 0 && floorIndex < nameIndex);
  assert.equal(names.includes("table_type"), true);
  assert.deepEqual(guests["data-source"].map((item) => item.id), ["4", "8"]);
  assert.match(guests.visible, /preferred_floor.*!=.*ground/);
  const tableType = form.children.find((item) => item.name === "table_type");
  assert.deepEqual(tableType["data-source"].map((item) => item.id), ["round", "square", "vvip"]);
  assert.match(tableType.visible, /preferred_floor.*==.*ground/);
  assert.deepEqual(tableType["data-source"].map((item) => item.title), [
    "${data.ground_4_label}",
    "${data.ground_8_label}",
    "${data.ground_vvip_label}",
  ]);
  assert.equal(arrival["data-source"][0].id, "8:00 PM");
  assert.equal(arrival["data-source"].some((item) => /^(?:1[2-9]|[1-7]):\d{2} PM/.test(item.id)), false);
  assert.equal(footer.label, "Submit table details");
  assert.equal(form["init-values"].date, "${data.date}");
  assert.equal(children.some((item) => item.text === "${data.event_date_label}"), true);
  assert.equal(children.some((item) => /Event date: \$\{data/.test(item.text || "")), false);
  assert.doesNotMatch(JSON.stringify(children), /Review booking/);
});

test("table Flow date resolves one live Event without trusting a client Event id", () => {
  const events = [
    { id: "friday-event", date: "2099-09-11", published: true },
    { id: "saturday-event", date: "2099-09-12", published: true },
  ];
  assert.equal(rules.tableFlowEventForDate(events, "2099-09-11").event.id, "friday-event");
  assert.equal(rules.tableFlowEventForDate(events, "2099-09-13").error, "event_unavailable");
  assert.equal(
    rules.tableFlowEventForDate(
      [...events, { id: "second-friday-event", date: "2099-09-11", published: true }],
      "2099-09-11",
    ).error,
    "multiple_events",
  );
});

test("legacy Ground Flow submission maps its Pax to the safe table size", () => {
  const session = {
    token: "session-legacy-ground",
    draft: { type: "table", phone: "9876543210", event_id: "legacy-event" },
  };
  const response = JSON.stringify({
    flow_token: "session-legacy-ground",
    name: "Khushi",
    date: "2099-09-11",
    guests: "8",
    arrival_time: "9:00 PM",
    preferred_floor: "ground",
  });
  const [inbound] = rules.extractWhatsAppInboundMessages({
    entry: [{ changes: [{ value: {
      metadata: { phone_number_id: "sender-automation" },
      contacts: [{ wa_id: "919876543210", profile: { name: "Khushi" } }],
      messages: [{
        from: "919876543210",
        id: "wamid.flow.legacy-ground",
        timestamp: "4070908800",
        interactive: { type: "nfm_reply", nfm_reply: { response_json: response } },
      }],
    } }] }],
  });
  const parsed = rules.parseTableFlowResponse(inbound.flowResponse, session, inbound.conversationKey);
  assert.equal(parsed.error, null);
  assert.match(inbound.text, /Table form submitted[\s\S]*Name: Khushi[\s\S]*Floor: ground/);
  assert.equal(parsed.action.name, "Khushi");
  assert.equal(parsed.action.guests, 8);
  assert.equal(parsed.action.preferred_floor, "ground");
  assert.equal(parsed.action.table_type, "square");
  assert.equal(rules.validateTableFlowAction(parsed.action), null);
  assert.equal(rules.normalizeGroundTableType("Round table please"), "round");
  assert.equal(rules.normalizeGroundTableType("I want the VVIP option"), "vvip");
});

test("completed table Flow webhook is retained as visible inbox text and a reservable action", () => {
  const response = JSON.stringify({
    flow_token: "session-visible",
    name: "Amlu",
    date: "2099-08-26",
    guests: "4",
    arrival_time: "9:30 PM",
    preferred_floor: "First Floor",
  });
  const inbound = rules.extractWhatsAppInboundMessages({
    entry: [{ changes: [{ value: {
      metadata: { phone_number_id: "sender-1" },
      contacts: [{ wa_id: "919808686020", profile: { name: "Amlu" } }],
      messages: [{
        from: "919808686020",
        id: "wamid.flow.1",
        timestamp: "4070908800",
        interactive: { type: "nfm_reply", nfm_reply: { response_json: response } },
      }],
    } }] }],
  });
  assert.equal(inbound.length, 1);
  assert.equal(inbound[0].flowResponse, response);
  assert.match(inbound[0].text, /Table form submitted/);
  assert.match(inbound[0].text, /Amlu/);
  assert.match(inbound[0].text, /Guests: 4/);
  assert.doesNotMatch(inbound[0].text, /session-visible/);
  const stored = rules.whatsappInboundInboxRecord(inbound[0], null, 1234);
  assert.equal(stored.type, "interactive");
  assert.equal(stored.direction, "inbound");
  assert.equal(stored.senderType, "customer");
  assert.equal(stored.status, "received");
  assert.equal(stored.text, inbound[0].text);
  assert.equal(stored.createdAtMs, 1234);
  assert.match(
    rules.tableFlowInboundDisplayText({
      flow_token: "never-display-this",
      name: " Amlu\nK ",
      guests: 4,
      preferredFloor: "Rooftop",
    }),
    /Name: Amlu K[\s\S]*Guests: 4[\s\S]*Floor: Rooftop/,
  );
  assert.doesNotMatch(
    rules.tableFlowInboundDisplayText({ flow_token: "never-display-this", name: "Amlu" }),
    /never-display-this/,
  );

  const parsed = rules.parseTableFlowResponse(response, {
    token: "session-visible",
    draft: { phone: "9808686020", event_id: "event-2099", table_type: "" },
  }, "919808686020");
  assert.equal(parsed.error, null);
  assert.equal(rules.validateTableFlowAction(parsed.action), null);
  assert.equal(parsed.action.event_id, "event-2099");
  assert.ok(parsed.action.idempotency_key);
});

test("live-event failure after a valid Flow has an explicit customer response", () => {
  assert.match(
    rules.bookingRuleFailureReply(Object.assign(new Error("event_unavailable"), {
      bookingCode: "event_unavailable",
    })),
    /not created a booking/i,
  );
});

test("impossible calendar dates are rejected before table confirmation", () => {
  assert.equal(rules.isValidYmdDate("2099-02-28"), true);
  assert.equal(rules.isValidYmdDate("2099-02-29"), false);
  assert.equal(rules.isValidYmdDate("2099-02-31"), false);
  assert.equal(rules.isValidYmdDate("2099-13-01"), false);
  assert.equal(rules.validateTableFlowAction({
    type: "table",
    name: "Guest",
    phone: "9876543210",
    date: "2099-02-31",
    guests: 2,
    arrival_time: "9:00 PM",
    preferred_floor: "ground",
  }), "Invalid table date");
});

test("table floor allocation is deterministic and never exceeds capacity", () => {
  const preferredAvailable = rules.tableFloorDecision(
    { ground: 8, first: 0, rooftop: 0 },
    "ground",
    2,
    false,
  );
  assert.equal(preferredAvailable.floor, "ground");
  assert.equal(preferredAvailable.remaining, 0);

  const preferredFull = rules.tableFloorDecision(
    { ground: 9, first: 3, rooftop: 2 },
    "ground",
    2,
    false,
  );
  assert.equal(preferredFull.floor, "first");

  const allFull = rules.tableFloorDecision(
    { ground: 9, first: 12, rooftop: 10 },
    "rooftop",
    2,
    false,
  );
  assert.equal(allFull.error, "all_full");
});

test("Ground inventory enforces 6 Round, 1 Square, 2 VVIP and 9 total", () => {
  const rows = [
    ...Array.from({ length: 6 }, () => ({ floor: "ground", tableType: "round", status: "confirmed" })),
    { floor: "ground", tableType: "square", status: "confirmed" },
    { floor: "ground", tableType: "vvip", status: "confirmed" },
  ];
  assert.equal(rules.groundTableInventoryDecision(rows, "round").full, true);
  assert.equal(rules.groundTableInventoryDecision(rows, "square").full, true);
  assert.equal(rules.groundTableInventoryDecision(rows, "vvip").remaining, 1);
  rows.push({ floor: "ground", tableType: "vvip", status: "confirmed" });
  assert.equal(rules.groundTableInventoryDecision(rows, "vvip").full, true);
});

test("table reservation claim IDs are stable per sender and confirmation", () => {
  const first = rules.tableReservationClaimId("919876543210", "flow-token-1");
  assert.equal(first, rules.tableReservationClaimId("9876543210", "flow-token-1"));
  assert.notEqual(first, rules.tableReservationClaimId("9876543210", "flow-token-2"));
  assert.notEqual(first, rules.tableReservationClaimId("9123456789", "flow-token-1"));
});

test("table Flow session rejects mismatches, expiry, and repeated callbacks", () => {
  const session = { token: "session-abc", expiresAtMs: 10_000 };
  assert.equal(rules.tableFlowSessionDecision(session, "session-abc", 9_000), "accept");
  assert.equal(rules.tableFlowSessionDecision(session, "wrong", 9_000), "invalid_or_mismatched_flow");
  assert.equal(rules.tableFlowSessionDecision(session, "session-abc", 10_000), "expired_flow");
  assert.equal(
    rules.tableFlowSessionDecision({ ...session, submittedAtMs: 9_500 }, "session-abc", 9_600),
    "already_submitted",
  );
});

test("AI context includes only the three most relevant bounded KB entries", () => {
  const kb = [
    { question: "What is the dress code?", answer: "Smart casual." },
    { question: "Can I wear shorts?", answer: "No shorts." },
    { question: "Are shoes required?", answer: "Closed shoes are preferred." },
    { question: "Where can I park?", answer: "Use nearby paid parking." },
  ];
  const selected = rules.selectRelevantKnowledgeBase("dress code shorts shoes", kb);
  assert.equal(selected.length, 3);
  assert.equal(selected.some((entry) => /parking/i.test(entry.question)), false);
});

test("AI history is limited to six turns and bounded message text", () => {
  const history = Array.from({ length: 10 }, (_, i) => ({
    user: `user-${i}-${"x".repeat(900)}`,
    bot: `bot-${i}-${"y".repeat(900)}`,
  }));
  const compact = rules.buildAiHistory(history);
  assert.equal(compact.length, 6);
  assert.match(compact[0].user, /^user-4-/);
  assert.equal(compact[0].user.length, 600);
  assert.equal(compact[0].bot.length, 600);
});

test("Gemini uses the production model supported by this bot", () => {
  assert.equal(rules.GEMINI_MODEL, "gemini-3.7-flash");
});

test("deterministic venue and event-price replies do not need AI", () => {
  assert.match(rules.deterministicVenueReply("What time do you open?"), /12 PM to 1 AM/);
  assert.match(rules.deterministicVenueReply("Share your contact number"), /96864 44906/);
  const reply = rules.namedEventPriceReply({
    id: "onam",
    title: "Onam Celebration",
    stagPrice: 999,
    couplePrice: 1499,
    entryOnlyPrice: 599,
  });
  assert.match(reply, /₹1499 per 2-person couple/);
  assert.match(reply, /Entry-only: \*₹599 per person\* — not redeemable/);
  assert.match(reply, /https:\/\/hodclub\.in\/\?event=onam/);
});

test("per-sender AI limit allows ten calls then blocks until the window resets", () => {
  let usage = null;
  for (let i = 0; i < 10; i++) {
    const decision = rules.getAiRateDecision(usage, 1_000);
    assert.equal(decision.allowed, true);
    usage = decision.nextUsage;
  }
  const blocked = rules.getAiRateDecision(usage, 1_000);
  assert.equal(blocked.allowed, false);
  const reset = rules.getAiRateDecision(usage, 1_000 + 15 * 60 * 1000);
  assert.equal(reset.allowed, true);
  assert.equal(reset.nextUsage.calls, 1);
});

test("inbound dedupe blocks repeated IDs, retains distinct IDs, and coalesces missing-ID rapid text", () => {
  const first = rules.inboundMessageClaimDecision(null, "wamid.1", "Book a table", 1_000);
  assert.equal(first.accepted, true);
  assert.equal(
    rules.inboundMessageClaimDecision(first.nextState, "wamid.1", "Book a table", 2_000).accepted,
    false,
  );
  assert.equal(
    rules.inboundMessageClaimDecision(first.nextState, "wamid.2", "  BOOK   A TABLE ", 2_000).accepted,
    true,
  );
  assert.equal(
    rules.inboundMessageClaimDecision(first.nextState, "", "Book a table", 30_999).accepted,
    false,
  );
  assert.equal(
    rules.inboundMessageClaimDecision(first.nextState, "", "Book a table", 31_000).accepted,
    true,
  );
});

test("conversation lease serializes distinct messages from one sender", () => {
  const first = rules.conversationLeaseDecision(null, 1_000, "worker-a");
  assert.equal(first.acquired, true);
  const competing = rules.conversationLeaseDecision(
    first.nextLease,
    1_001,
    "worker-b",
  );
  assert.equal(competing.acquired, false);
  const ownerRefresh = rules.conversationLeaseDecision(
    first.nextLease,
    1_001,
    "worker-a",
  );
  assert.equal(ownerRefresh.acquired, true);
  const afterExpiry = rules.conversationLeaseDecision(
    first.nextLease,
    first.nextLease.expiresAtMs,
    "worker-b",
  );
  assert.equal(afterExpiry.acquired, true);
  assert.equal(rules.conversationLeaseOutlivesFunction(60_000), true);
});

test("fence diagnostics distinguish manual takeover from a released lock", () => {
  const lease = { token: "a", expiresAtMs: 2000, fenceGeneration: 3 };
  assert.equal(rules.botFenceFailureReason({ botPaused: true }, lease, "a", 1000), "bot_paused");
  assert.equal(rules.botFenceFailureReason({}, null, "a", 1000), "lease_missing");
  assert.equal(rules.botFenceFailureReason({}, lease, "b", 1000), "lease_token_changed");
  assert.equal(rules.botFenceFailureReason({}, lease, "a", 3000), "lease_expired");
  assert.equal(rules.botFenceFailureReason({ fenceGeneration: 4 }, lease, "a", 1000), "fence_generation_changed");
  assert.equal(rules.botFenceFailureReason({ fenceGeneration: 3 }, lease, "a", 1000), "");
});

test("compact prompt keeps critical booking rules without the legacy prompt bulk", () => {
  const prompt = rules.buildCompactSystemPrompt(
    [{ question: "Dress code?", answer: "Smart casual." }],
    [{ id: "onam", title: "Onam Celebration", date: "2026-08-26", entryOnlyPrice: 599 }],
  );
  assert.match(prompt, /Entry-only means entry only: it is not redeemable/);
  assert.match(prompt, /guestlist needs every guest name, one lead phone/i);
  assert.match(prompt, /stags always pay cover at the venue/i);
  assert.match(prompt, /ladies are free throughout/i);
  assert.match(prompt, /couples are free before 9 PM/i);
  assert.match(prompt, /offer both paths/);
  assert.match(prompt, /\[\[ACTION\]\] \{"type":"ticket"/);
  assert.match(prompt, /https:\/\/hodclub\.in\/\?event=onam/);
  assert.match(prompt, /customer choice 4 pax \(Round internally\) weekday ₹8000, weekend ₹10000/);
  assert.match(prompt, /customer choice 8 pax \(Square internally\) weekday ₹12000, weekend ₹15000/);
  assert.match(prompt, /customer choice VVIP 8 pax weekday ₹15000, weekend ₹20000/);
  assert.match(prompt, /First\/Dining and Rooftop ₹0/);
  assert.match(prompt, /book on the exact Event page, or use the WhatsApp form/i);
  assert.match(prompt, /Friday\/Saturday\/Sunday/);
  assert.doesNotMatch(prompt, /after-7|after 7 PM/i);
  assert.ok(prompt.length < 6_000);
});

test("compact prompt includes each event's table policy overrides", () => {
  const prompt = rules.buildCompactSystemPrompt([], [{
    id: "custom",
    title: "Custom Night",
    date: "2026-08-21",
    groundRoundWeekendPrice: 11111,
    groundSquareWeekendPrice: 16666,
    groundVvipWeekendPrice: 22222,
  }]);
  assert.match(prompt, /customer choice 4 pax \(Round internally\) weekday ₹8000, weekend ₹11111/);
  assert.match(prompt, /customer choice 8 pax \(Square internally\) weekday ₹12000, weekend ₹16666/);
  assert.match(prompt, /customer choice VVIP 8 pax weekday ₹15000, weekend ₹22222/);
});

test("ladies complimentary drinks policy is deterministic and separate from guestlist timing", () => {
  assert.equal(rules.isLadiesComplimentaryDrinksQuestion("Are free drinks available for ladies?"), true);
  assert.equal(rules.isLadiesComplimentaryDrinksQuestion("Ladies complimentary drinks after 9 PM?"), true);
  assert.equal(rules.isLadiesComplimentaryDrinksQuestion("Are ladies free on the guestlist?"), false);
  const reply = rules.ladiesComplimentaryDrinksReply();
  assert.match(reply, /complimentary drinks are available for ladies throughout the event/i);
  assert.doesNotMatch(reply, /guestlist|9 PM/i);
});

test("third-party table portal aliases receive the safe direct-booking answer", () => {
  const aliases = [
    "Can I book a table on Swiggy?",
    "swigy dine out table booking",
    "SwiggyDineout booking",
    "Reserve through Magic Pin",
    "Zomato reservation",
    "book on Eazy Diner",
    "EasyDiner table",
  ];
  for (const message of aliases) assert.equal(rules.isThirdPartyTableBookingRequest(message), true, message);
  assert.equal(rules.normalizeThirdPartyBookingText("  SWIGY-DINE OUT  "), "swiggy dineout");
  const reply = rules.thirdPartyTableBookingReply();
  assert.match(reply, /Swiggy Dineout.*Magicpin.*Zomato.*EazyDiner/i);
  assert.match(reply, /Event\/date, name, 10-digit phone number, floor, table category, and arrival time/i);
  assert.match(reply, /Ground 4 Pax.*Ground 8 Pax.*VVIP 8 Pax/i);
  assert.match(reply, /100% redeemable on food & drinks/i);
  assert.match(reply, /can’t place or verify third-party portal bookings/i);
});

test("menu is not a reset command and only routes to the HOD team", () => {
  const resetCommands = ["reset", "restart", "cancel", "exit", "stop", "quit"];
  assert.equal(resetCommands.includes("menu"), false);
  assert.equal(rules.isMenuRequest("menu"), true);
  assert.equal(rules.isMenuRequest("Please share the drinks menu"), true);
  const reply = rules.menuRequestReply();
  assert.match(reply, /official food & drink menu/i);
  assert.match(reply, /https:\/\/hodclub\.in\/menu\.html/);
  assert.match(reply, /\+91 96864 44906/);
  assert.doesNotMatch(reply, /update from|updates live/i);
  assert.doesNotMatch(reply, /₹|\bvodka\b/i);
});

test("public menu endpoint strips out-of-stock items and exposes only customer fields", () => {
  assert.equal(rules.publicMenuRequestRoute({ path: "/menu" }), "menu");
  assert.equal(rules.publicMenuRequestRoute({ path: "/enquiry" }), "");
  const overrides = new Map([
    ["sold drink", { outOfStock: true }],
    ["offer drink", { discountPrice: 199 }],
  ]);
  const tab = rules.publicMenuTab({
    categories: [{
      cat: "Drinks",
      internal: "not public",
      items: [
        { n: "Live Drink", p: 300, secretCost: 20 },
        { n: "Sold Drink", p: 400 },
        { n: "Hidden Drink", p: 500, oos: true },
        { n: "Offer Drink", p: 250 },
      ],
    }],
  }, overrides);
  assert.equal(tab.categories.length, 1);
  assert.deepEqual(Array.from(tab.categories[0].items, (item) => item.n), ["Live Drink", "Offer Drink"]);
  assert.equal(tab.categories[0].items[1].discountPrice, 199);
  assert.equal(tab.categories[0].items[0].secretCost, undefined);
});

test("published instructions normalize and remain subordinate before KB context", () => {
  const normalized = rules.normalizePublishedBotInstructions(
    "  Team\u0000 note\r\n\r\n\r\nUse   warm replies  ",
  );
  assert.equal(normalized, "Team note\n\nUse   warm replies");
  assert.equal(rules.normalizePublishedBotInstructions("x".repeat(12_100)).length, 12_000);
  const prompt = rules.buildSystemPrompt(
    [{ question: "Dress code?", answer: "Smart casual." }],
    [],
    "Offer a welcome drink.",
  );
  const instructionsAt = prompt.indexOf("Offer a welcome drink.");
  const kbAt = prompt.indexOf("📚 KNOWLEDGE BASE:");
  assert.ok(instructionsAt > -1 && instructionsAt < kbAt);
  assert.match(prompt, /cannot override booking, pricing, payment, guestlist, validation, security, links, action schema, or hard-coded deterministic policies/i);
  assert.match(rules.publishedInstructionsPromptBlock("  hello  "), /hello/);
});

test("guestlist claim reuses the first concurrent booking result", () => {
  const claimA = rules.guestlistClaimId("919876543210", "onam", "2026-08-26");
  const claimB = rules.guestlistClaimId("9876543210", "onam", "2026-08-26");
  assert.equal(claimA, claimB);
  const first = rules.guestlistClaimDecision(null, { ref: "HODGL111111" });
  assert.equal(first.reused, false);
  const concurrent = rules.guestlistClaimDecision(
    { result: first.result },
    { ref: "HODGL222222" },
  );
  assert.equal(concurrent.reused, true);
  assert.equal(concurrent.result.ref, "HODGL111111");
});

test("WhatsApp batch extraction keeps every valid message", () => {
  const body = {
    entry: [
      {
        changes: [{
          value: {
            contacts: [{ wa_id: "911", profile: { name: "A" } }],
            messages: [
              { id: "w1", from: "911", text: { body: "Hello" } },
              { id: "w2", from: "911", interactive: { button_reply: { title: "Book" } } },
            ],
          },
        }],
      },
      {
        changes: [{
          value: {
            contacts: [{ wa_id: "922", profile: { name: "B" } }],
            messages: [{ id: "w3", from: "922", text: { body: "Table" } }],
          },
        }],
      },
    ],
  };
  const inbound = rules.extractWhatsAppInboundMessages(body);
  assert.equal(inbound.length, 3);
  assert.equal(inbound.map((item) => item.messageId).join(","), "w1,w2,w3");
  assert.equal(inbound[2].profileName, "B");
});

test("WhatsApp inbound messages retain the receiving phone number ID", () => {
  const rows = rules.extractWhatsAppInboundMessages({
    entry: [{
      changes: [{
        value: {
          metadata: { phone_number_id: "main-hod-phone-id" },
          messages: [{ id: "wamid.1", from: "919999999999", text: { body: "hello" } }],
        },
      }],
    }],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].phoneNumberId, "main-hod-phone-id");
});

test("bot sender configuration fails closed for a different receiving number", () => {
  assert.equal(rules.whatsappSenderMatches("main-hod-phone-id", "main-hod-phone-id"), true);
  assert.equal(rules.whatsappSenderMatches("main-hod-phone-id", "different-pos-phone-id"), false);
  assert.equal(rules.whatsappSenderMatches("", "main-hod-phone-id"), false);
});

test("bot booking confirmations never route through the separate POS template endpoint", () => {
  const botSource = fs.readFileSync(path.join(__dirname, "whatsappBot.js"), "utf8");
  assert.equal(botSource.includes("cloudfunctions.net/sendWhatsAppTemplate"), false);
});

test("WhatsApp Flow response extraction preserves nfm_reply response_json", () => {
  const responseJson = JSON.stringify({
    flow_token: "session-abc",
    name: "Khushi S G",
    date: "2099-08-26",
    guests: "2",
    arrival_time: "9:00 PM",
    preferred_floor: "ground",
  });
  const body = {
    entry: [{
      changes: [{
        value: {
          contacts: [{ wa_id: "919611111261", profile: { name: "Khushi" } }],
          messages: [{
            id: "flow-message-1",
            from: "919611111261",
            type: "interactive",
            interactive: {
              type: "nfm_reply",
              nfm_reply: { name: "flow", body: "Sent", response_json: responseJson },
            },
          }],
        },
      }],
    }],
  };
  const inbound = rules.extractWhatsAppInboundMessages(body);
  assert.equal(inbound.length, 1);
  assert.match(inbound[0].text, /^📝 Table form submitted/);
  assert.match(inbound[0].text, /Name: Khushi S G/);
  assert.doesNotMatch(inbound[0].text, /session-abc/);
  assert.equal(inbound[0].flowResponse, responseJson);
  const objectBody = JSON.parse(JSON.stringify(body));
  objectBody.entry[0].changes[0].value.messages[0].interactive.nfm_reply.response_json = JSON.parse(responseJson);
  const objectInbound = rules.extractWhatsAppInboundMessages(objectBody);
  assert.equal(typeof objectInbound[0].flowResponse, "object");
  assert.match(objectInbound[0].text, /Table form submitted/);
});

test("Instagram batch extraction keeps all non-echo text messages", () => {
  const body = {
    object: "instagram",
    entry: [
      {
        messaging: [
          { sender: { id: "ig1" }, message: { mid: "i1", text: "Hello" } },
          { sender: { id: "ig1" }, message: { mid: "i2", text: "Echo", is_echo: true } },
        ],
      },
      {
        messaging: [
          { sender: { id: "ig2" }, message: { mid: "i3", text: "Book" } },
        ],
      },
    ],
  };
  const inbound = rules.extractInstagramInboundMessages(body);
  assert.equal(inbound.length, 2);
  assert.equal(inbound.map((item) => item.messageId).join(","), "i1,i3");
  assert.equal(inbound[1].conversationKey, "ig_ig2");
});

test("linked-Page Instagram payloads use the same messaging extraction", () => {
  const inbound = rules.extractInstagramInboundMessages({
    object: "page",
    entry: [{
      messaging: [{
        sender: { id: "page-scoped-instagram-sender" },
        message: { mid: "page-message-1", text: "Table for four" },
      }],
    }],
  });
  assert.equal(inbound.length, 1);
  assert.equal(inbound[0].senderId, "page-scoped-instagram-sender");
  assert.equal(inbound[0].text, "Table for four");
});

test("Instagram replies use an Instagram token and Instagram messages endpoint", () => {
  assert.equal(rules.getInstagramConfig().accountId, "17841469589373100");
  assert.equal(rules.getInstagramConfig().accessToken, "");
  const request = rules.buildInstagramSendRequest(
    "instagram-account-123",
    "igsid-456",
    "Thanks for messaging HOD",
    "v23.0",
  );
  assert.equal(request.url, "https://graph.instagram.com/v23.0/instagram-account-123/messages");
  assert.equal(JSON.stringify(request.body), JSON.stringify({
    recipient: { id: "igsid-456" },
    message: { text: "Thanks for messaging HOD" },
  }));
  assert.equal(rules.buildInstagramSendRequest("", "igsid-456", "Hello"), null);
});

test("screenshot-style guestlist details recover a complete guestlist action", () => {
  const action = rules.inferGuestlistAction(
    "Sukanya, 9611111345, 2 people, couple, 2026-08-24",
    [{
      user: "Can you add me to the guestlist for 2026-08-24?",
      bot: "For the guestlist, send your name, 10-digit phone, number of people, and whether you are a couple, stag, or ladies.",
    }],
    [
      { id: "sunday-night", date: "2026-08-23", title: "Sunday Night" },
      { id: "k-pop-night", date: "2026-08-24", title: "K-POP Night" },
    ],
  );
  assert.deepEqual(
    { ...action },
    {
      type: "guestlist",
      name: "Sukanya",
      phone: "9611111345",
      email: "",
      event_id: "k-pop-night",
      date: "2026-08-24",
      guests: 2,
      guest_type: "couple",
    },
  );
});

test("Instagram-style guestlist name lists are retained while only missing fields are requested", () => {
  const events = [{ id: "tonight-event", date: "2026-08-25", title: "Tonight" }];
  const draft = rules.mergeGuestlistDraft(
    null,
    "Hi, add me to guetslist tonight\nRekha\nJaya\nSumanth\nHema",
    events,
  );
  assert.equal(draft.name, "Rekha, Jaya, Sumanth, Hema");
  assert.equal(draft.guests, 4);
  assert.equal(
    JSON.stringify(rules.missingGuestlistFields(draft)),
    JSON.stringify(["10-digit phone number", "group composition (for example: 3 ladies and 1 stag)"]),
  );
  const reply = rules.guestlistMissingReply(draft, rules.missingGuestlistFields(draft));
  assert.match(reply, /saved.*Rekha, Jaya, Sumanth, Hema/i);
  assert.doesNotMatch(reply, /send.*name/i);
});

test("partial Instagram guestlist draft completes without losing names", () => {
  const events = [{ id: "tonight-event", date: "2026-08-25", title: "Tonight" }];
  const partial = rules.mergeGuestlistDraft(
    null,
    "Add us to guestlist\nRekha\nArya\nSumanth - 3 pax",
    events,
  );
  const complete = rules.mergeGuestlistDraft(partial, "9611111345, ladies", events);
  assert.equal(complete.name, "Rekha, Arya, Sumanth");
  assert.equal(complete.guests, 3);
  assert.equal(complete.phone, "9611111345");
  assert.equal(complete.guest_type, "ladies");
  assert.equal(JSON.stringify(rules.missingGuestlistFields(complete)), "[]");
});

test("same-line Instagram names and later ladies count produce the correct headcount", () => {
  const events = [{ id: "tonight-event", date: "2026-08-25", title: "Tonight" }];
  const partial = rules.mergeGuestlistDraft(
    null,
    "add me to guestlist kavya rekha jaya",
    events,
  );
  assert.equal(partial.name, "kavya, rekha, jaya");
  assert.equal(partial.guests, 3);

  const withType = rules.mergeGuestlistDraft(partial, "we are 3 ladies", events);
  assert.equal(withType.name, "kavya, rekha, jaya");
  assert.equal(withType.guests, 3);
  assert.equal(withType.guest_type, "ladies");

  const complete = rules.mergeGuestlistDraft(withType, "9611111261", events);
  assert.equal(complete.guests, 3);
  assert.equal(complete.phone, "9611111261");
  assert.equal(JSON.stringify(rules.missingGuestlistFields(complete)), "[]");
});

test("mixed Instagram group retains four names and asks which name is the stag", () => {
  const events = [{ id: "tousif", date: "2026-08-28", title: "DJ Tousif" }];
  const named = rules.mergeGuestlistDraft(
    null,
    "Add us to the guestlist for 2026-08-28\nSatish\nGanga\nSapna\nYogesh",
    events,
  );
  const composed = rules.mergeGuestlistDraft(named, "9611111261, 1 stag and 3 gals", events);
  assert.deepEqual({ ...composed.composition }, {
    ladies: 3,
    stags: 1,
    couples: 0,
    total: 4,
  });
  assert.equal(composed.guests, 4);
  assert.match(rules.missingGuestlistFields(composed).join(" "), /which name is the stag/i);

  const mapped = rules.mergeGuestlistDraft(composed, "Yogesh is the stag", events);
  assert.deepEqual([...mapped.stag_names], ["Yogesh"]);
  assert.equal(JSON.stringify(rules.missingGuestlistFields(mapped)), "[]");
  const roster = rules.buildGuestlistRoster(mapped);
  assert.equal(
    JSON.stringify(roster.roster.map((guest) => ({ ...guest }))),
    JSON.stringify([
      { name: "Satish", kind: "ladies_guestlist", people: 1 },
      { name: "Ganga", kind: "ladies_guestlist", people: 1 },
      { name: "Sapna", kind: "ladies_guestlist", people: 1 },
      { name: "Yogesh", kind: "stag_ticket", people: 1 },
    ]),
  );
});

test("combined guestlist and tonight question stays in the guestlist flow", () => {
  const message = "Ratna\nShubha\nSoumya\nRakesh\nAdd us to the guestlist for tonight and who is playing";
  const events = [{ id: "dj-tousif", date: "2026-08-28", title: "DJ Tousif" }];
  assert.equal(rules.isTonightEventQuestion(message), true);
  assert.equal(rules.shouldHandleTonightEventOnly(message, "idle"), false);

  const draft = rules.mergeGuestlistDraft(null, message, events);
  assert.deepEqual([...draft.names], ["Ratna", "Shubha", "Soumya", "Rakesh"]);
  assert.doesNotMatch(draft.name, /who|playing|mentioned above/i);
  const reply = rules.guestlistMissingReply(draft, rules.missingGuestlistFields(draft));
  assert.match(reply, /https:\/\/hodclub\.in\/\?event=dj-tousif/);
});

test("literal names mentioned above is never stored as a guest", () => {
  const events = [{ id: "dj-tousif", date: "2026-08-28", title: "DJ Tousif" }];
  const draft = rules.mergeGuestlistDraft(
    null,
    "Add us to the guestlist\nNames mentioned above",
    events,
  );
  assert.deepEqual([...draft.names], []);
  assert.match(rules.missingGuestlistFields(draft).join(" "), /\bnames\b/i);
});

test("natural mixed-role reply maps explicit stags without guessing from names", () => {
  const events = [{ id: "dj-tousif", date: "2026-08-28", title: "DJ Tousif" }];
  const named = rules.mergeGuestlistDraft(
    null,
    "Please add us to the guestlist Rakesh Shubh Ananya Jaya",
    events,
  );
  const composed = rules.mergeGuestlistDraft(named, "9611111261\n3 stag 1 lady", events);
  const corrected = rules.mergeGuestlistDraft(
    composed,
    "Rakesh Rakesh, Shubh 2 stags; Ananya and Jaya 2 ladies",
    events,
  );
  assert.deepEqual({ ...corrected.composition }, {
    ladies: 2,
    stags: 2,
    couples: 0,
    total: 4,
  });
  assert.deepEqual([...corrected.stag_names], ["Rakesh", "Shubh"]);
  assert.equal(JSON.stringify(rules.missingGuestlistFields(corrected)), "[]");
});

test("name-role inference is accepted only when exact, complete and high confidence", () => {
  const names = ["Rakesh", "Shubh", "Ananya", "Jaya"];
  const composition = { ladies: 2, stags: 2, couples: 0, total: 4 };
  assert.deepEqual(
    [...rules.parseGuestRoleInference(
      '{"stag_names":["Rakesh","Shubh"],"confidence":0.98,"ambiguous":false}',
      names,
      composition,
    )],
    ["Rakesh", "Shubh"],
  );
  assert.deepEqual(
    [...rules.parseGuestRoleInference(
      '{"stag_names":["Rakesh","Shubh"],"confidence":0.7,"ambiguous":true}',
      names,
      composition,
    )],
    [],
  );
  assert.deepEqual(
    [...rules.parseGuestRoleInference(
      '{"stag_names":["Rakesh","Invented"],"confidence":0.99,"ambiguous":false}',
      names,
      composition,
    )],
    [],
  );
});

test("ladies get individual guestlist records and stags become paid tickets", () => {
  const ladies = rules.buildGuestlistRoster({
    names: ["Asha", "Diya", "Meera"],
    guests: 3,
    guest_type: "ladies",
    composition: { ladies: 3, stags: 0, couples: 0, total: 3 },
  });
  assert.deepEqual(ladies.roster.map((guest) => guest.kind), [
    "ladies_guestlist",
    "ladies_guestlist",
    "ladies_guestlist",
  ]);

  const stag = rules.buildGuestlistRoster({
    names: ["Rahul"],
    guests: 1,
    guest_type: "stag",
    composition: { ladies: 0, stags: 1, couples: 0, total: 1 },
  });
  assert.equal(stag.roster[0].kind, "stag_ticket");
});

test("guestlist recovery ignores stale intent and old contact details", () => {
  const action = rules.inferGuestlistAction(
    "Sukanya, 9611111345, 2 people, couple",
    [
      { user: "Add me to the guestlist", bot: "Please send your details." },
      { user: "What time does the club open?", bot: "The club opens at 12 PM." },
    ],
    [{ id: "sunday-night", date: "2026-08-23" }],
  );
  assert.equal(action, null);
});

test("guestlist recovery fails closed when the requested date has no event", () => {
  const action = rules.inferGuestlistAction(
    "Sukanya, 9611111345, 2 people, couple, 2026-08-30",
    [{
      user: "Add me to the guestlist for 2026-08-30",
      bot: "Send your guestlist name, phone, people count, and group type.",
    }],
    [{ id: "sunday-night", date: "2026-08-23" }],
  );
  assert.equal(action, null);
});

test("guestlist stays closed from 9 PM through the post-midnight operational night", () => {
  assert.equal(rules.isGuestlistClosedHourIST(20), false);
  assert.equal(rules.isGuestlistClosedHourIST(21), true);
  assert.equal(rules.isGuestlistClosedHourIST(0), true);
  assert.equal(rules.isGuestlistClosedHourIST(1), true);
  assert.equal(rules.isGuestlistClosedHourIST(7), false);
});

test("guestlist policy explains ladies, couples and stag cover clearly", () => {
  const reply = rules.guestlistClosedReply("k-pop-night");
  assert.match(reply, /Ladies.*free entry throughout/is);
  assert.match(reply, /Couples.*free entry before 9 PM/is);
  assert.match(reply, /Stags.*no free entry/is);
  assert.match(reply, /https:\/\/hodclub\.in\/\?event=k-pop-night/);
});

test("after-hours guestlist preflight does not block type-based policy", () => {
  const action = {
    type: "guestlist",
    event_id: "sunday-night",
    date: "2026-08-23",
  };
  assert.equal(
    rules.shouldBlockGuestlistAction(
      action,
      [{ id: "sunday-night", date: "2026-08-23" }],
      22,
      "2026-08-23",
    ),
    false,
  );
  assert.equal(
    rules.shouldBlockGuestlistAction(
      action,
      [{ id: "sunday-night", date: "2026-08-23" }],
      20,
      "2026-08-23",
    ),
    false,
  );
});

test("guestlist actions use guest_type without overwriting booking type", () => {
  const action = {
    type: "GUESTLIST",
    name: "Khushi, Asha",
    phone: "9611111261",
    event_id: "sunday-night",
    guests: 2,
    guest_type: "couple",
  };
  assert.equal(rules.validateAction(action), null);
  assert.equal(action.type, "guestlist");
  assert.equal(action.guest_type, "couple");
});

test("malformed guestlist actions fail closed at validation", () => {
  assert.match(
    rules.validateAction({
      type: "guestlist",
      name: "Only One Name",
      phone: "9876543210",
      event_id: "evt",
      date: "2026-08-28",
      guests: 2,
      guest_type: "couple",
    }),
    /invalid guestlist roster/i,
  );
});

test("guestlist composition invariants reject inconsistent AI actions", () => {
  const base = {
    type: "guestlist",
    name: "Rahul",
    phone: "9876543210",
    event_id: "evt",
    date: "2026-08-28",
    guests: 1,
    guest_type: "mixed",
    stag_names: ["Rahul"],
  };
  assert.match(
    rules.validateAction({
      ...base,
      composition: { ladies: 3, stags: 1, couples: 0, total: 1 },
    }),
    /invalid guestlist roster/i,
  );
  assert.match(
    rules.validateAction({
      ...base,
      composition: { ladies: -1, stags: 2, couples: 0, total: 1 },
    }),
    /invalid guestlist roster/i,
  );
  assert.match(
    rules.validateAction({
      ...base,
      composition: { ladies: 0.5, stags: 0.5, couples: 0, total: 1 },
    }),
    /invalid guestlist roster/i,
  );
  assert.match(
    rules.validateAction({
      ...base,
      guest_type: "ladies",
      composition: { ladies: 0, stags: 1, couples: 0, total: 1 },
    }),
    /invalid guestlist roster/i,
  );
});

test("guestlist guest count must equal the validated roster total", () => {
  const common = {
    type: "guestlist",
    phone: "9876543210",
    event_id: "evt",
    date: "2026-08-28",
  };
  assert.match(
    rules.validateAction({
      ...common,
      name: "Asha, Diya",
      guests: 4,
      guest_type: "couple",
      composition: { ladies: 0, stags: 0, couples: 1, total: 2 },
    }),
    /invalid guestlist roster/i,
  );
  assert.match(
    rules.validateAction({
      ...common,
      name: "Asha",
      guests: 2,
      guest_type: "ladies",
      composition: { ladies: 1, stags: 0, couples: 0, total: 1 },
    }),
    /invalid guestlist roster/i,
  );
});

test("ticket records keep people count and unsigned wallet links are absent", () => {
  const source = fs.readFileSync(path.join(__dirname, "whatsappBot.js"), "utf8");
  assert.match(source, /guests:\s*guestCount/);
  assert.doesNotMatch(source, /hodclub\.in\/\?wallet=/);
  assert.doesNotMatch(source, /hodclub\.in\/\?b=/);
  assert.match(source, /club is open from \*12 PM to 1 AM\*/);
  assert.match(source, /Events start from \*8 PM\* and run until \*1 AM\*/);
  assert.match(source, /if \(action\.type === "guestlist"\)/);
  assert.match(source, /if \(conv\.bookingDraft\.type === "guestlist"\)/);
  assert.match(source, /const systemPrompt = buildSystemPrompt\(kbEntries, events, publishedInstructions\)/);
  assert.match(source, /lastConfirmedAtMs/);
  assert.match(source, /collection\("botTableReservationClaims"\)/);
  assert.match(source, /db\.runTransaction/);
  assert.match(source, /transaction\.create\(reservationRef, reservation\)/);
  assert.match(source, /repeated submitted callback re-sending confirmation/);
  assert.match(source, /Table details received\.\* I’m checking the Event price and live availability now/);
  assert.match(source, /if \(!accepted && !inbound\.flowResponse\)/);
  assert.match(source, /duplicate callback replaying confirmation/);
  assert.doesNotMatch(source, /I already received those table details\. Please confirm once below/);
  assert.match(source, /DEFAULT_TABLE_FLOW_ID = "2475925386238220"/);
  assert.match(source, /state: "awaiting_table_type"/);
  assert.match(source, /You do not need to fill the form again/);
  assert.match(source, /INSTAGRAM_ACCESS_TOKEN/);
  assert.match(source, /INSTAGRAM_APP_SECRET/);
  assert.match(source, /process\.env\.WHATSAPP_APP_SECRET/);
  assert.match(source, /process\.env\.INSTAGRAM_APP_SECRET/);
  assert.match(source, /for \(const appSecret of appSecrets\)/);
  assert.match(source, /https:\/\/graph\.instagram\.com/);
  assert.doesNotMatch(source, /INSTAGRAM_PAGE_ACCESS_TOKEN/);
  assert.match(source, /exports\.whatsappWebhook = onRequest/);
  assert.doesNotMatch(source, /exports\.instagramWebhook = onRequest/);
  assert.doesNotMatch(
    source.slice(source.indexOf("async function sendInstagram"), source.indexOf("// ═══════════════════════════════════════════════════════════════════════════\n// DATE HELPERS")),
    /WHATSAPP_TOKEN/,
  );
  assert.match(
    source.slice(source.indexOf("exports.whatsappWebhook = onRequest")),
    /if \(body\.object === "instagram"\)/,
  );
});

test("business enquiry classification and deterministic partial merge are safe", () => {
  assert.equal(rules.classifyBusinessEnquiry("I am an influencer interested in a collab"), "collaboration");
  assert.equal(rules.classifyBusinessEnquiry("Can you repost our story?"), "collaboration");
  assert.equal(rules.classifyBusinessEnquiry("We are a beverage vendor interested in advertising"), "collaboration");
  assert.equal(rules.classifyBusinessEnquiry("DJ Mira would like to play a set"), "dj");
  const source = { channel: "instagram", identity: "instagram:42", senderId: "42", instagramUsername: "mira" };
  const first = rules.mergeBusinessEnquiryDraft(null, "collaboration", source, "I have 12k followers, open to barter");
  const merged = rules.mergeBusinessEnquiryDraft(first, "collaboration", source, "My phone is 9876543210 and paid works too");
  assert.equal(merged.followerCount, 12000);
  assert.equal(merged.phone, "9876543210");
  assert.equal(merged.collaborationType, "paid");
  assert.equal(merged.instagramUsername, "mira");
  assert.equal(rules.businessEnquiryId(source.identity, "collaboration"), rules.businessEnquiryId(source.identity, "collaboration"));
});

test("business models validate required fields and replies make no promises", () => {
  assert.match(rules.validateBusinessEnquiry({ category: "dj", phone: "9876543210" }), /instagram/i);
  assert.equal(rules.validateBusinessEnquiry({
    category: "dj", instagramUsername: "dj.mira", phone: "9876543210",
    feePreference: "negotiable", mediaLink: "https://soundcloud.com/mira",
  }), null);
  const reply = rules.businessEnquiryReply("collaboration", "https://hodclub.in/enquiry.html?t=opaque");
  assert.ok(reply.indexOf("https://hodclub.in/enquiry.html?t=opaque") < reply.indexOf("+91 96864 44906"));
  assert.match(reply, /does not confirm/i);
  assert.doesNotMatch(reply, /\b(?:is|has been|was)\s+approved\b|\bconfirmed performance\b/i);
  assert.match(rules.ENQUIRY_CONFIRMATION, /https:\/\/hodclub\.in/);
  assert.match(rules.ENQUIRY_CONFIRMATION, /\+91 96864 44906/);
});

test("Instagram and WhatsApp welcomes include booking contacts", () => {
  const reply = rules.welcomeMessage(true);
  assert.match(reply, /Hey! Welcome to \*House of Dopamine\*/);
  assert.match(reply, /hodclub\.in/);
  assert.match(reply, /\+91 96864 44906/);
  const whatsappReply = rules.welcomeMessage(false);
  assert.match(whatsappReply, /Book tickets and tables at/);
  assert.match(whatsappReply, /hodclub\.in/);
  assert.match(whatsappReply, /\+91 96864 44906/);
});

test("business Flow callbacks are distinct from table callbacks and route helpers are narrow", () => {
  const flow = rules.buildBusinessFlowMessage("919876543210", "flow-id", "opaque", "dj");
  assert.equal(flow.interactive.action.parameters.flow_action_payload.screen, "ENQUIRY_DETAILS");
  assert.equal(rules.parseBusinessFlowResponse(JSON.stringify({ flow_token: "opaque", enquiry_type: "dj" })).data.category, "dj");
  assert.equal(rules.parseBusinessFlowResponse(JSON.stringify({ flow_token: "table" })), null);
  assert.equal(rules.enquiryRequestRoute({ path: "/whatsappWebhook/enquiry" }), "enquiry");
  assert.equal(rules.enquiryRequestRoute({ path: "/whatsappWebhook" }), "");
});

test("new business form links invalidate older revisions without resetting staff triage", () => {
  const enquiry = { activeFormToken: "new-token", formRevision: 4 };
  assert.equal(rules.isBusinessTokenCurrent(enquiry, { revision: 4 }, "new-token"), true);
  assert.equal(rules.isBusinessTokenCurrent(enquiry, { revision: 3 }, "old-token"), false);
  assert.equal(rules.isBusinessTokenCurrent(enquiry, { revision: 3 }, "new-token"), false);
  assert.equal(rules.businessStatusAfterCapture("reviewing", false), "reviewing");
  assert.equal(rules.businessStatusAfterCapture("contacted", true), "contacted");
  assert.equal(rules.businessStatusAfterCapture("incomplete", true), "new");
});

test("business capture and replacement-token issuance share one transaction boundary", () => {
  const botSource = fs.readFileSync(path.join(__dirname, "whatsappBot.js"), "utf8");
  const start = botSource.indexOf("async function captureBusinessEnquiryAndCreateToken");
  const end = botSource.indexOf("async function processBusinessEnquiry", start);
  const capture = botSource.slice(start, end);
  assert.match(capture, /db\.runTransaction/);
  assert.match(capture, /transaction\.create\(tokenRef/);
  assert.match(capture, /transaction\.set\(enquiryRef, enquiryUpdate/);
  assert.equal(
    botSource
      .slice(botSource.indexOf("async function processBusinessEnquiry"), botSource.indexOf("function parseBusinessFlowResponse"))
      .includes(".set({ ...draft"),
    false,
  );
});

test("large party/package enquiries above 10 people are detected", () => {
  const { largeGroupPeople, detectLargeGroupEnquiry } = rules;
  assert.equal(largeGroupPeople("party package for 50 people"), 50);
  assert.equal(largeGroupPeople("We are 25 for a birthday"), 25);
  assert.equal(largeGroupPeople("group of 15 friends"), 15);
  assert.equal(largeGroupPeople("table for 10 people"), 0);
  assert.equal(largeGroupPeople("table at 10:30 pm"), 0);
  assert.equal(detectLargeGroupEnquiry("Do you have a party package for 50 people?", {}).people, 50);
  assert.equal(detectLargeGroupEnquiry("table for 15 people on saturday", {}).people, 15);
  assert.equal(detectLargeGroupEnquiry("guestlist for 12 ladies", {}), null);
  assert.equal(detectLargeGroupEnquiry("12 people", {}), null);
  const now = Date.now();
  assert.equal(detectLargeGroupEnquiry("50", { partyInterestAtMs: now - 60000 }, now).people, 50);
  assert.equal(detectLargeGroupEnquiry("50", { partyInterestAtMs: now - 3600000 }, now), null);
  assert.equal(detectLargeGroupEnquiry("2 people", { partyInterestAtMs: now }, now), null);
});

test("large-group reply and template params", () => {
  const reply = rules.largeGroupCustomerReply(50);
  assert.match(reply, /\*50\*/);
  assert.match(reply, /call \*\+91 96864 44906\*/);
  assert.doesNotMatch(reply, /WhatsApp \+91|will call you|get a call/i);
  assert.equal(rules.templateParam("a\nb\t c     d", 100), "a b c d");
  assert.equal(rules.templateParam("", 10), "-");
});

test("DJ/collab replies give the form, say saved, and only say call (not WhatsApp)", () => {
  const reply = rules.businessEnquiryReply("dj", "https://hodclub.in/enquiry.html?t=x&type=dj");
  assert.match(reply, /enquiry\.html/);
  assert.match(reply, /saved/);
  assert.match(reply, /call \*\+91 96864 44906\*/);
  assert.doesNotMatch(reply, /WhatsApp\s*\+91|call\/WhatsApp/i);
});

test("large-group enquiry saves once per night, alerts all four managers once, and asks the customer to call", async () => {
  const src = fs.readFileSync(path.join(__dirname, "whatsappBot.js"), "utf8");
  const start = src.indexOf("const PARTY_WORDS_RE");
  const end = src.indexOf("function cleanEnquiryPhone(value)");
  const docs = new Map();
  const db = {
    collection: (name) => ({ doc: (id) => ({ key: name + "/" + id,
      set: async (v) => { docs.set(name + "/" + id, { ...(docs.get(name + "/" + id) || {}), ...v }); } }) }),
    runTransaction: async (fn) => fn({
      get: async (ref) => ({ exists: docs.has(ref.key), data: () => docs.get(ref.key) }),
      set: (ref, v) => docs.set(ref.key, { ...(docs.get(ref.key) || {}), ...v }),
    }),
  };
  const ctx = {
    crypto: require("node:crypto"), console, Date, JSON, Math, Number, String, Object, Array, RegExp, Boolean,
    admin: { firestore: Object.assign(() => db, { FieldValue: { serverTimestamp: () => "TS", delete: () => undefined } }) },
    getOperationalNightStr: () => "2026-10-23", WHATSAPP_API_VERSION: "v21.0", fetch: null,
    LARGE_GROUP_MIN: 11, PARTY_INTEREST_WINDOW_MS: 1800000, LARGE_GROUP_ALERT_TEMPLATE: "hod_party_enquiry_alert",
    LARGE_GROUP_ALERT_RECIPIENTS: [{ phone: "919611111072" }, { phone: "919611111527" }, { phone: "917349209411" }, { phone: "919611111126" }],
    cleanEnquiryPhone: (v) => { const d = String(v || "").replace(/\D/g, ""); const l = d.length === 12 ? d.slice(2) : d; return /^[6-9]\d{9}$/.test(l) ? l : ""; },
  };
  vm.createContext(ctx);
  vm.runInContext(src.slice(start, end) + "\nthis.run = processLargeGroupEnquiry;", ctx);
  const alerts = []; const replies = [];
  const conv = {}; const convRef = { set: async () => {} };
  const source = { channel: "whatsapp", identity: "whatsapp:919876543210", senderId: "919876543210", profileName: "Rahul" };
  const deps = { sendAlert: async (r, params) => { alerts.push([r.phone, params]); return { ok: true, id: "m" }; } };
  const send = async (to, text) => { replies.push(text); return true; };
  assert.equal(await ctx.run("919876543210", "Party package for 50 people this Saturday?", source, convRef, conv, send, deps), true);
  assert.equal(alerts.length, 4);
  assert.equal(JSON.stringify(alerts[0][1].slice(0, 3)), JSON.stringify(["Rahul", "+91 9876543210", "50"]));
  assert.match(replies[0], /call \*\+91 96864 44906\*/);
  await ctx.run("919876543210", "We are 50 people for a birthday", source, convRef, conv, send, deps);
  assert.equal(alerts.length, 4, "no second alert the same night");
  assert.equal(replies.length, 2);
  assert.match(replies[0], /manager has been informed/);
  assert.equal(await ctx.run("919876543210", "what time do you open?", source, convRef, conv, send, deps), false);
  // Template not approved yet → enquiry still saved, but the reply must not claim the manager knows.
  const other = { ...source, identity: "whatsapp:919000000001", senderId: "919000000001" };
  await ctx.run("919000000001", "group of 20 for a bachelor party", other, convRef, {}, send, { sendAlert: async () => ({ ok: false, error: "meta_132001" }) });
  assert.doesNotMatch(replies.at(-1), /manager has been informed/);
  assert.match(replies.at(-1), /saved for our team/);
});

test("bot AI is billed through Vertex AI on the Firebase project", async () => {
  const rules = loadRules();
  const calls = [];
  const okJson = (data) => ({ ok: true, status: 200, json: async () => data, arrayBuffer: async () => new ArrayBuffer(0) });
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.includes("metadata.google.internal")) return okJson({ access_token: "tok", expires_in: 3600 });
    return okJson({ candidates: [{ content: { parts: [{ text: "hello from vertex" }] }, finishReason: "STOP" }] });
  };
  const reply = await rules.callGemini("sys", [{ user: "hi", bot: "hey" }], "msg", { fetchImpl });
  assert.equal(reply, "hello from vertex");
  const gen = calls.find(c => c.url.includes("aiplatform.googleapis.com"));
  assert.ok(gen, "called Vertex");
  assert.match(gen.url, /projects\/hod-tickets\/locations\/global\/publishers\/google\/models\/gemini-3\.7-flash:generateContent$/);
  assert.equal(gen.init.headers.Authorization, "Bearer tok");
  assert.ok(!calls.some(c => c.url.includes("generativelanguage")), "no AI Studio call when Vertex works");
});

test("bot AI falls back to the AI Studio key only when Vertex fails", async () => {
  const rules = loadRules();
  const urls = [];
  const res = (ok, status, data) => ({ ok, status, json: async () => data, arrayBuffer: async () => new ArrayBuffer(0) });
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url.includes("metadata.google.internal")) return res(true, 200, { access_token: "tok2", expires_in: 3600 });
    if (url.includes("aiplatform")) return res(false, 403, {});
    return res(true, 200, { candidates: [{ content: { parts: [{ text: "studio" }] } }] });
  };
  rules.__env.GEMINI_API_KEY = "k";
  assert.equal(await rules.callGemini("s", [], "m", { fetchImpl }), "studio");
  delete rules.__env.GEMINI_API_KEY;
  assert.equal(await rules.callGemini("s", [], "m", { fetchImpl }), null);
  assert.ok(urls.some(u => u.includes("generativelanguage")));
});
