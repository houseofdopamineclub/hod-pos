# Event listing bot (POS → Events → 📝 Listings)

Lists each event of a month on HighApe, SortMyScene, BookMyShow and Eventbrite.
Runs only on Firebase (`hod-tickets`, asia-south1). Two functions:

- `eventListingAdmin` — the POS page talks to this.
- `eventListingBmsPoll` — every 30 min, publishes BookMyShow events once BMS approves them.

## Mac install / deploy (one time)

Open Terminal in your Firebase `functions` folder (the one with `index.js` and the `meta-ads` folder), then:

```sh
unzip -o ~/Downloads/hod-functions-20261025-event-listing-v5.zip
printf '\nexports.eventListingAdmin = require("./event-listing/handler").eventListingAdmin;\nexports.eventListingBmsPoll = require("./event-listing/handler").eventListingBmsPoll;\n' >> index.js
npm install playwright-core@1.47.2 @sparticuz/chromium@131.0.1
firebase functions:secrets:set LISTING_PROXY_URL --project hod-tickets
firebase functions:secrets:set LISTING_PASSWORD --project hod-tickets
firebase functions:secrets:set EVENTBRITE_TOKEN --project hod-tickets
firebase deploy --project hod-tickets --only functions:eventListingAdmin,functions:eventListingBmsPoll
```

Each `secrets:set` asks you to paste a value:
- LISTING_PROXY_URL: the residential proxy line, `http://USER:PASS@geo.iproyal.com:12321`
- LISTING_PASSWORD: the shared password for HighApe / SortMyScene / BookMyShow
- EVENTBRITE_TOKEN: the Eventbrite private token

`META_WHATSAPP_ACCESS_TOKEN`, `META_WHATSAPP_PHONE_NUMBER_ID` and `GEMINI_API_KEY` already exist.

## Notes

- Every listing: 8 PM–1 AM, Stag / Couple / Ladies, 100 each, ₹0 (BookMyShow uses the prices
  set on the page, minimum ₹101), with COVER CHARGES APPLICABLE AT VENUE.
- A platform that already shows an HOD event on the same date is skipped ("already listed").
- If a log ever shows `libsqlite3.so.0` or `libnss3.so` missing, tell the developer: the browser
  needs one extra system library on Firebase.
- Tests: `node --test event-listing/handler.test.js`
