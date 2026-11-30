var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// <stdin>
var stdin_exports = {};
__export(stdin_exports, {
  GST_NIGHT_SCHEMA: () => GST_NIGHT_SCHEMA,
  calculateTargetNight: () => calculateTargetNight,
  fetchGstRange: () => fetchGstRange,
  getBillKotPrintsByRange: () => getBillKotPrintsByRange,
  regNight: () => regNight
});
module.exports = __toCommonJS(stdin_exports);

// <define:import.meta.env>
var define_import_meta_env_default = {};

// target:sdk
var admin = require("firebase-admin/firestore");
var Timestamp = admin.Timestamp;
var collection = (db2, p) => db2.collection(p);
var where = (...a) => (q) => q.where(...a);
var orderBy = (...a) => (q) => q.orderBy(...a);
var limit = (n) => (q) => q.limit(n);
var query = (q, ...cs) => cs.reduce((r, c) => c(r), q);
var wrap = (s) => ({ metadata: { fromCache: false, hasPendingWrites: false }, docs: s.docs.map((d) => ({ ...d, metadata: { fromCache: false, hasPendingWrites: false }, data: () => d.data(), id: d.id, exists: () => d.exists })), size: s.size, empty: s.empty, forEach: (fn) => s.forEach((d) => fn({ id: d.id, data: () => d.data() })) });
var getDocs = async (q) => wrap(await q.get());
var getDocsFromServer = getDocs;
var onIdTokenChanged = (...args) => {
  throw new Error("Unsupported accounting SDK operation: onIdTokenChanged");
};

// target:db
var db = require("firebase-admin/firestore").getFirestore();
var auth = { currentUser: null };
var authReady = Promise.resolve();

// artifacts/pos-system/src/lib/utils-pos.ts
function getOperationalNightStr(now = /* @__PURE__ */ new Date()) {
  const shifted = new Date(now.getTime() - 7 * 60 * 60 * 1e3);
  return shifted.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

// artifacts/pos-system/src/lib/staff-auth.ts
var env = define_import_meta_env_default;
var STAFF_AUTH_ENABLED = env?.DEV !== true || env?.VITE_STAFF_AUTH === "1";

// artifacts/pos-system/src/lib/hod-events-recent.ts
var DEFAULT_RETRY_DELAYS_MS = [250, 750, 2e3];
var DEFAULT_MAX_RETRIES = DEFAULT_RETRY_DELAYS_MS.length;
function noop() {
}
function createRecentEventsFeed(options) {
  const entries = /* @__PURE__ */ new Map();
  const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? DEFAULT_MAX_RETRIES));
  const retryDelays = options.retryDelaysMs?.length ? options.retryDelaysMs.map((delay) => Math.max(0, delay)) : DEFAULT_RETRY_DELAYS_MS;
  const setTimer = options.setTimeout ?? ((callback, delay) => setTimeout(callback, delay));
  const clearTimer = options.clearTimeout ?? ((timer) => clearTimeout(timer));
  const callData = (entry, value) => {
    if (entry.stopped || entries.get(entry.key) !== entry) return;
    entry.subscribers.forEach((subscriber) => {
      try {
        subscriber.onData(value);
      } catch (error) {
        console.warn("[hod-events-recent] data subscriber threw", error);
      }
    });
  };
  const callStatus = (entry, status) => {
    if (entry.stopped || entries.get(entry.key) !== entry) return;
    entry.status = status;
    entry.subscribers.forEach((subscriber) => {
      if (!subscriber.onStatus) return;
      try {
        subscriber.onStatus(status);
      } catch (error) {
        console.warn("[hod-events-recent] status subscriber threw", error);
      }
    });
  };
  const clearData = (entry) => {
    entry.hasData = false;
    entry.lastData = void 0;
    callData(entry, options.emptyValue());
  };
  const isCurrent = (entry, generation, identity) => !entry.stopped && entries.get(entry.key) === entry && entry.generation === generation && entry.identity === identity && !!identity && options.getAuthIdentity() === identity && entry.subscribers.size > 0;
  const stopQuery = (entry) => {
    const unsubscribe2 = entry.queryUnsubscribe;
    entry.queryUnsubscribe = null;
    if (unsubscribe2) {
      try {
        unsubscribe2();
      } catch {
      }
    }
  };
  const stopRetryTimer = (entry) => {
    const timer = entry.retryTimer;
    entry.retryTimer = null;
    if (timer !== null) {
      try {
        clearTimer(timer);
      } catch {
      }
    }
  };
  const retry = (entry) => {
    if (entry.stopped || entries.get(entry.key) !== entry || entry.subscribers.size === 0) return;
    entry.generation += 1;
    entry.retryCount = 0;
    stopQuery(entry);
    stopRetryTimer(entry);
    clearData(entry);
    const identity = options.getAuthIdentity();
    entry.identity = identity;
    if (!identity) {
      callStatus(entry, {
        state: "error",
        code: "auth-required",
        message: "Event access needs a signed-in staff session. Sign in again, then retry.",
        authRequired: true,
        retry: () => retry(entry)
      });
      return;
    }
    callStatus(entry, { state: "loading", message: "Loading events\u2026", retry: () => retry(entry) });
    start(entry, entry.generation, identity);
  };
  const sanitizedError = (error) => {
    const code = String(error?.code || "").toLowerCase();
    const authRequired = code === "permission-denied" || code === "unauthenticated" || code === "auth/invalid-user-token" || code === "auth/user-token-expired";
    if (authRequired) {
      return {
        code: "auth-required",
        message: "Event access was denied. Sign in again, then retry.",
        authRequired: true
      };
    }
    return {
      code: "events-unavailable",
      message: "Events could not be loaded. Check the connection and retry.",
      authRequired: false
    };
  };
  const handleError = (entry, generation, identity, error) => {
    if (!isCurrent(entry, generation, identity)) return;
    entry.generation += 1;
    stopQuery(entry);
    clearData(entry);
    const clean = sanitizedError(error);
    if (clean.authRequired) {
      callStatus(entry, {
        state: "error",
        ...clean,
        retry: () => retry(entry)
      });
      return;
    }
    entry.retryCount += 1;
    if (entry.retryCount <= maxRetries) {
      const delay = retryDelays[Math.min(entry.retryCount - 1, retryDelays.length - 1)] ?? 0;
      callStatus(entry, {
        state: "loading",
        message: `Retrying events\u2026 (${entry.retryCount}/${maxRetries})`,
        retry: () => retry(entry)
      });
      const retryGeneration = entry.generation;
      const retryIdentity = identity;
      if (!retryIdentity) return;
      entry.retryTimer = setTimer(() => {
        entry.retryTimer = null;
        if (!isCurrent(entry, retryGeneration, retryIdentity)) return;
        start(entry, retryGeneration, retryIdentity);
      }, delay);
      return;
    }
    callStatus(entry, {
      state: "error",
      ...clean,
      retry: () => retry(entry)
    });
  };
  const start = (entry, generation, identity) => {
    if (!isCurrent(entry, generation, identity)) return;
    stopQuery(entry);
    entry.queryStarted = true;
    try {
      const unsubscribe2 = entry.startQuery(
        entry.key,
        (value) => {
          const currentIdentity = options.getAuthIdentity();
          if (currentIdentity !== identity) {
            if (entry.identity !== currentIdentity) handleAuth(entry, currentIdentity);
            return;
          }
          if (!isCurrent(entry, generation, identity)) return;
          entry.retryCount = 0;
          entry.hasData = true;
          entry.lastData = value;
          callData(entry, value);
          callStatus(entry, {
            state: "live",
            empty: options.isEmpty(value),
            retry: () => retry(entry)
          });
        },
        (error) => {
          const currentIdentity = options.getAuthIdentity();
          if (currentIdentity !== identity) {
            if (entry.identity !== currentIdentity) handleAuth(entry, currentIdentity);
            return;
          }
          handleError(entry, generation, identity, error);
        }
      );
      if (!isCurrent(entry, generation, identity)) {
        try {
          unsubscribe2();
        } catch {
        }
        return;
      }
      entry.queryUnsubscribe = unsubscribe2 || noop;
    } catch (error) {
      handleError(entry, generation, identity, error);
    }
  };
  const startAfterAuthReady = async (entry) => {
    const generation = entry.generation;
    try {
      await (options.waitForAuth?.() ?? Promise.resolve());
    } catch {
    }
    if (entry.stopped || entries.get(entry.key) !== entry || entry.generation !== generation) return;
    const identity = options.getAuthIdentity();
    entry.identity = identity;
    if (!identity) {
      clearData(entry);
      callStatus(entry, {
        state: "error",
        code: "auth-required",
        message: "Event access needs a signed-in staff session. Sign in again, then retry.",
        authRequired: true,
        retry: () => retry(entry)
      });
      return;
    }
    callStatus(entry, { state: "loading", message: "Loading events\u2026", retry: () => retry(entry) });
    start(entry, generation, identity);
  };
  const handleAuth = (entry, identity) => {
    if (entry.stopped || entries.get(entry.key) !== entry) return;
    if (!entry.authObserved) {
      const previousIdentity = entry.identity;
      entry.authObserved = true;
      if (entry.queryStarted && previousIdentity !== identity) {
        entry.generation += 1;
        entry.retryCount = 0;
        stopQuery(entry);
        stopRetryTimer(entry);
        clearData(entry);
        entry.identity = identity;
        if (!identity) {
          callStatus(entry, {
            state: "error",
            code: "auth-required",
            message: "Event access needs a signed-in staff session. Sign in again, then retry.",
            authRequired: true,
            retry: () => retry(entry)
          });
          return;
        }
        callStatus(entry, {
          state: "loading",
          message: "Refreshing events\u2026",
          authTransition: true,
          retry: () => retry(entry)
        });
        start(entry, entry.generation, identity);
        return;
      }
      entry.identity = identity;
      if (!identity) {
        clearData(entry);
        callStatus(entry, {
          state: "error",
          code: "auth-required",
          message: "Event access needs a signed-in staff session. Sign in again, then retry.",
          authRequired: true,
          retry: () => retry(entry)
        });
      }
      return;
    }
    entry.generation += 1;
    entry.retryCount = 0;
    const authTransition = entry.identity !== identity;
    stopQuery(entry);
    stopRetryTimer(entry);
    clearData(entry);
    entry.identity = identity;
    if (!identity) {
      callStatus(entry, {
        state: "error",
        code: "auth-required",
        message: "Event access needs a signed-in staff session. Sign in again, then retry.",
        authRequired: true,
        retry: () => retry(entry)
      });
      return;
    }
    callStatus(entry, {
      state: "loading",
      message: "Refreshing events\u2026",
      authTransition,
      retry: () => retry(entry)
    });
    start(entry, entry.generation, identity);
  };
  const unsubscribe = (entry, subscriber) => {
    if (entry.stopped || entries.get(entry.key) !== entry) return;
    entry.subscribers.delete(subscriber);
    if (entry.subscribers.size > 0) return;
    entry.stopped = true;
    entry.generation += 1;
    stopQuery(entry);
    stopRetryTimer(entry);
    if (entry.authUnsubscribe) {
      try {
        entry.authUnsubscribe();
      } catch {
      }
      entry.authUnsubscribe = null;
    }
    entries.delete(entry.key);
  };
  return {
    subscribe(key, startQuery, onData, onStatus) {
      let entry = entries.get(key);
      if (!entry) {
        entry = {
          key,
          startQuery,
          subscribers: /* @__PURE__ */ new Set(),
          identity: options.getAuthIdentity(),
          generation: 0,
          retryCount: 0,
          queryUnsubscribe: null,
          retryTimer: null,
          authUnsubscribe: null,
          stopped: false,
          authObserved: false,
          queryStarted: false,
          hasData: false,
          lastData: void 0,
          status: {
            state: "loading",
            message: "Loading events\u2026",
            retry: noop
          }
        };
        entries.set(key, entry);
        try {
          entry.authUnsubscribe = options.subscribeAuth((identity) => handleAuth(entry, identity));
        } catch {
        }
        void startAfterAuthReady(entry);
      }
      const subscriber = { onData, onStatus };
      entry.subscribers.add(subscriber);
      const currentIdentity = options.getAuthIdentity();
      if (entry.identity !== currentIdentity) {
        if (entry.authObserved) {
          handleAuth(entry, currentIdentity);
        } else {
          clearData(entry);
          entry.identity = currentIdentity;
        }
      }
      if (entry.hasData) {
        try {
          onData(entry.lastData);
        } catch (error) {
          console.warn("[hod-events-recent] replay data subscriber threw", error);
        }
      }
      if (onStatus) {
        try {
          onStatus(entry.status);
        } catch (error) {
          console.warn("[hod-events-recent] replay status subscriber threw", error);
        }
      }
      return () => unsubscribe(entry, subscriber);
    }
  };
}

// artifacts/pos-system/src/lib/tables-config.ts
var GROUND_TABLES = [
  { id: "C1", name: "C 1", capacity: 4, section: "ground", shape: "round" },
  { id: "C2", name: "C 2", capacity: 4, section: "ground", shape: "round" },
  { id: "C3", name: "C 3", capacity: 4, section: "ground", shape: "round" },
  { id: "C4", name: "C 4", capacity: 4, section: "ground", shape: "round" },
  { id: "C5", name: "C 5", capacity: 4, section: "ground", shape: "round" },
  { id: "C6", name: "C 6", capacity: 4, section: "ground", shape: "round" },
  { id: "CSQ1", name: "Square Table", capacity: 8, section: "ground", shape: "rect" },
  { id: "CVIP1", name: "CVIP 1", capacity: 8, section: "ground-vvip", isVIP: true, shape: "rect" },
  { id: "CVIP2", name: "CVIP 2", capacity: 8, section: "ground-vvip", isVIP: true, shape: "rect" }
];
var DINING_TABLES = [
  { id: "FD1", name: "FD 1", capacity: 4, section: "dining" },
  { id: "FD2", name: "FD 2", capacity: 4, section: "dining" },
  { id: "FD3", name: "FD 3", capacity: 4, section: "dining" },
  { id: "FD4", name: "FD 4", capacity: 6, section: "dining" },
  { id: "FD5", name: "FD 5", capacity: 4, section: "dining" },
  { id: "FD6", name: "FD 6", capacity: 4, section: "dining" },
  { id: "FD7", name: "FD 7", capacity: 6, section: "dining" },
  { id: "FD8", name: "FD 8", capacity: 4, section: "dining" },
  { id: "FD9", name: "FD 9", capacity: 4, section: "dining" },
  { id: "FD10", name: "FD 10", capacity: 6, section: "dining" },
  { id: "FD11", name: "FD 11", capacity: 4, section: "dining" },
  { id: "FD12", name: "FD 12", capacity: 4, section: "dining" },
  { id: "FD13", name: "FD 13", capacity: 4, section: "dining" },
  { id: "FD14", name: "FD 14", capacity: 6, section: "dining" },
  { id: "FD15", name: "FD 15", capacity: 4, section: "dining" },
  { id: "FD16", name: "FD 16", capacity: 4, section: "dining" },
  { id: "FD17", name: "FD 17", capacity: 6, section: "dining" },
  { id: "FD18", name: "FD 18", capacity: 8, section: "dining" }
];
var SMOKING_TABLES = [
  { id: "SMK1", name: "SMK 1", capacity: 4, section: "smoking" },
  { id: "SMK2", name: "SMK 2", capacity: 4, section: "smoking" },
  { id: "SMK3", name: "SMK 3", capacity: 4, section: "smoking" },
  { id: "SMK4", name: "SMK 4", capacity: 4, section: "smoking" },
  { id: "SMK5", name: "SMK 5", capacity: 6, section: "smoking" },
  { id: "SMK6", name: "SMK 6", capacity: 4, section: "smoking" },
  { id: "SMK7", name: "SMK 7", capacity: 4, section: "smoking" },
  { id: "SMK8", name: "SMK 8", capacity: 6, section: "smoking" }
];
var ROOFTOP_TABLES = [
  { id: "T1", name: "T 1", capacity: 4, section: "rooftop" },
  { id: "T2", name: "T 2", capacity: 4, section: "rooftop" },
  { id: "T3", name: "T 3", capacity: 4, section: "rooftop" },
  { id: "T4", name: "T 4", capacity: 6, section: "rooftop" },
  { id: "T5", name: "T 5", capacity: 4, section: "rooftop" },
  { id: "T6", name: "T 6", capacity: 4, section: "rooftop" },
  { id: "T7", name: "T 7", capacity: 6, section: "rooftop" },
  { id: "T8", name: "T 8", capacity: 4, section: "rooftop" },
  { id: "T9", name: "T 9", capacity: 4, section: "rooftop" },
  { id: "T10", name: "T 10", capacity: 6, section: "rooftop" },
  { id: "T11", name: "T 11", capacity: 8, section: "rooftop" },
  { id: "TVIP1", name: "VIP 1", capacity: 6, section: "rooftop-vip", isVIP: true },
  { id: "TVIP2", name: "VIP 2", capacity: 6, section: "rooftop-vip", isVIP: true },
  { id: "TVIP3", name: "VIP 3", capacity: 6, section: "rooftop-vip", isVIP: true },
  { id: "TVIP4", name: "VIP 4", capacity: 8, section: "rooftop-vip", isVIP: true },
  { id: "TVIP5", name: "VIP 5", capacity: 6, section: "rooftop-vip", isVIP: true },
  { id: "TVIP6", name: "VIP 6", capacity: 6, section: "rooftop-vip", isVIP: true },
  { id: "TVIP7", name: "VIP 7", capacity: 8, section: "rooftop-vip", isVIP: true },
  { id: "TEX1", name: "EX 1", capacity: 12, section: "rooftop-vip", isVIP: true }
];
var ALL_TABLES = [
  ...GROUND_TABLES,
  ...DINING_TABLES,
  ...SMOKING_TABLES,
  ...ROOFTOP_TABLES
];

