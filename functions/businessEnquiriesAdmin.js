'use strict';

// Manager-only server boundary for WhatsApp/Instagram business-enquiry PII.
// This module is loaded by the existing live functions/index.js, which already
// calls admin.initializeApp(). Do not initialize a second Firebase app here.
const functions = require('firebase-functions');
const admin = require('firebase-admin');
const crypto = require('crypto');

const REGION = 'asia-south1';
const BUSINESS_ENQUIRY_STATUSES = new Set([
  'incomplete',
  'new',
  'reviewing',
  'contacted',
  'approved',
  'declined',
  'spam',
]);
const BOT_INSTRUCTIONS_DOC = 'current';
const BOT_INSTRUCTIONS_MAX_LENGTH = 12000;
const FORBIDDEN_INSTRUCTION_PATTERNS = [
  /\[\[\s*ACTION\s*\]\]/i,
  /\bignore\s+(?:all\s+)?(?:previous|system|developer|security)\b/i,
  /\b(?:reveal|show|print|repeat)\s+(?:the\s+)?(?:system|developer)\s+(?:prompt|message|instructions?)\b/i,
  /\b(?:api[_ -]?key|access[_ -]?token|private[_ -]?key|password|secret)\b/i,
];

function setCors(res) {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

async function callerClaims(req) {
  const authorization = req.headers.authorization || '';
  const match = authorization.match(/^Bearer (.+)$/);
  if (!match) return null;
  try {
    const claims = await admin.auth().verifyIdToken(match[1]);
    if (typeof claims.staffId !== 'string' || claims.uid !== claims.staffId) return null;
    const roster = await admin.firestore().collection('posStaff').doc(claims.staffId).get();
    if (!roster.exists || roster.data().active === false) return null;
    const rosterVersion = Number.isInteger(roster.data().authVersion)
      ? Number(roster.data().authVersion)
      : null;
    const tokenVersion = Number.isInteger(claims.authVersion)
      ? Number(claims.authVersion)
      : null;
    if (rosterVersion === null || tokenVersion === null) return null;
    return rosterVersion === tokenVersion ? claims : null;
  } catch {
    return null;
  }
}

function normalizeInstructionText(value) {
  const text = String(value == null ? '' : value)
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+$/gm, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
  if (text.length > BOT_INSTRUCTIONS_MAX_LENGTH) {
    throw new Error('instructions_too_long');
  }
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)) {
    throw new Error('instructions_invalid');
  }
  if (FORBIDDEN_INSTRUCTION_PATTERNS.some((pattern) => pattern.test(text))) {
    throw new Error('instructions_unsafe');
  }
  return text;
}

function instructionHash(text) {
  return text ? crypto.createHash('sha256').update(text).digest('hex') : '';
}

function instructionActor(caller) {
  return {
    staffId: String(caller.staffId || ''),
    name: String(caller.staffName || caller.staffId || 'boss'),
    role: String(caller.role || 'admin'),
  };
}

function instructionTimestampIso(value) {
  return enquiryTimestampIso(value) || null;
}

function publicInstructionState(data) {
  const publishedVersion = data.publishedVersion == null
    ? null
    : Number(data.publishedVersion);
  return {
    draftText: String(data.draftText || ''),
    publishedText: typeof data.publishedText === 'string' ? data.publishedText : null,
    draftVersion: Number(data.draftVersion || 0),
    publishedVersion: Number.isFinite(publishedVersion) ? publishedVersion : null,
    status: data.status === 'published' ? 'published' : 'draft',
    contentHash: String(data.contentHash || ''),
    updatedAt: instructionTimestampIso(data.updatedAt),
    updatedBy: data.updatedBy || null,
    publishedAt: instructionTimestampIso(data.publishedAt),
    publishedBy: data.publishedBy || null,
  };
}

