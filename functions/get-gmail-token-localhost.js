const fs = require('fs');
const path = require('path');
const http = require('http');
const { google } = require('googleapis');

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.modify'
];
const PORT = 42813;
const REDIRECT = `http://localhost:${PORT}`;
const CREDS_PATH = path.join(__dirname, 'oauth-creds.json');

if (!fs.existsSync(CREDS_PATH)) {
  console.error('ERROR: oauth-creds.json not found in this folder.');
  process.exit(1);
}
const creds = JSON.parse(fs.readFileSync(CREDS_PATH, 'utf8'));
const c = creds.installed || creds.web;
if (!c || !c.client_id || !c.client_secret) {
  console.error('ERROR: oauth-creds.json missing client_id/client_secret.');
  process.exit(1);
}

const oAuth2Client = new google.auth.OAuth2(c.client_id, c.client_secret, REDIRECT);
const authUrl = oAuth2Client.generateAuthUrl({
  access_type: 'offline',
  prompt: 'consent',
  scope: SCOPES
});

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, REDIRECT);
    const code = u.searchParams.get('code');
    if (!code) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('Waiting for Google sign-in...');
      return;
    }
    const { tokens } = await oAuth2Client.getToken(code);
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<h2>Success! Refresh token captured.</h2><p>Close this tab and return to the terminal.</p>');
    console.log('\n================================================');
    console.log('SUCCESS! Copy this for the next step:');
    console.log('================================================\n');
    console.log('GMAIL_REFRESH_TOKEN:');
    console.log(tokens.refresh_token || '(none - revoke old access at https://myaccount.google.com/permissions and retry)');
    console.log('\n================================================\n');
    server.close();
    process.exit(0);
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Error: ' + e.message);
    console.error('Failed to get token:', e.message);
    server.close();
    process.exit(1);
  }
});

server.listen(PORT, () => {
  console.log('\n================================================');
  console.log('STEP 1 - Open this URL in your browser:');
  console.log('================================================\n');
  console.log(authUrl);
  console.log('\n================================================');
  console.log('STEP 2 - SIGN IN AS  houseofdopamineclub@gmail.com');
  console.log('STEP 3 - If warned, Advanced > Go to ... (unsafe), then Approve');
  console.log('         The token prints here automatically.');
  console.log('================================================\n');
});
