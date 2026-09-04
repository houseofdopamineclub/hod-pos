// ════════════════════════════════════════════════════════
// HOD Brevo email sender (replaces EmailJS)
// ────────────────────────────────────────────────────────
// Brevo (formerly SendinBlue) free tier: 300/day, 9000/month
// Get API key: app.brevo.com → SMTP & API → API Keys
// Set BREVO_API_KEY in functions/.env
// ════════════════════════════════════════════════════════
const axios = require('axios');

const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

// Default sender — can be overridden per-call
const DEFAULT_FROM = {
  name: 'HOD — House of Dopamine',
  email: 'bookings@hodclub.com'
};

/**
 * Send transactional email via Brevo.
 * @param {object} opts
 * @param {string} opts.to - recipient email
 * @param {string} [opts.toName] - recipient display name
 * @param {string} opts.subject
 * @param {string} opts.htmlContent - HTML body
 * @param {string} [opts.textContent] - plain text fallback (auto-derived if omitted)
 * @param {object} [opts.from] - { name, email } (defaults to DEFAULT_FROM)
 * @param {object} [opts.params] - template params if using Brevo templates
 * @returns {Promise<{messageId: string}>}
 */
async function sendBrevoEmail({ to, toName, subject, htmlContent, textContent, from, params }) {
  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) throw new Error('BREVO_API_KEY not configured');
  if (!to || !subject || !htmlContent) throw new Error('Missing to / subject / htmlContent');

  const sender = from || DEFAULT_FROM;
  const payload = {
    sender,
    to: [{ email: to, name: toName || to }],
    subject,
    htmlContent,
    textContent: textContent || htmlContent.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
  };
  if (params) payload.params = params;

  const response = await axios.post(BREVO_ENDPOINT, payload, {
    headers: {
      'api-key': apiKey,
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    },
    timeout: 10000
  });

  return { messageId: response.data && response.data.messageId };
}

/**
 * Build a booking confirmation email for an aggregator booking.
 * Used when aggregator gives us the customer's email.
 */
function buildAggregatorConfirmationHtml({ guestName, source, tableId, floorLabel, date, time, partySize, bookingRef }) {
  const sourceLabel = (source || 'inhouse').toUpperCase();
  return `<!DOCTYPE html><html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#0a0612;color:#f0e7ff;margin:0;padding:24px;">
  <div style="max-width:480px;margin:0 auto;background:linear-gradient(135deg,#120822,#1a0f2e);border:1px solid rgba(201,168,76,.25);border-radius:16px;overflow:hidden;">
    <div style="padding:28px 24px 18px;text-align:center;border-bottom:1px solid rgba(201,168,76,.15);">
      <div style="font-family:Georgia,serif;font-size:30px;font-weight:900;color:#c9a84c;letter-spacing:1px;">HOD</div>
      <div style="font-size:11px;color:#8a7a9a;letter-spacing:2px;margin-top:4px;">HOUSE OF DOPAMINE</div>
    </div>
    <div style="padding:24px;">
      <div style="font-size:13px;color:#c9a84c;letter-spacing:1.5px;font-weight:800;margin-bottom:8px;">✨ TABLE CONFIRMED</div>
      <div style="font-size:18px;font-weight:700;margin-bottom:18px;">Hi ${escapeHtml(guestName)}, your table is set.</div>
      <div style="background:rgba(255,255,255,.04);border:1px solid rgba(201,168,76,.18);border-radius:12px;padding:16px 18px;margin-bottom:18px;">
        <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid rgba(255,255,255,.05);"><span style="color:#8a7a9a;font-size:12px;">Table</span><span style="font-weight:800;color:#c9a84c;">${escapeHtml(tableId || 'TBD')} · ${escapeHtml(floorLabel || '')}</span></div>
        <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid rgba(255,255,255,.05);"><span style="color:#8a7a9a;font-size:12px;">Date</span><span style="font-weight:700;">${escapeHtml(date)}</span></div>
        <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid rgba(255,255,255,.05);"><span style="color:#8a7a9a;font-size:12px;">Arrival</span><span style="font-weight:700;">${escapeHtml(time)}</span></div>
        <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid rgba(255,255,255,.05);"><span style="color:#8a7a9a;font-size:12px;">Guests</span><span style="font-weight:700;">${partySize}</span></div>
        <div style="display:flex;justify-content:space-between;padding:6px 0;"><span style="color:#8a7a9a;font-size:12px;">Booked via</span><span style="font-weight:700;">${escapeHtml(sourceLabel)}</span></div>
      </div>
      ${bookingRef ? `<div style="background:rgba(201,168,76,.08);border:1px dashed rgba(201,168,76,.3);border-radius:10px;padding:14px;text-align:center;margin-bottom:18px;">
        <div style="font-size:10px;color:#8a7a9a;letter-spacing:2px;margin-bottom:4px;">YOUR REFERENCE</div>
        <div style="font-family:monospace;font-size:18px;font-weight:900;color:#c9a84c;letter-spacing:2px;">${escapeHtml(bookingRef)}</div>
      </div>` : ''}
      <div style="text-align:center;color:#8a7a9a;font-size:12px;line-height:1.6;">
        HOD · Koramangala 7th Block · Bengaluru<br>
        See you tonight 🌟
      </div>
    </div>
  </div>
</body></html>`;
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

module.exports = {
  sendBrevoEmail,
  buildAggregatorConfirmationHtml
};
