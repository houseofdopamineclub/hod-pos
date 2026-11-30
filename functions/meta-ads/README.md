# Meta ads planner (`metaAdsAdmin`) — phase 1

Boss-only Firebase function behind POS → Events → 📣 Meta Ads. It turns the
month's published events plus the month's Drive folder into a reviewed ad plan.

**Phase 1 is planning only.** It holds no Meta credentials, makes no Meta calls
and cannot create ads or spend money. Phase 2 (connecting the ad account and
scheduling) is a separate, later step.

## What it plans

* One campaign + one ad set per published event, with a lifetime budget from
  the weekday budgets (default Wed ₹1,000, other days ₹3,000).
* Monthly limit (default ₹50,000). When full budgets exceed it, the chosen rule
  applies: keep priority days (default Fri/Sat) full and reduce the rest,
  reduce everything equally, or fund in date order. Events reduced below the
  minimum event budget (default ₹500) are skipped and flagged. Finished events
  never use the limit.
* Ad window: midnight IST N days before the event (default 3) until the end
  time on event night (default 22:00; times before noon end the next morning).
* Ad 1 (post): the event's 1:1 poster for Feed; with a story file it also
  covers Stories and Reels. Ad 2 (reel): only when a reel video exists, active
  only on the reel days (default Fri–Sun) inside the ad window.
* Creatives are matched from Drive folders named like the existing layout
  (`21 SEPT MON`, `7 Nov`, `2026-11-07`). `INSTA STORY` images or story videos
  become stories; other videos become reels; platform exports are ignored.
  Duplicates use the first file by name and are reported.

## Contract

`POST https://asia-south1-hod-tickets.cloudfunctions.net/metaAdsAdmin`, origin
`https://pos.hodclub.in`, `Authorization: Bearer <Boss ID token>` (same live
roster/authVersion check as `eventDriveImportAdmin`). 300 requests per Boss per
day.

* `{ "action": "getSettings" }`
* `{ "action": "saveSettings", "settings": { ... } }` — strictly validated;
  stored server-only in `private_meta_ads/settings`.
* `{ "action": "preview", "month": "2026-11" }` — returns the plan.

Errors are fixed codes only; Drive/Firestore response bodies never reach the
browser. Drive is listed (metadata only, read-only scope, bounded depth/size),
never downloaded.

## Mac install/deploy notes (append-only)

From the existing HOD Functions checkout (the one that already deploys
`eventDriveImportAdmin`):

```sh
cp -R cloud-functions/meta-ads ./meta-ads
printf '\nexports.metaAdsAdmin = require("./meta-ads/handler").metaAdsAdmin;\n' >> index.js
node --check meta-ads/core.js && node --check meta-ads/handler.js
firebase deploy --project hod-tickets --only functions:metaAdsAdmin
```

`googleapis` is already installed for the poster importer. Drive access uses
the same Firebase runtime account, so month folders shared for poster import
already work. No new secrets. Tests (`node --test meta-ads/`) need the sibling
`event-drive-import/drive-week-observed.json` fixture and run only in the repo.

## Chat destination (2026-10-25)

Published ads are click-to-message: Engagement objective, "Maximise
conversations", destinations Instagram Direct + WhatsApp (+91 96864 44906),
no Messenger, no website link. The WhatsApp number must be linked to the HOD
Facebook Page. Each ad opens with event-specific tap-to-send questions; if
Meta refuses a creative format, publish falls back to the next one and warns.
