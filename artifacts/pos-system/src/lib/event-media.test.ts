import assert from "node:assert/strict";
import {
  normalizeEventMedia,
  validateEventMusic,
  validateEventReel,
  validateEventReels,
} from "./event-media-contract.ts";

const url = "https://firebasestorage.googleapis.com/v0/b/"
  + "hod-tickets.firebasestorage.app/o/event-music/track-1.mp3";

const music = {
  trackId: "track-1",
  title: "Opening",
  url,
  durationSec: 42.5,
  startSec: 10,
  clipSeconds: 15 as const,
};

assert.deepEqual(validateEventMusic(music), music);
assert.equal(validateEventMusic(null), null);
assert.equal(
  validateEventMusic({ ...music, startSec: 30 }),
  null,
  "a clip that runs past the track must be rejected",
);
assert.equal(
  validateEventMusic({ ...music, clipSeconds: 12 }),
  null,
  "only ten- or fifteen-second clips are allowed",
);
assert.equal(
  validateEventMusic({ ...music, durationSec: 9 }),
  null,
  "tracks shorter than ten seconds are not valid",
);
assert.equal(
  validateEventMusic({ ...music, extra: true }),
  null,
  "event.music is an exact wire contract",
);

const reel = {
  id: "reel-1",
  url,
  title: "Launch",
  durationSec: 12.25,
  storagePath: "event-reels/reel-1.mp4",
};
assert.deepEqual(validateEventReel(reel), reel);
assert.deepEqual(validateEventReels([reel]), [reel]);
assert.deepEqual(validateEventReels([]), []);
assert.equal(validateEventReel({ ...reel, durationSec: 121 }), null);
assert.equal(validateEventReels([reel, { ...reel, id: "reel-2" }])?.length, 2);
assert.equal(validateEventReels(new Array(6).fill(reel)), null);

assert.deepEqual(normalizeEventMedia({ music: null, reels: [] }), { music: null, reels: [] });
assert.throws(
  () => normalizeEventMedia({ music: { ...music, startSec: 100 } }),
  /invalid_event_music/,
);
assert.throws(
  () => normalizeEventMedia({ reels: [{ ...reel, storagePath: "music/file.mp4" }] }),
  /invalid_event_reels/,
);
