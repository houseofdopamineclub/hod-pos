/**
 * Drop-in Modular Firebase SDK v12 compatibility client for HOD POS & print-server.
 * Talks directly to the self-hosted PostgreSQL + Node Sync Gateway (/v1/fs/*, /v1/storage/*)
 * over HTTPS + WebSockets instead of Google Firebase.
 *
 * Configure base URL via Vite env `VITE_HOD_API_BASE=https://api.hodclub.in`
 * (or set `VITE_FUNCTIONS_BASE=https://api.hodclub.in` for function endpoints).
 */

const TS_MARKER = "__hod_ts_ms";
const FV_MARKER = "__hod_fv";
const TOKEN_KEY = "hod.compat.authToken.v1";

function apiBase(): string {
  const env = (import.meta as { env?: Record<string, string | undefined> }).env;
  const base = env?.VITE_HOD_API_BASE || env?.VITE_FUNCTIONS_BASE || "https://api.hodclub.in";
  return base.replace(/\/+$/, "");
}

function wsUrl(): string {
  return apiBase().replace(/^http/, "ws") + "/v1/fs/ws";
}

function authHeaders(): Record<string, string> {
  const tok = getStoredToken();
  return tok ? { Authorization: `Bearer ${tok}` } : {};
}

function getStoredToken(): string | null {
  try {
    return window.sessionStorage.getItem(TOKEN_KEY) || window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function setStoredToken(tok: string | null): void {
  try {
    if (!tok) {
      window.sessionStorage.removeItem(TOKEN_KEY);
      window.localStorage.removeItem(TOKEN_KEY);
    } else {
      window.sessionStorage.setItem(TOKEN_KEY, tok);
      window.localStorage.setItem(TOKEN_KEY, tok);
    }
  } catch { /* ignore private mode */ }
}

function decodeJwtPayload(token: string): Record<string, unknown> {
  try {
    const [, body] = token.split(".");
    if (!body) return {};
    const b64 = body.replace(/-/g, "+").replace(/_/g, "/");
    const pad = b64.padEnd(Math.ceil(b64.length / 4) * 4, "=");
    return JSON.parse(atob(pad));
  } catch {
    return {};
  }
}

// ── Timestamp & FieldValue sentinels ──────────────────────────────────────────

export class Timestamp {
  readonly seconds: number;
  readonly nanoseconds: number;
  constructor(seconds: number, nanoseconds = 0) {
    this.seconds = Math.trunc(seconds);
    this.nanoseconds = Math.trunc(nanoseconds);
  }
  static now(): Timestamp {
    return Timestamp.fromMillis(Date.now());
  }
  static fromDate(date: Date): Timestamp {
    return Timestamp.fromMillis(date.getTime());
  }
  static fromMillis(ms: number): Timestamp {
    const seconds = Math.floor(ms / 1000);
    const nanoseconds = Math.round((ms - seconds * 1000) * 1e6);
    return new Timestamp(seconds, nanoseconds);
  }
  toDate(): Date {
    return new Date(this.toMillis());
  }
  toMillis(): number {
    return this.seconds * 1000 + Math.floor(this.nanoseconds / 1e6);
  }
  isEqual(other: Timestamp): boolean {
    return other instanceof Timestamp && this.seconds === other.seconds && this.nanoseconds === other.nanoseconds;
  }
  toJSON() {
    return { [TS_MARKER]: this.toMillis() };
  }
}

class Sentinel {
  readonly [FV_MARKER]: string;
  readonly payload: unknown;
  constructor(op: string, payload: unknown = null) {
    this[FV_MARKER] = op;
    this.payload = payload;
  }
  toJSON() {
    return { [FV_MARKER]: this[FV_MARKER], payload: serializeWire(this.payload) };
  }
}

export const serverTimestamp = () => new Sentinel("serverTimestamp");
export const deleteField = () => new Sentinel("delete");
export const increment = (n: number) => new Sentinel("increment", n);
export const arrayUnion = (...elements: unknown[]) => new Sentinel("arrayUnion", elements);
export const arrayRemove = (...elements: unknown[]) => new Sentinel("arrayRemove", elements);
export const documentId = () => "__name__";

function serializeWire(v: unknown): unknown {
  if (v === undefined) return undefined;
  if (v === null || typeof v !== "object") return v;
  if (v instanceof Timestamp) return { [TS_MARKER]: v.toMillis() };
  if (v instanceof Date) return { [TS_MARKER]: v.getTime() };
  if (v instanceof Sentinel) return { [FV_MARKER]: v[FV_MARKER], payload: serializeWire(v.payload) };
  if (Array.isArray(v)) return v.map((x) => serializeWire(x) ?? null);
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    const s = serializeWire(val);
    if (s !== undefined) out[k] = s;
  }
  return out;
}

function hydrateWire(v: unknown): unknown {
  if (v === null || v === undefined || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(hydrateWire);
  const rec = v as Record<string, unknown>;
  const keys = Object.keys(rec);
  if (keys.length === 1 && typeof rec[TS_MARKER] === "number") {
    return Timestamp.fromMillis(rec[TS_MARKER] as number);
  }
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(rec)) out[k] = hydrateWire(val);
  return out;
}

// ── App & AppCheck no-op shims ────────────────────────────────────────────────

export interface FirebaseApp {
  name: string;
  options: Record<string, unknown>;
}
const apps: FirebaseApp[] = [];
export function initializeApp(options: Record<string, unknown> = {}): FirebaseApp {
  const existing = apps[0];
  if (existing) return existing;
  const app = { name: "[DEFAULT]", options };
  apps.push(app);
  return app;
}
export function getApps(): FirebaseApp[] {
  return [...apps];
}
export class ReCaptchaEnterpriseProvider {
  constructor(_siteKey: string) {}
}
export function initializeAppCheck(_app: FirebaseApp, _opts: unknown) {
  return { _compat: true };
}

// ── Firestore References, Queries & Snapshots ─────────────────────────────────

export type Unsubscribe = () => void;

export interface CompatDb {
  _kind: "compat-db";
}
const DEFAULT_DB: CompatDb = { _kind: "compat-db" };
export function getFirestore(_app?: FirebaseApp): CompatDb { return DEFAULT_DB; }
export function initializeFirestore(_app: FirebaseApp, _opts?: unknown): CompatDb { return DEFAULT_DB; }
export function memoryLocalCache() { return { kind: "memory" }; }

export interface DocRef<T = Record<string, unknown>> {
  _kind: "doc";
  path: string;
  colPath: string;
  id: string;
}

export interface ColRef<T = Record<string, unknown>> {
  _kind: "collection";
  path: string;
  id: string;
}

export type DocumentData = Record<string, any>;

export interface QueryConstraint {
  kind: "where" | "orderBy" | "limit" | "limitToLast" | "startAfter" | "startAt" | "endBefore" | "endAt";
  field?: unknown;
  op?: string;
  value?: unknown;
  dir?: string;
  n?: number;
  args?: unknown[];
}

export interface QueryRef<T = Record<string, unknown>> {
  _kind: "query";
  colPath: string;
  filters: Array<{ field: string; op: string; value: unknown }>;
  orderBys: Array<{ field: string; dir: "asc" | "desc" }>;
  limit?: number;
  limitToLast?: number;
  startAfter?: unknown;
  startAt?: unknown;
  endBefore?: unknown;
  endAt?: unknown;
}

export interface SnapshotMetadata {
  readonly fromCache: boolean;
  readonly hasPendingWrites: boolean;
  isEqual(other: SnapshotMetadata): boolean;
}

const SERVER_METADATA: SnapshotMetadata = {
  fromCache: false,
  hasPendingWrites: false,
  isEqual(other: SnapshotMetadata): boolean {
    return Boolean(other) && other.fromCache === false && other.hasPendingWrites === false;
  },
};

export class QueryDocumentSnapshot<T = DocumentData, _DbT = DocumentData> {
  readonly ref: DocRef<T>;
  readonly id: string;
  readonly _version: number;
  readonly metadata: SnapshotMetadata = SERVER_METADATA;
  private readonly _raw: Record<string, unknown> | null;
  constructor(ref: DocRef<T>, raw: Record<string, unknown> | null, version = 0) {
    this.ref = ref;
    this.id = ref.id;
    this._raw = raw;
    this._version = version;
  }
  exists(): this is QueryDocumentSnapshot<T, _DbT> {
    return this._raw !== null;
  }
  data(): T {
    return (this._raw ? hydrateWire(this._raw) : undefined) as T;
  }
  get(field: string): unknown {
    const d = this.data() as Record<string, unknown> | undefined;
    if (!d) return undefined;
    return field.split(".").reduce<unknown>((acc, k) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[k] : undefined), d);
  }
}

