// ════════════════════════════════════════════════════════
// HOD Gmail polling  ──  reads the MAIN inbox now
// ────────────────────────────────────────────────────────
// Uses OAuth2 with a refresh token (stored in env vars / firebase
// secrets) to read the inbox via the Gmail API.
//
// 🟢 v3.306 CHANGE — point the bot at the MAIN inbox:
//   The GMAIL_REFRESH_TOKEN now authorises houseofdopamineclub@gmail.com
//   (the main inbox where EVERY aggregator email lands first), instead of
//   the forwarded bookings.hodclub@gmail.com mailbox. This removes the
//   forward-filter as a single point of failure — if a forward rule ever
//   breaks again (like District did), the bot still sees the email because
//   it reads the source inbox directly.
//
//   To switch accounts you ONLY change the refresh token (see
//   get-gmail-main-refresh-token.js). The code uses userId:'me', so it
//   always reads whichever account the token authorises — no code edit.
//
// 🛟 DEDUP IS LABEL-BASED (not is:unread):
//   The main inbox is a human-used inbox — Khushi (or anyone) may OPEN a
//   booking email before the 5-min poll runs. If dedup relied on the
//   "unread" flag, an opened email would be SKIPPED and the booking LOST.
//   So dedup is by Gmail LABEL instead: the bot processes any aggregator
//   email from the last 7 days that it has not itself already tagged
//   HOD/Processed or HOD/NeedsReview. Read-state is irrelevant to safety.
//
// One-time setup:
//   1. Desktop OAuth client in Google Cloud Console (you already have one:
//      oauth-creds.json).
//   2. node get-gmail-main-refresh-token.js  → sign in with the MAIN
//      account → copy GMAIL_REFRESH_TOKEN.
//   3. firebase functions:secrets:set GMAIL_REFRESH_TOKEN  (paste it)
//   4. firebase deploy --only functions   (answer N to any "delete?" prompt)
// ════════════════════════════════════════════════════════
const { google } = require('googleapis');

// Aggregator sender filter — Gmail search query.
// DOMAIN-LEVEL on purpose: this is exactly the failure we are fixing —
// aggregators change the exact sender address (Zomato → diningsupport@,
// District → dining@/noreply@, etc.) and a hard-coded address list silently
// stops matching. Matching the whole DOMAIN catches every current AND future
// sub-address. Non-booking mail (promos / payment receipts / payouts) that
// also comes from these domains is harmless: the regex parsers ignore it and
// the AI brain classifies it isBooking:false → tagged HOD/Processed, skipped,
// never spams the Needs Review tray.
const SENDER_FILTER = [
  'from:zomato.com',
  'from:district.in',
  'from:swiggy.in',
  'from:dineout.swiggy.com',
  'from:eazydiner.com',
].join(' OR ');

// SUBJECT-LEVEL match for FORWARDED-SMS bookings. A phone SMS-forwarder app
// re-sends aggregator booking SMS into the SAME inbox as ordinary EMAILS —
// they are FROM the owner's own gmail (not an aggregator domain), so the
// SENDER_FILTER above never catches them. The forwarder stamps the SMS sender
// id in the subject as "SMS from <id>" (e.g. "SMS from VA-ZOMATO-S"). We match
// that exact phrase — it catches every forwarded SMS regardless of brand and
// stays aligned with the dispatcher (tryAllParsers keys on the same "SMS from
// <id>" subject). Non-booking forwards are harmless: parsers ignore them →
// Processed. (Aggregator EMAILS are already covered by SENDER_FILTER above.)
const SUBJECT_FILTER = 'subject:"SMS from"';

const PROCESSED_LABEL = 'HOD/Processed';
const NEEDS_REVIEW_LABEL = 'HOD/NeedsReview';

// Label-based dedup + a 7-day window (wide enough to drain a backlog on the
// first run, e.g. bookings already sitting in the main inbox). Anything the
// bot has already handled carries one of the two labels and is excluded.
const SEARCH_QUERY =
  `newer_than:7d -label:${PROCESSED_LABEL} -label:${NEEDS_REVIEW_LABEL} (${SENDER_FILTER} OR ${SUBJECT_FILTER})`;

