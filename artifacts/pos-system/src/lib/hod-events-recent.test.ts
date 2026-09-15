import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRecentEventsFeed, type RecentEventsFeedStatus } from "./hod-events-recent.ts";

type QueryAttempt = {
  onData: (value: string[]) => void;
  onError: (error: unknown) => void;
  unsubscribed: boolean;
};

function harness(overrides: Partial<{
  maxRetries: number;
  retryDelaysMs: number[];
  initialAuthCallback: boolean;
}> = {}) {
  let identity: string | null = "staff-a";
  const authListeners = new Set<(value: string | null) => void>();
  const attempts: QueryAttempt[] = [];
  const timers: Array<{ callback: () => void; cancelled: boolean; delay: number }> = [];
  const statuses: RecentEventsFeedStatus[] = [];
  const values: string[][] = [];
  const feed = createRecentEventsFeed<string[]>({
    getAuthIdentity: () => identity,
    subscribeAuth: (listener) => {
      authListeners.add(listener);
      if (overrides.initialAuthCallback !== false) listener(identity);
      return () => authListeners.delete(listener);
    },
    emptyValue: () => [],
    isEmpty: (value) => value.length === 0,
    waitForAuth: async () => {},
    setTimeout: (callback, delay) => {
      const timer = { callback, cancelled: false, delay };
      timers.push(timer);
      return timer as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: (timer) => {
      (timer as unknown as { cancelled: boolean }).cancelled = true;
    },
    ...overrides,
  });
  const setIdentity = (next: string | null) => {
    identity = next;
    authListeners.forEach((listener) => listener(next));
  };
  const runTimer = () => {
    const timer = timers.shift();
    assert.ok(timer, "expected a scheduled retry");
    if (!timer.cancelled) timer.callback();
    return timer;
  };
  // The public subscribe takes a query factory before the data callback. Use
  // a query factory that captures the same attempt list for each subscriber.
  const subscribeReal = () => feed.subscribe("events:recent:today", (_key, onData, onError) => {
    const attempt = { onData, onError, unsubscribed: false };
    attempts.push(attempt);
    return () => { attempt.unsubscribed = true; };
  }, (value) => values.push(value), (status) => statuses.push(status));
  return { feed, attempts, timers, statuses, values, setIdentity, runTimer, subscribeReal };
}

test("fail -> bounded retry -> success distinguishes live empty from live data", async () => {
  const h = harness();
  const unsubscribe = h.subscribeReal();
  await Promise.resolve();
  assert.equal(h.attempts.length, 1);
  h.attempts[0].onError({ code: "unavailable", message: "do not expose this" });
  assert.equal(h.attempts[0].unsubscribed, true);
  assert.equal(h.statuses.at(-1)?.state, "loading");
  assert.match(h.statuses.at(-1)?.message || "", /Retrying/);
  h.runTimer();
  assert.equal(h.attempts.length, 2);
  h.attempts[1].onData([]);
  assert.deepEqual(h.statuses.at(-1), {
    state: "live",
    empty: true,
    retry: h.statuses.at(-1)?.retry,
  });
  h.attempts[1].onData(["ev-1"]);
  assert.equal(h.statuses.at(-1)?.state, "live");
  assert.equal((h.statuses.at(-1) as Extract<RecentEventsFeedStatus, { state: "live" }>).empty, false);
  unsubscribe();
});

test("retry cap and cancellation stop timers and listener callbacks", async () => {
  const h = harness({ maxRetries: 2, retryDelaysMs: [10, 20] });
  const unsubscribe = h.subscribeReal();
  await Promise.resolve();
  h.attempts[0].onError({ code: "unavailable" });
  h.runTimer();
  h.attempts[1].onError({ code: "unavailable" });
  h.runTimer();
  h.attempts[2].onError({ code: "unavailable" });
  assert.equal(h.statuses.at(-1)?.state, "error");
  assert.equal(h.timers.length, 0);
  const countBeforeUnmount = h.values.length;
  unsubscribe();
  h.attempts[2].onData(["late"]);
  assert.equal(h.values.length, countBeforeUnmount);

  const cancelled = harness();
  const stop = cancelled.subscribeReal();
  await Promise.resolve();
  cancelled.attempts[0].onError({ code: "unavailable" });
  assert.equal(cancelled.timers.length, 1);
  stop();
  assert.equal(cancelled.timers[0].cancelled, true);
  cancelled.runTimer();
  assert.equal(cancelled.attempts.length, 1);
});

test("permission denial and logout clear data and gate stale mutations", async () => {
  const h = harness();
  const unsubscribe = h.subscribeReal();
  await Promise.resolve();
  h.attempts[0].onData(["authorized"]);
  h.attempts[0].onError({ code: "permission-denied", message: "private server detail" });
  assert.deepEqual(h.values.at(-1), []);
  assert.equal(h.statuses.at(-1)?.state, "error");
  assert.equal((h.statuses.at(-1) as Extract<RecentEventsFeedStatus, { state: "error" }>).authRequired, true);
  assert.match((h.statuses.at(-1) as Extract<RecentEventsFeedStatus, { state: "error" }>).message, /Sign in again/);
  assert.equal(h.timers.length, 0);
  h.attempts[0].onData(["stale"]);
  assert.deepEqual(h.values.at(-1), []);

  h.statuses.at(-1)?.retry();
  await Promise.resolve();
  assert.equal(h.attempts.length, 2);
  h.attempts[1].onData(["new-token"]);
  h.setIdentity(null);
  assert.deepEqual(h.values.at(-1), []);
  assert.equal(h.statuses.at(-1)?.state, "error");
  assert.equal(h.attempts[1].unsubscribed, true);
  h.attempts[1].onData(["after-logout"]);
  assert.deepEqual(h.values.at(-1), []);
  unsubscribe();
});

test("multiple subscribers share a query and auth generation fences old callbacks", async () => {
  const h = harness();
  const first = h.subscribeReal();
  const second = h.subscribeReal();
  await Promise.resolve();
  assert.equal(h.attempts.length, 1);
  h.attempts[0].onData(["shared"]);
  assert.equal(h.values.filter((value) => value[0] === "shared").length, 2);
  h.setIdentity("staff-b");
  assert.equal(h.attempts[0].unsubscribed, true);
  assert.equal(h.attempts.length, 2);
  assert.equal((h.statuses.at(-1) as Extract<RecentEventsFeedStatus, { state: "loading" }>).authTransition, true);
  h.attempts[0].onData(["old-generation"]);
  assert.notEqual(h.values.at(-1)?.[0], "old-generation");
  h.attempts[1].onData(["fresh-generation"]);
  assert.equal(h.values.at(-1)?.[0], "fresh-generation");
  first();
  assert.equal(h.attempts[1].unsubscribed, false);
  second();
  assert.equal(h.attempts[1].unsubscribed, true);
});

test("late first auth callback restarts A -> B and clears A -> signed-out", async () => {
  const switched = harness({ initialAuthCallback: false });
  const stopSwitched = switched.subscribeReal();
  await Promise.resolve();
  assert.equal(switched.attempts.length, 1);
  switched.setIdentity("staff-b");
  assert.equal(switched.attempts[0].unsubscribed, true);
  assert.equal(switched.attempts.length, 2);
  assert.equal((switched.statuses.at(-1) as Extract<RecentEventsFeedStatus, { state: "loading" }>).authTransition, true);
  switched.attempts[0].onData(["stale-a"]);
  assert.notEqual(switched.values.at(-1)?.[0], "stale-a");
  switched.attempts[1].onData(["fresh-b"]);
  assert.equal(switched.values.at(-1)?.[0], "fresh-b");
  stopSwitched();

  const signedOut = harness({ initialAuthCallback: false });
  const stopSignedOut = signedOut.subscribeReal();
  await Promise.resolve();
  assert.equal(signedOut.attempts.length, 1);
  signedOut.setIdentity(null);
  assert.equal(signedOut.attempts[0].unsubscribed, true);
  assert.equal(signedOut.statuses.at(-1)?.state, "error");
  assert.equal((signedOut.statuses.at(-1) as Extract<RecentEventsFeedStatus, { state: "error" }>).authRequired, true);
  assert.deepEqual(signedOut.values.at(-1), []);
  signedOut.attempts[0].onData(["stale-after-logout"]);
  assert.deepEqual(signedOut.values.at(-1), []);
  stopSignedOut();
});

test("source contract keeps the recent query scoped and Door recovery gated", () => {
  const firestore = readFileSync(new URL("./firestore-hod.ts", import.meta.url), "utf8");
  const door = readFileSync(new URL("../pages/DoorMode.tsx", import.meta.url), "utf8");
  assert.match(firestore, /where\("date", ">=", cutoff\), orderBy\("date"\)/);
  assert.match(firestore, /onStatus\?: \(status: RecentEventsFeedStatus\)/);
  assert.match(firestore, /onIdTokenChanged/);
  assert.match(firestore, /import\.meta\.env\.PROD && user\.isAnonymous/);
  assert.match(door, /EVENTS UNAVAILABLE/);
  assert.match(door, /eventRetryRef\.current\?\.\(\)/);
  assert.match(door, /const eventActionsAvailable = eventFeedReady && eventChips\.length > 0/);
  assert.match(door, /\{eventActionsAvailable && \(/);
  assert.doesNotMatch(door, /disabled=\{!selectedEventReady\}/);
  assert.match(door, /CHOOSE AN EVENT TO CONTINUE/);
  assert.match(door, /keepOpenOperations/);
  assert.match(door, /eventFeedStatus\.authRequired/);
  assert.match(door, /if \(!eventFeedReady\) setLookupResult\(null\)/);
  assert.match(firestore, /includeMetadataChanges: true/);
  assert.match(firestore, /snap\.metadata\.fromCache/);
});