export class QuerySnapshot<T = DocumentData, _DbT = DocumentData> {
  readonly docs: Array<QueryDocumentSnapshot<T, _DbT>>;
  readonly empty: boolean;
  readonly size: number;
  readonly metadata: SnapshotMetadata = SERVER_METADATA;
  constructor(docs: Array<QueryDocumentSnapshot<T, _DbT>>) {
    this.docs = docs;
    this.empty = docs.length === 0;
    this.size = docs.length;
  }
  forEach(cb: (doc: QueryDocumentSnapshot<T, _DbT>) => void): void {
    this.docs.forEach(cb);
  }
  docChanges() {
    return this.docs.map((doc, idx) => ({
      type: "added" as const,
      doc,
      oldIndex: -1,
      newIndex: idx,
    }));
  }
}

function randomId(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  const arr = crypto.getRandomValues(new Uint8Array(20));
  for (let i = 0; i < arr.length; i++) out += chars[arr[i] % chars.length];
  return out;
}

export function collection(_dbOrDoc: CompatDb | DocRef, ...segments: string[]): ColRef {
  const prefix = _dbOrDoc._kind === "doc" ? `${_dbOrDoc.path}/` : "";
  const colPath = (prefix + segments.join("/")).replace(/^\/+|\/+$/g, "");
  return { _kind: "collection", path: colPath, id: colPath.split("/").pop() || colPath };
}

