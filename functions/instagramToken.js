"use strict";

// Tokens remain in Secret Manager, never Firestore or logs. Both senders resolve
// latest at runtime so renewal does not require redeploying either function.
const { google } = require("googleapis");
const admin = require("firebase-admin");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const DAY = 86400000;
let cached;
let cachedUntil = 0;
const project = () => process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || "hod-tickets";
const secretUrl = () => `https://secretmanager.googleapis.com/v1/projects/${project()}/secrets/INSTAGRAM_ACCESS_TOKEN`;

async function request(url, method = "GET", data) {
  const auth = new google.auth.GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] });
  const client = await auth.getClient();
  try {
    return (await client.request({ url, method, ...(data ? { data } : {}) })).data;
  } catch {
    // Google errors can contain authorization/config objects. Never log them.
    throw new Error("Instagram Secret Manager operation failed");
  }
}

async function getToken({ force = false } = {}) {
  if (!force && cached && Date.now() < cachedUntil) return cached;
  const data = await request(`${secretUrl()}/versions/latest:access`);
  const token = Buffer.from(data?.payload?.data || "", "base64").toString().trim();
  if (!token) throw new Error("Instagram credential is empty");
  cached = token;
  cachedUntil = Date.now() + 5 * 60000;
  return token;
}

async function renew({ token, fetchImpl = fetch, save }) {
  // Meta requires an unexpired long-lived token at least 24h old.
  const url = new URL("https://graph.instagram.com/refresh_access_token");
  url.searchParams.set("grant_type", "ig_refresh_token");
  url.searchParams.set("access_token", token);
  let response;
  try { response = await fetchImpl(url, { signal: AbortSignal.timeout(20000) }); }
  catch { throw new Error("Instagram renewal network failure"); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token || Number(data.expires_in) < DAY / 1000) {
    throw new Error(`Instagram renewal rejected (HTTP ${response.status}, code ${Number(data.error?.code) || 0})`);
  }
  await save(String(data.access_token));
  return Number(data.expires_in);
}

exports.renewInstagramToken = onSchedule({
  schedule: "every day 04:00", timeZone: "Asia/Kolkata",
  region: "asia-south1", timeoutSeconds: 120, maxInstances: 1,
}, async () => {
  const ref = admin.firestore().doc("private_bot_operations/instagramRenewal");
  const now = Date.now();
  const acquired = await admin.firestore().runTransaction(async tx => {
    const state = (await tx.get(ref)).data() || {};
    if (Number(state.lockUntil) > now || now - Number(state.lastRenewedAt || 0) < 20 * DAY) return false;
    // On first installation wait >24h in case the credential was just issued.
    if (!state.installedAt) { tx.set(ref, { installedAt: now }, { merge: true }); return false; }
    if (now - Number(state.installedAt) < 2 * DAY) return false;
    tx.set(ref, { lockUntil: now + 180000 }, { merge: true });
    return true;
  });
  if (!acquired) return;
  try {
    const ttl = await renew({
      token: await getToken({ force: true }),
      save: token => request(`${secretUrl()}:addVersion`, "POST", {
        payload: { data: Buffer.from(token).toString("base64") },
      }),
    });
    cachedUntil = 0;
    await ref.set({ lastRenewedAt: Date.now(), expiresAt: Date.now() + ttl * 1000,
      lockUntil: 0, status: "healthy", error: null }, { merge: true });
    console.info("[bot][ig] credential renewed");
  } catch (error) {
    await ref.set({ lockUntil: 0, status: "needs_attention", failedAt: Date.now(),
      error: error.message }, { merge: true });
    console.error("[bot][ig] renewal needs attention", { reason: error.message });
    throw new Error("Instagram credential renewal failed; check private renewal status");
  }
});

exports.getToken = getToken;
exports.renew = renew;
