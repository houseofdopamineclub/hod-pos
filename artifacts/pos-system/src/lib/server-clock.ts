// 🆕 2026-12-09 (owner — PEAK PRICE) — server time, not tablet time.
// A tablet with a wrong clock must not switch peak prices on early or late.
// We read the HTTP `Date` header of a tiny same-origin, no-store HEAD request
// and keep the offset (server − device). Re-synced every 10 minutes and when
// the tab comes back to the foreground. Any failure keeps the last good
// offset (0 at start), so nothing ever blocks on this.

let offsetMs = 0;
let lastSync = 0;
let started = false;

async function sync(): Promise<void> {
  try {
    if (typeof window === "undefined" || typeof fetch !== "function") return;
    const t0 = Date.now();
    const res = await fetch(window.location.origin + "/?__clock=" + t0, { method: "HEAD", cache: "no-store" });
    const t1 = Date.now();
    const hdr = res.headers.get("date");
    if (!hdr) return;
    const server = Date.parse(hdr);
    if (!Number.isFinite(server)) return;
    // Date header has 1-second resolution; add half the round trip + 500 ms.
    const next = server + 500 - (t0 + (t1 - t0) / 2);
    // Ignore absurd values (> 1 day) — a broken proxy must not move peak.
    if (Math.abs(next) > 86400000) return;
    offsetMs = next;
    lastSync = t1;
  } catch { /* keep last offset */ }
}

export function startServerClock(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  void sync();
  setInterval(() => { void sync(); }, 10 * 60000);
  try {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && Date.now() - lastSync > 60000) void sync();
    });
  } catch { /* ignore */ }
}

/** Best-known server time in epoch ms. */
export function serverNow(): number {
  return Date.now() + offsetMs;
}
