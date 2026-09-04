// ════════════════════════════════════════════════════════════════════════
// HOD — MANAGER DISCOUNT OTP (Firebase Cloud Functions)
// (Khushi ask Thu 25 Jun 2026 — captain discounts need a Manager WhatsApp OTP)
// ────────────────────────────────────────────────────────────────────────
//
// WHY THIS EXISTS:
//   A captain who wants to give a guest a discount (e.g. 15%) must get a
//   manager's approval. Until now that was a static Manager PIN. Khushi
//   wants a one-time 6-digit code sent to the managers' WhatsApp, valid for
//   10 minutes, so a captain can't quietly apply discounts.
//
//   The code MUST be generated and verified on the SERVER — if the captain's
//   tablet generated it, the captain could read it and self-approve. So this
//   function mints the code, stores only its SHA-256 hash in Firestore with a
//   10-minute expiry (single-use), and WhatsApps the plain code to BOTH
//   managers. Verification compares the hash server-side and burns the code.
//
//   The POS keeps the Manager PIN working as a SILENT FALLBACK: if venue wifi
//   drops and the OTP can't be sent/checked, a manager who is physically
//   present can still approve with the PIN. Never block a paying guest.
//
// ENDPOINTS:
//   POST /requestManagerDiscountOtp
//     Body: { by?, tableId?, discountPct?, amount? }
//     Resp: { ok:true, otpId, sentTo:N }   (code is NEVER returned)
//   POST /verifyManagerDiscountOtp
//     Body: { otpId, code }
//     Resp: { ok:true } | { ok:false, reason }
//
// SECRETS (already set for whatsappSend — reused here):
//   WHATSAPP_ACCESS_TOKEN
//   WHATSAPP_PHONE_NUMBER_ID
//
// MANAGER NUMBERS: edit MANAGER_PHONES below. (Khushi gave two on 25 Jun 2026.)
//
// META TEMPLATE: create an AUTHENTICATION-category template named
//   `manager_discount_otp` (see DEPLOY-MANAGER-OTP.md). Authentication
//   templates take the code as the body param AND the copy-code button param.
//
// FAIL-OPEN PHILOSOPHY (Khushi's rule):
//   - Bad input → 400 (caller bug).
//   - Secrets missing → still mint + store the OTP, report sentTo:0 so the POS
//     shows "couldn't send — use Manager PIN" (never a hard failure).
//   - One manager number failing never blocks the other.
// ════════════════════════════════════════════════════════════════════════

const { onRequest } = require('firebase-functions/v2/https');
const admin = require('firebase-admin');
const crypto = require('crypto');

if (!admin.apps.length) admin.initializeApp();
const db = admin.firestore();

// ── EDIT HERE: managers who receive the discount OTP ──────────────────────
const MANAGER_PHONES = ['9611111261', '9611111126'];
// ── Meta-approved AUTHENTICATION template name (en) ───────────────────────
const OTP_TEMPLATE = 'manager_discount_otp';
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const OTP_COLLECTION = 'managerDiscountOtps';
const COOLDOWN_COLLECTION = 'managerDiscountOtpCooldown';
// Anti-spam / cost guard: within this window a repeat request for the SAME
// table reuses the live code already sent (no new WhatsApp). Also stops an
// accidental double-tap from firing two messages.
const SEND_COOLDOWN_MS = 45 * 1000;

// Indian phone normalisation: strip non-digits, prepend 91 if 10-digit.
function normalisePhone(to) {
  const digits = String(to || '').replace(/\D/g, '');
  if (digits.length === 10) return '91' + digits;
  return digits;
}

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

// Send the AUTHENTICATION template carrying `code` to one recipient.
// Authentication templates require the code in BOTH the body param and the
// copy-code/one-tap button param (index "0"). Returns true on Meta 200.
async function sendOtpTemplate(token, phoneNumberId, phone, code) {
  const recipient = normalisePhone(phone);
  if (recipient.length < 10) return false;
  const url = `https://graph.facebook.com/v21.0/${phoneNumberId}/messages`;
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: recipient,
        type: 'template',
        template: {
          name: OTP_TEMPLATE,
          language: { code: 'en' },
          components: [
            { type: 'body', parameters: [{ type: 'text', text: String(code) }] },
            { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: String(code) }] },
          ],
        },
      }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const errObj = (data && data.error) || {};
      console.warn('[managerOtp] Meta API error', { status: r.status, recipient, err: errObj });
      return false;
    }
    return true;
  } catch (e) {
    console.warn('[managerOtp] send threw', { recipient, msg: e && e.message });
    return false;
  }
}

