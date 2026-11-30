// ════════════════════════════════════════════════════════
// One-time script to get Gmail OAuth refresh token
// ────────────────────────────────────────────────────────
// Reads credentials from oauth-creds.json (downloaded from Google Cloud Console)
//
// Usage:
//   1. Make sure oauth-creds.json is in the same folder
//   2. Run: node get-refresh-token.js
//   3. Open the URL printed, sign in as bookings.hodclub@gmail.com
//   4. Copy the auth code, paste back into terminal
//   5. Refresh token will be printed — copy it for the next step
// ════════════════════════════════════════════════════════
const fs = require('fs');
const path = require('path');
const { google } = require('googleapis');
const readline = require('readline');

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.modify'  // for marking as read + labels
];

const CREDS_PATH = path.join(__dirname, 'oauth-creds.json');

async function main() {
  // Load credentials from JSON file
  if (!fs.existsSync(CREDS_PATH)) {
    console.error('ERROR: oauth-creds.json not found in this folder.');
    console.error('Make sure you downloaded the OAuth client JSON from Google Cloud Console');
    console.error('and moved it to: ' + CREDS_PATH);
    process.exit(1);
  }

  const creds = JSON.parse(fs.readFileSync(CREDS_PATH, 'utf8'));
  // Handle both "installed" (Desktop app) and "web" key formats
  const clientData = creds.installed || creds.web;
  if (!clientData) {
    console.error('ERROR: oauth-creds.json does not contain "installed" or "web" credentials.');
    console.error('Make sure you created a "Desktop app" OAuth client in Google Cloud Console.');
    process.exit(1);
  }

  const clientId = clientData.client_id;
  const clientSecret = clientData.client_secret;

  if (!clientId || !clientSecret) {
    console.error('ERROR: Could not find client_id or client_secret in oauth-creds.json');
    process.exit(1);
  }

  console.log('Loaded OAuth credentials from oauth-creds.json');
  console.log(`Client ID: ${clientId.slice(0, 20)}... (truncated for display)`);
  console.log('');

  // Use OOB redirect for desktop/server flow
  const oAuth2Client = new google.auth.OAuth2(
    clientId,
    clientSecret,
    'urn:ietf:wg:oauth:2.0:oob'
  );

  const authUrl = oAuth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: SCOPES
  });

  console.log('════════════════════════════════════════════════');
  console.log('STEP 1 — Open this URL in your browser:');
  console.log('════════════════════════════════════════════════');
  console.log('');
  console.log(authUrl);
  console.log('');
  console.log('════════════════════════════════════════════════');
  console.log('STEP 2 — Sign in as bookings.hodclub@gmail.com');
  console.log('         (NOT houseofdopamineclub@gmail.com)');
  console.log('STEP 3 — Click "Advanced" then "Go to ... (unsafe)"');
  console.log('         (this is normal for unverified apps)');
  console.log('STEP 4 — Approve "View and modify Gmail" permissions');
  console.log('STEP 5 — Copy the code Google shows you');
  console.log('════════════════════════════════════════════════');
  console.log('');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question('Paste authorization code here: ', async (code) => {
    rl.close();
    try {
      const { tokens } = await oAuth2Client.getToken(code.trim());
      console.log('');
      console.log('════════════════════════════════════════════════');
      console.log('SUCCESS! Save these values for the next step:');
      console.log('════════════════════════════════════════════════');
      console.log('');
      console.log('GMAIL_CLIENT_ID:');
      console.log(clientId);
      console.log('');
      console.log('GMAIL_CLIENT_SECRET:');
      console.log(clientSecret);
      console.log('');
      console.log('GMAIL_REFRESH_TOKEN:');
      console.log(tokens.refresh_token);
      console.log('');
      console.log('════════════════════════════════════════════════');
      console.log('Copy these to a temporary text file (not chat).');
      console.log('We use them in the next step (firebase secrets).');
      console.log('════════════════════════════════════════════════');
      console.log('');
      if (!tokens.refresh_token) {
        console.warn('No refresh_token returned. Revoke previous access at:');
        console.warn('  https://myaccount.google.com/permissions');
      }
    } catch (e) {
      console.error('Failed to get token:', e.message);
      console.error('Common fixes:');
      console.error('  - Did you sign in as bookings.hodclub@gmail.com?');
      console.error('  - Was that account added as a Test User in Google Auth Platform?');
      console.error('  - Did you copy the FULL code (not truncated)?');
      process.exit(1);
    }
  });
}

main().catch(e => { console.error(e); process.exit(1); });