export function doc(_dbOrCol: CompatDb | ColRef, ...segments: string[]): DocRef {
  let full = "";
  if (_dbOrCol._kind === "collection") {
    const seg = segments.filter(Boolean).join("/") || randomId();
    full = `${_dbOrCol.path}/${seg}`;
  } else {
    full = segments.join("/");
  }
  const clean = full.replace(/^\/+|\/+$/g, "");
  const parts = clean.split("/");
  const id = parts[parts.length - 1];
  const colPath = parts.slice(0, -1).join("/");
  return { _kind: "doc", path: clean, colPath, id };
}

export const where = (field: unknown, op: string, value: unknown): QueryConstraint => ({
  kind: "where", field: String(field), op, value: serializeWire(value),
});
export const orderBy = (field: unknown, dir: "asc" | "desc" = "asc"): QueryConstraint => ({
  kind: "orderBy", field: String(field), dir,
});
export const limit = (n: number): QueryConstraint => ({ kind: "limit", n });
export const limitToLast = (n: number): QueryConstraint => ({ kind: "limitToLast", n });
export const startAfter = (...args: unknown[]): QueryConstraint => ({ kind: "startAfter", args });
export const startAt = (...args: unknown[]): QueryConstraint => ({ kind: "startAt", args });
export const endBefore = (...args: unknown[]): QueryConstraint => ({ kind: "endBefore", args });
export const endAt = (...args: unknown[]): QueryConstraint => ({ kind: "endAt", args });

function encodeCursor(args: unknown[]): unknown {
  if (args.length === 1 && args[0] instanceof QueryDocumentSnapshot) {
    return { docId: args[0].id };
  }
  return { values: args.map(serializeWire) };
}