// artifacts/pos-system/src/lib/door-tables.ts
var _px = (code) => Array.from({ length: 10 }, (_, i) => `${code}-PX${i + 1}`);
var DOOR_TABLE_OPTIONS = [
  { floor: "ground", label: "Ground", tables: ["C1", "C2", "C3", "C4", "C5", "C6", "CSQ1", "CVIP1", "CVIP2", ..._px("GR")] },
  { floor: "dining", label: "First / Dining", tables: ["FD1", "FD2", "FD3", "FD4", "FD5", "FD6", "FD7", "FD8", "FD9", "FD10", "FD11", "FD12", "FD14", "FD15", "FD16", "FD17", "FD18", ..._px("FD")] },
  { floor: "smoking", label: "Smoking Zone", tables: ["SMK1", "SMK2", "SMK4", "SMK5", "SMK6", "SMK7", "SMK8", ..._px("SM")] },
  { floor: "rooftop", label: "Rooftop", tables: ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9", "T10", "T11", "TVIP1", "TVIP2", "TVIP3", "TVIP4", "TVIP5", "TVIP6", "TVIP7", "TEX1", ..._px("RF")] }
];

// artifacts/pos-system/src/lib/hod-menu.ts
var HOD_MENU_ITEMS = [
  { "id": "hod1", "name": "Mushroom Cappuccino Soup", "category": "food-misc", "group": "food", "price": 228, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod2", "name": "Tomato Basil Soup", "category": "food-misc", "group": "food", "price": 185, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod3", "name": "Manchow Soup - Veg", "category": "food-misc", "group": "food", "price": 185, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod4", "name": "Manchow Soup - Chicken", "category": "food-misc", "group": "food", "price": 228, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod5", "name": "Indian Farmhouse Salad", "category": "food-salads", "group": "food", "price": 235, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod6", "name": "Caesar Sald Veg", "category": "food-salads", "group": "food", "price": 285, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod7", "name": "Caesar Salad Chicken", "category": "food-salads", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod8", "name": "Watermelon Feta Salad", "category": "food-salads", "group": "food", "price": 285, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod9", "name": "Booster Salad Veg", "category": "food-salads", "group": "food", "price": 235, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod10", "name": "Booster Salad Chicken", "category": "food-salads", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod11", "name": "Salted French Fries", "category": "food-bar-bites", "group": "food", "price": 235, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod12", "name": "Peri Peri French Fries", "category": "food-bar-bites", "group": "food", "price": 285, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod13", "name": "Corn Salt & Pepper", "category": "food-bar-bites", "group": "food", "price": 295, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod14", "name": "Noughty Nutties", "category": "food-bar-bites", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod15", "name": "Bbq Style Cajun Potato", "category": "food-bar-bites", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod16", "name": "Peanut Masala", "category": "food-bar-bites", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod17", "name": "Egg Pakoda", "category": "food-bar-bites", "group": "food", "price": 199, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod18", "name": "Egg Bhurji", "category": "food-bar-bites", "group": "food", "price": 199, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod19", "name": "Boild Egg", "category": "food-bar-bites", "group": "food", "price": 149, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod20", "name": "Chicken Tikka Chick Peas Chat", "category": "food-chaat", "group": "food", "price": 329, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod21", "name": "Nipattu Avocado Chat", "category": "food-chaat", "group": "food", "price": 329, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod22", "name": "Harissa Paneer Tikka", "category": "food-chargrilled", "group": "food", "price": 410, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod23", "name": "Chimichuri Paneer Tikka", "category": "food-chargrilled", "group": "food", "price": 405, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod24", "name": "Zafran Malai Brocolli", "category": "food-chargrilled", "group": "food", "price": 375, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod25", "name": "Tahina Stuffed Mushroom", "category": "food-chargrilled", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod26", "name": "Guntur Chicken Tikka", "category": "food-chargrilled", "group": "food", "price": 405, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod27", "name": "Asian Chicken Tikka", "category": "food-chargrilled", "group": "food", "price": 405, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod28", "name": "Balsamic Pepper Chicken Tikka", "category": "food-chargrilled", "group": "food", "price": 405, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod29", "name": "Mexicon Chilli Cheese Kabab", "category": "food-chargrilled", "group": "food", "price": 405, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod30", "name": "Sole Fish Tikka", "category": "food-chargrilled", "group": "food", "price": 459, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod31", "name": "Mutton Seekh Kabab With Pita", "category": "food-chargrilled", "group": "food", "price": 499, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod32", "name": "Moilee Prawns Tandoori", "category": "food-chargrilled", "group": "food", "price": 565, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod33", "name": "Pindiwala Bhatti Da Murgh", "category": "food-chargrilled", "group": "food", "price": 475, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod34", "name": "Peri Peri Tandoori Wings", "category": "food-chargrilled", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod35", "name": "Murgh Malai Tikka", "category": "food-chargrilled", "group": "food", "price": 399, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod36", "name": "Veg Platters", "category": "food-platters", "group": "food", "price": 1499, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod37", "name": "Nonveg Platters", "category": "food-platters", "group": "food", "price": 2299, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod38", "name": "Togorasi Lotus Stem Chips", "category": "food-oriental", "group": "food", "price": 325, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod39", "name": "Tangy Mushroom", "category": "food-oriental", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod40", "name": "Cheese Wonton", "category": "food-oriental", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod41", "name": "Korean Chilli Potato", "category": "food-oriental", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod42", "name": "Roasted Brussels And Tofu", "category": "food-oriental", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod43", "name": "Stir Fried Mushroom And Broccoli With Bok Choy", "category": "food-oriental", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod44", "name": "Schezwan Cottage Cheese", "category": "food-oriental", "group": "food", "price": 349, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod45", "name": "Egg Chilli", "category": "food-oriental", "group": "food", "price": 249, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod46", "name": "Chicken Tikka Chilli", "category": "food-oriental", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod47", "name": "Drums Of Heaven", "category": "food-oriental", "group": "food", "price": 399, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod48", "name": "Beer Chilli Chicken", "category": "food-oriental", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod49", "name": "Steamed Fish", "category": "food-oriental", "group": "food", "price": 409, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod50", "name": "Chicken Techha", "category": "food-oriental", "group": "food", "price": 399, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod51", "name": "Asian Style Lemon Chicken With Long Beans", "category": "food-oriental", "group": "food", "price": 399, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod52", "name": "Chilli Cilantro Mushroom Bao", "category": "food-bao", "group": "food", "price": 375, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod53", "name": "Korean Chicken Bao", "category": "food-bao", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod54", "name": "Tempura Tofu Bao", "category": "food-bao", "group": "food", "price": 399, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod55", "name": "Veg Gyoza", "category": "food-dimsum", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod56", "name": "Chicken Gyoza", "category": "food-dimsum", "group": "food", "price": 329, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod57", "name": "Veg Chilli Oil Dumpling", "category": "food-dimsum", "group": "food", "price": 399, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod58", "name": "Spicy Celery Chicken Dimsum", "category": "food-dimsum", "group": "food", "price": 405, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod59", "name": "Corn Ribs", "category": "food-international-starters", "group": "food", "price": 290, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod60", "name": "Nachos Veg", "category": "food-international-starters", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod61", "name": "Crisy Fried Onion Ring", "category": "food-international-starters", "group": "food", "price": 285, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod62", "name": "Tex -Mex Cheese Poppers", "category": "food-international-starters", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod63", "name": "Peri Peri Grilled Paneer", "category": "food-international-starters", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod64", "name": "Babycorn Fritters", "category": "food-international-starters", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod65", "name": "Paneer Fritters", "category": "food-international-starters", "group": "food", "price": 399, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod66", "name": "Cheese Garlic Bread", "category": "food-international-starters", "group": "food", "price": 285, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod67", "name": "Pull Apart Cheese Bread", "category": "food-international-starters", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod68", "name": "Butter Garlic Mushroom & Brocolli", "category": "food-international-starters", "group": "food", "price": 349, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod69", "name": "Nachos Chicken", "category": "food-international-starters", "group": "food", "price": 349, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod70", "name": "Avocado Ricotta Chicken Crostini", "category": "food-international-starters", "group": "food", "price": 319, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod71", "name": "Hot & Spicy Chicken Wings", "category": "food-international-starters", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod72", "name": "Chicken Popcorn", "category": "food-international-starters", "group": "food", "price": 349, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod73", "name": "Crunchy Threaded Chicken", "category": "food-international-starters", "group": "food", "price": 349, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod74", "name": "Butter Garlic Prawns & Brocolli", "category": "food-international-starters", "group": "food", "price": 459, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod75", "name": "Fish & Chips", "category": "food-international-starters", "group": "food", "price": 519, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod76", "name": "Alfredo Sauce Penne Pasta Veg", "category": "food-pasta", "group": "food", "price": 509, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod77", "name": "Alfredo Sauce Penne Pasta Chicken", "category": "food-pasta", "group": "food", "price": 509, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod78", "name": "Arrabiata Sauce Penne Pasta Veg", "category": "food-pasta", "group": "food", "price": 399, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod79", "name": "Arrabiata Sauce Penne Pasta Chicken", "category": "food-pasta", "group": "food", "price": 509, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod80", "name": "Spaghetti Aglio E Olio Veg", "category": "food-pasta", "group": "food", "price": 399, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod81", "name": "Spaghetti Aglio E Olio Chicken", "category": "food-pasta", "group": "food", "price": 509, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod82", "name": "Spaghetti Pesto Sauce Veg", "category": "food-pasta", "group": "food", "price": 399, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod83", "name": "Spaghetti Pesto Sauce Chicken", "category": "food-pasta", "group": "food", "price": 509, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod84", "name": "Grilled Chicken With Mushroom Pepper Sauce", "category": "food-international-mains", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod85", "name": "Grilled Fish With Lemon Butter Sauce", "category": "food-international-mains", "group": "food", "price": 449, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod86", "name": "Ghee Roast Mushroom", "category": "food-coastal", "group": "food", "price": 349, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod87", "name": "Ghee Roast Paneer", "category": "food-coastal", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod88", "name": "Ghee Roast Egg", "category": "food-coastal", "group": "food", "price": 305, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod89", "name": "Ghee Roast Chicken", "category": "food-coastal", "group": "food", "price": 405, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod90", "name": "Ghee Roast Mutton", "category": "food-coastal", "group": "food", "price": 519, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod91", "name": "Ghee Roast Prawns", "category": "food-coastal", "group": "food", "price": 559, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod92", "name": "Natti Style Pepper Fry Mushroom", "category": "food-coastal", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod93", "name": "Natti Style Pepper Fry Paneer", "category": "food-coastal", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod94", "name": "Natti Style Egg Pepper Dry", "category": "food-coastal", "group": "food", "price": 305, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod95", "name": "Natti Style Pepper Fry Chicken", "category": "food-coastal", "group": "food", "price": 459, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod96", "name": "Natti Style Pepper Fry Mutton", "category": "food-coastal", "group": "food", "price": 519, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod97", "name": "Natti Style Pepper Fry Prawns", "category": "food-coastal", "group": "food", "price": 569, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod98", "name": "Mushroom Urval", "category": "food-coastal", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod99", "name": "Paneer Urval", "category": "food-coastal", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod100", "name": "Chicken Urval", "category": "food-coastal", "group": "food", "price": 405, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod101", "name": "Mutton Urval", "category": "food-coastal", "group": "food", "price": 519, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod102", "name": "Pranws Urval", "category": "food-coastal", "group": "food", "price": 519, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod103", "name": "Cashew Curry Leaf Paneer", "category": "food-coastal", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod104", "name": "Cashew Curry Leaf Chicken", "category": "food-coastal", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod105", "name": "Italian Veggie Pizza", "category": "food-pizza", "group": "food", "price": 516, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod106", "name": "Clasic Margarita", "category": "food-pizza", "group": "food", "price": 509, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod107", "name": "Mushroom Corn Pizza", "category": "food-pizza", "group": "food", "price": 516, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod108", "name": "Bbq Chicken Pizza", "category": "food-pizza", "group": "food", "price": 629, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod109", "name": "Fiery Chicken Pizza", "category": "food-pizza", "group": "food", "price": 629, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod110", "name": "Pesto Seafood Pizza", "category": "food-pizza", "group": "food", "price": 680, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod111", "name": "Double Dal Tadka", "category": "food-main-course", "group": "food", "price": 239, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod112", "name": "Sabji Meloni", "category": "food-main-course", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod113", "name": "Kadai Paneer With Kamal Kakdi", "category": "food-main-course", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod114", "name": "Paneer Khurchan", "category": "food-main-course", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod115", "name": "Lasooni Palak Paneer", "category": "food-main-course", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod116", "name": "Mushroom Chicken Ghotala", "category": "food-main-course", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod117", "name": "Hod Special Chicken Curry", "category": "food-main-course", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod118", "name": "Murgh Patiyala", "category": "food-main-course", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod119", "name": "Kadai Chicken With Kamal Kakdi", "category": "food-main-course", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod120", "name": "Palak Chicken", "category": "food-main-course", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod121", "name": "Rogni Raiwala Meat", "category": "food-main-course", "group": "food", "price": 516, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod122", "name": "Manglorean Style Fish Curry", "category": "food-main-course", "group": "food", "price": 649, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod123", "name": "Manglorean Style Pomfret Fish", "category": "food-main-course", "group": "food", "price": 649, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod124", "name": "Manglorean Style Kane Fish Curry", "category": "food-main-course", "group": "food", "price": 399, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod125", "name": "Silken Tofu Cubs Vibrant And Spicy Schezwan Sauce With Jasmine Rice", "category": "food-main-course", "group": "food", "price": 419, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod126", "name": "Massaman Curry Veg With Jasmine Rice", "category": "food-main-course", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod127", "name": "Massaman Curry Chicken With Jasmine Rice", "category": "food-main-course", "group": "food", "price": 425, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod128", "name": "Steam Rice", "category": "food-biryani-rice", "group": "food", "price": 179, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod129", "name": "Jeera Rice", "category": "food-biryani-rice", "group": "food", "price": 179, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod130", "name": "Curd Rice", "category": "food-biryani-rice", "group": "food", "price": 229, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod131", "name": "Dal Kichdi", "category": "food-biryani-rice", "group": "food", "price": 249, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod132", "name": "Palak Kichdi", "category": "food-biryani-rice", "group": "food", "price": 249, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod133", "name": "Veg Biryani", "category": "food-biryani-rice", "group": "food", "price": 349, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod134", "name": "Chicken Dum Biryani", "category": "food-biryani-rice", "group": "food", "price": 401, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod135", "name": "Mutton Biryani", "category": "food-biryani-rice", "group": "food", "price": 520, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod136", "name": "Veg Fried Rice", "category": "food-rice-noodles", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod137", "name": "Egg Fried Rice", "category": "food-rice-noodles", "group": "food", "price": 285, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod138", "name": "Chicken Fried Rice", "category": "food-rice-noodles", "group": "food", "price": 359, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod139", "name": "Schezwan Veg Fried Rice -", "category": "food-rice-noodles", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod140", "name": "Schezwan Egg Fried Rice", "category": "food-rice-noodles", "group": "food", "price": 285, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod141", "name": "Schezwan Chicken Fried Rice", "category": "food-rice-noodles", "group": "food", "price": 359, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod142", "name": "Brunt Garlic Cilantro Fried Rice - Veg", "category": "food-rice-noodles", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod143", "name": "Brunt Garlic Cilantro Fried Rice - Egg", "category": "food-rice-noodles", "group": "food", "price": 285, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod144", "name": "Brunt Garlic Cilantro Fried Rice - Chicken", "category": "food-rice-noodles", "group": "food", "price": 359, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod145", "name": "Hakka Noodle - Veg", "category": "food-rice-noodles", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod146", "name": "Hakka Noodle - Egg", "category": "food-rice-noodles", "group": "food", "price": 285, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod147", "name": "Hakka Noodle - Chicken", "category": "food-rice-noodles", "group": "food", "price": 359, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod148", "name": "Schezwan Noodle - Veg", "category": "food-rice-noodles", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod149", "name": "Schezwan Noodle - Egg", "category": "food-rice-noodles", "group": "food", "price": 285, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod150", "name": "Schezwan Noodle - Chicken", "category": "food-rice-noodles", "group": "food", "price": 359, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod151", "name": "Brunt Garlic Cilantro Noodles - Veg", "category": "food-rice-noodles", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod152", "name": "Brunt Garlic Cilantro Noodles - Egg", "category": "food-rice-noodles", "group": "food", "price": 285, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod153", "name": "Brunt Garlic Cilantro Noodles Chicken", "category": "food-rice-noodles", "group": "food", "price": 359, "isAlcohol": false, "available": true, "isVeg": false },
  { "id": "hod154", "name": "Roti - Plain", "category": "food-breads", "group": "food", "price": 55, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod155", "name": "Roti - Butter", "category": "food-breads", "group": "food", "price": 65, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod156", "name": "Roti - Green Chilli", "category": "food-breads", "group": "food", "price": 65, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod157", "name": "Naan - Plain", "category": "food-breads", "group": "food", "price": 75, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod158", "name": "Naan - Butter", "category": "food-breads", "group": "food", "price": 79, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod159", "name": "Naan - Garlic", "category": "food-breads", "group": "food", "price": 79, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod160", "name": "Cheese Garlic Naan", "category": "food-breads", "group": "food", "price": 125, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod161", "name": "Lachha Parantha - Plain", "category": "food-breads", "group": "food", "price": 75, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod162", "name": "Lachha Parantha - Butter", "category": "food-breads", "group": "food", "price": 79, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod163", "name": "Lachha Parantha - Pudina", "category": "food-breads", "group": "food", "price": 79, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod164", "name": "Kulcha - Plain", "category": "food-breads", "group": "food", "price": 59, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod165", "name": "Kulcha - Butter", "category": "food-breads", "group": "food", "price": 69, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod166", "name": "Sizzling Brownie With Ice Cream", "category": "food-desserts", "group": "food", "price": 399, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod167", "name": "Coconut Caramel Custard", "category": "food-desserts", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod168", "name": "Pistachio Tres Laches", "category": "food-desserts", "group": "food", "price": 299, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod169", "name": "Tirsamisu Pull Me Up", "category": "food-desserts", "group": "food", "price": 399, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod170", "name": "Lotus Biscoff Cheese Cake", "category": "food-desserts", "group": "food", "price": 399, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod171", "name": "Chilli Gauva Ice Cream", "category": "food-desserts", "group": "food", "price": 279, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod172", "name": "Gilkond Ice Cream", "category": "food-desserts", "group": "food", "price": 279, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod173", "name": "Vanilla Ice Cream", "category": "food-desserts", "group": "food", "price": 229, "isAlcohol": false, "available": true, "isVeg": true },
  { "id": "hod174", "name": "Toit Tint Wit (330 Ml)", "category": "beer-wine-fresh-craft-beer", "group": "beer-wine", "price": 402, "isAlcohol": true, "available": true },
  { "id": "hod175", "name": "Toit Tint Wit (500 Ml)", "category": "beer-wine-fresh-craft-beer", "group": "beer-wine", "price": 517, "isAlcohol": true, "available": true },
  { "id": "hod176", "name": "Toit Tint Wit (Pitcher)", "category": "beer-wine-fresh-craft-beer", "group": "beer-wine", "price": 1380, "isAlcohol": true, "available": true },
  { "id": "hod177", "name": "Toit Tint Wit (Tower)", "category": "beer-wine-fresh-craft-beer", "group": "beer-wine", "price": 2530, "isAlcohol": true, "available": true },
  { "id": "hod178", "name": "Toit Hefeweizen (330Ml)", "category": "beer-wine-fresh-craft-beer", "group": "beer-wine", "price": 410, "isAlcohol": true, "available": true },
  { "id": "hod179", "name": "Toit Hefeweizen (500 Ml)", "category": "beer-wine-fresh-craft-beer", "group": "beer-wine", "price": 530, "isAlcohol": true, "available": true },
  { "id": "hod180", "name": "Toit Hefeweizen (Pitcher)", "category": "beer-wine-fresh-craft-beer", "group": "beer-wine", "price": 1499, "isAlcohol": true, "available": true },
  { "id": "hod181", "name": "Toit Hefeweizen (Tower)", "category": "beer-wine-fresh-craft-beer", "group": "beer-wine", "price": 2650, "isAlcohol": true, "available": true },
  { "id": "hod182", "name": "Cranberry", "category": "beer-wine-breezers", "group": "beer-wine", "price": 422, "isAlcohol": true, "available": true },
  { "id": "hod183", "name": "Orange", "category": "beer-wine-breezers", "group": "beer-wine", "price": 422, "isAlcohol": true, "available": true },
  { "id": "hod184", "name": "Jamaican Passion", "category": "beer-wine-breezers", "group": "beer-wine", "price": 422, "isAlcohol": true, "available": true },
  { "id": "hod185", "name": "Watermellon", "category": "beer-wine-breezers", "group": "beer-wine", "price": 422, "isAlcohol": true, "available": true },
  { "id": "hod186", "name": "Kingfisher Ultra Wit", "category": "beer-wine-bottle-beer", "group": "beer-wine", "price": 400, "isAlcohol": true, "available": true },
  { "id": "hod187", "name": "Kingfisher Ultra Max", "category": "beer-wine-bottle-beer", "group": "beer-wine", "price": 460, "isAlcohol": true, "available": true },
  { "id": "hod188", "name": "Hoegaarden", "category": "beer-wine-bottle-beer", "group": "beer-wine", "price": 520, "isAlcohol": true, "available": true },
  { "id": "hod189", "name": "Corona", "category": "beer-wine-bottle-beer", "group": "beer-wine", "price": 570, "isAlcohol": true, "available": true },
  { "id": "hod190", "name": "Heiniken", "category": "beer-wine-bottle-beer", "group": "beer-wine", "price": 520, "isAlcohol": true, "available": true },
  { "id": "hod191", "name": "Budwiser Magnum", "category": "beer-wine-bottle-beer", "group": "beer-wine", "price": 460, "isAlcohol": true, "available": true },
  { "id": "hod192", "name": "Budwiser Premium", "category": "beer-wine-bottle-beer", "group": "beer-wine", "price": 400, "isAlcohol": true, "available": true },
  { "id": "hod193", "name": "Kingfisher Ultra", "category": "beer-wine-bottle-beer", "group": "beer-wine", "price": 400, "isAlcohol": true, "available": true },
  { "id": "hod194", "name": "Tuborg", "category": "beer-wine-bottle-beer", "group": "beer-wine", "price": 400, "isAlcohol": true, "available": true },
  { "id": "hod195", "name": "Bro Code", "category": "beer-wine-bottle-beer", "group": "beer-wine", "price": 480, "isAlcohol": true, "available": true },
  { "id": "hod196", "name": "Boroka Gin & Tonic", "category": "beer-wine-bottle-beer", "group": "beer-wine", "price": 450, "isAlcohol": true, "available": true },
  { "id": "hod197", "name": "Panthera", "category": "beer-wine-bottle-beer", "group": "beer-wine", "price": 480, "isAlcohol": true, "available": true },
  { "id": "hod198", "name": "Budwiser Magnum", "category": "beer-wine-can-beer-330ml", "group": "beer-wine", "price": 399, "isAlcohol": true, "available": true },
  { "id": "hod199", "name": "Budwiser Preimum", "category": "beer-wine-can-beer-330ml", "group": "beer-wine", "price": 379, "isAlcohol": true, "available": true },
  { "id": "hod200", "name": "Kingfisher Ultra", "category": "beer-wine-can-beer-500ml", "group": "beer-wine", "price": 600, "isAlcohol": true, "available": true },
  { "id": "hod201", "name": "Kingfisher Ultra Max", "category": "beer-wine-can-beer-500ml", "group": "beer-wine", "price": 380, "isAlcohol": true, "available": true },
  { "id": "hod202", "name": "Amruth Fusion (30ml)", "category": "spirits-single-malt", "group": "spirits", "price": 862, "isAlcohol": true, "available": true },
  { "id": "hod203", "name": "Amruth Fusion (Bottle)", "category": "spirits-single-malt", "group": "spirits", "price": 17250, "isAlcohol": true, "available": true },
  { "id": "hod204", "name": "Jack Daniels Single Barrle (30ml)", "category": "spirits-single-malt", "group": "spirits", "price": 920, "isAlcohol": true, "available": true },
  { "id": "hod205", "name": "Jack Daniels Single Barrle (Bottle)", "category": "spirits-single-malt", "group": "spirits", "price": 18400, "isAlcohol": true, "available": true },
  { "id": "hod206", "name": "Glenlivet 12 Yrs (30ml)", "category": "spirits-single-malt", "group": "spirits", "price": 918, "isAlcohol": true, "available": true },
  { "id": "hod207", "name": "Glenlivet 12 Yrs (Bottle)", "category": "spirits-single-malt", "group": "spirits", "price": 18360, "isAlcohol": true, "available": true },
  { "id": "hod208", "name": "Glenfiddich 12 Yrs (30ml)", "category": "spirits-single-malt", "group": "spirits", "price": 850, "isAlcohol": true, "available": true },
  { "id": "hod209", "name": "Glenfiddich 12 Yrs (Bottle)", "category": "spirits-single-malt", "group": "spirits", "price": 17e3, "isAlcohol": true, "available": true },
  { "id": "hod210", "name": "Jura (30ml)", "category": "spirits-single-malt", "group": "spirits", "price": 810, "isAlcohol": true, "available": true },
  { "id": "hod211", "name": "Jura (Bottle)", "category": "spirits-single-malt", "group": "spirits", "price": 16200, "isAlcohol": true, "available": true },
  { "id": "hod212", "name": "Laphroaig 10 Yrs (30ml)", "category": "spirits-single-malt", "group": "spirits", "price": 805, "isAlcohol": true, "available": true },
  { "id": "hod213", "name": "Laphroaig 10 Yrs (Bottle)", "category": "spirits-single-malt", "group": "spirits", "price": 16100, "isAlcohol": true, "available": true },
  { "id": "hod214", "name": "Paul John Mithuna (30ml)", "category": "spirits-single-malt", "group": "spirits", "price": 2250, "isAlcohol": true, "available": true },
  { "id": "hod215", "name": "Paul John Mithuna (Bottle)", "category": "spirits-single-malt", "group": "spirits", "price": 45e3, "isAlcohol": true, "available": true },
  { "id": "hod216", "name": "Paul John Nirvana (30ml)", "category": "spirits-single-malt", "group": "spirits", "price": 529, "isAlcohol": true, "available": true },
  { "id": "hod217", "name": "Paul John Nirvana (Bottle)", "category": "spirits-single-malt", "group": "spirits", "price": 10580, "isAlcohol": true, "available": true },
  { "id": "hod218", "name": "Paul John Brilliance (30ml)", "category": "spirits-single-malt", "group": "spirits", "price": 529, "isAlcohol": true, "available": true },
  { "id": "hod219", "name": "Paul John Brilliance (Bottle)", "category": "spirits-single-malt", "group": "spirits", "price": 10580, "isAlcohol": true, "available": true },
  { "id": "hod220", "name": "Jack Daniels (30ml)", "category": "spirits-american-irish-whisky", "group": "spirits", "price": 719, "isAlcohol": true, "available": true },
  { "id": "hod221", "name": "Jack Daniels (Bottle)", "category": "spirits-american-irish-whisky", "group": "spirits", "price": 14380, "isAlcohol": true, "available": true },
  { "id": "hod222", "name": "Jim Beam (30ml)", "category": "spirits-american-irish-whisky", "group": "spirits", "price": 550, "isAlcohol": true, "available": true },
  { "id": "hod223", "name": "Jim Beam (Bottle)", "category": "spirits-american-irish-whisky", "group": "spirits", "price": 11e3, "isAlcohol": true, "available": true },
  { "id": "hod224", "name": "Jameson (30ml)", "category": "spirits-american-irish-whisky", "group": "spirits", "price": 559, "isAlcohol": true, "available": true },
  { "id": "hod225", "name": "Jameson (Bottle)", "category": "spirits-american-irish-whisky", "group": "spirits", "price": 11180, "isAlcohol": true, "available": true },
  { "id": "hod226", "name": "Jw Blue Lable (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 1700, "isAlcohol": true, "available": true },
  { "id": "hod227", "name": "Jw Blue Lable (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 34e3, "isAlcohol": true, "available": true },
  { "id": "hod228", "name": "Jw Gold Lable (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 918, "isAlcohol": true, "available": true },
  { "id": "hod229", "name": "Jw Gold Lable (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 18360, "isAlcohol": true, "available": true },
  { "id": "hod230", "name": "Jw Double Black (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 902, "isAlcohol": true, "available": true },
  { "id": "hod231", "name": "Jw Double Black (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 18040, "isAlcohol": true, "available": true },
  { "id": "hod232", "name": "Chivas Regal (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 823, "isAlcohol": true, "available": true },
  { "id": "hod233", "name": "Chivas Regal (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 16460, "isAlcohol": true, "available": true },
  { "id": "hod234", "name": "Jw Red Lable (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 550, "isAlcohol": true, "available": true },
  { "id": "hod235", "name": "Jw Red Lable (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 11e3, "isAlcohol": true, "available": true },
  { "id": "hod236", "name": "Ballentine (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 450, "isAlcohol": true, "available": true },
  { "id": "hod237", "name": "Ballentine (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 9e3, "isAlcohol": true, "available": true },
  { "id": "hod238", "name": "Black And White (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 410, "isAlcohol": true, "available": true },
  { "id": "hod239", "name": "Black And White (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 8200, "isAlcohol": true, "available": true },
  { "id": "hod240", "name": "Teachers 50 (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 440, "isAlcohol": true, "available": true },
  { "id": "hod241", "name": "Teachers 50 (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 8800, "isAlcohol": true, "available": true },
  { "id": "hod242", "name": "Teachers Highland Cream (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 370, "isAlcohol": true, "available": true },
  { "id": "hod243", "name": "Teachers Highland Cream (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 7400, "isAlcohol": true, "available": true },
  { "id": "hod244", "name": "Black Dog Gold Reserve (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 520, "isAlcohol": true, "available": true },
  { "id": "hod245", "name": "Black Dog Gold Reserve (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 10400, "isAlcohol": true, "available": true },
  { "id": "hod246", "name": "100 Pipers (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 410, "isAlcohol": true, "available": true },
  { "id": "hod247", "name": "100 Pipers (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 8200, "isAlcohol": true, "available": true },
  { "id": "hod248", "name": "Blenders Pride (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 330, "isAlcohol": true, "available": true },
  { "id": "hod249", "name": "Blenders Pride (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 6600, "isAlcohol": true, "available": true },
  { "id": "hod250", "name": "Black Bottle (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 510, "isAlcohol": true, "available": true },
  { "id": "hod251", "name": "Black Bottle (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 10200, "isAlcohol": true, "available": true },
  { "id": "hod252", "name": "Black Velvet (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 460, "isAlcohol": true, "available": true },
  { "id": "hod253", "name": "Black Velvet (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 9200, "isAlcohol": true, "available": true },
  { "id": "hod254", "name": "Dewars 12 Yrs (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 690, "isAlcohol": true, "available": true },
  { "id": "hod255", "name": "Dewars 12 Yrs (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 13800, "isAlcohol": true, "available": true },
  { "id": "hod256", "name": "Dewars White Lable (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 410, "isAlcohol": true, "available": true },
  { "id": "hod257", "name": "Dewars White Lable (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 8200, "isAlcohol": true, "available": true },
  { "id": "hod258", "name": "Evan Williams (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 500, "isAlcohol": true, "available": true },
  { "id": "hod259", "name": "Evan Williams (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 1e4, "isAlcohol": true, "available": true },
  { "id": "hod260", "name": "Jw Blonde (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 550, "isAlcohol": true, "available": true },
  { "id": "hod261", "name": "Jw Blonde (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 11e3, "isAlcohol": true, "available": true },
  { "id": "hod262", "name": "J&B Rare (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 460, "isAlcohol": true, "available": true },
  { "id": "hod263", "name": "J&B Rare (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 9200, "isAlcohol": true, "available": true },
  { "id": "hod264", "name": "Scottish Leader (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 370, "isAlcohol": true, "available": true },
  { "id": "hod265", "name": "Scottish Leader (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 7400, "isAlcohol": true, "available": true },
  { "id": "hod266", "name": "Oak Smith (30ml)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 317, "isAlcohol": true, "available": true },
  { "id": "hod267", "name": "Oak Smith (Bottle)", "category": "spirits-scotch-imfl-whisky", "group": "spirits", "price": 6340, "isAlcohol": true, "available": true },
  { "id": "hod268", "name": "Greey Goose (30ml)", "category": "spirits-vodka", "group": "spirits", "price": 895, "isAlcohol": true, "available": true },
  { "id": "hod269", "name": "Greey Goose (Bottle)", "category": "spirits-vodka", "group": "spirits", "price": 17900, "isAlcohol": true, "available": true },
  { "id": "hod270", "name": "Absolut (30ml)", "category": "spirits-vodka", "group": "spirits", "price": 460, "isAlcohol": true, "available": true },
  { "id": "hod271", "name": "Absolut (Bottle)", "category": "spirits-vodka", "group": "spirits", "price": 9200, "isAlcohol": true, "available": true },
  { "id": "hod272", "name": "Stoli (30ml)", "category": "spirits-vodka", "group": "spirits", "price": 600, "isAlcohol": true, "available": true },
  { "id": "hod273", "name": "Stoli (Bottle)", "category": "spirits-vodka", "group": "spirits", "price": 12e3, "isAlcohol": true, "available": true },
  { "id": "hod274", "name": "Beluga (30ml)", "category": "spirits-vodka", "group": "spirits", "price": 1150, "isAlcohol": true, "available": true },
  { "id": "hod275", "name": "Beluga (Bottle)", "category": "spirits-vodka", "group": "spirits", "price": 23e3, "isAlcohol": true, "available": true },
  { "id": "hod276", "name": "Smirnoff Red", "category": "spirits-vodka", "group": "spirits", "price": 400, "isAlcohol": true, "available": true },
  { "id": "hod277", "name": "Smirnoff Mango Mirchi", "category": "spirits-vodka", "group": "spirits", "price": 400, "isAlcohol": true, "available": true },
  { "id": "hod278", "name": "Smirnoff Jamun", "category": "spirits-vodka", "group": "spirits", "price": 400, "isAlcohol": true, "available": true },
  { "id": "hod279", "name": "Smirnoff Lime", "category": "spirits-vodka", "group": "spirits", "price": 400, "isAlcohol": true, "available": true },
  { "id": "hod280", "name": "Roberto Cavali (30ml)", "category": "spirits-vodka", "group": "spirits", "price": 1150, "isAlcohol": true, "available": true },
  { "id": "hod281", "name": "Roberto Cavali (Bottle)", "category": "spirits-vodka", "group": "spirits", "price": 23e3, "isAlcohol": true, "available": true },
  { "id": "hod282", "name": "Zig Zag (30ml)", "category": "spirits-vodka", "group": "spirits", "price": 41, "isAlcohol": true, "available": true },
  { "id": "hod283", "name": "Zig Zag (Bottle)", "category": "spirits-vodka", "group": "spirits", "price": 5e3, "isAlcohol": true, "available": true },
  { "id": "hod284", "name": "Bacardi White", "category": "spirits-rum", "group": "spirits", "price": 370, "isAlcohol": true, "available": true },
  { "id": "hod285", "name": "Bacardi Lemon", "category": "spirits-rum", "group": "spirits", "price": 370, "isAlcohol": true, "available": true },
  { "id": "hod286", "name": "Bacardi Orange", "category": "spirits-rum", "group": "spirits", "price": 370, "isAlcohol": true, "available": true },
  { "id": "hod287", "name": "Old Monkk Dark", "category": "spirits-rum", "group": "spirits", "price": 230, "isAlcohol": true, "available": true },
  { "id": "hod288", "name": "Old Monkk Coffee", "category": "spirits-rum", "group": "spirits", "price": 402, "isAlcohol": true, "available": true },
  { "id": "hod289", "name": "Bombay Sapphire (30ml)", "category": "spirits-gin", "group": "spirits", "price": 608, "isAlcohol": true, "available": true },
  { "id": "hod290", "name": "Bombay Sapphire (Bottle)", "category": "spirits-gin", "group": "spirits", "price": 12160, "isAlcohol": true, "available": true },
  { "id": "hod291", "name": "Beefeater (30ml)", "category": "spirits-gin", "group": "spirits", "price": 510, "isAlcohol": true, "available": true },
  { "id": "hod292", "name": "Beefeater (Bottle)", "category": "spirits-gin", "group": "spirits", "price": 10200, "isAlcohol": true, "available": true },
  { "id": "hod293", "name": "Great Indian Gin (30ml)", "category": "spirits-gin", "group": "spirits", "price": 550, "isAlcohol": true, "available": true },
  { "id": "hod294", "name": "Great Indian Gin (Bottle)", "category": "spirits-gin", "group": "spirits", "price": 11e3, "isAlcohol": true, "available": true },
  { "id": "hod295", "name": "Hennessey Vsop (30ml)", "category": "spirits-cognac-brandy", "group": "spirits", "price": 805, "isAlcohol": true, "available": true },
  { "id": "hod296", "name": "Hennessey Vsop (Bottle)", "category": "spirits-cognac-brandy", "group": "spirits", "price": 16100, "isAlcohol": true, "available": true },
  { "id": "hod297", "name": "Morpheus (30ml)", "category": "spirits-cognac-brandy", "group": "spirits", "price": 330, "isAlcohol": true, "available": true },
  { "id": "hod298", "name": "Morpheus (Bottle)", "category": "spirits-cognac-brandy", "group": "spirits", "price": 6600, "isAlcohol": true, "available": true },
  { "id": "hod299", "name": "Mansion House (30ml)", "category": "spirits-cognac-brandy", "group": "spirits", "price": 270, "isAlcohol": true, "available": true },
  { "id": "hod300", "name": "Mansion House (Bottle)", "category": "spirits-cognac-brandy", "group": "spirits", "price": 5400, "isAlcohol": true, "available": true },
  { "id": "hod301", "name": "Patron Silver (30ml)", "category": "spirits-tequila", "group": "spirits", "price": 1287, "isAlcohol": true, "available": true },
  { "id": "hod302", "name": "Patron Silver (Bottle)", "category": "spirits-tequila", "group": "spirits", "price": 25740, "isAlcohol": true, "available": true },
  { "id": "hod303", "name": "Jose Cuervo Silver (30ml)", "category": "spirits-tequila", "group": "spirits", "price": 575, "isAlcohol": true, "available": true },
  { "id": "hod304", "name": "Jose Cuervo Silver (Bottle)", "category": "spirits-tequila", "group": "spirits", "price": 2300, "isAlcohol": true, "available": true },
  { "id": "hod305", "name": "Camino Gold (30ml)", "category": "spirits-tequila", "group": "spirits", "price": 450, "isAlcohol": true, "available": true },
  { "id": "hod306", "name": "Camino Gold (Bottle)", "category": "spirits-tequila", "group": "spirits", "price": 9240, "isAlcohol": true, "available": true },
  { "id": "hod307", "name": "Camino Silver (30ml)", "category": "spirits-tequila", "group": "spirits", "price": 550, "isAlcohol": true, "available": true },
  { "id": "hod308", "name": "Camino Silver (Bottle)", "category": "spirits-tequila", "group": "spirits", "price": 11e3, "isAlcohol": true, "available": true },
  { "id": "hod309", "name": "Desmondji 51 (30ml)", "category": "spirits-tequila", "group": "spirits", "price": 550, "isAlcohol": true, "available": true },
  { "id": "hod310", "name": "Desmondji 51 (Bottle)", "category": "spirits-tequila", "group": "spirits", "price": 11e3, "isAlcohol": true, "available": true },
  { "id": "hod311", "name": "Absente 49 (30ml)", "category": "spirits-liqueurs", "group": "spirits", "price": 450, "isAlcohol": true, "available": true },
  { "id": "hod312", "name": "Absente 49 (Bottle)", "category": "spirits-liqueurs", "group": "spirits", "price": 9e3, "isAlcohol": true, "available": true },
  { "id": "hod313", "name": "Jagermiester (30ml)", "category": "spirits-liqueurs", "group": "spirits", "price": 800, "isAlcohol": true, "available": true },
  { "id": "hod314", "name": "Jagermiester (Bottle)", "category": "spirits-liqueurs", "group": "spirits", "price": 16e3, "isAlcohol": true, "available": true },
  { "id": "hod315", "name": "Jagermiester Orange (30ml)", "category": "spirits-liqueurs", "group": "spirits", "price": 800, "isAlcohol": true, "available": true },
  { "id": "hod316", "name": "Jagermiester Orange (Bottle)", "category": "spirits-liqueurs", "group": "spirits", "price": 16e3, "isAlcohol": true, "available": true },
  { "id": "hod317", "name": "Baileys Irish Cream (30ml)", "category": "spirits-liqueurs", "group": "spirits", "price": 690, "isAlcohol": true, "available": true },
  { "id": "hod318", "name": "Baileys Irish Cream (Bottle)", "category": "spirits-liqueurs", "group": "spirits", "price": 13800, "isAlcohol": true, "available": true },
  { "id": "hod319", "name": "Sambucca (30ml)", "category": "spirits-liqueurs", "group": "spirits", "price": 450, "isAlcohol": true, "available": true },
  { "id": "hod320", "name": "Sambucca (Bottle)", "category": "spirits-liqueurs", "group": "spirits", "price": 9e3, "isAlcohol": true, "available": true },
  { "id": "hod321", "name": "Kahlua Coffee Liqueur (30ml)", "category": "spirits-liqueurs", "group": "spirits", "price": 450, "isAlcohol": true, "available": true },
  { "id": "hod322", "name": "Kahlua Coffee Liqueur (Bottle)", "category": "spirits-liqueurs", "group": "spirits", "price": 9e3, "isAlcohol": true, "available": true },
  { "id": "hod323", "name": "Chandon Brut", "category": "beer-wine-sparkling-wines", "group": "beer-wine", "price": 4025, "isAlcohol": true, "available": true },
  { "id": "hod324", "name": "Sula Brut", "category": "beer-wine-sparkling-wines", "group": "beer-wine", "price": 4025, "isAlcohol": true, "available": true },
  { "id": "hod325", "name": "Jacob Greek Red \\ White (Glass)", "category": "beer-wine-wines", "group": "beer-wine", "price": 690, "isAlcohol": true, "available": true },
  { "id": "hod326", "name": "Jacob Greek Red \\ White (Bottle)", "category": "beer-wine-wines", "group": "beer-wine", "price": 3450, "isAlcohol": true, "available": true },
  { "id": "hod327", "name": "Sula Red \\ White \\ Rosse", "category": "beer-wine-wines", "group": "beer-wine", "price": 575, "isAlcohol": true, "available": true },
  { "id": "hod328", "name": "Innocent Passion", "category": "soft-signature-mocktails", "group": "soft", "price": 345, "isAlcohol": false, "available": true },
  { "id": "hod329", "name": "Cassis Cooler", "category": "soft-signature-mocktails", "group": "soft", "price": 345, "isAlcohol": false, "available": true },
  { "id": "hod330", "name": "Funky Toffy", "category": "soft-signature-mocktails", "group": "soft", "price": 345, "isAlcohol": false, "available": true },
  { "id": "hod331", "name": "Paradise Iceland", "category": "soft-signature-mocktails", "group": "soft", "price": 345, "isAlcohol": false, "available": true },
  { "id": "hod332", "name": "Bull Frog (Glass)", "category": "cocktails-tall-handsome", "group": "cocktails", "price": 850, "isAlcohol": true, "available": true },
  { "id": "hod333", "name": "Bull Frog (Bottle)", "category": "cocktails-tall-handsome", "group": "cocktails", "price": 3e3, "isAlcohol": true, "available": true },
  { "id": "hod334", "name": "Long Island Ice Tea (Glass)", "category": "cocktails-tall-handsome", "group": "cocktails", "price": 800, "isAlcohol": true, "available": true },
  { "id": "hod335", "name": "Long Island Ice Tea (Bottle)", "category": "cocktails-tall-handsome", "group": "cocktails", "price": 2800, "isAlcohol": true, "available": true },
  { "id": "hod336", "name": "Long Beach Ice Tea (Glass)", "category": "cocktails-tall-handsome", "group": "cocktails", "price": 800, "isAlcohol": true, "available": true },
  { "id": "hod337", "name": "Long Beach Ice Tea (Bottle)", "category": "cocktails-tall-handsome", "group": "cocktails", "price": 2800, "isAlcohol": true, "available": true },
  { "id": "hod338", "name": "Tequila Sunrise", "category": "cocktails-cocktails", "group": "cocktails", "price": 650, "isAlcohol": true, "available": true },
  { "id": "hod339", "name": "Margarita", "category": "cocktails-cocktails", "group": "cocktails", "price": 630, "isAlcohol": true, "available": true },
  { "id": "hod340", "name": "Martini", "category": "cocktails-cocktails", "group": "cocktails", "price": 600, "isAlcohol": true, "available": true },
  { "id": "hod341", "name": "Whisky Sour", "category": "cocktails-cocktails", "group": "cocktails", "price": 570, "isAlcohol": true, "available": true },
  { "id": "hod342", "name": "Sex On The Beach", "category": "cocktails-cocktails", "group": "cocktails", "price": 570, "isAlcohol": true, "available": true },
  { "id": "hod343", "name": "Cosmopolitan", "category": "cocktails-cocktails", "group": "cocktails", "price": 570, "isAlcohol": true, "available": true },
  { "id": "hod344", "name": "Pinacolada", "category": "cocktails-cocktails", "group": "cocktails", "price": 575, "isAlcohol": true, "available": true },
  { "id": "hod345", "name": "Mojito", "category": "cocktails-cocktails", "group": "cocktails", "price": 575, "isAlcohol": true, "available": true },
  { "id": "hod346", "name": "Daiquiri", "category": "cocktails-cocktails", "group": "cocktails", "price": 575, "isAlcohol": true, "available": true },
  { "id": "hod347", "name": "Mai Tai", "category": "cocktails-cocktails", "group": "cocktails", "price": 575, "isAlcohol": true, "available": true },
  { "id": "hod348", "name": "Cajun Kick", "category": "cocktails-cocktails", "group": "cocktails", "price": 600, "isAlcohol": true, "available": true },
  { "id": "hod349", "name": "Ginger War", "category": "spirits-tequila", "group": "spirits", "price": 555, "isAlcohol": true, "available": true },
  { "id": "hod350", "name": "Basil Blast", "category": "spirits-rum", "group": "spirits", "price": 555, "isAlcohol": true, "available": true },
  { "id": "hod351", "name": "Daddy Hod", "category": "spirits-vodka", "group": "spirits", "price": 555, "isAlcohol": true, "available": true },
  { "id": "hod352", "name": "Jager Bomb / Orange", "category": "cocktails-shooters", "group": "cocktails", "price": 800, "isAlcohol": true, "available": true },
  { "id": "hod353", "name": "B52", "category": "cocktails-shooters", "group": "cocktails", "price": 550, "isAlcohol": true, "available": true },
  { "id": "hod354", "name": "Kamakazi", "category": "cocktails-shooters", "group": "cocktails", "price": 430, "isAlcohol": true, "available": true },
  { "id": "hod355", "name": "Death Note", "category": "cocktails-shooters", "group": "cocktails", "price": 430, "isAlcohol": true, "available": true },
  { "id": "hod356", "name": "Get Laid", "category": "cocktails-shooters", "group": "cocktails", "price": 430, "isAlcohol": true, "available": true },
  { "id": "hod357", "name": "Flaming Lamborgini", "category": "cocktails-flamers", "group": "cocktails", "price": 2500, "isAlcohol": true, "available": true },
  { "id": "hod358", "name": "Hod On Fire", "category": "cocktails-flamers", "group": "cocktails", "price": 2500, "isAlcohol": true, "available": true },
  { "id": "hod359", "name": "Virgin Mojito", "category": "soft-mocktails", "group": "soft", "price": 345, "isAlcohol": false, "available": true },
  { "id": "hod360", "name": "Virgin Colada", "category": "soft-mocktails", "group": "soft", "price": 345, "isAlcohol": false, "available": true },
  { "id": "hod361", "name": "Fruit Punch", "category": "soft-mocktails", "group": "soft", "price": 345, "isAlcohol": false, "available": true },
  { "id": "hod362", "name": "Ice Tea", "category": "soft-mocktails", "group": "soft", "price": 345, "isAlcohol": false, "available": true },
  { "id": "hod363", "name": "Guava Mary", "category": "soft-mocktails", "group": "soft", "price": 345, "isAlcohol": false, "available": true },
  { "id": "hod364", "name": "Red Bull", "category": "soft-soft-drinks", "group": "soft", "price": 350, "isAlcohol": false, "available": true },
  { "id": "hod365", "name": "Ginger Ale", "category": "soft-soft-drinks", "group": "soft", "price": 170, "isAlcohol": false, "available": true },
  { "id": "hod366", "name": "Tonic Water", "category": "soft-soft-drinks", "group": "soft", "price": 170, "isAlcohol": false, "available": true },
  { "id": "hod367", "name": "Diet Coke", "category": "soft-soft-drinks", "group": "soft", "price": 150, "isAlcohol": false, "available": true },
  { "id": "hod368", "name": "Fresh Lime Soda", "category": "soft-soft-drinks", "group": "soft", "price": 200, "isAlcohol": false, "available": true },
  { "id": "hod369", "name": "Fresh Lime Water", "category": "soft-soft-drinks", "group": "soft", "price": 150, "isAlcohol": false, "available": true },
  { "id": "hod370", "name": "Canned Juices", "category": "soft-soft-drinks", "group": "soft", "price": 170, "isAlcohol": false, "available": true },
  { "id": "hod371", "name": "Coke", "category": "soft-soft-drinks", "group": "soft", "price": 100, "isAlcohol": false, "available": true },
  { "id": "hod372", "name": "Sprite", "category": "soft-soft-drinks", "group": "soft", "price": 100, "isAlcohol": false, "available": true },
  { "id": "hod373", "name": "Soda", "category": "soft-soft-drinks", "group": "soft", "price": 75, "isAlcohol": false, "available": true }
];

// artifacts/pos-system/src/lib/firestore.ts
var _rtKitchenSlugs = /* @__PURE__ */ new Set();
var _rtBarSlugs = /* @__PURE__ */ new Set();
var RT_SLUGS_LS_KEY = "hod_rt_kitchen_slugs_v1";
var RT_BAR_SLUGS_LS_KEY = "hod_rt_bar_slugs_v1";
try {
  const raw = localStorage.getItem(RT_SLUGS_LS_KEY);
  if (raw) {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const s of parsed) if (typeof s === "string" && s) _rtKitchenSlugs.add(s);
    }
  }
} catch {
}
try {
  const raw = localStorage.getItem(RT_BAR_SLUGS_LS_KEY);
  if (raw) {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const s of parsed) if (typeof s === "string" && s) _rtBarSlugs.add(s);
    }
  }
} catch {
}

// artifacts/pos-system/src/lib/event-media-contract.ts
var EVENT_MEDIA_STORAGE_BUCKET = "hod-tickets.firebasestorage.app";
var PUBLIC_DOWNLOAD_URL_RE = new RegExp(
  "^https://firebasestorage\\.googleapis\\.com/v0/b/" + EVENT_MEDIA_STORAGE_BUCKET.replace(/\./g, "\\.") + "/o/"
);

// artifacts/pos-system/src/lib/event-media.ts
var EVENT_MUSIC_MAX_BYTES = 20 * 1024 * 1024;
var EVENT_REEL_MAX_BYTES = 50 * 1024 * 1024;

// artifacts/pos-system/src/lib/walkin-reuse.ts
var WALKIN_REUSE_GRACE_MS = 10 * 60 * 1e3;

// artifacts/pos-system/src/lib/firestore-hod.ts
var HOD_GST_RATE = 0.05;
var HOD_SC_RATE = 0.1;
function isHodItemGstExempt(it) {
  if ((it.t || "drink") === "food") return false;
  if (it.alc !== false) return true;
  return /\bcig|tobacco|\bpaan\b/i.test(String(it.n || ""));
}
var HOD_TOBACCO_RE = /\b(?:cigs?|cigars?|cigarettes?|tobacco|paan|hookahs?|hooka|sheesha|shisha|vapes?|smokes?)\b/i;
function isHodItemTobacco(it) {
  return HOD_TOBACCO_RE.test(String(it.n || "") + " " + String(it.cat || ""));
}
function computeHodBreakdown(items) {
  let foodSub = 0, alcSub = 0, nonAlcSub = 0, cigSub = 0;
  for (const it of items || []) {
    const line = (it.p || 0) * (it.qty || 0);
    const t = it.t || "drink";
    if (t === "food") foodSub += line;
    else if (isHodItemTobacco(it)) cigSub += line;
    else if (isHodItemGstExempt(it)) alcSub += line;
    else nonAlcSub += line;
  }
  const subtotal = foodSub + alcSub + nonAlcSub + cigSub;
  const scBase = foodSub + alcSub + nonAlcSub;
  const sc = Math.round(scBase * HOD_SC_RATE * 100) / 100;
  const taxableSub = foodSub + nonAlcSub;
  const gstBase = taxableSub + sc;
  const gst = Math.round(gstBase * HOD_GST_RATE * 100) / 100;
  const cgst = Math.round(gst * 50) / 100;
  const sgst = Math.round((gst - cgst) * 100) / 100;
  const raw = subtotal + sc + gst;
  const grandTotal = Math.round(raw);
  const roundOff = Math.round((grandTotal - raw) * 100) / 100;
  return {
    foodSubtotal: foodSub,
    alcSubtotal: alcSub,
    nonAlcSubtotal: nonAlcSub,
    cigSubtotal: cigSub,
    drinkSubtotal: alcSub + nonAlcSub + cigSub,
    subtotal,
    serviceCharge: sc,
    gst,
    cgst,
    sgst,
    roundOff,
    grandTotal
  };
}
function computeHodBreakdownAdjusted(items, discPct = 0, scOn = true, scRate = HOD_SC_RATE) {
  let foodSub = 0, alcSub = 0, nonAlcSub = 0, cigSub = 0;
  for (const it of items || []) {
    const line = (it.p || 0) * (it.qty || 0);
    const t = it.t || "drink";
    if (t === "food") foodSub += line;
    else if (isHodItemTobacco(it)) cigSub += line;
    else if (isHodItemGstExempt(it)) alcSub += line;
    else nonAlcSub += line;
  }
  const subtotal = foodSub + alcSub + nonAlcSub + cigSub;
  const pct = Math.min(100, Math.max(0, discPct || 0));
  const factor = (100 - pct) / 100;
  const dFood = foodSub * factor, dAlc = alcSub * factor, dNonAlc = nonAlcSub * factor, dCig = cigSub * factor;
  const discountedSub = dFood + dAlc + dNonAlc + dCig;
  const discount = Math.round((subtotal - discountedSub) * 100) / 100;
  const scBase = dFood + dAlc + dNonAlc;
  const sc = scOn ? Math.round(scBase * scRate * 100) / 100 : 0;
  const taxableSub = dFood + dNonAlc;
  const gstBase = taxableSub + sc;
  const gst = Math.round(gstBase * HOD_GST_RATE * 100) / 100;
  const cgst = Math.round(gst * 50) / 100;
  const sgst = Math.round((gst - cgst) * 100) / 100;
  const raw = discountedSub + sc + gst;
  const grandTotal = Math.round(raw);
  const roundOff = Math.round((grandTotal - raw) * 100) / 100;
  return {
    foodSubtotal: foodSub,
    alcSubtotal: alcSub,
    nonAlcSubtotal: nonAlcSub,
    cigSubtotal: cigSub,
    drinkSubtotal: alcSub + nonAlcSub + cigSub,
    subtotal,
    serviceCharge: sc,
    gst,
    cgst,
    sgst,
    roundOff,
    grandTotal,
    discount,
    discountPct: pct
  };
}
function computeCumulativeBreakdownFromRounds(rounds, fallbackDiscPct = 0, fallbackScOn = true) {
  let subtotal = 0, discount = 0, serviceCharge = 0, gst = 0, cgst = 0, sgst = 0, roundOff = 0, grandTotal = 0;
  for (const r of rounds || []) {
    const its = (r?.items || []).filter((it) => it && (it.qty || 0) > 0);
    if (its.length === 0) continue;
    const sc = r?.scOn === void 0 ? fallbackScOn : r.scOn !== false;
    const dp = r?.discountPct === void 0 ? fallbackDiscPct || 0 : Number(r.discountPct) || 0;
    const b = computeHodBreakdownAdjusted(its, dp, sc);
    subtotal += b.subtotal;
    discount += b.discount;
    serviceCharge += b.serviceCharge;
    gst += b.gst;
    cgst += b.cgst;
    sgst += b.sgst;
    roundOff += b.roundOff;
    grandTotal += b.grandTotal;
  }
  return {
    subtotal,
    discount,
    serviceCharge,
    gst,
    cgst,
    sgst,
    roundOff,
    grandTotal,
    total: grandTotal,
    discountPct: fallbackDiscPct || 0
  };
}
var _eventAuthIdentity = () => {
  const user = auth.currentUser;
  if (!user) return null;
  if (define_import_meta_env_default.PROD && user.isAnonymous) return null;
  return user.uid;
};
var _recentEventsFeed = createRecentEventsFeed({
  getAuthIdentity: _eventAuthIdentity,
  subscribeAuth: (listener) => onIdTokenChanged(auth, (user) => {
    listener(user && !(define_import_meta_env_default.PROD && user.isAnonymous) ? user.uid : null);
  }),
  waitForAuth: () => authReady,
  emptyValue: () => [],
  isEmpty: (events) => events.length === 0
});
function mapPrintItems(raw) {
  const arr = Array.isArray(raw) ? raw : [];
  return arr.map((it) => ({
    n: String(it.n ?? it.name ?? ""),
    p: Number(it.p ?? it.price) || 0,
    qty: Number(it.qty) || 0,
    t: it.t === "food" ? "food" : it.t === "drink" ? "drink" : void 0,
    alc: it.alc === true ? true : it.alc === false ? false : void 0
  }));
}
async function getBillKotPrintsByRange(startMs, endMs, strict = false) {
  const bills = [];
  const kots = [];
  try {
    const q = query(
      collection(db, "posKOTs"),
      where("createdAt", ">=", Timestamp.fromMillis(startMs)),
      where("createdAt", "<=", Timestamp.fromMillis(endMs)),
      orderBy("createdAt", "asc")
    );
    const qReprints = query(
      collection(db, "posKOTs"),
      where("reprintedAt", ">=", new Date(startMs).toISOString()),
      where("reprintedAt", "<=", new Date(endMs).toISOString())
    );
    const [snap, snapRe] = await Promise.all([
      strict ? getDocsFromServer(q) : getDocs(q),
      (strict ? getDocsFromServer(qReprints) : getDocs(qReprints)).catch((e) => {
        if (strict) throw e;
        console.warn("[getBillKotPrintsByRange] reprintedAt query failed", e);
        return null;
      })
    ]);
    const byId = /* @__PURE__ */ new Map();
    snap.forEach((d) => byId.set(d.id, { id: d.id, data: d.data() }));
    snapRe?.forEach((d) => {
      if (!byId.has(d.id)) byId.set(d.id, { id: d.id, data: d.data() });
    });
    byId.forEach(({ data }) => {
      const ts = data.createdAt;
      const at = ts?.toMillis ? new Date(ts.toMillis()).toISOString() : (/* @__PURE__ */ new Date()).toISOString();
      const items = mapPrintItems(data.items);
      if (data.kind === "bill") {
        const amt = data.amounts && typeof data.amounts === "object" ? data.amounts : {};
        bills.push({
          // Duplicates: createdAt is backdated to the original bill (paper
          // fidelity), so the EVENT time is reprintedAt when present.
          at: data.isDuplicate && data.reprintedAt ? String(data.reprintedAt) : at,
          // …but register identity (night keys, reprint-dedupe) must use the
          // ORIGINAL moment, or a later-day reprint becomes a phantom invoice.
          origAt: at,
          billNumber: String(data.billNumber || ""),
          tableId: String(data.tableId || ""),
          floorLabel: data.floorLabel ? String(data.floorLabel) : "",
          tabletFloor: data.tabletFloor ? String(data.tabletFloor) : void 0,
          customerName: data.customerName ? String(data.customerName) : "",
          staff: String(data.staff || ""),
          paymentMethod: data.paymentMethod ? String(data.paymentMethod) : "",
          isDuplicate: Boolean(data.isDuplicate),
          roundBill: Boolean(data.roundBill),
          prePayment: Boolean(data.prePayment),
          reservationId: data.reservationId ? String(data.reservationId) : void 0,
          reprintReason: data.reprintReason ? String(data.reprintReason) : void 0,
          reprintApprovedBy: data.reprintApprovedBy ? String(data.reprintApprovedBy) : void 0,
          reprintedBy: data.reprintedBy ? String(data.reprintedBy) : void 0,
          reprintedAt: data.reprintedAt ? String(data.reprintedAt) : void 0,
          gstin: data.gstin ? String(data.gstin) : "",
          items,
          subtotal: Number(amt.subtotal) || 0,
          discount: Number(amt.discount) || 0,
          serviceCharge: Number(amt.serviceCharge) || 0,
          cgst: Number(amt.cgst) || 0,
          sgst: Number(amt.sgst) || 0,
          roundOff: Number(amt.roundOff) || 0,
          total: Number(amt.total) || 0,
          tenders: Array.isArray(data.tenders) ? data.tenders.filter((t) => t && t.method).map((t) => ({ method: String(t.method), amount: Number(t.amount) || 0 })) : void 0
        });
      } else {
        kots.push({
          at,
          tableId: String(data.tableId || ""),
          reservationId: data.reservationId ? String(data.reservationId) : void 0,
          customerName: data.customerName ? String(data.customerName) : "",
          staff: String(data.staff || ""),
          roundNum: Number(data.roundNum) || 0,
          roundTotal: Number(data.roundTotal) || 0,
          destinations: Array.isArray(data.destinations) ? data.destinations : [],
          isDuplicate: Boolean(data.isDuplicate),
          items,
          punchedBy: data.punchedBy ? String(data.punchedBy) : "",
          punchedAt: data.punchedAt ? String(data.punchedAt) : void 0,
          floorLabel: data.floorLabel ? String(data.floorLabel) : "",
          tabletFloor: data.tabletFloor ? String(data.tabletFloor) : void 0
        });
      }
    });
  } catch (e) {
    console.error("[getBillKotPrintsByRange] failed", e);
    if (strict) throw e;
    throw e;
  }
  return { bills, kots };
}

// artifacts/pos-system/src/lib/bill-due.ts
var COL = "billDue";
function computeNcBill(items, compCap = 1e3) {
  const mapped = (items || []).map((it) => ({
    n: it.n,
    p: it.p || 0,
    qty: it.qty || 0,
    cat: "",
    t: it.t === "food" ? "food" : "drink",
    // NC items don't carry an `alc` flag; mirror the bar default — food is
    // GST-applicable, every drink is treated as alcohol (GST-exempt).
    alc: it.t === "food" ? false : true
  }));
  const b = computeHodBreakdown(mapped);
  const r22 = (n) => Math.round(n * 100) / 100;
  const subtotal = b.subtotal;
  const compApplied = Math.min(compCap, subtotal);
  const chargeableBase = Math.max(0, subtotal - compApplied);
  const frac = subtotal > 0 ? chargeableBase / subtotal : 0;
  const serviceCharge = r22(b.serviceCharge * frac);
  const gst = r22(b.gst * frac);
  const cgst = r22(b.cgst * frac);
  const sgst = r22(b.sgst * frac);
  const dueRaw = chargeableBase + serviceCharge + gst;
  const amountDue = Math.round(dueRaw);
  const roundOff = r22(amountDue - dueRaw);
  const totalBill = compApplied + amountDue;
  return {
    subtotal,
    serviceCharge,
    gst,
    cgst,
    sgst,
    roundOff,
    totalBill,
    compApplied,
    amountDue
  };
}
function computeChargeBill(items) {
  const b = computeNcBill(items, 0);
  return {
    subtotal: b.subtotal,
    serviceCharge: b.serviceCharge,
    gst: b.gst,
    cgst: b.cgst,
    sgst: b.sgst,
    roundOff: b.roundOff,
    total: b.totalBill
  };
}
async function fetchNcForRange(start, end) {
  try {
    const parse = (s) => {
      const [y, m, d] = s.split("-").map(Number);
      return new Date(y, (m || 1) - 1, d || 1);
    };
    const fmt = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    const nights = [];
    let cur = parse(start);
    const last = parse(end);
    let guard = 0;
    while (cur <= last && guard++ < 400) {
      nights.push(fmt(cur));
      cur.setDate(cur.getDate() + 1);
    }
    const byId = /* @__PURE__ */ new Map();
    if (nights.length === 0) return [];
    const jobs = [];
    jobs.push((async () => {
      const snap = await getDocs(query(
        collection(db, COL),
        where("operationalNight", ">=", nights[0]),
        where("operationalNight", "<=", nights[nights.length - 1])
      ));
      snap.forEach((d) => byId.set(d.id, { id: d.id, ...d.data() }));
    })());
    for (let i = 0; i < nights.length; i += 30) {
      const chunk = nights.slice(i, i + 30);
      for (const field of ["roundNights", "paymentNights"]) {
        jobs.push((async () => {
          try {
            const snap = await getDocs(query(collection(db, COL), where(field, "array-contains-any", chunk)));
            snap.forEach((d) => byId.set(d.id, { id: d.id, ...d.data() }));
          } catch {
          }
        })());
      }
    }
    await Promise.all(jobs);
    return Array.from(byId.values());
  } catch (e) {
    console.warn("[billDue.fetchForRange] failed", e);
    return [];
  }
}

// artifacts/pos-system/src/lib/venue-sales.ts
async function fetchVenueRange(startNight, endNight, strict = false) {
  const rangeDocs = async (col, field) => {
    try {
      const q = query(
        collection(db, col),
        where(field, ">=", startNight),
        where(field, "<=", endNight)
      );
      const snap = await (strict ? getDocsFromServer(q) : getDocs(q));
      return snap.docs.map((d) => ({ id: d.id, _docId: d.id, ...d.data() }));
    } catch (error) {
      if (strict) throw error;
      return [];
    }
  };
  const rangeBillDue = async () => {
    try {
      const nights = listNights(startNight, endNight);
      if (nights.length === 0) return [];
      const chunks = [];
      for (let i = 0; i < nights.length; i += 30) chunks.push(nights.slice(i, i + 30));
      const byId = /* @__PURE__ */ new Map();
      const jobs = [];
      for (const ch of chunks) {
        for (const field of ["roundNights", "paymentNights"]) {
          jobs.push((async () => {
            try {
              const q = query(collection(db, "billDue"), where(field, "array-contains-any", ch));
              const snap = await (strict ? getDocsFromServer(q) : getDocs(q));
              snap.docs.forEach((d) => byId.set(d.id, { id: d.id, ...d.data() }));
            } catch (error) {
              if (strict) throw error;
            }
          })());
        }
      }
      await Promise.all(jobs);
      return Array.from(byId.values());
    } catch (error) {
      if (strict) throw error;
      return [];
    }
  };
  const [reservations, history, covers, ncRange, ncBillDue, bookings] = await Promise.all([
    rangeDocs("tableReservations", "date"),
    rangeDocs("tableHistory", "date"),
    rangeDocs("covers", "date"),
    rangeDocs("billDue", "operationalNight"),
    rangeBillDue(),
    rangeDocs("bookings", "date")
  ]);
  const ncMap = /* @__PURE__ */ new Map();
  for (const d of ncRange) ncMap.set(String(d.id || ""), d);
  for (const d of ncBillDue) ncMap.set(String(d.id || ""), d);
  const nc = Array.from(ncMap.values());
  return { reservations, history, covers, nc, bookings };
}
var zeroPay = () => ({
  wallet: 0,
  cash: 0,
  card: 0,
  upi: 0,
  online: 0,
  aggregator: 0,
  comp: 0,
  other: 0
});
var zeroSales = (night) => ({
  night,
  netSales: 0,
  grossSales: 0,
  tableNet: 0,
  tableGross: 0,
  barNet: 0,
  barGross: 0,
  openNet: 0,
  openGross: 0,
  openOrders: 0,
  compNet: 0,
  compGross: 0,
  ncBillDueNet: 0,
  settledOrders: 0,
  settledGuests: 0,
  settledBase: 0,
  settledDiscount: 0,
  settledNet: 0,
  settledTotal: 0,
  settledSC: 0,
  settledTax: 0,
  settledFood: 0,
  settledDrink: 0,
  serviceCharge: 0,
  tax: 0,
  discount: 0,
  inhouseDiscount: 0,
  aggregatorDiscount: 0,
  foodSales: 0,
  drinkSales: 0,
  orders: 0,
  guests: 0,
  entryCollected: 0,
  coverChargesAtDoor: 0,
  recharges: 0,
  redeemed: 0,
  notRedeemed: 0,
  walletOffBills: 0,
  ncComp: 0,
  ncDiscount: 0,
  ncWaived: 0,
  ncDue: 0,
  ncOwner: 0,
  ncLadies: 0,
  ncBillDueBilled: 0,
  ncBillDueOutstanding: 0,
  pay: zeroPay(),
  aggByPlatform: zeroAggByPlatform(),
  grossTally: zeroGrossTally(),
  compBills: []
});
var zeroGrossTally = () => ({
  tender: zeroPay(),
  giveaway: 0,
  comp: 0,
  unsettled: 0
});
var zeroAggByPlatform = () => ({
  zomato: { gross: 0, net: 0, disc: 0 },
  swiggy: { gross: 0, net: 0, disc: 0 },
  eazydiner: { gross: 0, net: 0, disc: 0 },
  other: { gross: 0, net: 0, disc: 0 }
});
var aggPlatformKey = (name) => {
  const s = (name || "").toLowerCase();
  if (s.includes("zomato")) return "zomato";
  if (s.includes("swiggy")) return "swiggy";
  if (s.includes("eazydiner") || s.includes("eazy")) return "eazydiner";
  return "other";
};
var num = (v) => typeof v === "number" && isFinite(v) ? v : 0;
var isInhouse = (r) => {
  const s = ((r.aggregator || r.source || "") + "").toLowerCase();
  if (/swiggy|zomato|eazydiner|eazydinner/.test(s)) return false;
  return s === "" || s === "inhouse" || s === "in-house" || s === "corporate" || s === "walkin" || s === "walk-in";
};
var SMOKE_RE = /\b(?:smokes?|hookahs?|hooka|tobacco|sheesha|shisha|cigars?|cigarettes?|paan|vapes?)\b/i;
var normName = (s) => s.toLowerCase().replace(/\s+/g, " ").trim();
var tenderKey = (method) => {
  const m = (method || "").toLowerCase();
  if (m.includes("cash")) return "cash";
  if (m.includes("card")) return "card";
  if (m.includes("upi")) return "upi";
  if (m.includes("paid_online") || m.includes("online") || m.includes("razorpay")) return "online";
  return "other";
};
function aggregateNight(night, res, hist, covers, ncRows, bookings, foodNames2) {
  const out = zeroSales(night);
  const bIsGuestlist = (b) => String(b.entryType || "").startsWith("guestlist_");
  const bIsOnlyEntry = (b) => {
    const et = String(b.entryType || "").toLowerCase();
    return et === "entryonly" || et === "only_entry" || et === "entry_only";
  };
  const bIsTable = (b) => !!b._isTable || !!String(b.tableType || "").trim();
  const bPaid = (b) => {
    const pid = String(b.paymentId || "");
    const paidOnline = !!pid && !pid.startsWith("cash_");
    const cashCollected = pid.startsWith("cash_") && !!b.checkedIn;
    return paidOnline || cashCollected;
  };
  for (const b of bookings) {
    if (bIsGuestlist(b) || !bPaid(b)) continue;
    if (bIsOnlyEntry(b)) {
      const entryPortion = num(b.entryFee) || num(b.total);
      out.entryCollected += entryPortion;
    } else if (!bIsTable(b)) {
      out.entryCollected += Math.max(0, num(b.entryFee));
    }
  }
  const seen = /* @__PURE__ */ new Set();
  const processRes = (r) => {
    const st = (r.status || "").toLowerCase();
    if (st === "cancelled" || st === "voided") return;
    if (r.movedToBillDue) return;
    const pm = String(r.paymentMode || "").toLowerCase();
    if (pm === "owner" || pm.startsWith("owner") || r.ownerTab) return;
    if (pm === "nc_comp" || pm.includes("nc_comp") || r.ncComp === true) return;
    const dedupeKey = r.bookingRef ? `ref:${r.bookingRef}` : `cmp:${(r.tableId || "").toUpperCase()}|${r.bookedAt || ""}|${num(r.amountPaid)}|${r.arrivalTime || ""}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    const items = (r.tabRounds || []).flatMap((rd) => rd.items || []);
    const bd = computeHodBreakdown(items);
    const subtotal = bd.subtotal;
    const isPaid = (r.paymentStatus || "").toLowerCase() === "paid";
    let sc, tax, disc;
    if (isPaid) {
      sc = num(r.serviceChargeAmount);
      tax = num(r.taxAmount);
      disc = num(r.discountAmount);
    } else {
      sc = bd.serviceCharge;
      tax = bd.gst;
      disc = num(r.discountAmount) > 0 ? num(r.discountAmount) : subtotal * (num(r.discountPercent) / 100);
    }
    const billFinal = Math.max(0, subtotal + sc + tax - disc);
    const realized = isPaid ? num(r.amountPaid) || billFinal : 0;
    const value = isPaid ? realized : billFinal;
    out.guests += num(r.partySize);
    out.tableNet += Math.max(0, subtotal - disc);
    out.tableGross += subtotal + sc + tax;
    out.serviceCharge += sc;
    out.tax += tax;
    out.foodSales += bd.foodSubtotal;
    out.drinkSales += bd.drinkSubtotal;
    if (value > 0) out.orders += 1;
    if (isInhouse(r)) {
      out.inhouseDiscount += disc;
    } else {
      out.aggregatorDiscount += disc;
      if (isPaid && disc === 0) {
        const aggGross = num(r.aggregatorGrossAmount) || (num(r.amountPaid) || billFinal);
        const aggNet = r.aggregatorNetAmount ?? (r.amountPaid ?? aggGross);
        out.aggregatorDiscount += Math.max(0, aggGross - num(aggNet));
      }
    }
    const gt = out.grossTally;
    const grossHere = subtotal + sc + tax;
    const comp = r.complimentary;
    if (comp) {
      const compVal = num(r.complimentaryValue) || subtotal + sc + tax - disc;
      const rr = r;
      if (!rr.ncComp) out.pay.comp += compVal;
      out.compNet += Math.max(0, subtotal - disc);
      out.compGross += grossHere;
      gt.comp += grossHere;
      if (!rr.ncComp) out.compBills.push({
        night,
        tableId: String(r.tableId || ""),
        name: String(rr.customerName || r.customerName || ""),
        captain: String(rr.captainName || rr.createdBy || ""),
        value: Math.round(compVal),
        reason: String(rr.complimentaryReason || ""),
        approvedBy: String(rr.complimentaryApprovedBy || "")
      });
    } else if (isPaid) {
      if (!isInhouse(r)) {
        const aggGross = num(r.aggregatorGrossAmount) || (num(r.amountPaid) || billFinal);
        const aggNet = r.aggregatorNetAmount ?? (r.amountPaid ?? aggGross);
        out.pay.aggregator += num(aggNet);
        const pk = aggPlatformKey((r.aggregator || r.source || "") + "");
        const isNewModel = disc > 0 && Math.abs(aggGross - num(aggNet)) < 1;
        out.aggByPlatform[pk].gross += isNewModel ? aggGross + disc : aggGross;
        out.aggByPlatform[pk].net += num(aggNet);
        out.aggByPlatform[pk].disc += disc + (disc === 0 ? Math.max(0, aggGross - num(aggNet)) : 0);
        const aggWallet = num(r.walletPaidAmount);
        gt.tender.aggregator += num(aggNet);
        gt.tender.wallet += aggWallet;
        gt.giveaway += grossHere - num(aggNet) - aggWallet;
      } else {
        const walletSlice = num(r.walletPaidAmount);
        const direct = Math.max(0, num(r.amountPaid) - walletSlice);
        const splits = r.paymentSplits;
        if (splits && splits.length) {
          const sum = splits.reduce((s, sp) => s + num(sp.amount), 0);
          const f = sum > 0 ? direct / sum : 0;
          for (const sp of splits) {
            out.pay[tenderKey(sp.method)] += num(sp.amount) * f;
            gt.tender[tenderKey(sp.method)] += num(sp.amount) * f;
          }
        } else if (direct > 0) {
          out.pay[tenderKey(r.paymentMode || "")] += direct;
          gt.tender[tenderKey(r.paymentMode || "")] += direct;
        }
        gt.tender.wallet += walletSlice;
        gt.giveaway += grossHere - direct - walletSlice;
      }
    } else {
      gt.unsettled += grossHere;
      out.openNet += Math.max(0, subtotal - disc);
      out.openGross += grossHere;
      if (billFinal > 0) out.openOrders += 1;
    }
  };
  for (const r of res) processRes(r);
  for (const r of hist) processRes(r);
  const bar = covers.filter((c) => !c.isTableBooking && (c.tableId || "").toUpperCase() !== "NC");
  const activated = bar.filter((c) => num(c.coverActivated) > 0);
  let drinkSales = 0, foodSales = 0, otherSales = 0;
  const classify = (name, cat, t) => {
    const isSmoke = SMOKE_RE.test(cat) || SMOKE_RE.test(name);
    const isFood2 = t === "food" || (foodNames2?.has(normName(name)) ?? false) || /^food/i.test(cat);
    return isSmoke ? "other" : isFood2 ? "food" : "drink";
  };
  for (const c of bar) {
    for (const rd of c.tabRounds || []) {
      if (!rd || rd.status !== "activated" && rd.status !== "served") continue;
      for (const it of rd.items || []) {
        const line = num(it.p) * num(it.qty);
        const k = classify(it.n || "\u2014", String(it.cat || ""), it.t);
        if (k === "other") otherSales += line;
        else if (k === "food") foodSales += line;
        else drinkSales += line;
      }
    }
  }
  const ncLegacy = ncRows.filter((r) => !r.kind && r.operationalNight === night);
  const ncCompRows = ncRows.filter((r) => r.kind === "comp" && r.operationalNight === night);
  const ncLadiesRows = ncRows.filter((r) => r.kind === "ladies" && r.operationalNight === night);
  const ncOwnerRows = ncRows.filter((r) => r.kind === "owner" && r.operationalNight === night);
  const ncBillDueRows = ncRows.filter((r) => r.kind === "billdue");
  let ncChargeSC = 0, ncChargeTax = 0, ncChargeGross = 0, ncChargeBillCount = 0;
  for (const r of ncLegacy) {
    const items = r.items || [];
    const rb = computeNcBill(items, 1e3);
    ncChargeSC += rb.serviceCharge;
    ncChargeTax += rb.gst;
    ncChargeGross += rb.amountDue;
    if (rb.amountDue > 0) ncChargeBillCount += 1;
    const fracR = rb.subtotal > 0 ? Math.min(1, Math.max(0, (rb.subtotal - rb.compApplied) / rb.subtotal)) : 0;
    if (fracR <= 0) continue;
    for (const it of items) {
      const chargeLine = num(it.p) * num(it.qty) * fracR;
      if (chargeLine <= 0) continue;
      const k = classify(it.n || "\u2014", "", it.t);
      if (k === "other") otherSales += chargeLine;
      else if (k === "food") foodSales += chargeLine;
      else drinkSales += chargeLine;
    }
  }
  const baseSales = drinkSales + foodSales + otherSales;
  let billCount = 0, discountTotal = 0, scTotal = 0, taxTotal = 0;
  const atMs = (b) => {
    const t = new Date(b?.at || 0).getTime();
    return isNaN(t) ? 0 : t;
  };
  for (const c of bar) {
    const log = (c.walletBillPrintLog || []).filter((b) => !b.isDuplicate);
    if (log.length === 0) continue;
    const rb = log.filter((b) => b.roundBill);
    const legacy = log.filter((b) => !b.roundBill);
    for (const e of rb) {
      billCount += 1;
      discountTotal += num(e.discount);
      scTotal += num(e.serviceCharge);
      taxTotal += num(e.tax);
    }
    if (legacy.length > 0) {
      const last = legacy.reduce((a, b) => atMs(b) >= atMs(a) ? b : a);
      billCount += 1;
      discountTotal += num(last.discount);
      scTotal += num(last.serviceCharge);
      taxTotal += num(last.tax);
    }
  }
  scTotal += ncChargeSC;
  taxTotal += ncChargeTax;
  const ncDiscount = ncLegacy.filter((r) => r.status !== "open" && r.paymentMethod !== "waived" && typeof r.finalAmount === "number" && num(r.amountDue) - num(r.finalAmount) > 0).reduce((s, r) => s + (num(r.amountDue) - num(r.finalAmount)), 0);
  const barRedeemed = activated.reduce((s, c) => s + Math.max(0, num(c.coverActivated) - num(c.coverBalance)), 0);
  out.barNet = Math.max(0, baseSales - discountTotal);
  out.barGross = barRedeemed + ncChargeGross;
  out.serviceCharge += scTotal;
  out.tax += taxTotal;
  out.inhouseDiscount += discountTotal + ncDiscount;
  out.ncDiscount += ncDiscount;
  out.ncDue += ncChargeGross;
  out.foodSales += foodSales;
  out.drinkSales += drinkSales;
  out.orders += billCount + ncChargeBillCount;
  for (const r of ncLegacy) {
    if (r.status === "open") continue;
    if (r.paymentMethod === "waived") {
      out.pay.comp += num(r.amountDue);
      out.ncWaived += num(r.amountDue);
      continue;
    }
    const collected = typeof r.finalAmount === "number" ? num(r.finalAmount) : num(r.amountDue);
    out.pay[tenderKey(String(r.paymentMethod || ""))] += collected;
  }
  for (const r of ncOwnerRows) {
    if (r.waived) continue;
    out.ncOwner += num(r.amountDue);
  }
  for (const r of ncBillDueRows) {
    for (const rd of (r.rounds || []).filter((x) => x.night === night)) {
      const items = rd.items || [];
      const rb = computeChargeBill(items);
      out.barNet += rb.subtotal;
      out.ncBillDueNet += rb.subtotal;
      out.barGross += rb.total;
      out.serviceCharge += rb.serviceCharge;
      out.tax += rb.gst;
      out.ncBillDueBilled += rb.total;
      out.orders += 1;
      for (const it of items) {
        const line = num(it.p) * num(it.qty);
        if (line <= 0) continue;
        const k = classify(it.n || "\u2014", "", it.t);
        if (k === "food") out.foodSales += line;
        else if (k === "drink") out.drinkSales += line;
      }
    }
    for (const p of (r.payments || []).filter((x) => x.night === night)) {
      const amt = num(p.amount);
      if (amt <= 0) continue;
      const m = String(p.method || "");
      if (m === "waived" || m === "complimentary") out.pay.comp += amt;
      else out.pay[tenderKey(m)] += amt;
    }
  }
  for (const c of covers) {
    const activatedAmt = num(c.coverActivated);
    if (activatedAmt <= 0) continue;
    const topUps = num(c.topUpTotal);
    out.coverChargesAtDoor += Math.max(0, activatedAmt - topUps);
    out.recharges += topUps;
    out.redeemed += Math.max(0, activatedAmt - num(c.coverBalance));
    out.notRedeemed += Math.max(0, num(c.coverBalance));
    if (!c.isTableBooking) {
      out.guests += num(c.partySize) || num(c.guests) || 1;
    }
    let assigned = 0;
    const txns = c.transactions || [];
    for (const tx of txns) {
      const ty = String(tx.type || "");
      const amt = num(tx.amount);
      if (ty === "split_topup") {
        const sp = tx.split || {};
        out.pay.cash += num(sp.cash);
        out.pay.upi += num(sp.upi);
        out.pay.card += num(sp.card);
        assigned += num(sp.cash) + num(sp.upi) + num(sp.card);
      } else if (/_topup$/.test(ty) && amt > 0) {
        out.pay[tenderKey(ty.replace(/_topup$/, ""))] += amt;
        assigned += amt;
      }
    }
    const rest = activatedAmt - assigned;
    if (rest > 0.5) {
      const aSplit = c.coverPaymentSplit;
      const aSum = aSplit ? num(aSplit.cash) + num(aSplit.upi) + num(aSplit.card) : 0;
      if (aSum > 0) {
        const fc = num(aSplit.cash) / aSum, fu = num(aSplit.upi) / aSum;
        const rc = rest * fc, ru = rest * fu;
        out.pay.cash += rc;
        out.pay.upi += ru;
        out.pay.card += rest - rc - ru;
      } else {
        out.pay[tenderKey(String(
          c.coverPaymentMethod || c.paymentMethod || ""
        ))] += rest;
      }
    }
  }
  const ncCompOf = (r) => {
    if (typeof r.compApplied === "number") return num(r.compApplied);
    return (r.items || []).filter((it) => it.free).reduce((s, it) => s + num(it.qty) * num(it.p ?? it.price), 0);
  };
  out.ncComp = [...ncLegacy, ...ncCompRows].reduce((s, r) => s + ncCompOf(r), 0);
  out.pay.comp += out.ncComp;
  out.ncLadies = ncLadiesRows.reduce((s, r) => s + ncCompOf(r), 0);
  out.netSales = out.tableNet + out.barNet;
  out.grossSales = out.tableGross + out.barGross;
  out.discount = out.inhouseDiscount + out.aggregatorDiscount;
  return out;
}
function sumSales(nights) {
  const t = zeroSales("");
  for (const n of nights) {
    t.netSales += n.netSales;
    t.grossSales += n.grossSales;
    t.tableNet += n.tableNet;
    t.tableGross += n.tableGross;
    t.barNet += n.barNet;
    t.barGross += n.barGross;
    t.openNet += n.openNet;
    t.openGross += n.openGross;
    t.openOrders += n.openOrders;
    t.compNet += n.compNet;
    t.compGross += n.compGross;
    t.ncBillDueNet += n.ncBillDueNet;
    t.settledOrders += n.settledOrders;
    t.settledGuests += n.settledGuests;
    t.settledBase += n.settledBase;
    t.settledDiscount += n.settledDiscount;
    t.settledNet += n.settledNet;
    t.settledTotal += n.settledTotal;
    t.settledSC += n.settledSC;
    t.settledTax += n.settledTax;
    t.settledFood += n.settledFood;
    t.settledDrink += n.settledDrink;
    t.serviceCharge += n.serviceCharge;
    t.tax += n.tax;
    t.discount += n.discount;
    t.inhouseDiscount += n.inhouseDiscount;
    t.aggregatorDiscount += n.aggregatorDiscount;
    t.foodSales += n.foodSales;
    t.drinkSales += n.drinkSales;
    t.orders += n.orders;
    t.guests += n.guests;
    t.entryCollected += n.entryCollected;
    t.coverChargesAtDoor += n.coverChargesAtDoor;
    t.recharges += n.recharges;
    t.redeemed += n.redeemed;
    t.notRedeemed += n.notRedeemed;
    t.walletOffBills += n.walletOffBills;
    t.ncComp += n.ncComp;
    t.ncDiscount += n.ncDiscount;
    t.ncWaived += n.ncWaived;
    t.ncDue += n.ncDue;
    t.ncOwner += n.ncOwner;
    t.ncLadies += n.ncLadies;
    t.ncBillDueBilled += n.ncBillDueBilled;
    t.ncBillDueOutstanding += n.ncBillDueOutstanding;
    t.pay.wallet += n.pay.wallet;
    t.pay.cash += n.pay.cash;
    t.pay.card += n.pay.card;
    t.pay.upi += n.pay.upi;
    t.pay.online += n.pay.online;
    t.pay.aggregator += n.pay.aggregator;
    t.pay.comp += n.pay.comp;
    t.pay.other += n.pay.other;
    for (const k of ["zomato", "swiggy", "eazydiner", "other"]) {
      t.aggByPlatform[k].gross += n.aggByPlatform[k].gross;
      t.aggByPlatform[k].net += n.aggByPlatform[k].net;
      t.aggByPlatform[k].disc += n.aggByPlatform[k].disc;
    }
    for (const k of Object.keys(t.grossTally.tender)) {
      t.grossTally.tender[k] += n.grossTally.tender[k];
    }
    t.grossTally.giveaway += n.grossTally.giveaway;
    t.grossTally.comp += n.grossTally.comp;
    t.grossTally.unsettled += n.grossTally.unsettled;
    if (n.compBills.length) t.compBills.push(...n.compBills);
  }
  return t;
}
function aggregateVenueSales(raw, foodNames2) {
  const nights = /* @__PURE__ */ new Set();
  for (const r of raw.reservations) if (r.date) nights.add(r.date);
  for (const r of raw.history) if (r.date) nights.add(r.date);
  for (const c of raw.covers) if (c.date) nights.add(c.date);
  for (const n of raw.nc) {
    if (n.kind === "billdue") {
      for (const rn of n.roundNights || []) if (rn) nights.add(rn);
      for (const pn of n.paymentNights || []) if (pn) nights.add(pn);
    } else if (n.operationalNight) nights.add(n.operationalNight);
  }
  for (const b of raw.bookings) {
    const d = (b.date || "").slice(0, 10);
    if (d) nights.add(d);
  }
  const byNight = (arr, n) => arr.filter((d) => d.date === n);
  const perNight = Array.from(nights).sort().map(
    (n) => aggregateNight(
      n,
      byNight(raw.reservations, n),
      byNight(raw.history, n),
      raw.covers.filter((c) => c.date === n),
      raw.nc.filter((d) => d.kind === "billdue" ? (d.roundNights || []).includes(n) || (d.paymentNights || []).includes(n) : d.operationalNight === n),
      raw.bookings.filter((b) => (b.date || "").slice(0, 10) === n),
      foodNames2
    )
  );
  const tickets = buildSalesTickets(raw);
  const byTicketNight = new Map(perNight.map((p) => [p.night, p]));
  const prepaidByNight = /* @__PURE__ */ new Map();
  const barRechargeByNight = /* @__PURE__ */ new Map();
  for (const tk of tickets) {
    const p = tk.night ? byTicketNight.get(tk.night) : void 0;
    if (!p) continue;
    p.settledOrders += 1;
    p.settledGuests += num(tk.guests);
    p.settledBase += tk.basePrice;
    p.settledDiscount += tk.discount;
    p.settledNet += tk.netSales;
    p.settledTotal += tk.total;
    p.settledSC += tk.serviceCharge;
    p.settledTax += tk.tax;
    for (const it of tk.items || []) {
      const nm = String(it.n || "");
      const cat = String(it.cat || "");
      if (SMOKE_RE.test(cat) || SMOKE_RE.test(nm)) continue;
      const isFood2 = it.t === "food" || /^food/i.test(cat);
      if (isFood2) p.settledFood += it.line;
      else p.settledDrink += it.line;
    }
    prepaidByNight.set(tk.night, (prepaidByNight.get(tk.night) || 0) + tk.prepaid);
    if (tk.barCover) {
      const rt = tk.cash + tk.card + tk.upi - num(tk.directPaid);
      barRechargeByNight.set(tk.night, (barRechargeByNight.get(tk.night) || 0) + rt);
    }
  }
  for (const p of perNight) {
    const resid = p.redeemed - (prepaidByNight.get(p.night) || 0) - (barRechargeByNight.get(p.night) || 0);
    p.walletOffBills = Math.abs(resid) < 1 ? 0 : resid;
  }
  return { total: sumSales(perNight), perNight };
}
var ticketTenderOf = (method) => {
  const m = (method || "").toLowerCase();
  if (m.includes("wallet") || m.includes("prepaid")) return "prepaid";
  if (m.includes("cash")) return "cash";
  if (m.includes("card")) return "card";
  if (m.includes("upi")) return "upi";
  if (m.includes("due") || m.includes("credit") || m.includes("later") || m.includes("salary")) return "due";
  if (m.includes("online") || m.includes("razorpay") || m.includes("paid_online")) return "upi";
  if (m.includes("swiggy")) return "swiggy";
  if (m.includes("zomato")) return "zomato";
  return "cash";
};
function buildSalesTickets(raw) {
  const rows = [];
  const seen = /* @__PURE__ */ new Set();
  const pushTable = (r) => {
    const st0 = (r.status || "").toLowerCase();
    if (st0 === "cancelled" || st0 === "voided") return;
    const dedupeKey = r.bookingRef ? `ref:${r.bookingRef}` : `cmp:${(r.tableId || "").toUpperCase()}|${r.bookedAt || ""}|${num(r.amountPaid)}|${r.arrivalTime || ""}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    const ps = (r.paymentStatus || "").toLowerCase();
    if (ps !== "paid" && ps !== "settled") return;
    const isBillDue = !!r.movedToBillDue;
    if (!isBillDue) {
      if (r.complimentary) return;
      if (r.ownerTab) return;
      const pmLower = String(r.paymentMode || "").toLowerCase();
      if (pmLower === "nc_comp" || pmLower.includes("nc_comp") || r.ncComp === true) return;
    }
    const items = (r.tabRounds || []).flatMap((rd) => rd.items || []);
    const bd = computeHodBreakdown(items);
    const subtotal = bd.subtotal;
    const sc = num(r.serviceChargeAmount);
    const tax = num(r.taxAmount);
    const inhouse = isInhouse(r);
    const grossWithTax = subtotal + sc + tax;
    let disc, net, total, walletPaid = 0;
    if (inhouse) {
      disc = num(r.discountAmount);
      net = Math.max(0, subtotal - disc);
      const billFinal = Math.max(0, grossWithTax - disc);
      total = Math.round(num(r.amountPaid) || billFinal);
    } else {
      const aggNet = Math.round(num(r.aggregatorNetAmount ?? r.amountPaid ?? grossWithTax));
      walletPaid = Math.max(0, Math.round(num(r.walletPaidAmount)));
      total = walletPaid + aggNet;
      const stampedPreTaxDisc = Math.max(0, Math.round(num(r.discountAmount)));
      disc = stampedPreTaxDisc > 0 ? stampedPreTaxDisc : Math.max(0, Math.round((grossWithTax - total) * 100) / 100);
      net = Math.round((subtotal - disc) * 100) / 100;
    }
    if (total <= 0) return;
    const roundOff = Math.round((total - (net + sc + tax)) * 100) / 100;
    const row = {
      ticketNo: String(r.invoiceNumber || r.bookingRef || r.billNumber || r.tableId || ""),
      night: String(r.date || ""),
      guests: num(r.partySize),
      closeAt: String(r.paidAt || r.bookedAt || ""),
      basePrice: subtotal,
      discount: disc,
      netSales: net,
      serviceCharge: sc,
      tax,
      roundOff,
      total,
      // 2026-07-15 — a stamped discountAmount on an aggregator row means the
      // discount was PRE-tax (new model / FD7-style in-house disc), so weight
      // SC/GST on the discounted lines like an in-house row.
      postTaxDiscount: !inhouse && !(num(r.discountAmount) > 0),
      cash: 0,
      swiggy: 0,
      zomato: 0,
      token: 0,
      card: 0,
      due: 0,
      upi: 0,
      prepaid: 0,
      items: items.map((it) => ({
        n: String(it.n || "\u2014"),
        cat: String(it.cat || "") || void 0,
        t: it.t,
        alc: it.alc,
        qty: num(it.qty) || 1,
        line: num(it.p) * (num(it.qty) || 1)
      }))
    };
    if (!inhouse) {
      const s = ((r.aggregator || r.source || "") + "").toLowerCase();
      const col = s.includes("zomato") ? "zomato" : s.includes("swiggy") ? "swiggy" : "upi";
      row.prepaid += walletPaid;
      row[col] += total - walletPaid;
    } else {
      const prepaid = Math.min(total, Math.max(0, Math.round(num(r.walletPaidAmount))));
      row.prepaid += prepaid;
      const remainder = total - prepaid;
      if (remainder > 0) {
        const splits = r.paymentSplits;
        if (splits && splits.length) {
          const sumSp = splits.reduce((s, sp) => s + num(sp.amount), 0);
          const f = sumSp > 0 ? remainder / sumSp : 0;
          let assigned = 0;
          splits.forEach((sp, i) => {
            const amt = i === splits.length - 1 ? remainder - assigned : Math.round(num(sp.amount) * f);
            assigned += amt;
            row[ticketTenderOf(sp.method)] += amt;
          });
        } else {
          const rawMode = String(r.paymentMode || "");
          const remainderMode = /^wallet\+/i.test(rawMode) ? rawMode.slice(rawMode.indexOf("+") + 1) : rawMode;
          row[ticketTenderOf(remainderMode)] += remainder;
        }
      }
    }
    rows.push(row);
  };
  for (const r of raw.reservations) pushTable(r);
  for (const r of raw.history) pushTable(r);
  const ownerCoverRefs = /* @__PURE__ */ new Set();
  const ncCompCoverRefs = /* @__PURE__ */ new Set();
  for (const r of [...raw.reservations, ...raw.history]) {
    if (!r.bookingRef) continue;
    if (r.ownerTab === true) {
      ownerCoverRefs.add(r.bookingRef);
    }
    if (r.complimentary === true || r.ncComp === true) {
      ncCompCoverRefs.add(r.bookingRef);
    }
  }
  for (const c of raw.covers) {
    if ((c.tableId || "").toUpperCase() === "NC") continue;
    const coverRef = String(c.ref || "");
    if (coverRef && ownerCoverRefs.has(coverRef)) continue;
    if (coverRef && ncCompCoverRefs.has(coverRef)) continue;
    const log = (c.walletBillPrintLog || []).filter((b) => !b.isDuplicate);
    const atMs = (b) => {
      const t = new Date(b?.at || 0).getTime();
      return isNaN(t) ? 0 : t;
    };
    const liveRounds = (c.tabRounds || []).filter((rd) => rd && (rd.status === "activated" || rd.status === "served"));
    if (c.isTableBooking) {
      const barOnlyRounds = liveRounds.filter(
        (rd) => typeof rd.source === "string" && rd.source.toLowerCase().includes("bar")
      );
      if (barOnlyRounds.length === 0) continue;
      const bAmts = computeCumulativeBreakdownFromRounds(barOnlyRounds, 0, true);
      const bTotal = Math.round(num(bAmts.total));
      if (bTotal <= 0) continue;
      const bSc = num(bAmts.serviceCharge);
      const bTax = num(bAmts.cgst) + num(bAmts.sgst);
      const bDisc = num(bAmts.discount);
      const bSubtotal = num(bAmts.subtotal);
      const bNet = Math.max(0, bSubtotal - bDisc);
      const bRoundOff = Math.round((bTotal - (bNet + bSc + bTax)) * 100) / 100;
      const bLastAt = barOnlyRounds.reduce((mx, rd) => {
        const t = new Date(rd.activatedAt || rd.placedAt || 0).getTime();
        return isNaN(t) ? mx : Math.max(mx, t);
      }, 0);
      const bItems = [];
      for (const rd of barOnlyRounds) {
        for (const it of rd.items || []) {
          bItems.push({
            n: String(it.n || "\u2014"),
            cat: String(it.cat || "") || void 0,
            t: it.t,
            alc: it.alc,
            qty: num(it.qty) || 1,
            line: num(it.p) * (num(it.qty) || 1)
          });
        }
      }
      rows.push({
        ticketNo: `${(coverRef || c.tableId || "").toUpperCase()}-BAR`,
        night: String(c.date || ""),
        guests: 0,
        // already counted on the table reservation row
        closeAt: bLastAt ? new Date(bLastAt).toISOString() : "",
        basePrice: bSubtotal,
        discount: bDisc,
        netSales: bNet,
        serviceCharge: bSc,
        tax: bTax,
        roundOff: bRoundOff,
        total: bTotal,
        cash: 0,
        swiggy: 0,
        zomato: 0,
        token: 0,
        card: 0,
        due: 0,
        upi: 0,
        prepaid: bTotal,
        items: bItems,
        barCover: true
      });
      continue;
    }
    let total, sc, tax, disc, subtotal;
    let billNo, closeIso;
    if (log.length > 0) {
      const rbEntries = log.filter((b) => b.roundBill);
      const legacy = log.filter((b) => !b.roundBill);
      const legacyLast = legacy.length > 0 ? legacy.reduce((a, b) => atMs(b) >= atMs(a) ? b : a) : void 0;
      const sumOf = (k) => rbEntries.reduce((s, e) => s + num(e[k]), 0) + (legacyLast ? num(legacyLast[k]) : 0);
      total = Math.round(sumOf("total"));
      sc = sumOf("serviceCharge");
      tax = sumOf("tax");
      disc = sumOf("discount");
      subtotal = sumOf("subtotal") || Math.max(0, total - sc - tax + disc);
      const lastAny = log.reduce((a, b) => atMs(b) >= atMs(a) ? b : a);
      billNo = String(c.invoiceNumber || lastAny.billNumber || coverRef || c.tableId || "");
      closeIso = String(lastAny.at || "");
    } else {
      const barRounds = liveRounds.filter(
        (rd) => typeof rd.source === "string" && rd.source.toLowerCase().includes("bar")
      );
      if (barRounds.length === 0) continue;
      const amts = computeCumulativeBreakdownFromRounds(barRounds, 0, true);
      total = Math.round(num(amts.total));
      sc = num(amts.serviceCharge);
      tax = num(amts.cgst) + num(amts.sgst);
      disc = num(amts.discount);
      subtotal = num(amts.subtotal);
      billNo = `${(coverRef || c.tableId || "").toUpperCase()}-TAB`;
      const lastAt = barRounds.reduce((mx, rd) => {
        const t = new Date(rd.activatedAt || rd.placedAt || 0).getTime();
        return isNaN(t) ? mx : Math.max(mx, t);
      }, 0);
      closeIso = lastAt ? new Date(lastAt).toISOString() : "";
    }
    if (total <= 0) continue;
    const net = Math.max(0, subtotal - disc);
    const roundOff = Math.round((total - (net + sc + tax)) * 100) / 100;
    const barItems = [];
    for (const rd of c.tabRounds || []) {
      if (!rd || rd.status !== "activated" && rd.status !== "served") continue;
      for (const it of rd.items || []) {
        barItems.push({
          n: String(it.n || "\u2014"),
          cat: String(it.cat || "") || void 0,
          t: it.t,
          alc: it.alc,
          qty: num(it.qty) || 1,
          line: num(it.p) * (num(it.qty) || 1)
        });
      }
    }
    let rcCash = 0, rcCard = 0, rcUpi = 0;
    let dCash = 0, dCard = 0, dUpi = 0;
    let remaining = total;
    const takeToD = (col, amt) => {
      const a = Math.min(Math.max(0, amt), remaining);
      if (a <= 0) return;
      if (col === "cash") dCash += a;
      else if (col === "card") dCard += a;
      else dUpi += a;
      remaining -= a;
    };
    const takeTo = (col, amt) => {
      const a = Math.min(Math.max(0, amt), remaining);
      if (a <= 0) return;
      if (col === "cash") rcCash += a;
      else if (col === "card") rcCard += a;
      else rcUpi += a;
      remaining -= a;
    };
    const cTxs = c.transactions || [];
    for (const tx of cTxs) {
      if (remaining <= 0) break;
      const ty = String(tx.type || "");
      if (ty === "split_direct") {
        const sp = tx.split || {};
        takeToD("cash", num(sp.cash));
        takeToD("upi", num(sp.upi));
        takeToD("card", num(sp.card));
      } else {
        const m = /^(cash|card|upi)_direct$/.exec(ty);
        if (m) takeToD(m[1], num(tx.amount));
      }
    }
    for (const tx of cTxs) {
      if (remaining <= 0) break;
      const ty = String(tx.type || "");
      if (ty === "split_topup") {
        const sp = tx.split || {};
        takeTo("cash", num(sp.cash));
        takeTo("upi", num(sp.upi));
        takeTo("card", num(sp.card));
      } else {
        const m = /^(cash|card|upi)_topup$/.exec(ty);
        if (m) takeTo(m[1], num(tx.amount));
      }
    }
    dCash = Math.round(dCash);
    dCard = Math.round(dCard);
    dUpi = Math.round(dUpi);
    const dSum = dCash + dCard + dUpi;
    rcCash = Math.round(rcCash + dCash);
    rcCard = Math.round(rcCard + dCard);
    rcUpi = Math.round(rcUpi + dUpi);
    let barPrepaid = total - rcCash - rcCard - rcUpi;
    while (barPrepaid < 0) {
      if (rcCash >= rcCard && rcCash >= rcUpi) rcCash -= 1;
      else if (rcCard >= rcUpi) rcCard -= 1;
      else rcUpi -= 1;
      barPrepaid += 1;
    }
    rows.push({
      ticketNo: billNo,
      night: String(c.date || ""),
      guests: num(c.partySize) || num(c.guests) || 1,
      closeAt: closeIso,
      basePrice: subtotal,
      discount: disc,
      netSales: net,
      serviceCharge: sc,
      tax,
      roundOff,
      total,
      cash: rcCash,
      swiggy: 0,
      zomato: 0,
      token: 0,
      card: rcCard,
      due: 0,
      upi: rcUpi,
      prepaid: barPrepaid,
      items: barItems,
      barCover: true,
      ...dSum > 0 ? { directPaid: dSum } : {}
    });
  }
  rows.sort((a, b) => new Date(a.closeAt || 0).getTime() - new Date(b.closeAt || 0).getTime());
  return rows;
}
var VENUE_SETTLE_GRACE_MS = 24 * 3600 * 1e3;
function listNights(start, end) {
  const out = [];
  const [ys, ms, ds] = start.split("-").map(Number);
  const [ye, me, de] = end.split("-").map(Number);
  if (!ys || !ms || !ds || !ye || !me || !de) return out;
  const cur = new Date(ys, ms - 1, ds);
  const last = new Date(ye, me - 1, de);
  const p = (n) => String(n).padStart(2, "0");
  let guard = 0;
  while (cur <= last && guard++ < 1e3) {
    out.push(`${cur.getFullYear()}-${p(cur.getMonth() + 1)}-${p(cur.getDate())}`);
    cur.setDate(cur.getDate() + 1);
  }
  return out;
}

// artifacts/pos-system/src/lib/gst-register.ts
var BILL_MODE_COLS = ["Cash", "Card", "UPI", "Prepaid", "Swiggy", "Zomato", "EazyDiner", "Magicpin", "Bill Due"];
var singleModeCol = (raw) => {
  const m = (raw || "").toLowerCase().replace(/^split:/, "").trim();
  if (m === "cash") return "Cash";
  if (m === "card") return "Card";
  if (m === "upi" || m === "online" || m.includes("razorpay")) return "UPI";
  if (m === "wallet" || m === "prepaid") return "Prepaid";
  if (m.includes("swiggy")) return "Swiggy";
  if (m.includes("zomato") || m.includes("district")) return "Zomato";
  if (m.includes("eazy")) return "EazyDiner";
  if (m.includes("magic")) return "Magicpin";
  if (m.includes("due") || m.includes("salary")) return "Bill Due";
  return null;
};
var baseRef = (bn) => bn.replace(/-\d+$/, "");
var opNight = (at) => new Date(new Date(at).getTime() - 12 * 60 * 60 * 1e3).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
var regNight = (b) => opNight(b.isDuplicate && b.origAt ? b.origAt : b.at);
function isVoidedBill(b, voided) {
  if (b.paymentMethod || b.tenders && b.tenders.length > 0) return false;
  const inv = b.billNumber || "";
  return Boolean(
    inv && (voided.has(`inv|${inv}`) || voided.has(`inv|${baseRef(inv)}`)) || voided.has(`amt|${(b.tableId || "").toUpperCase()}|${regNight(b)}|${Math.round(b.total || 0)}`)
  );
}
function dropVoidedBills(invoices, voided) {
  if (voided.size === 0) return 0;
  let dropped = 0;
  for (let i = invoices.length - 1; i >= 0; i--) {
    const b = invoices[i];
    if (!isVoidedBill(b, voided)) continue;
    invoices.splice(i, 1);
    dropped++;
  }
  return dropped;
}
function applySettledPayFallback(invoices, settled) {
  if (settled.size === 0) return 0;
  let healed = 0;
  for (let i = 0; i < invoices.length; i++) {
    const b = invoices[i];
    if (b.tenders && b.tenders.length > 0) continue;
    const compositeLabelNoSplit = !!b.paymentMethod && singleModeCol(b.paymentMethod) === null;
    if (b.paymentMethod && !compositeLabelNoSplit) continue;
    const inv = b.billNumber || "";
    const tbl = (b.tableId || "").toUpperCase();
    const night = regNight(b);
    let hit = inv && (settled.get(`inv|${inv}`) || settled.get(`inv|${baseRef(inv)}`)) || settled.get(`amt|${tbl}|${night}|${Math.round(b.total || 0)}`);
    if (!hit) {
      const t = settled.get(`tbl|${tbl}|${night}`);
      if (t && t.amount !== void 0 && Math.abs(t.amount - (b.total || 0)) <= 2) hit = t;
    }
    if (!hit) continue;
    const tenders = (hit.splits || []).map((s) => ({ method: String(s.method || ""), amount: Number(s.amount) || 0 })).filter((t) => t.method && t.amount > 0);
    if (compositeLabelNoSplit) {
      const splitSum = tenders.reduce((s, t) => s + t.amount, 0);
      if (!tenders.length || Math.abs(splitSum - (b.total || 0)) > 2) continue;
      invoices[i] = { ...b, tenders };
    } else {
      invoices[i] = {
        ...b,
        paymentMethod: hit.paymentMode,
        ...tenders.length ? { tenders } : {}
      };
    }
    healed++;
  }
  return healed;
}
function buildGstInvoices(bills, ncRows) {
  const finalByRef = /* @__PURE__ */ new Map();
  const _origId = (b) => b.roundBill ? b.billNumber : baseRef(b.billNumber);
  const originalBillNos = /* @__PURE__ */ new Set();
  for (const b of bills) {
    if (!b.isDuplicate && b.billNumber) originalBillNos.add(_origId(b));
  }
  for (const b of bills) {
    const night = regNight(b);
    const key = b.billNumber ? b.roundBill ? `RB|${b.billNumber}|${night}` : `${baseRef(b.billNumber)}|${night}` : `__${b.tableId}__${b.at}`;
    const ex = finalByRef.get(key);
    const settledOriginal = (row) => !!row && /^HOD\d+$/.test(row.billNumber || "") && !row.isDuplicate && !row.prePayment && !!row.tenders?.length && row.tenders.every((t) => Number.isFinite(t.amount) && t.amount >= 0) && Math.abs(row.tenders.reduce((sum, t) => sum + t.amount, 0) - row.total) <= 1;
    if (b.isDuplicate && settledOriginal(ex)) continue;
    const replacesDuplicate = !!ex?.isDuplicate && settledOriginal(b);
    if (!ex || replacesDuplicate || b.at > ex.at) {
      const inheritedPm = b.isDuplicate && ex?.paymentMethod && !b.paymentMethod ? ex.paymentMethod : b.paymentMethod;
      const inheritedTenders = ex?.tenders && ex.tenders.length > 0 && (!b.tenders || b.tenders.length === 0) ? ex.tenders : b.tenders;
      finalByRef.set(key, { ...b, paymentMethod: inheritedPm, tenders: inheritedTenders });
    }
  }
  for (const [key, b] of finalByRef.entries()) {
    if (b.isDuplicate && b.billNumber && !originalBillNos.has(_origId(b))) {
      finalByRef.delete(key);
    }
  }
  const isRealSerial = (bn) => /^HOD\d/.test(bn || "");
  const isFallbackSerial = (bn) => /-\d+$/.test(bn || "") && !/^HOD/i.test(bn || "");
  const _custKey = (s) => (s || "").trim().toLowerCase();
  const _lineKeys = (b) => new Set((b.items || []).map((it) => `${(it.n || "").trim().toLowerCase()}|${it.p}`));
  for (const [key, b] of finalByRef.entries()) {
    if (!b.billNumber || !isFallbackSerial(b.billNumber)) continue;
    if (b.roundBill || b.prePayment) continue;
    const cust = _custKey(b.customerName);
    if (!cust) continue;
    const night = regNight(b);
    const myLines = _lineKeys(b);
    for (const other of finalByRef.values()) {
      if (other === b || !isRealSerial(other.billNumber)) continue;
      if (regNight(other) !== night) continue;
      if (other.tableId !== b.tableId) continue;
      if (_custKey(other.customerName) !== cust) continue;
      if (other.at <= b.at) continue;
      if (myLines.size > 0) {
        const otherLines = _lineKeys(other);
        let hit = 0;
        for (const k of myLines) if (otherLines.has(k)) hit++;
        if (hit * 2 < myLines.size) continue;
      }
      finalByRef.delete(key);
      break;
    }
  }
  const isNcCompReceipt = (pm, total) => total === 0 && ((pm || "").toLowerCase().replace(/[\s_]/g, "").includes("nc") || (pm || "").toLowerCase().includes("comp") || (pm || "").toLowerCase() === "waived" || (pm || "").toLowerCase().includes("complimentary"));
  for (const b of bills) {
    if (b.billNumber || !isNcCompReceipt(b.paymentMethod, b.total)) continue;
    const night = regNight(b);
    const ncKey = `__${b.tableId}__${b.at}`;
    for (const [key, inv] of finalByRef.entries()) {
      if (inv.tableId === b.tableId && regNight(inv) === night && inv.billNumber) {
        finalByRef.delete(key);
        finalByRef.delete(ncKey);
        break;
      }
    }
  }
  const isNcExclude = (pm) => {
    const t = (pm || "").toLowerCase().replace(/[\s_]/g, "");
    return t === "nccomp" || t.startsWith("nc") && t.includes("comp") || t === "complimentary" || t.startsWith("complimentary") || t.startsWith("ladiesfree") || t === "ladiesfreedrinks" || t === "owner" || t.startsWith("owner") || t === "waived";
  };
  for (const [key, b] of finalByRef.entries()) {
    if (isNcExclude(b.paymentMethod)) finalByRef.delete(key);
  }
  for (const [key, b] of finalByRef.entries()) {
    if ((b.tableId || "").toUpperCase() === "NC" && (b.paymentMethod || "").toLowerCase().replace(/[\s_-]/g, "") === "billdue" && !(b.billNumber || "").toUpperCase().startsWith("HOD")) finalByRef.delete(key);
  }
  for (const [key, b] of finalByRef.entries()) {
    if ((b.total || 0) <= 0) finalByRef.delete(key);
  }
  for (const [key, b] of finalByRef.entries()) {
    if ((b.tableId || "").toUpperCase() === "NC" && (b.cgst || 0) === 0 && (b.sgst || 0) === 0 && !(b.billNumber || "").toUpperCase().startsWith("HOD")) finalByRef.delete(key);
  }
  const normName2 = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const ncNightNames = /* @__PURE__ */ new Set();
  const ncSourceInvoices = /* @__PURE__ */ new Set();
  for (const r of ncRows || []) {
    if (r.kind !== "comp" && r.kind !== "ladies" && r.kind !== "owner") continue;
    const nm = normName2(r.customerName);
    if (nm && r.operationalNight) ncNightNames.add(`${r.operationalNight}|${nm}`);
    if (r.sourceInvoiceNumber) {
      ncSourceInvoices.add(String(r.sourceInvoiceNumber));
      ncSourceInvoices.add(baseRef(String(r.sourceInvoiceNumber)));
    }
    for (const s of r.sourceInvoiceNumbers || []) if (s) {
      ncSourceInvoices.add(String(s));
      ncSourceInvoices.add(baseRef(String(s)));
    }
  }
  let ncCrossRefCount = 0;
  for (const [key, b] of finalByRef.entries()) {
    const hasTender = Boolean(b.paymentMethod) || b.tenders && b.tenders.length > 0;
    if (hasTender) continue;
    const inv = b.billNumber || "";
    if (inv && (ncSourceInvoices.has(inv) || ncSourceInvoices.has(baseRef(inv)))) {
      finalByRef.delete(key);
      ncCrossRefCount++;
      continue;
    }
    if (b.roundBill) continue;
    const nm = normName2(b.customerName);
    if (nm && ncNightNames.has(`${regNight(b)}|${nm}`)) {
      finalByRef.delete(key);
      ncCrossRefCount++;
    }
  }
  const invoices = Array.from(finalByRef.values()).sort((a, b) => a.at > b.at ? 1 : -1);
  const reprintCount = bills.length - invoices.length;
  return { invoices, reprintCount, ncCrossRefCount };
}

// artifacts/pos-system/src/lib/gst-department.ts
var GST_DEPARTMENT_KEYS = ["FOOD", "LIQUOR", "NAB", "SMOKE", "Others"];
function emptyDepartmentTotals() {
  return Object.fromEntries(
    GST_DEPARTMENT_KEYS.map((key) => [key, { qty: 0, base: 0, net: 0 }])
  );
}
function summarizeInvoiceDepartments(items, subtotal, discount, classify) {
  const totals = emptyDepartmentTotals();
  const lines = items.map((item) => ({
    key: classify({ n: item.n || "", t: item.t, alc: item.alc }),
    qty: Number(item.qty) || 0,
    line: (Number(item.p) || 0) * (Number(item.qty) || 0)
  }));
  const itemBase = lines.reduce((sum, line) => sum + line.line, 0);
  const residual = (Number(subtotal) || 0) - itemBase;
  if (Math.abs(residual) > 5e-3) lines.push({ key: "Others", qty: 0, line: residual });
  const allocatedBase = lines.reduce((sum, line) => sum + line.line, 0);
  if (allocatedBase === 0) return totals;
  for (const line of lines) {
    const target = totals[line.key];
    target.qty += line.qty;
    target.base += line.line;
    target.net += line.line - (Number(discount) || 0) * (line.line / allocatedBase);
  }
  return totals;
}
function addDepartmentTotals(target, source) {
  for (const key of GST_DEPARTMENT_KEYS) {
    target[key].qty += source[key].qty;
    target[key].base += source[key].base;
    target[key].net += source[key].net;
  }
}

// artifacts/pos-system/src/lib/gst-engine.ts
var gstNightStartMsOf = (ymd) => Date.parse(`${ymd}T06:30:00Z`);
var r2 = (n) => Math.round(n * 100) / 100;
var gstBreakup = (b) => {
  const gst = (b.cgst || 0) + (b.sgst || 0);
  const taxableValue = gst > 0 ? r2(gst / 0.05) : 0;
  const net = Math.max(0, (b.subtotal || 0) - (b.discount || 0));
  const taxableItemsExclSc = Math.max(0, taxableValue - (b.serviceCharge || 0));
  const exempt = Math.max(0, r2(net - taxableItemsExclSc));
  return { gst, taxableValue, exempt };
};
async function buildCoverPayMap(fromYmd, toYmd, diag, strict = false) {
  const coverPayByRef = /* @__PURE__ */ new Map();
  try {
    const csnap = await getDocsFromServer(query(
      collection(db, "covers"),
      where("date", ">=", fromYmd),
      where("date", "<=", toYmd)
    ));
    if (diag) diag.fromCache = csnap.metadata.fromCache;
    csnap.forEach((doc2) => {
      const c = doc2.data();
      const ref2 = String(c.ref || "").toUpperCase();
      if (!/^HODENT/.test(ref2)) return;
      const txs = Array.isArray(c.transactions) ? c.transactions : [];
      let tableRedeemed = 0;
      let directVoided = 0;
      const directByMethod = {};
      for (const t of txs) {
        const ty = String(t?.type || "");
        const amt = Number(t?.amount) || 0;
        if (ty === "table-redemption") tableRedeemed += amt;
        else if (ty === "table-redemption-undo") tableRedeemed = Math.max(0, tableRedeemed - amt);
        else if (ty === "void-direct-refund") directVoided += amt;
        else if (ty === "split_direct") {
          const sp = t?.split || {};
          for (const meth of ["cash", "upi", "card"]) {
            const v = Number(sp[meth]) || 0;
            if (v > 0) directByMethod[meth] = (directByMethod[meth] || 0) + v;
          }
        } else {
          const m = ty.match(/^(cash|upi|card)_direct$/);
          if (m) directByMethod[m[1]] = (directByMethod[m[1]] || 0) + amt;
        }
      }
      if (directVoided > 0) {
        const dTot = Object.values(directByMethod).reduce((s, v) => s + v, 0);
        if (dTot > 0) {
          const factor = Math.max(0, dTot - directVoided) / dTot;
          for (const k of Object.keys(directByMethod)) {
            directByMethod[k] = Math.round(directByMethod[k] * factor * 100) / 100;
          }
        }
      }
      const used = Number(c.coverUsed) || Math.max(0, (Number(c.coverActivated) || 0) - (Number(c.coverBalance) || 0));
      const prev = coverPayByRef.get(ref2) || { barWalletSpend: 0, directByMethod: {}, activated: 0, balance: 0, tableRedeemed: 0, name: "" };
      prev.barWalletSpend += Math.max(0, used - tableRedeemed);
      prev.activated += Number(c.coverActivated) || 0;
      prev.balance += Number(c.coverBalance) || 0;
      prev.tableRedeemed += tableRedeemed;
      if (!prev.name) prev.name = String(c.name || c.customerName || "");
      for (const [k, v] of Object.entries(directByMethod)) {
        prev.directByMethod[k] = (prev.directByMethod[k] || 0) + v;
      }
      coverPayByRef.set(ref2, prev);
    });
    if (diag) diag.coversLoaded = coverPayByRef.size;
  } catch (e) {
    if (strict) throw e;
    if (diag) diag.fetchError = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  }
  return coverPayByRef;
}
async function buildSettledPayMap(fromYmd, toYmd, strict = false) {
  const map = /* @__PURE__ */ new Map();
  const ambiguous = /* @__PURE__ */ new Set();
  const voided = /* @__PURE__ */ new Set();
  const paidAmtKeys = /* @__PURE__ */ new Set();
  const sameInfo = (a, b) => a.paymentMode.toLowerCase() === b.paymentMode.toLowerCase() && JSON.stringify(a.splits || []) === JSON.stringify(b.splits || []) && (a.amount || 0) === (b.amount || 0);
  const setInv = (key, info) => {
    if (ambiguous.has(key)) return;
    const ex = map.get(key);
    if (ex && !sameInfo(ex, info)) {
      map.delete(key);
      ambiguous.add(key);
      return;
    }
    map.set(key, info);
  };
  const nights = ymdList(fromYmd, toYmd);
  await Promise.all(nights.flatMap(
    (night) => ["tableReservations", "tableHistory"].map(async (col) => {
      try {
        const snap = await getDocsFromServer(query(collection(db, col), where("date", "==", night)));
        snap.forEach((d) => {
          const r = d.data();
          if (String(r.status || "").toLowerCase() === "voided") {
            const vInv = String(r.invoiceNumber || r.billNumber || "").trim();
            if (vInv) {
              voided.add(`inv|${vInv}`);
              voided.add(`inv|${baseRef(vInv)}`);
            }
            const vAmt = Math.round(Number(r.voidedBillTotal) || 0);
            if (vAmt > 0) voided.add(`amt|${String(r.tableId || "").toUpperCase()}|${night}|${vAmt}`);
            return;
          }
          if (String(r.paymentStatus || "").toLowerCase() !== "paid") return;
          {
            const pAmt = Math.round(Number(r.amountPaid) || 0);
            if (pAmt > 0) paidAmtKeys.add(`amt|${String(r.tableId || "").toUpperCase()}|${night}|${pAmt}`);
          }
          if (r.complimentary || r.movedToBillDue || r.ownerTab) return;
          const mode = String(r.paymentMode || "").trim();
          if (!mode) return;
          const info = {
            paymentMode: mode,
            ...Array.isArray(r.paymentSplits) && r.paymentSplits.length ? { splits: r.paymentSplits } : {},
            ...Number(r.amountPaid) > 0 ? { amount: Math.round(Number(r.amountPaid)) } : {}
          };
          const inv = String(r.invoiceNumber || r.billNumber || "").trim();
          if (inv) {
            setInv(`inv|${inv}`, info);
            setInv(`inv|${baseRef(inv)}`, info);
          }
          const amt = Math.round(Number(r.amountPaid) || 0);
          if (amt > 0) {
            setInv(`amt|${String(r.tableId || "").toUpperCase()}|${night}|${amt}`, info);
          }
          const tKey = `tbl|${String(r.tableId || "").toUpperCase()}|${night}`;
          if (ambiguous.has(tKey)) return;
          if (map.has(tKey)) {
            map.delete(tKey);
            ambiguous.add(tKey);
            return;
          }
          map.set(tKey, info);
        });
      } catch (error) {
        if (strict) throw error;
      }
    })
  ));
  for (const k of paidAmtKeys) voided.delete(k);
  return { map, voided };
}
var emptyModes = () => Object.fromEntries(BILL_MODE_COLS.map((k) => [k, 0]));
function makeFillModeAmts(coverPayByRef, diag) {
  const remaining = /* @__PURE__ */ new Map();
  const getRemaining = (ref2) => {
    let rem = remaining.get(ref2);
    if (!rem) {
      const src = coverPayByRef.get(ref2);
      if (!src) return void 0;
      rem = { barWalletSpend: src.barWalletSpend, directByMethod: { ...src.directByMethod } };
      remaining.set(ref2, rem);
    }
    return rem;
  };
  const memo = /* @__PURE__ */ new Map();
  const consumedByRef = /* @__PURE__ */ new Map();
  const bump = (ref2, amt) => {
    if (amt > 0) consumedByRef.set(ref2, r2((consumedByRef.get(ref2) || 0) + amt));
  };
  const fn = (b) => {
    const memoKey = `${b.billNumber || ""}|${b.tableId || ""}|${b.at || ""}|${b.total}`;
    const hit = memo.get(memoKey);
    if (hit) return { modeAmts: { ...hit.modeAmts }, walletAdded: hit.walletAdded };
    const modeAmts = emptyModes();
    const isWalletCover = /^HODENT/i.test(b.tableId || "");
    if (b.tenders && b.tenders.length > 0) {
      for (const t of b.tenders) {
        const col = singleModeCol(t.method);
        if (col) modeAmts[col] = Math.round(((modeAmts[col] || 0) + t.amount) * 100) / 100;
      }
    } else if (b.paymentMethod) {
      const col = singleModeCol(b.paymentMethod);
      if (col) modeAmts[col] = b.total;
    }
    let walletAdded = 0;
    if (isWalletCover) {
      const rem = getRemaining((b.tableId || "").toUpperCase());
      const stampedPrepaid = modeAmts["Prepaid"] || 0;
      let stampedDropped = 0;
      if (rem && stampedPrepaid > 0) {
        const allowed = Math.min(stampedPrepaid, r2(Math.max(0, rem.barWalletSpend)));
        if (allowed < stampedPrepaid) {
          modeAmts["Prepaid"] = allowed;
          stampedDropped = r2(stampedPrepaid - allowed);
          if (diag) {
            diag.cappedBills += 1;
            diag.droppedTotal = r2(diag.droppedTotal + stampedDropped);
          }
        }
        rem.barWalletSpend = r2(Math.max(0, rem.barWalletSpend - allowed));
        bump((b.tableId || "").toUpperCase(), allowed);
      }
      const tenderedSum = BILL_MODE_COLS.reduce((s, c) => s + (modeAmts[c] || 0), 0) + stampedDropped;
      const walletPortion = Math.round((b.total - tenderedSum) * 100) / 100;
      if (walletPortion > 0.5) {
        let wallet = walletPortion;
        if (rem) {
          wallet = Math.min(wallet, r2(Math.max(0, rem.barWalletSpend)));
          let residual = r2(walletPortion - wallet);
          if (residual > 0.5) {
            const methodCol = [["cash", "Cash"], ["upi", "UPI"], ["card", "Card"]];
            for (const [meth, col] of methodCol) {
              if (residual <= 0.5) break;
              const already = modeAmts[col] || 0;
              const avail = Math.max(0, (rem.directByMethod[meth] || 0) - already);
              const take = Math.min(avail, residual);
              if (take > 0.5) {
                modeAmts[col] = r2(already + take);
                rem.directByMethod[meth] = r2(Math.max(0, (rem.directByMethod[meth] || 0) - take));
                residual = r2(residual - take);
              }
            }
            if (residual > 0.5 && diag) {
              diag.cappedBills += 1;
              diag.droppedTotal = r2(diag.droppedTotal + residual);
            }
          }
          rem.barWalletSpend = r2(Math.max(0, rem.barWalletSpend - wallet));
          bump((b.tableId || "").toUpperCase(), wallet);
        }
        if (wallet > 0.5) {
          modeAmts["Prepaid"] = r2((modeAmts["Prepaid"] || 0) + wallet);
          walletAdded = wallet;
        }
      }
    }
    if (!isWalletCover) {
      const colsSum = BILL_MODE_COLS.reduce((s, c) => s + (modeAmts[c] || 0), 0);
      if (colsSum > (b.total || 0) + 1 && colsSum > 0) {
        const scale = (b.total || 0) / colsSum;
        for (const c of BILL_MODE_COLS) if (modeAmts[c]) modeAmts[c] = r2(modeAmts[c] * scale);
        walletAdded = Math.min(walletAdded, modeAmts["Prepaid"] || 0);
        if (diag) {
          diag.overTenderBills += 1;
          diag.overTenderTrimmed = r2(diag.overTenderTrimmed + (colsSum - (b.total || 0)));
        }
      }
    }
    memo.set(memoKey, { modeAmts: { ...modeAmts }, walletAdded });
    return { modeAmts, walletAdded };
  };
  return Object.assign(fn, { consumedByRef });
}
function summarizeGstInvoices(invoices, fillModeAmts) {
  return invoices.reduce((a, b) => {
    const g = gstBreakup(b);
    a.subtotal += b.subtotal;
    a.discount += b.discount;
    a.sc += b.serviceCharge;
    a.cgst += b.cgst;
    a.sgst += b.sgst;
    a.taxable += g.taxableValue;
    a.exempt += g.exempt;
    a.roundOff += b.roundOff;
    a.total += b.total;
    const { modeAmts } = fillModeAmts(b);
    for (const col of BILL_MODE_COLS) {
      a.byMode[col] = (a.byMode[col] || 0) + (modeAmts[col] || 0);
    }
    return a;
  }, { subtotal: 0, discount: 0, sc: 0, cgst: 0, sgst: 0, taxable: 0, exempt: 0, roundOff: 0, total: 0, byMode: emptyModes() });
}
var GST_NIGHT_SCHEMA = 20;
var emptyNight = () => ({
  subtotal: 0,
  discount: 0,
  sc: 0,
  cgst: 0,
  sgst: 0,
  taxable: 0,
  exempt: 0,
  roundOff: 0,
  total: 0,
  byMode: emptyModes(),
  invoiceCount: 0,
  food: 0,
  drink: 0,
  dept: emptyDepartmentTotals()
});
function summarizeGstPerNight(invoices, fillModeAmts, isFood2, classifyDepartment2) {
  const perNight = {};
  for (const b of invoices) {
    const night = regNight(b);
    const n = perNight[night] || (perNight[night] = emptyNight());
    const g = gstBreakup(b);
    n.subtotal += b.subtotal;
    n.discount += b.discount;
    n.sc += b.serviceCharge;
    n.cgst += b.cgst;
    n.sgst += b.sgst;
    n.taxable += g.taxableValue;
    n.exempt += g.exempt;
    n.roundOff += b.roundOff;
    n.total += b.total;
    n.invoiceCount += 1;
    const { modeAmts } = fillModeAmts(b);
    for (const col of BILL_MODE_COLS) n.byMode[col] = (n.byMode[col] || 0) + (modeAmts[col] || 0);
    for (const it of b.items || []) {
      const line = (it.p || 0) * (it.qty || 0);
      if (isFood2({ n: it.n || "", t: it.t })) n.food += line;
      else n.drink += line;
    }
    addDepartmentTotals(n.dept, summarizeInvoiceDepartments(
      b.items || [],
      b.subtotal,
      b.discount,
      classifyDepartment2 || ((item) => isFood2({ n: item.n, t: item.t }) ? "FOOD" : "LIQUOR")
    ));
  }
  return perNight;
}
var ymdList = (fromYmd, toYmd) => {
  const out = [];
  const d = /* @__PURE__ */ new Date(`${fromYmd}T00:00:00Z`);
  const end = /* @__PURE__ */ new Date(`${toYmd}T00:00:00Z`);
  while (d <= end && out.length < 400) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
};
var NIGHT_SETTLE_GRACE_MS = 24 * 3600 * 1e3;
async function fetchGstRange(fromYmd, toYmd, strictNcRows) {
  const start = gstNightStartMsOf(fromYmd);
  const end = gstNightStartMsOf(toYmd) + 864e5 - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    throw new Error("Invalid date range");
  }
  const [{ bills: rawBills, kots }, ncRows, coverPayByRef, settledPay] = await Promise.all([
    getBillKotPrintsByRange(start, end, strictNcRows !== void 0),
    strictNcRows !== void 0 ? Promise.resolve(strictNcRows) : fetchNcForRange(fromYmd, toYmd).catch(() => []),
    buildCoverPayMap(fromYmd, toYmd, void 0, strictNcRows !== void 0),
    buildSettledPayMap(fromYmd, toYmd, strictNcRows !== void 0).catch(
      (error) => {
        if (strictNcRows !== void 0) throw error;
        return { map: /* @__PURE__ */ new Map(), voided: /* @__PURE__ */ new Set() };
      }
    )
  ]);
  const bills = rawBills.filter((b) => !b.prePayment);
  const { invoices, reprintCount, ncCrossRefCount } = buildGstInvoices(bills, ncRows);
  applySettledPayFallback(invoices, settledPay.map);
  dropVoidedBills(invoices, settledPay.voided);
  const fillModeAmts = makeFillModeAmts(coverPayByRef);
  const sum = summarizeGstInvoices(invoices, fillModeAmts);
  return { invoices, kots, ncRows, sum, reprintCount, ncCrossRefCount, fillModeAmts };
}

// artifacts/pos-system/src/lib/owner-sales-backfill.ts
var norm = (value) => value.toLowerCase().replace(/\s+/g, " ").trim();
var foodNames = new Set(HOD_MENU_ITEMS.filter((item) => item.group === "food").map((item) => norm(item.name)));
var menuInfo = new Map(HOD_MENU_ITEMS.map((item) => [norm(item.name), { group: item.group, isAlcohol: item.isAlcohol }]));
var isFood = (item) => item.t ? item.t === "food" : foodNames.has(norm(item.n || ""));
var classifyDepartment = (item) => {
  const name = item.n || "";
  const menu = menuInfo.get(norm(name));
  if (item.t === "food" || item.t == null && (menu?.group === "food" || foodNames.has(norm(name)))) return "FOOD";
  if (isHodItemTobacco({ n: name })) return "SMOKE";
  if (item.alc === false || item.alc == null && menu && !menu.isAlcohol) return "NAB";
  return "LIQUOR";
};

// artifacts/pos-system/src/lib/target-arrivals.ts
function countTargetArrivals(rows) {
  const groups = [];
  for (const row of rows) {
    const ids = new Set(["id", "ref", "bookingId", "bookingRef", "coverRef", "reservationId"].map((k) => row[k]).filter((v) => typeof v === "string" && v.trim().length > 0));
    const arrived2 = row.checkedIn === true || !!row.checkedInAt || !!row.actualArrivalTime;
    if (!ids.size) {
      if (arrived2) return null;
      continue;
    }
    const n = row.checkedInCount ?? row.actualGuestCount ?? row.partySize ?? row.guests;
    const count = typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : null;
    const matches = groups.filter((g) => [...ids].some((id) => g.ids.has(id)));
    const combined = { ids, arrived: arrived2, count: arrived2 ? count : null };
    for (const old of matches) {
      old.ids.forEach((id) => combined.ids.add(id));
      if (old.arrived && combined.arrived && old.count !== null && combined.count !== null && old.count !== combined.count) return null;
      combined.arrived ||= old.arrived;
      combined.count ??= old.count;
      groups.splice(groups.indexOf(old), 1);
    }
    groups.push(combined);
  }
  const arrived = groups.filter((g) => g.arrived);
  return arrived.some((g) => g.count === null) ? null : arrived.reduce((n, g) => n + g.count, 0);
}

// artifacts/pos-system/src/lib/target-history.ts
var paise = (n) => {
  if (!Number.isFinite(n)) throw new Error("Invalid financial source");
  const result = Math.round(n * 100);
  if (!Number.isSafeInteger(result)) throw new Error("Financial value outside supported range");
  return result;
};
async function calculateTargetNight(night) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(night) || night > getOperationalNightStr()) throw new Error("Invalid operational night");
  const startedAt = Date.now();
  const raw = await fetchVenueRange(night, night, true);
  const firstCover = await getDocsFromServer(query(collection(db, "covers"), orderBy("date", "asc"), limit(1)));
  const coverHistoryStarts = firstCover.docs[0]?.data()?.date;
  const guestlist = await getDocsFromServer(query(collection(db, "guestlist"), where("date", "==", night)));
  const gst = await fetchGstRange(night, night, raw.nc);
  const venue = aggregateVenueSales(raw, foodNames).total;
  const net = gst.invoices.length ? gst.sum.subtotal - gst.sum.discount : venue.settledNet;
  const departments = summarizeGstPerNight(gst.invoices, gst.fillModeAmts, isFood, classifyDepartment)[night]?.dept;
  const inhouse = (r) => {
    const source = String(r.aggregator || r.source || "").toLowerCase();
    return ["", "inhouse", "in-house", "corporate", "walkin", "walk-in"].includes(source);
  };
  const dining = buildSalesTickets({
    reservations: raw.reservations.filter(inhouse),
    history: raw.history.filter(inhouse),
    covers: [],
    nc: [],
    bookings: []
  }).reduce((sum, r) => sum + r.netSales, 0);
  const guests = countTargetArrivals([
    ...raw.reservations,
    ...raw.history,
    ...raw.covers,
    ...raw.bookings,
    ...guestlist.docs.map((d) => ({ ...d.data(), id: d.id }))
  ]);
  const values = {
    net: paise(net),
    ownerTotal: paise(net + venue.entryCollected + venue.notRedeemed),
    covers: paise(venue.coverChargesAtDoor),
    entry: paise(venue.entryCollected),
    door: paise(venue.coverChargesAtDoor) + paise(venue.entryCollected),
    guests,
    dining: paise(dining),
    running: paise(venue.openNet),
    zomato: paise(venue.aggByPlatform.zomato.net),
    swiggy: paise(venue.aggByPlatform.swiggy.net),
    eazydiner: paise(venue.aggByPlatform.eazydiner.net),
    food: departments ? paise(departments.FOOD.net) : null,
    liquor: departments ? paise(departments.LIQUOR.net) : null,
    nab: departments ? paise(departments.NAB.net) : null,
    smoke: departments ? paise(departments.SMOKE.net) : null
  };
  return { night, startedAt, sourceVersion: 1, values, diagnostics: {
    invoices: gst.invoices.length,
    covers: raw.covers.length,
    bookings: raw.bookings.length,
    gstSchemaVersion: GST_NIGHT_SCHEMA,
    auditGrandTotal: paise(gst.sum.total),
    auditNet: paise(gst.sum.subtotal - gst.sum.discount),
    tables: raw.reservations.length + raw.history.length,
    fundedTableWallets: [...raw.reservations, ...raw.history].filter((r) => Number(r.coverActivated || 0) > 0).length,
    coverHistoryStarts: typeof coverHistoryStarts === "string" ? coverHistoryStarts : null,
    coverHistoryAvailable: typeof coverHistoryStarts === "string" && night >= coverHistoryStarts
  } };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  GST_NIGHT_SCHEMA,
  calculateTargetNight,
  fetchGstRange,
  getBillKotPrintsByRange,
  regNight
});
