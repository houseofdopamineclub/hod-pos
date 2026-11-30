# HOD Story Studio — manual Instagram publishing

This is a separate Firebase Functions codebase. It does not replace the existing
Functions index, change existing bots, rotate Instagram credentials, publish to
Instagram or alter any financial POS feature.

## What it does

- Prepares 5–9 Stories from real published events, dated Drive Story artwork,
  explicitly selected HOD clips and a curated educational rotation.
- Uses the official transparent logo and 1080 × 1920 output. Videos are muted,
  cropped to portrait and limited to 12 seconds. Review every crop before use.
- Matches the month/week/event-date folder structure. It prefers a unique,
  verified 9:16 Story image. Missing/ambiguous matches use the event's published
  website poster and produce a warning; it never guesses between two events.
- Includes real educational sources and labels fictional group-chat copy.
  This release does **not** discover live viral trends or generate paid AI clips.
- Stores revisions, enforces approval version checks, expires past-date batches,
  rotates/revokes scoped review links and issues ten-minute private media URLs.
- Has no Instagram publishing endpoint. A person downloads, opens Instagram,
  adds music and the exact ticket-link sticker, shares, then marks posted.
  “Marked posted” is a staff declaration, not Instagram verification.

## Deployment

Use the release's `firebase-story-studio.json` in the folder containing this
`story-studio` directory. Do not add these exports to an older shared index.

```sh
npm --prefix story-studio ci
npm --prefix story-studio test
firebase deploy --project hod-tickets --config firebase-story-studio.json --only functions:story-studio
```

Node 22 and a current Firebase CLI are required. The Firebase project needs its
existing paid Functions/Storage service plan. Cloud rendering and storage are
metered; zero paid AI calls does not mean zero cloud cost.

Only these four new functions are in this codebase:
`storyStudioAdmin`, `storyStudioReview`, `storyStudioGenerate`, `storyStudioDaily`.
The schedule wakes every 15 minutes but prepares nothing until explicitly enabled.
Each date receives one automatic preparation attempt; a failed run is shown in
Story Studio and can be regenerated manually. At most six new batches and twelve
text revisions per India day are accepted. Editing queues a replacement and
resets its approval.

Existing Secret Manager bindings are reused, not replaced:
`YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`,
`META_WHATSAPP_ACCESS_TOKEN`, `META_WHATSAPP_PHONE_NUMBER_ID`.
Keep using the operational WhatsApp sender, not the Instagram/customer bot sender.
Never paste secret values into source code or the setup JSON.

## One-time permissions

1. Deploy first, then run `configure-story-signing.sh` from the release folder
   using Google Cloud CLI. It asks before granting only `signBlob` to the actual
   Admin/Review runtime identities. This is needed for private media previews.
2. Keep the `private_story_studio/**` Firestore namespace and
   `story-studio/**` Storage prefix denied to browser SDK access. Existing live
   rules were read-only checked during packaging: neither namespace is public.
   Do not deploy old bundled rules or make the bucket public.
3. The runtime needs the same Firestore, Storage and existing Secret Manager
   access as the other HOD functions. The Google Business connection is reused
   read-only for Drive; if it is absent, the existing runtime Drive identity is
   used. Share curated folders with that identity or connect Google Business.

## Initial setup in POS

After the POS source package is applied and deployed:

1. Sign in as Boss → Events → Story Studio → Settings.
2. Import `initial-settings.json`, which contains the requested 09:00 India time
   and two reviewers. Import does not save or enable anything.
3. Confirm each person's WhatsApp opt-in. Save with both schedules OFF initially.
4. Scan sources. Existing monthly event, YouTube and Google Business people/
   ambience folders are offered. A dedicated footage folder is optional.
5. Approve only owned/cleared clips. Generic footage must not contain an old
   date or offer; exact dated promo reels must belong to the intended event.
6. Generate a manual batch and check every creative. Test a copied review link,
   an approval, download and the unchanged ticket URL.
7. Complete the approved WhatsApp template setup below. Send one explicitly
   approved manual notification and verify its receipt before enabling daily
   preparation and notifications.

## WhatsApp template — approval still required

Default name: `hod_story_review_ready`, language: `en`.
Submit this operational notification to Meta; Meta decides its category/approval.

Body, with **two positional parameters in this order**:

> HOD Story Studio: your {{1}} batch is ready with {{2}} Stories.
> Review, approve or request changes using the button below.
> Approval does not post to Instagram. Add music and the ticket link in Instagram before sharing.

One URL button, label `Review Stories`, with exact URL:

```
https://asia-south1-hod-tickets.cloudfunctions.net/storyStudioReview#{{1}}
```

The URL parameter is an opaque expiring token, not a phone number. The fragment
is removed by the review page and never sent in the initial HTTP URL. If Meta
rejects this URL structure, keep notifications disabled and share the generated
review link manually; do not substitute a query-string token without revisiting
the privacy design. The template has **not** been submitted or approved by this
source package.

Enter the correct WhatsApp Business Account ID in settings. The server checks
live approval, language, both body parameters, the exact button URL and sender
membership before sending. An accepted send is not confirmed delivery.
One attempt per generation is reserved before sending. An uncertain result is
not automatically retried, to prevent duplicate messages.

Creating a fresh review link revokes older links, including a previously sent
WhatsApp link. Use that action deliberately. A text revision also revokes links.

## Validation and limits

Run `npm test`. Tests cover date matching, consent/rights guards, scoped links,
revocation, stale revisions, approved-only downloads and no publishing side
effects. The release also includes POS build and isolated mobile-review checks.

Live Firebase generation, Drive/OAuth permissions, signing permissions, Meta
template approval, actual WhatsApp delivery and real-phone Instagram handoff
must be checked after deployment. No deployment or external send is performed
by applying the package.

Generated media and review history are retained privately. There is no automatic
deletion in this release. Review Storage usage as daily batches accumulate.
