'use strict';

// No idle Firestore polling: the existing Scheduler job is paused when work
// drains, and resumed only by an owner-initiated listing/status-check request.
const CONTROL = 'private_event_listing/monitor';
let schedulerJob;
async function scheduler(action) {
  const { google } = require('googleapis');
  const auth = new google.auth.GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
  const api = google.cloudscheduler({ version: 'v1', auth });
  const project = await auth.getProjectId();
  if (!schedulerJob) {
    for (const region of ['asia-south1', 'us-central1']) {
      const name = `projects/${project}/locations/${region}/jobs/firebase-schedule-eventListingBmsPoll-asia-south1`;
      try { await api.projects.locations.jobs.get({ name }); schedulerJob = name; break; }
      catch (error) { if (Number(error.code || error.response?.status) !== 404) throw error; }
    }
  }
  if (!schedulerJob) throw new Error('listing_scheduler_not_found');
  const row = await api.projects.locations.jobs.get({ name: schedulerJob });
  if ((action === 'pause' && row.data.state === 'PAUSED') ||
      (action === 'resume' && row.data.state === 'ENABLED')) return;
  await api.projects.locations.jobs[action]({ name: schedulerJob, requestBody: {} });
}

async function start(db, month, controlScheduler = scheduler) {
  const ref = db.doc(CONTROL);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const row = snap.exists ? snap.data() : {};
    tx.set(ref, { revision: (row.revision || 0) + 1,
      months: { ...(row.months || {}), [month]: true }, active: true, failures: 0, error: '' }, { merge: true });
  });
  // Fail explicitly before starting a new listing if monitoring cannot resume.
  await controlScheduler('resume');
}

async function tick({ db, pollBms, pollHighApe, complete, controlScheduler = scheduler, now = Date.now() }) {
  const ref = db.doc(CONTROL);
  let acquired = false;
  let revision;
  let months;
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const row = snap.exists ? snap.data() : {};
    if (row.active === false) return;
    if (row.leaseUntil > now) return;
    acquired = true;
    revision = row.revision || 0;
    months = Object.keys(row.months || {});
    tx.set(ref, { leaseUntil: now + 10 * 60 * 1000 }, { merge: true });
  });
  if (!acquired) return { busy: true };
  try {
    await pollBms();
    const pending = await db.collection('private_event_listings')
      .where('bmsState', '==', 'review').limit(1).get();
    const running = await db.collection('private_event_listings')
      .where('lockUntil', '>', now).limit(1).get();
    if (!pending.empty || !running.empty) return { pending: true };
    // One HighApe check at the end, never a recurring HighApe-only loop.
    await pollHighApe();
    const notifications = [];
    for (const month of months) notifications.push(await complete(month));
    await ref.set({ error: notifications.find(r => !r.sent)?.reason || '' }, { merge: true });
    await controlScheduler('pause');
    const superseded = await db.runTransaction(async tx => {
      const after = await tx.get(ref);
      if ((after.data()?.revision || 0) !== revision) return true;
      tx.set(ref, { active: false }, { merge: true });
      return false;
    });
    if (superseded) {
      // A listing may have resumed the job just before our pause. Undo it.
      await controlScheduler('resume');
    }
    return { stopped: true };
  } catch (error) {
    const snap = await ref.get();
    const failures = (snap.data()?.failures || 0) + 1;
    await ref.set({ failures, error: 'status_check_failed' }, { merge: true });
    if (failures >= 3) {
      await controlScheduler('pause');
      const superseded = await db.runTransaction(async tx => {
        const current = await tx.get(ref);
        if ((current.data()?.revision || 0) !== revision) return true;
        tx.set(ref, { active: false, error: 'status_check_failed_manual_retry_required' }, { merge: true });
        return false;
      });
      if (superseded) await controlScheduler('resume');
    }
    throw error;
  } finally {
    await ref.set({ leaseUntil: 0 }, { merge: true });
  }
}

module.exports = { start, tick, scheduler };
