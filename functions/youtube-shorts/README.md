# YouTube Shorts bot (POS → Events → ▶ YouTube)

Uploads one reel a day (6 PM IST) from a Drive "Reels" folder to the HOD YouTube channel.
A reel (or its folder) named with a date like `31 OCT` goes up N days before that event;
reels without a date fill the free days. Runs only on Firebase (`hod-tickets`, asia-south1).

Functions: `youtubeShortsAdmin` (POS page), `youtubeShortsOAuth` (Google sign-in return),
`youtubeShortsDaily` (6 PM job). Secrets: `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`.

OAuth redirect URI: https://asia-south1-hod-tickets.cloudfunctions.net/youtubeShortsOAuth

Tests: `node --test youtube-shorts/handler.test.js`
