import { Router, type IRouter, type Request } from "express";

const router: IRouter = Router();

// The customer-facing ZeptoMail transport lives in the separate `hod-tickets`
// Firebase project. Its CORS allow-list only includes https://hodclub.in, so a
// DIRECT browser POST from the POS origin is blocked by the preflight (the
// email never reaches ZeptoMail — nothing to do with credits). We forward
// server-side here, where browser CORS does not apply, so Door Mode e-mails
// work from any POS domain (dev replit.dev, prod replit.app, or custom).
const EMAIL_CF_URL =
  "https://us-central1-hod-tickets.cloudfunctions.net/sendBookingEmail";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// ── Abuse guard. This endpoint relays real emails (spends ZeptoMail credit),
// so it must not be an open relay any third-party site can hammer.
//  1) Origin allow-list — a browser always sends an un-forgeable Origin on a
//     cross-site POST, so we reject browser calls from unknown sites. Requests
//     with no Origin (same-origin server call / curl) pass this gate but are
//     still rate-limited.
//  2) Best-effort per-IP rate limit (in-memory; per instance on autoscale).
function originAllowed(req: Request): boolean {
  const origin = req.get("origin");
  if (!origin) return true; // non-browser / same-origin — falls through to rate limit
  try {
    const h = new URL(origin).hostname;
    if (h === "hodclub.in" || h.endsWith(".hodclub.in")) return true;
    if (h.endsWith(".replit.app") || h.endsWith(".replit.dev")) return true;
    const host = (req.get("host") ?? "").split(":")[0];
    if (host && h === host) return true; // same-origin (custom domain behind the shared proxy)
    return false;
  } catch {
    return false;
  }
}

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 60; // generous headroom for a busy door (several tablets can share one venue IP behind NAT)
const hits = new Map<string, { count: number; reset: number }>();

function rateLimited(ip: string): boolean {
  const now = Date.now();
  if (hits.size > 5000) {
    for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
  }
  const rec = hits.get(ip);
  if (!rec || now > rec.reset) {
    hits.set(ip, { count: 1, reset: now + WINDOW_MS });
    return false;
  }
  rec.count += 1;
  return rec.count > MAX_PER_WINDOW;
}

router.post("/send-booking-email", async (req, res) => {
  if (!originAllowed(req)) {
    req.log.warn({ origin: req.get("origin") }, "Booking email blocked — origin not allowed");
    return res.status(403).json({ ok: false, error: "origin not allowed" });
  }

  const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
  if (rateLimited(ip)) {
    req.log.warn({ ip }, "Booking email rate limited");
    return res.status(429).json({ ok: false, error: "rate limited" });
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const toEmail = body["to_email"];

  if (typeof toEmail !== "string" || !EMAIL_RE.test(toEmail.trim())) {
    return res.status(400).json({ ok: false, error: "valid to_email required" });
  }

  try {
    const r = await fetch(EMAIL_CF_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    const text = await r.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }

    if (!r.ok) {
      req.log.warn({ status: r.status, data, to: toEmail }, "Booking email provider failed");
      return res.status(r.status).json({
        ok: false,
        error: "email provider error",
        status: r.status,
        details: data,
      });
    }

    req.log.info({ to: toEmail }, "Booking email sent via ZeptoMail CF");
    return res.json({ ok: true, via: "zeptomail", details: data });
  } catch (err) {
    req.log.error({ err }, "Booking email proxy exception");
    return res.status(502).json({ ok: false, error: "Failed to reach email provider" });
  }
});

export default router;