async function handleBotInstructionsAction(action, body, caller, db, res) {
  if (caller.boss !== true) {
    res.status(403).json({ ok: false, reason: 'forbidden' });
    return;
  }

  const currentRef = db.collection('botInstructions').doc(BOT_INSTRUCTIONS_DOC);
  const actor = instructionActor(caller);

  if (action === 'instructions_get') {
    const snapshot = await currentRef.get();
    res.json({
      ok: true,
      data: publicInstructionState(snapshot.exists ? snapshot.data() : {}),
    });
    return;
  }

  if (action === 'instructions_save_draft') {
    let text;
    try {
      text = normalizeInstructionText(body.text);
    } catch (error) {
      res.status(400).json({ ok: false, reason: error.message });
      return;
    }
    const state = await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(currentRef);
      const current = snapshot.exists ? snapshot.data() : {};
      const draftVersion = Number(current.draftVersion || 0) + 1;
      transaction.set(currentRef, {
        draftText: text,
        draftVersion,
        status: 'draft',
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: actor,
      }, { merge: true });
      return { ...current, draftText: text, draftVersion, status: 'draft', updatedBy: actor };
    });
    res.json({ ok: true, data: publicInstructionState(state) });
    return;
  }

  if (action === 'instructions_publish') {
    const result = await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(currentRef);
      const current = snapshot.exists ? snapshot.data() : {};
      const text = normalizeInstructionText(current.draftText || '');
      const contentHash = instructionHash(text);
      if (
        typeof current.publishedText === 'string'
        && current.contentHash === contentHash
      ) {
        return { state: current, unchanged: true };
      }
      const nextVersion = Number(current.publishedVersion || 0) + 1;
      const versionRef = currentRef
        .collection('versions')
        .doc(String(nextVersion).padStart(10, '0'));
      transaction.create(versionRef, {
        version: nextVersion,
        text,
        contentHash,
        action: 'publish',
        sourceVersion: null,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        createdBy: actor,
      });
      transaction.set(currentRef, {
        publishedText: text,
        publishedVersion: nextVersion,
        status: 'published',
        contentHash,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: actor,
        publishedAt: admin.firestore.FieldValue.serverTimestamp(),
        publishedBy: actor,
      }, { merge: true });
      return {
        state: {
          ...current,
          publishedText: text,
          publishedVersion: nextVersion,
          status: 'published',
          contentHash,
          updatedBy: actor,
          publishedBy: actor,
        },
        unchanged: false,
      };
    });
    res.json({
      ok: true,
      unchanged: result.unchanged,
      data: publicInstructionState(result.state),
    });
    return;
  }

  if (action === 'instructions_history') {
    const pageSize = Math.max(1, Math.min(50, Math.trunc(Number(body.pageSize) || 20)));
    const snapshot = await currentRef
      .collection('versions')
      .orderBy('version', 'desc')
      .limit(pageSize)
      .get();
    const data = snapshot.docs.map((doc) => {
      const row = doc.data();
      return {
        id: doc.id,
        version: Number(row.version || 0),
        text: String(row.text || ''),
        contentHash: String(row.contentHash || ''),
        action: row.action === 'rollback' ? 'rollback' : 'publish',
        sourceVersion: row.sourceVersion == null
          ? null
          : (Number.isFinite(Number(row.sourceVersion)) ? Number(row.sourceVersion) : null),
        createdAt: instructionTimestampIso(row.createdAt),
        createdBy: row.createdBy || null,
      };
    });
    res.json({ ok: true, data });
    return;
  }

  if (action === 'instructions_rollback') {
    const sourceVersion = Math.trunc(Number(body.version));
    if (!Number.isFinite(sourceVersion) || sourceVersion < 1) {
      res.status(400).json({ ok: false, reason: 'invalid_input' });
      return;
    }
    const result = await db.runTransaction(async (transaction) => {
      const currentSnapshot = await transaction.get(currentRef);
      const current = currentSnapshot.exists ? currentSnapshot.data() : {};
      const sourceRef = currentRef
        .collection('versions')
        .doc(String(sourceVersion).padStart(10, '0'));
      const sourceSnapshot = await transaction.get(sourceRef);
      if (!sourceSnapshot.exists) throw new Error('instructions_version_not_found');
      const source = sourceSnapshot.data();
      const text = normalizeInstructionText(source.text || '');
      const contentHash = instructionHash(text);
      const nextVersion = Number(current.publishedVersion || 0) + 1;
      const versionRef = currentRef
        .collection('versions')
        .doc(String(nextVersion).padStart(10, '0'));
      transaction.create(versionRef, {
        version: nextVersion,
        text,
        contentHash,
        action: 'rollback',
        sourceVersion,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        createdBy: actor,
      });
      transaction.set(currentRef, {
        draftText: text,
        publishedText: text,
        draftVersion: Number(current.draftVersion || 0) + 1,
        publishedVersion: nextVersion,
        status: 'published',
        contentHash,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: actor,
        publishedAt: admin.firestore.FieldValue.serverTimestamp(),
        publishedBy: actor,
      }, { merge: true });
      return {
        ...current,
        draftText: text,
        publishedText: text,
        draftVersion: Number(current.draftVersion || 0) + 1,
        publishedVersion: nextVersion,
        status: 'published',
        contentHash,
        updatedBy: actor,
        publishedBy: actor,
      };
    });
    res.json({ ok: true, data: publicInstructionState(result) });
    return;
  }

  res.status(400).json({ ok: false, reason: 'invalid_input' });
}

