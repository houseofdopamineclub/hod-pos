// HOD Gmail polling -- reads the MAIN inbox (houseofdopamineclub@gmail.com).
// Dedup is LABEL-based (not is:unread) so a human opening an email in the
// main inbox can never cause a booking to be skipped. Sender filter is
// DOMAIN-level so an aggregator changing its sending address can't slip past.
// Account read = whichever account GMAIL_REFRESH_TOKEN authorises (userId:'me').
const { google } = require('googleapis');

const SENDER_FILTER = [
  'from:zomato.com',
  'from:district.in',
  'from:swiggy.in',
  'from:dineout.swiggy.com',
  'from:eazydiner.com',
].join(' OR ');

const PROCESSED_LABEL = 'HOD/Processed';
const NEEDS_REVIEW_LABEL = 'HOD/NeedsReview';

const SEARCH_QUERY =
  `newer_than:7d -label:${PROCESSED_LABEL} -label:${NEEDS_REVIEW_LABEL} (${SENDER_FILTER})`;

function getGmailClient() {
  const clientId = process.env.GMAIL_CLIENT_ID;
  const clientSecret = process.env.GMAIL_CLIENT_SECRET;
  const refreshToken = process.env.GMAIL_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Gmail credentials not configured. Set GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN');
  }
  const oAuth2Client = new google.auth.OAuth2(clientId, clientSecret);
  oAuth2Client.setCredentials({ refresh_token: refreshToken });
  return google.gmail({ version: 'v1', auth: oAuth2Client });
}

function decodeBase64Url(data) {
  if (!data) return '';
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
  try {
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