export function query(base: ColRef | QueryRef, ...constraints: QueryConstraint[]): QueryRef {
  const q: QueryRef = base._kind === "query"
    ? { ...base, filters: [...base.filters], orderBys: [...base.orderBys] }
    : { _kind: "query", colPath: base.path, filters: [], orderBys: [] };
  for (const c of constraints) {
    if (c.kind === "where") q.filters.push({ field: String(c.field), op: String(c.op), value: c.value });
    else if (c.kind === "orderBy") q.orderBys.push({ field: String(c.field), dir: c.dir === "desc" ? "desc" : "asc" });
    else if (c.kind === "limit") q.limit = c.n;
    else if (c.kind === "limitToLast") q.limitToLast = c.n;
    else if (c.kind === "startAfter") q.startAfter = encodeCursor(c.args || []);
    else if (c.kind === "startAt") q.startAt = encodeCursor(c.args || []);
    else if (c.kind === "endBefore") q.endBefore = encodeCursor(c.args || []);
    else if (c.kind === "endAt") q.endAt = encodeCursor(c.args || []);
  }
  return q;
}

async function apiPost<T>(endpoint: string, body: unknown): Promise<T> {
  const res = await fetch(`${apiBase()}${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.ok === false) {
    const err = new Error(json.error || `HTTP ${res.status}`) as Error & { code?: number | string };
    if (json.code !== undefined) err.code = json.code;
    throw err;
  }
  return json as T;
}

function makeDocSnap<T = Record<string, unknown>>(row: { path: string; id: string; exists: boolean; version?: number; data: Record<string, unknown> | null }): QueryDocumentSnapshot<T> {
  const clean = row.path.replace(/^\/+|\/+$/g, "");
  const parts = clean.split("/");
  const ref: DocRef<T> = { _kind: "doc", path: clean, colPath: parts.slice(0, -1).join("/"), id: row.id || parts[parts.length - 1] };
  return new QueryDocumentSnapshot<T>(ref, row.exists ? row.data : null, row.version || 0);
}

export async function getDoc<T = Record<string, unknown>>(ref: DocRef<T>): Promise<QueryDocumentSnapshot<T>> {
  const res = await apiPost<{ docs: Array<{ path: string; id: string; exists: boolean; version: number; data: Record<string, unknown> | null }> }>("/v1/fs/get", { paths: [ref.path] });
  return makeDocSnap<T>(res.docs[0] || { path: ref.path, id: ref.id, exists: false, data: null });
}
export const getDocFromServer = getDoc;

export async function getDocs<T = Record<string, unknown>>(target: ColRef<T> | QueryRef<T>): Promise<QuerySnapshot<T>> {
  const q = target._kind === "query" ? target : query(target);
  const res = await apiPost<{ docs: Array<{ path: string; id: string; exists: boolean; version: number; data: Record<string, unknown> | null }> }>("/v1/fs/query", q);
  return new QuerySnapshot<T>(res.docs.map((d) => makeDocSnap<T>(d)));
}
export const getDocsFromServer = getDocs;

export async function setDoc(ref: DocRef, data: unknown, options?: { merge?: boolean }): Promise<void> {
  await apiPost("/v1/fs/commit", {
    ops: [{ type: "set", path: ref.path, data: serializeWire(data), merge: Boolean(options?.merge) }],
  });
}

export async function updateDoc(ref: DocRef, data: unknown): Promise<void> {
  await apiPost("/v1/fs/commit", {
    ops: [{ type: "update", path: ref.path, data: serializeWire(data) }],
  });
}

export async function deleteDoc(ref: DocRef): Promise<void> {
  await apiPost("/v1/fs/commit", {
    ops: [{ type: "delete", path: ref.path }],
  });
}

export async function addDoc(col: ColRef, data: unknown): Promise<DocRef> {
  const ref = doc(col);
  await apiPost("/v1/fs/commit", {
    ops: [{ type: "create", path: ref.path, data: serializeWire(data) }],
  });
  return ref;
}

export function writeBatch(_db: CompatDb) {
  const ops: Array<{ type: string; path: string; data?: unknown; merge?: boolean }> = [];
  return {
    set(ref: DocRef, data: unknown, opts?: { merge?: boolean }) {
      ops.push({ type: "set", path: ref.path, data: serializeWire(data), merge: Boolean(opts?.merge) });
    },
    update(ref: DocRef, data: unknown) {
      ops.push({ type: "update", path: ref.path, data: serializeWire(data) });
    },
    delete(ref: DocRef) {
      ops.push({ type: "delete", path: ref.path });
    },
    async commit() {
      if (ops.length) await apiPost("/v1/fs/commit", { ops });
    },
  };
}

export async function runTransaction<T>(
  _db: CompatDb,
  fn: (tx: {
    get: <D = Record<string, unknown>>(ref: DocRef<D>) => Promise<QueryDocumentSnapshot<D>>;
    set: (ref: DocRef, data: unknown, opts?: { merge?: boolean }) => void;
    update: (ref: DocRef, data: unknown) => void;
    delete: (ref: DocRef) => void;
  }) => Promise<T>,
  maxAttempts = 5,
): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const readVersions = new Map<string, number>();
    const pendingOps: Array<{ type: string; path: string; data?: unknown; merge?: boolean; expectedVersion?: number }> = [];
    const tx = {
      async get<D = Record<string, unknown>>(ref: DocRef<D>) {
        const snap = await getDoc(ref);
        readVersions.set(ref.path, snap._version);
        return snap;
      },
      set(ref: DocRef, data: unknown, opts?: { merge?: boolean }) {
        pendingOps.push({
          type: "set", path: ref.path, data: serializeWire(data), merge: Boolean(opts?.merge),
          expectedVersion: readVersions.get(ref.path),
        });
      },
      update(ref: DocRef, data: unknown) {
        pendingOps.push({
          type: "update", path: ref.path, data: serializeWire(data),
          expectedVersion: readVersions.get(ref.path),
        });
      },
      delete(ref: DocRef) {
        pendingOps.push({ type: "delete", path: ref.path, expectedVersion: readVersions.get(ref.path) });
      },
    };
    const result = await fn(tx);
    if (!pendingOps.length) return result;
    try {
      await apiPost("/v1/fs/commit", { ops: pendingOps });
      return result;
    } catch (err) {
      const code = Number((err as { code?: number }).code);
      if (code === 409 && attempt < maxAttempts) continue;
      throw err;
    }
  }
  throw new Error("Transaction exceeded max retries");
}

// ── Realtime WebSocket Client for onSnapshot() ────────────────────────────────

type SnapshotObserver = {
  next?: (snap: any) => void;
  error?: (err: Error) => void;
  complete?: () => void;
};

type SnapshotOptions = {
  includeMetadataChanges?: boolean;
  source?: string;
};

type SubRecord = {
  subId: string;
  target: DocRef | ColRef | QueryRef;
  msg: Record<string, unknown>;
  delivered: boolean;
  fallbackTimer: number | null;
  onDoc?: (snap: QueryDocumentSnapshot) => void;
  onQuery?: (snap: QuerySnapshot) => void;
  onError?: (err: Error) => void;
};

let ws: WebSocket | null = null;
let wsReconnectTimer: number | null = null;
let subSeq = 0;
const activeSubs = new Map<string, SubRecord>();

function clearFallbackTimer(rec: SubRecord) {
  if (rec.fallbackTimer !== null) {
    clearTimeout(rec.fallbackTimer);
    rec.fallbackTimer = null;
  }
}

function triggerHttpFallback(rec: SubRecord) {
  if (rec.delivered || !activeSubs.has(rec.subId)) return;
  if (rec.target._kind === "doc") {
    getDoc(rec.target).then(
      (snap) => {
        if (rec.delivered || !activeSubs.has(rec.subId)) return;
        rec.delivered = true;
        clearFallbackTimer(rec);
        rec.onDoc?.(snap);
      },
      (err) => {
        if (!activeSubs.has(rec.subId)) return;
        rec.onError?.(err as Error);
      },
    );
  } else {
    getDocs(rec.target).then(
      (snap) => {
        if (rec.delivered || !activeSubs.has(rec.subId)) return;
        rec.delivered = true;
        clearFallbackTimer(rec);
        rec.onQuery?.(snap);
      },
      (err) => {
        if (!activeSubs.has(rec.subId)) return;
        rec.onError?.(err as Error);
      },
    );
  }
}

function ensureWs() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  try {
    ws = new WebSocket(wsUrl());
    ws.onopen = () => {
      for (const rec of activeSubs.values()) {
        ws?.send(JSON.stringify({ type: "subscribe", subId: rec.subId, ...rec.msg }));
      }
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data || "{}"));
        const rec = msg.subId ? activeSubs.get(msg.subId) : undefined;
        if (!rec) return;
        if (msg.type === "doc" && rec.onDoc) {
          rec.delivered = true;
          clearFallbackTimer(rec);
          rec.onDoc(makeDocSnap(msg.doc));
        } else if (msg.type === "query" && rec.onQuery) {
          rec.delivered = true;
          clearFallbackTimer(rec);
          rec.onQuery(new QuerySnapshot((msg.docs || []).map(makeDocSnap)));
        } else if (msg.type === "error" && rec.onError) {
          clearFallbackTimer(rec);
          rec.onError(new Error(msg.error || "realtime_error"));
        }
      } catch { /* ignore parse error */ }
    };
    ws.onclose = () => {
      ws = null;
      for (const rec of activeSubs.values()) {
        if (!rec.delivered) triggerHttpFallback(rec);
      }
      if (activeSubs.size > 0 && wsReconnectTimer === null) {
        wsReconnectTimer = setTimeout(() => {
          wsReconnectTimer = null;
          ensureWs();
        }, 1500) as unknown as number;
      }
    };
  } catch (err) {
    console.warn("[hod-compat] WebSocket connect failed:", err);
    for (const rec of activeSubs.values()) {
      if (!rec.delivered) triggerHttpFallback(rec);
    }
  }
}

function resolveSnapshotArgs(
  arg2: ((snap: any) => void) | SnapshotObserver | SnapshotOptions,
  arg3?: ((err: Error) => void) | ((snap: any) => void) | SnapshotObserver,
  arg4?: (err: Error) => void,
): { onNext?: (snap: any) => void; onError?: (err: Error) => void } {
  if (typeof arg2 === "function") {
    return {
      onNext: arg2,
      onError: typeof arg3 === "function" ? (arg3 as (err: Error) => void) : undefined,
    };
  }
  if (arg2 && typeof arg2 === "object" && ("next" in arg2 || "error" in arg2 || "complete" in arg2)) {
    return {
      onNext: arg2.next?.bind(arg2),
      onError: arg2.error?.bind(arg2),
    };
  }
  // 3/4-arg overload: onSnapshot(target, options, onNextOrObserver, onError?)
  if (typeof arg3 === "function") {
    return {
      onNext: arg3 as (snap: any) => void,
      onError: typeof arg4 === "function" ? arg4 : undefined,
    };
  }
  if (arg3 && typeof arg3 === "object") {
    return {
      onNext: arg3.next?.bind(arg3),
      onError: arg3.error?.bind(arg3),
    };
  }
  return {};
}

export function onSnapshot(
  target: DocRef | ColRef | QueryRef,
  arg2: ((snap: any) => void) | SnapshotObserver | SnapshotOptions,
  arg3?: ((err: Error) => void) | ((snap: any) => void) | SnapshotObserver,
  arg4?: (err: Error) => void,
): Unsubscribe {
  const { onNext, onError } = resolveSnapshotArgs(arg2, arg3, arg4);
  const subId = `s_${++subSeq}`;

  const rec: SubRecord = target._kind === "doc"
    ? { subId, target, msg: { kind: "doc", path: target.path }, delivered: false, fallbackTimer: null, onDoc: onNext, onError }
    : {
        subId,
        target,
        msg: { kind: "query", ...(target._kind === "query" ? target : query(target)) },
        delivered: false,
        fallbackTimer: null,
        onQuery: onNext,
        onError,
      };

  activeSubs.set(subId, rec);
  rec.fallbackTimer = setTimeout(() => triggerHttpFallback(rec), 2500) as unknown as number;
  ensureWs();
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "subscribe", subId, ...rec.msg }));
  }
  return () => {
    clearFallbackTimer(rec);
    activeSubs.delete(subId);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "unsubscribe", subId }));
    }
  };
}

// ── Auth Shim (JWT replacing Firebase Custom Tokens) ──────────────────────────

export interface CompatUser {
  uid: string;
  isAnonymous: boolean;
  getIdToken: (_forceRefresh?: boolean) => Promise<string>;
  getIdTokenResult: (_forceRefresh?: boolean) => Promise<{ token: string; claims: Record<string, unknown> }>;
}

const authListeners = new Set<(user: CompatUser | null) => void>();

function buildUserFromToken(token: string | null): CompatUser | null {
  if (!token) return null;
  const claims = decodeJwtPayload(token);
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof claims.exp === "number" && claims.exp < nowSec) {
    setStoredToken(null);
    return null;
  }
  const uid = String(claims.uid || claims.sub || claims.staffId || "");
  if (!uid) return null;
  return {
    uid,
    isAnonymous: Boolean(claims.isAnonymous),
    async getIdToken() { return token; },
    async getIdTokenResult() { return { token, claims }; },
  };
}

function notifyAuthListeners() {
  const user = buildUserFromToken(getStoredToken());
  authListeners.forEach((cb) => {
    try { cb(user); } catch { /* ignore */ }
  });
}

export function getAuth(_app?: FirebaseApp) {
  return {
    get currentUser() {
      return buildUserFromToken(getStoredToken());
    },
    async authStateReady() {
      return;
    },
  };
}

export function onAuthStateChanged(_auth: unknown, cb: (user: CompatUser | null) => void): Unsubscribe {
  authListeners.add(cb);
  queueMicrotask(() => cb(buildUserFromToken(getStoredToken())));
  return () => authListeners.delete(cb);
}
export const onIdTokenChanged = onAuthStateChanged;

export async function signInWithCustomToken(_auth: unknown, token: string) {
  setStoredToken(token);
  notifyAuthListeners();
  return { user: buildUserFromToken(token) };
}

export async function signInAnonymously(_auth: unknown) {
  return { user: { uid: "anon", isAnonymous: true, getIdToken: async () => "", getIdTokenResult: async () => ({ token: "", claims: {} }) } };
}

export async function signOut(_auth: unknown): Promise<void> {
  setStoredToken(null);
  notifyAuthListeners();
}

// ── Storage Shim (Local / R2 upload gateway replacing firebase/storage) ──────

export interface CompatStorageRef {
  fullPath: string;
  name: string;
  url?: string;
}

export function getStorage(_app?: FirebaseApp) {
  return { _compat: true };
}
export function ref(_storage: unknown, path: string): CompatStorageRef {
  const clean = String(path || "").replace(/^\/+/, "");
  return { fullPath: clean, name: clean.split("/").pop() || clean };
}
export async function uploadBytes(
  storageRef: CompatStorageRef,
  data: Blob | Uint8Array | ArrayBuffer,
  _metadata?: { contentType?: string },
) {
  const fd = new FormData();
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart]);
  fd.append("file", blob, storageRef.name || "upload.bin");
  const qs = storageRef.fullPath ? `?path=${encodeURIComponent(storageRef.fullPath)}` : "";
  const res = await fetch(`${apiBase()}/v1/storage/upload${qs}`, {
    method: "POST",
    headers: authHeaders(),
    body: fd,
  });
  const json = await res.json();
  if (!res.ok || !json.ok) throw new Error(json.error || "upload_failed");
  storageRef.url = json.url;
  return { ref: { ...storageRef, url: json.url } };
}
export function uploadBytesResumable(
  storageRef: CompatStorageRef,
  data: Blob | Uint8Array | ArrayBuffer,
  metadata?: { contentType?: string },
) {
  const totalBytes = data instanceof Blob ? data.size : data.byteLength;
  const listeners: Array<{
    onProgress?: (snap: { bytesTransferred: number; totalBytes: number; state: string }) => void;
    onError?: (err: Error) => void;
    onComplete?: () => void;
  }> = [];

  const promise = new Promise<{ ref: CompatStorageRef }>((resolve, reject) => {
    if (typeof XMLHttpRequest === "undefined") {
      uploadBytes(storageRef, data, metadata).then((res) => {
        listeners.forEach((l) => {
          l.onProgress?.({ bytesTransferred: totalBytes, totalBytes, state: "success" });
          l.onComplete?.();
        });
        resolve(res);
      }, (err) => {
        listeners.forEach((l) => l.onError?.(err));
        reject(err);
      });
      return;
    }
    const xhr = new XMLHttpRequest();
    const qs = storageRef.fullPath ? `?path=${encodeURIComponent(storageRef.fullPath)}` : "";
    xhr.open("POST", `${apiBase()}/v1/storage/upload${qs}`);
    const hdrs = authHeaders();
    Object.entries(hdrs).forEach(([k, v]) => xhr.setRequestHeader(k, v));
    xhr.upload.onprogress = (ev) => {
      const snap = {
        bytesTransferred: ev.loaded,
        totalBytes: ev.lengthComputable ? ev.total : totalBytes,
        state: "running",
      };
      listeners.forEach((l) => l.onProgress?.(snap));
    };
    xhr.onload = () => {
      try {
        const json = JSON.parse(xhr.responseText || "{}");
        if (xhr.status >= 200 && xhr.status < 300 && json.ok) {
          storageRef.url = json.url;
          listeners.forEach((l) => {
            l.onProgress?.({ bytesTransferred: totalBytes, totalBytes, state: "success" });
            l.onComplete?.();
          });
          resolve({ ref: { ...storageRef, url: json.url } });
        } else {
          const err = new Error(json.error || `HTTP ${xhr.status}`);
          listeners.forEach((l) => l.onError?.(err));
          reject(err);
        }
      } catch (err) {
        listeners.forEach((l) => l.onError?.(err as Error));
        reject(err);
      }
    };
    xhr.onerror = () => {
      const err = new Error("upload_network_error");
      listeners.forEach((l) => l.onError?.(err));
      reject(err);
    };
    const fd = new FormData();
    const blob = data instanceof Blob ? data : new Blob([data as BlobPart]);
    fd.append("file", blob, storageRef.name || "upload.bin");
    xhr.send(fd);
  });

  return Object.assign(promise, {
    on(
      _event: "state_changed",
      onProgress?: (snap: { bytesTransferred: number; totalBytes: number; state: string }) => void,
      onError?: (err: Error) => void,
      onComplete?: () => void,
    ) {
      listeners.push({ onProgress, onError, onComplete });
      return () => {};
    },
  });
}
export async function uploadString(
  storageRef: CompatStorageRef,
  value: string,
  format: "raw" | "base64" | "base64url" | "data_url" = "raw",
) {
  let blob: Blob;
  if (format === "data_url") {
    const [hdr, b64] = String(value).split(",");
    const mime = (hdr.match(/data:([^;]+)/) || [])[1] || "application/octet-stream";
    const bin = atob(b64 || "");
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    blob = new Blob([bytes], { type: mime });
  } else if (format === "base64" || format === "base64url") {
    const pad = format === "base64url" ? value.replace(/-/g, "+").replace(/_/g, "/") : value;
    const bin = atob(pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    blob = new Blob([bytes]);
  } else {
    blob = new Blob([value], { type: "text/plain" });
  }
  return uploadBytes(storageRef, blob);
}
export async function getDownloadURL(storageRef: CompatStorageRef) {
  if (storageRef.url) return storageRef.url;
  const rel = storageRef.fullPath.split("/").map(encodeURIComponent).join("/");
  return `${apiBase()}/uploads/${rel}`;
}
export async function deleteObject(storageRef: CompatStorageRef) {
  await apiPost("/v1/storage/delete", { path: storageRef.fullPath });
}
