'use strict';
// Concept catalogue (names only; no rendering dependencies) used by the lineup planner.
const KEYS = {
  MON: ['music-player', 'reset-checklist', 'calendar-invite', 'spinning-record'],
  TUE: ['boarding-pass', 'invitation-card', 'cinema-ticket', 'cab-map'],
  WED: ['conversation', 'poll', 'countdown', 'this-or-that'],
  THU: ['weather', 'notification-stack', 'incoming-call', 'horoscope'],
  FRI: ['out-of-office', 'laptop-close', 'cassette', 'lift-party-floor'],
  SAT: ['magazine', 'dress-check', 'mirror-selfie', 'guest-list'],
  SUN: ['receipt', 'postcard', 'polaroid-wall', 'sunset-clock'],
};
/** People photos each signature needs (0 = poster only). */
const PHOTOS = { poll: 1, 'notification-stack': 1, 'lift-party-floor': 1, magazine: 1, 'mirror-selfie': 1, postcard: 1, 'polaroid-wall': 4 };
const VENUE_HEADS = ['AFTER DARK.', 'TURN IT UP.', 'HEAR IT LOUD.', 'ONE MORE SONG.', 'THE NIGHT IS YOURS.'];
module.exports = { KEYS, PHOTOS, VENUE_HEADS };
