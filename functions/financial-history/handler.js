'use strict';
const functions = require('firebase-functions');
const admin = require('firebase-admin');
const { retainBeforeRemoval } = require('./core');

// Passive retention only: these observers never update a wallet, table,
// invoice, payment or Audit output. Retry the same immutable event on failure.
function observer(source) {
  return functions.region('asia-south1')
    .runWith({ failurePolicy: true, timeoutSeconds: 120, memory: '256MB' })
    .firestore.document(`${source}/{id}`)
    .onWrite((change, context) => retainBeforeRemoval(admin.firestore(), {
      source, id: context.params.id, eventId: context.eventId,
      eventTime: context.timestamp,
      before: change.before.exists ? change.before.data() : null,
      after: change.after.exists ? change.after.data() : null,
    }));
}
exports.retainCoverHistory = observer('covers');
exports.retainTableHistory = observer('tableReservations');