// ════════════════════════════════════════════════════════════════════
// 1) requestManagerDiscountOtp — mint + store + WhatsApp to both managers.
// ════════════════════════════════════════════════════════════════════
exports.requestManagerDiscountOtp = onRequest(
  {
    region: 'asia-south1',
    secrets: ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID'],
    cors: true,
    timeoutSeconds: 30,
    memory: '256MiB',
  },
  async (req, res) => {
    try {
      if (req.method === 'OPTIONS') return res.status(204).send('');
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

      const { by, tableId, discountPct, amount } = req.body || {};
      const now = Date.now();

      // Anti-spam / WhatsApp-cost guard: if this same table asked for a code in
      // the last SEND_COOLDOWN_MS, reuse the live one instead of sending again
      // (also dedupes an accidental double-tap). Keyed per table; falls back to a
      // single shared bucket when no tableId is supplied.
      const cooldownKey = (typeof tableId === 'string' && tableId.trim()) ? tableId.trim().slice(0, 60) : 'global';
      const cdRef = db.collection(COOLDOWN_COLLECTION).doc(cooldownKey);
      try {
        const cdSnap = await cdRef.get();
        if (cdSnap.exists) {
          const cd = cdSnap.data() || {};
          if (cd.lastOtpId && now - Number(cd.lastMintAt || 0) < SEND_COOLDOWN_MS && now < Number(cd.lastExpiresAt || 0)) {
            console.log('[requestManagerDiscountOtp] cooldown reuse', { otpId: cd.lastOtpId, cooldownKey });
            return res.json({ ok: true, otpId: String(cd.lastOtpId), sentTo: 0, reused: true });
          }
        }
      } catch (e) {
        // Cooldown read failure is non-fatal — fall through and mint a fresh code.
        console.warn('[requestManagerDiscountOtp] cooldown read failed', e && e.message);
      }

      // 6-digit code, cryptographically random, zero-padded.
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');

      // Store ONLY the hash + metadata. Plain code never persists, never returned.
      const docRef = await db.collection(OTP_COLLECTION).add({
        otpHash: sha256(code),
        createdAt: now,
        expiresAt: now + OTP_TTL_MS,
        used: false,
        attempts: 0,
        by: typeof by === 'string' ? by.slice(0, 60) : null,
        tableId: typeof tableId === 'string' ? tableId.slice(0, 40) : null,
        discountPct: Number(discountPct) || null,
        amount: Number(amount) || null,
      });

      // Stamp the cooldown so a repeat request for this table within the window
      // reuses this code instead of sending again. Non-fatal if it fails.
      try {
        await cdRef.set({ lastMintAt: now, lastOtpId: docRef.id, lastExpiresAt: now + OTP_TTL_MS });
      } catch (e) {
        console.warn('[requestManagerDiscountOtp] cooldown write failed', e && e.message);
      }

      // Send to both managers. Fail-open: secrets missing → sentTo:0, the POS
      // falls back to the Manager PIN. One number failing never blocks the other.
      const token = process.env.WHATSAPP_ACCESS_TOKEN;
      const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
      let sentTo = 0;
      if (token && phoneNumberId) {
        const results = await Promise.all(
          MANAGER_PHONES.map((p) => sendOtpTemplate(token, phoneNumberId, p, code)),
        );
        sentTo = results.filter(Boolean).length;
      } else {
        console.error('[requestManagerDiscountOtp] WhatsApp secrets missing — minted OTP but cannot send');
      }

      console.log('[requestManagerDiscountOtp] minted', { otpId: docRef.id, sentTo, by, tableId, discountPct });
      return res.json({ ok: true, otpId: docRef.id, sentTo });
    } catch (e) {
      console.error('[requestManagerDiscountOtp] fatal:', e);
      return res.status(500).json({ ok: false, error: 'Failed to issue OTP' });
    }
  }
);

// ════════════════════════════════════════════════════════════════════
// 2) verifyManagerDiscountOtp — check hash + expiry + unused, then burn.
// ════════════════════════════════════════════════════════════════════
exports.verifyManagerDiscountOtp = onRequest(
  {
    region: 'asia-south1',
    cors: true,
    timeoutSeconds: 20,
    memory: '256MiB',
  },
  async (req, res) => {
    try {
      if (req.method === 'OPTIONS') return res.status(204).send('');
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

      const { otpId, code } = req.body || {};
      if (typeof otpId !== 'string' || typeof code !== 'string') {
        return res.status(400).json({ ok: false, error: 'otpId and code are required strings' });
      }

      const ref = db.collection(OTP_COLLECTION).doc(otpId);
      // Single transaction: validate + burn so a code can't be replayed.
      const result = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return { ok: false, reason: 'not_found' };
        const d = snap.data() || {};
        if (d.used) return { ok: false, reason: 'used' };
        if (Date.now() > Number(d.expiresAt || 0)) return { ok: false, reason: 'expired' };
        // Lock out brute force: 6 wrong tries kills the code.
        if (Number(d.attempts || 0) >= 6) {
          tx.update(ref, { used: true });
          return { ok: false, reason: 'too_many_attempts' };
        }
        if (sha256(String(code).trim()) !== d.otpHash) {
          tx.update(ref, { attempts: Number(d.attempts || 0) + 1 });
          return { ok: false, reason: 'mismatch' };
        }
        tx.update(ref, { used: true, usedAt: Date.now() });
        return { ok: true };
      });

      return res.json(result);
    } catch (e) {
      console.error('[verifyManagerDiscountOtp] fatal:', e);
      // Fail-CLOSED on verify errors: the POS keeps the Manager PIN fallback,
      // so a network blip here just means "use the PIN", never a false approve.
      return res.status(500).json({ ok: false, reason: 'error' });
    }
  }
);