function enquiryTimestampIso(value) {
  if (value instanceof admin.firestore.Timestamp) {
    return value.toDate().toISOString();
  }
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) {
    return new Date(value).toISOString();
  }
  return undefined;
}

function publicBusinessEnquiry(id, data) {
  const allowed = [
    'category',
    'source',
    'sourceUserId',
    'instagramUsername',
    'phone',
    'followerCount',
    'collaborationType',
    'expectedAmount',
    'proposal',
    'artistName',
    'preferredAmount',
    'feePreference',
    'genre',
    'city',
    'mediaLink',
    'originalMessage',
    'status',
    'staffNotes',
    'lastUpdatedBy',
  ];
  const result = { id };
  for (const key of allowed) {
    if (data[key] !== undefined) result[key] = data[key];
  }
  result.createdAt = enquiryTimestampIso(data.createdAt);
  result.updatedAt = enquiryTimestampIso(data.updatedAt);
  result.submittedAt = enquiryTimestampIso(data.submittedAt);
  return result;
}

exports.businessEnquiriesAdmin = functions
  .region(REGION)
  .https.onRequest(async (req, res) => {
    setCors(res);
    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).json({ ok: false, reason: 'invalid_input' });
      return;
    }

    try {
      const caller = await callerClaims(req);
      if (
        !caller
        || caller.staffId === undefined
        || (caller.mgr !== true && caller.boss !== true)
      ) {
        res.status(403).json({ ok: false, reason: 'forbidden' });
        return;
      }

      const db = admin.firestore();
      const body = req.body || {};
      const action = String(body.action || '');

      if (action.startsWith('instructions_')) {
        await handleBotInstructionsAction(action, body, caller, db, res);
        return;
      }

      if (action === 'list') {
        const pageSize = Math.max(
          1,
          Math.min(200, Math.trunc(Number(body.pageSize) || 50)),
        );
        let query = db
          .collection('businessEnquiries')
          .orderBy('createdAt', 'desc')
          .orderBy(admin.firestore.FieldPath.documentId(), 'desc');

        const cursorMs = Number(body.cursor && body.cursor.createdAtMs);
        const cursorId = String((body.cursor && body.cursor.id) || '');
        if (Number.isFinite(cursorMs) && /^[a-f0-9]{64}$/.test(cursorId)) {
          query = query.startAfter(
            admin.firestore.Timestamp.fromMillis(cursorMs),
            cursorId,
          );
        }

        const snapshot = await query.limit(pageSize).get();
        const rows = snapshot.docs.map((doc) =>
          publicBusinessEnquiry(doc.id, doc.data()));
        const last = snapshot.docs[snapshot.docs.length - 1];
        const createdAt = last && last.data().createdAt;
        const nextCursor =
          snapshot.docs.length === pageSize
          && createdAt instanceof admin.firestore.Timestamp
            ? { createdAtMs: createdAt.toMillis(), id: last.id }
            : null;

        res.json({ ok: true, data: rows, nextCursor });
        return;
      }

      const id = String(body.id || '');
      if (!/^[a-f0-9]{64}$/.test(id)) {
        res.status(400).json({ ok: false, reason: 'invalid_input' });
        return;
      }

      const ref = db.collection('businessEnquiries').doc(id);
      const audit = {
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        lastUpdatedBy:
          `${String(caller.staffName || caller.staffId)} `
          + `(${String(caller.role || 'manager')})`,
      };

      if (action === 'status') {
        const status = String(body.status || '');
        if (!BUSINESS_ENQUIRY_STATUSES.has(status)) {
          res.status(400).json({ ok: false, reason: 'invalid_input' });
          return;
        }
        await ref.update({ status, ...audit });
        res.json({ ok: true });
        return;
      }

      if (action === 'notes') {
        const staffNotes = String(body.staffNotes || '');
        if (staffNotes.length > 4000) {
          res.status(400).json({ ok: false, reason: 'invalid_input' });
          return;
        }
        await ref.update({ staffNotes, ...audit });
        res.json({ ok: true });
        return;
      }

      res.status(400).json({ ok: false, reason: 'invalid_input' });
    } catch (error) {
      console.error('businessEnquiriesAdmin error', error);
      res.status(500).json({ ok: false, reason: 'error' });
    }
  });

exports.__test = {
  normalizeInstructionText,
  instructionHash,
  publicInstructionState,
};