function getGmailClient() {
  const clientId = process.env.GMAIL_CLIENT_ID;
  const clientSecret = process.env.GMAIL_CLIENT_SECRET;
  const refreshToken = process.env.GMAIL_REFRESH_TOKEN;

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Gmail credentials not configured. Set GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN in .env');
  }

  const oAuth2Client = new google.auth.OAuth2(clientId, clientSecret);
  oAuth2Client.setCredentials({ refresh_token: refreshToken });
  return google.gmail({ version: 'v1', auth: oAuth2Client });
}

function decodeBase64Url(data) {
  if (!data) return '';
  // Gmail uses URL-safe base64
  const fixed = data.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(fixed, 'base64').toString('utf-8');
}

function extractBody(payload) {
  if (!payload) return '';
  let plainText = '';
  let htmlText = '';

  function walk(part) {
    if (!part) return;
    if (part.body && part.body.data) {
      const decoded = decodeBase64Url(part.body.data);
      if (part.mimeType === 'text/plain' && !plainText) plainText = decoded;
      else if (part.mimeType === 'text/html' && !htmlText) htmlText = decoded;
    }
    if (part.parts) part.parts.forEach(walk);
  }
  walk(payload);

  // Prefer plain text — parsers are written for it. If only HTML, parsers will strip.
  return plainText || htmlText || '';
}

function extractMessage(msg) {
  const headers = msg.payload && msg.payload.headers ? msg.payload.headers : [];
  const getHdr = (n) => {
    const h = headers.find(x => x.name && x.name.toLowerCase() === n.toLowerCase());
    return h ? h.value : '';
  };
  return {
    messageId: msg.id,
    threadId: msg.threadId,
    from: getHdr('From'),
    subject: getHdr('Subject'),
    date: getHdr('Date'),
    body: extractBody(msg.payload),
    snippet: msg.snippet || ''
  };
}

async function fetchUnreadAggregatorEmails(maxResults = 50) {
  const gmail = getGmailClient();

  const list = await gmail.users.messages.list({
    userId: 'me',
    q: SEARCH_QUERY,
    maxResults
  });

  const messageIds = (list.data.messages || []).map(m => m.id);
  if (messageIds.length === 0) return { gmail, messages: [] };

  const messages = [];
  for (const id of messageIds) {
    try {
      const full = await gmail.users.messages.get({ userId: 'me', id, format: 'full' });
      messages.push(extractMessage(full.data));
    } catch (e) {
      console.warn(`Failed to fetch message ${id}:`, e.message);
    }
  }

  return { gmail, messages };
}

async function markAsRead(gmail, messageId) {
  try {
    await gmail.users.messages.modify({
      userId: 'me',
      id: messageId,
      requestBody: { removeLabelIds: ['UNREAD'] }
    });
  } catch (e) {
    console.warn(`Failed to mark message ${messageId} as read:`, e.message);
  }
}

async function applyLabel(gmail, messageId, labelName) {
  // Tags processed emails (HOD/Processed or HOD/NeedsReview). This label is
  // what the SEARCH_QUERY excludes, so it — not the unread flag — is how the
  // bot avoids reprocessing the same email forever.
  try {
    // Find or create label
    const labelsList = await gmail.users.labels.list({ userId: 'me' });
    let label = (labelsList.data.labels || []).find(l => l.name === labelName);
    if (!label) {
      const created = await gmail.users.labels.create({
        userId: 'me',
        requestBody: { name: labelName, labelListVisibility: 'labelShow', messageListVisibility: 'show' }
      });
      label = created.data;
    }
    await gmail.users.messages.modify({
      userId: 'me',
      id: messageId,
      requestBody: { addLabelIds: [label.id] }
    });
  } catch (e) {
    console.warn(`Failed to label ${messageId}:`, e.message);
  }
}

module.exports = {
  fetchUnreadAggregatorEmails,
  markAsRead,
  applyLabel,
  getGmailClient,
  SEARCH_QUERY
};
