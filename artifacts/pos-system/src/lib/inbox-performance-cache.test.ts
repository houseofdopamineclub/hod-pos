import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  clearAllInboxPerformanceCaches,
  IdentityScopedMemoryCache,
  InboxRequestFence,
  registerInboxPerformanceLifecycle,
  RequestGenerationFence,
} from "./inbox-performance-cache.ts";

test("cache isolates staff identities and clears one identity without exposing another", () => {
  const cache = new IdentityScopedMemoryCache<string>({ maxEntries: 4, maxAgeMs: 100, staleWhileRevalidateMs: 100 });
  cache.write("staff-a", "list:first", "A", 0);
  cache.write("staff-b", "list:first", "B", 0);

  assert.equal(cache.read("staff-a", "list:first", 50)?.value, "A");
  assert.equal(cache.read("staff-b", "list:first", 50)?.value, "B");
  assert.equal(cache.read("staff-c", "list:first", 50), null);

  cache.clearIdentity("staff-a");
  assert.equal(cache.read("staff-a", "list:first", 50), null);
  assert.equal(cache.read("staff-b", "list:first", 50)?.value, "B");
});

test("cache is bounded and serves stale data only during its short grace period", () => {
  const cache = new IdentityScopedMemoryCache<string>({ maxEntries: 2, maxAgeMs: 100, staleWhileRevalidateMs: 50 });
  cache.write("staff-a", "one", "1", 0);
  cache.write("staff-a", "two", "2", 1);
  // Touch one so the least-recently-used entry is predictable.
  assert.equal(cache.read("staff-a", "one", 2)?.value, "1");
  cache.write("staff-a", "three", "3", 3);

  assert.equal(cache.size, 2);
  assert.equal(cache.read("staff-a", "two", 3), null);
  assert.equal(cache.read("staff-a", "one", 110)?.fresh, false);
  assert.equal(cache.read("staff-a", "one", 151), null);
});

test("generation fence rejects completions from an older request or auth user", () => {
  const fence = new RequestGenerationFence();
  const first = fence.next();
  const second = fence.next();

  assert.equal(fence.isCurrent(first), false);
  assert.equal(fence.isCurrent(second), true);
  assert.equal(fence.current(), second);
});

test("provider-level logout clearing reaches caches after a page is unmounted", () => {
  const cache = new IdentityScopedMemoryCache<string>();
  cache.write("staff-a:firebase-a", "list:first", "private", 0);
  let mountedFenceCleared = false;
  const unregister = registerInboxPerformanceLifecycle(() => { mountedFenceCleared = true; });

  clearAllInboxPerformanceCaches();

  assert.equal(cache.read("staff-a:firebase-a", "list:first", 1), null);
  assert.equal(mountedFenceCleared, true);
  unregister();
});

test("late completion is rejected after either thread switch or Firebase session switch", () => {
  const fence = new InboxRequestFence();
  const first = fence.begin("staff-a:firebase-a", "thread-a");
  const second = fence.begin("staff-a:firebase-a", "thread-b");
  const third = fence.begin("staff-b:firebase-b", "thread-b");

  assert.equal(fence.isCurrent(first, "staff-a:firebase-a", "thread-a"), false);
  assert.equal(fence.isCurrent(second, "staff-a:firebase-a", "thread-b"), false);
  assert.equal(fence.isCurrent(third, "staff-b:firebase-b", "thread-b"), true);
  fence.clear();
  assert.equal(fence.isCurrent(third, "staff-b:firebase-b", "thread-b"), false);
});

test("unmount then logout fences a late completion before it can refill the cache", () => {
  const cache = new IdentityScopedMemoryCache<string>();
  const fence = new RequestGenerationFence();
  const request = fence.next();
  const unregister = registerInboxPerformanceLifecycle(() => { fence.next(); });
  unregister();
  clearAllInboxPerformanceCaches();
  if (fence.isCurrent(request)) cache.write("same-staff:same-uid", "first", "private");
  assert.equal(cache.read("same-staff:same-uid", "first"), null);
  assert.equal(fence.isCurrent(request), false);
});

test("both absolute expiry paths clear private inbox data before UI logout", () => {
  const staff = readFileSync(new URL("./staff-context.tsx", import.meta.url), "utf8");
  const watchdog = staff.slice(staff.indexOf("// Absolute 10-hr watchdog"), staff.indexOf("}, [sessionExpiresAt]"));
  assert.match(watchdog, /if \(ms <= 0\) \{ clearAllInboxPerformanceCaches\(\)/);
  assert.match(watchdog, /setTimeout\(\(\) => \{\s*clearAllInboxPerformanceCaches\(\)/);
});

test("inbox request regressions keep DM pages small and WhatsApp polling split", () => {
  const whatsapp = readFileSync(new URL("../pages/WhatsAppInboxPage.tsx", import.meta.url), "utf8");
  const dm = readFileSync(new URL("../pages/DmEnquiriesPage.tsx", import.meta.url), "utf8");

  assert.match(dm, /const DM_PAGE_SIZE = 40/);
  assert.doesNotMatch(dm, /serverFetchBusinessEnquiriesPage\([^;]+,\s*200\)/);
  assert.match(dm, /Filters apply to the loaded results/);

  assert.match(whatsapp, /Promise\.allSettled\(\[/);
  assert.match(whatsapp, /loadConvs\(null, true\)/);
  assert.match(whatsapp, /loadMsgs\(threadId, threadReqGen, null, false\)/);
  assert.doesNotMatch(whatsapp, /useEffect\(\(\) => \{[\s\S]{0,1000}loadConvs\(null, false\)[\s\S]{0,1000}\}, \[activeThreadId\]\)/);
});