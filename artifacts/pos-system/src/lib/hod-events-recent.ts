/**
 * Resilient, bounded event-feed subscription.
 *
 * This is deliberately a small adapter around a caller-provided Firestore
 * query.  It owns only the recent-events listener: it does not sign users in,
 * change auth policy, or cache event data in storage.
 *
 * The shared entry is keyed by the caller's date-window key.  Multiple Door
 * surfaces therefore use one query/listener, while the final subscriber
 * teardown closes the query, auth listener, and any retry timer.
 */

export type RecentEventsFeedStatus =
  | {
      state: "loading";
      message?: string;
      authTransition?: boolean;
      retry: () => void;
    }
  | {
      state: "live";
      empty: boolean;
      retry: () => void;
    }
  | {
      state: "error";
      code: string;
      message: string;
      authRequired: boolean;
      retry: () => void;
    };

export type RecentEventsUnsubscribe = () => void;

type DataListener<T> = (value: T) => void;
type StatusListener = (status: RecentEventsFeedStatus) => void;
type QueryUnsubscribe = () => void;
type TimerHandle = ReturnType<typeof setTimeout>;
type QueryStarter<T> = (
  key: string,
  onData: (value: T) => void,
  onError: (error: unknown) => void,
) => QueryUnsubscribe;

export interface RecentEventsFeedOptions<T> {
  /** Stable auth identity (normally Firebase user's uid), or null signed out. */
  getAuthIdentity: () => string | null;
  /**
   * Auth callback.  It is expected to report the initial auth state and later
   * token/user changes (Firebase onIdTokenChanged is a suitable source).
   */
  subscribeAuth: (listener: (identity: string | null) => void) => QueryUnsubscribe;
  /** Waits for the existing auth bootstrap; this does not sign anyone in. */
  waitForAuth?: () => Promise<void>;
  /** Empty value sent to mounted subscribers when data must be cleared. */
  emptyValue: () => T;
  /** Empty means true successful query with no event documents. */
  isEmpty: (value: T) => boolean;
  maxRetries?: number;
  retryDelaysMs?: number[];
  setTimeout?: (callback: () => void, delayMs: number) => TimerHandle;
  clearTimeout?: (timer: TimerHandle) => void;
}

interface Subscriber<T> {
  onData: DataListener<T>;
  onStatus?: StatusListener;
}

interface Entry<T> {
  key: string;
  startQuery: QueryStarter<T>;
  subscribers: Set<Subscriber<T>>;
  identity: string | null;
  generation: number;
  retryCount: number;
  queryUnsubscribe: QueryUnsubscribe | null;
  retryTimer: TimerHandle | null;
  authUnsubscribe: QueryUnsubscribe | null;
  stopped: boolean;
  authObserved: boolean;
  queryStarted: boolean;
  hasData: boolean;
  lastData: T | undefined;
  status: RecentEventsFeedStatus;
}

const DEFAULT_RETRY_DELAYS_MS = [250, 750, 2_000];
const DEFAULT_MAX_RETRIES = DEFAULT_RETRY_DELAYS_MS.length;

function noop(): void {}

/**
 * A factory keeps the shared map private, making it easy to create a
 * dependency-injected instance in a node test without touching app globals.
 */
export function createRecentEventsFeed<T>(
  options: RecentEventsFeedOptions<T>,
): {
  subscribe: (
    key: string,
    startQuery: QueryStarter<T>,
    onData: DataListener<T>,
    onStatus?: StatusListener,
  ) => RecentEventsUnsubscribe;
} {
  const entries = new Map<string, Entry<T>>();
  const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? DEFAULT_MAX_RETRIES));
  const retryDelays = options.retryDelaysMs?.length
    ? options.retryDelaysMs.map((delay) => Math.max(0, delay))
    : DEFAULT_RETRY_DELAYS_MS;
  const setTimer = options.setTimeout ?? ((callback, delay) => setTimeout(callback, delay));
  const clearTimer = options.clearTimeout ?? ((timer) => clearTimeout(timer));

  const callData = (entry: Entry<T>, value: T) => {
    if (entry.stopped || entries.get(entry.key) !== entry) return;
    entry.subscribers.forEach((subscriber) => {
      try {
        subscriber.onData(value);
      } catch (error) {
        // One mounted surface must not break the shared feed for other
        // surfaces.  Firestore's listener has the same isolation property.
        console.warn("[hod-events-recent] data subscriber threw", error);
      }
    });
  };

  const callStatus = (entry: Entry<T>, status: RecentEventsFeedStatus) => {
    if (entry.stopped || entries.get(entry.key) !== entry) return;
    entry.status = status;
    entry.subscribers.forEach((subscriber) => {
      if (!subscriber.onStatus) return;
      try {
        subscriber.onStatus(status);
      } catch (error) {
        console.warn("[hod-events-recent] status subscriber threw", error);
      }
    });
  };

  const clearData = (entry: Entry<T>) => {
    entry.hasData = false;
    entry.lastData = undefined;
    // A clear is intentionally not stored as a successful payload.  A late
    // subscriber must never mistake an auth/error clear for true empty data.
    callData(entry, options.emptyValue());
  };

  const isCurrent = (entry: Entry<T>, generation: number, identity: string | null) =>
    !entry.stopped &&
    entries.get(entry.key) === entry &&
    entry.generation === generation &&
    entry.identity === identity &&
    !!identity &&
    options.getAuthIdentity() === identity &&
    entry.subscribers.size > 0;

  const stopQuery = (entry: Entry<T>) => {
    const unsubscribe = entry.queryUnsubscribe;
    entry.queryUnsubscribe = null;
    if (unsubscribe) {
      try { unsubscribe(); } catch {}
    }
  };

  const stopRetryTimer = (entry: Entry<T>) => {
    const timer = entry.retryTimer;
    entry.retryTimer = null;
    if (timer !== null) {
      try { clearTimer(timer); } catch {}
    }
  };

  const retry = (entry: Entry<T>) => {
    if (entry.stopped || entries.get(entry.key) !== entry || entry.subscribers.size === 0) return;
    entry.generation += 1;
    entry.retryCount = 0;
    stopQuery(entry);
    stopRetryTimer(entry);
    clearData(entry);
    const identity = options.getAuthIdentity();
    entry.identity = identity;
    if (!identity) {
      callStatus(entry, {
        state: "error",
        code: "auth-required",
        message: "Event access needs a signed-in staff session. Sign in again, then retry.",
        authRequired: true,
        retry: () => retry(entry),
      });
      return;
    }
    callStatus(entry, { state: "loading", message: "Loading events…", retry: () => retry(entry) });
    start(entry, entry.generation, identity);
  };

  const sanitizedError = (error: unknown): { code: string; message: string; authRequired: boolean } => {
    const code = String((error as { code?: unknown } | null)?.code || "").toLowerCase();
    const authRequired = code === "permission-denied" ||
      code === "unauthenticated" ||
      code === "auth/invalid-user-token" ||
      code === "auth/user-token-expired";
    if (authRequired) {
      return {
        code: "auth-required",
        message: "Event access was denied. Sign in again, then retry.",
        authRequired: true,
      };
    }
    return {
      code: "events-unavailable",
      message: "Events could not be loaded. Check the connection and retry.",
      authRequired: false,
    };
  };

  const handleError = (entry: Entry<T>, generation: number, identity: string | null, error: unknown) => {
    if (!isCurrent(entry, generation, identity)) return;
    // Firestore can finish an already queued snapshot/error callback after the
    // error handler.  Move to a new generation before clearing so that callback
    // (and any late callback from the failed listener) cannot mutate state.
    entry.generation += 1;
    stopQuery(entry);
    clearData(entry);
    const clean = sanitizedError(error);
    // Auth denial is intentionally manual-retry only.  Retrying a stale token
    // forever can create a listener storm and hides the required re-sign-in.
    if (clean.authRequired) {
      callStatus(entry, {
        state: "error",
        ...clean,
        retry: () => retry(entry),
      });
      return;
    }
    entry.retryCount += 1;
    if (entry.retryCount <= maxRetries) {
      const delay = retryDelays[Math.min(entry.retryCount - 1, retryDelays.length - 1)] ?? 0;
      callStatus(entry, {
        state: "loading",
        message: `Retrying events… (${entry.retryCount}/${maxRetries})`,
        retry: () => retry(entry),
      });
      const retryGeneration = entry.generation;
      const retryIdentity = identity;
      if (!retryIdentity) return;
      entry.retryTimer = setTimer(() => {
        entry.retryTimer = null;
        if (!isCurrent(entry, retryGeneration, retryIdentity)) return;
        start(entry, retryGeneration, retryIdentity);
      }, delay);
      return;
    }
    callStatus(entry, {
      state: "error",
      ...clean,
      retry: () => retry(entry),
    });
  };

  const start = (entry: Entry<T>, generation: number, identity: string) => {
    if (!isCurrent(entry, generation, identity)) return;
    stopQuery(entry);
    entry.queryStarted = true;
    try {
      const unsubscribe = entry.startQuery(
        entry.key,
        (value) => {
          const currentIdentity = options.getAuthIdentity();
          if (currentIdentity !== identity) {
            if (entry.identity !== currentIdentity) handleAuth(entry, currentIdentity);
            return;
          }
          if (!isCurrent(entry, generation, identity)) return;
          entry.retryCount = 0;
          entry.hasData = true;
          entry.lastData = value;
          callData(entry, value);
          callStatus(entry, {
            state: "live",
            empty: options.isEmpty(value),
            retry: () => retry(entry),
          });
        },
        (error) => {
          const currentIdentity = options.getAuthIdentity();
          if (currentIdentity !== identity) {
            if (entry.identity !== currentIdentity) handleAuth(entry, currentIdentity);
            return;
          }
          handleError(entry, generation, identity, error);
        },
      );
      // A synchronous test/query callback may have stopped this generation.
      if (!isCurrent(entry, generation, identity)) {
        try { unsubscribe(); } catch {}
        return;
      }
      entry.queryUnsubscribe = unsubscribe || noop;
    } catch (error) {
      handleError(entry, generation, identity, error);
    }
  };

  const startAfterAuthReady = async (entry: Entry<T>) => {
    const generation = entry.generation;
    try {
      await (options.waitForAuth?.() ?? Promise.resolve());
    } catch {
      // Auth bootstrap itself has no user-facing detail.  The same bounded
      // retry/error surface is safer than attempting an unauthenticated read.
    }
    if (entry.stopped || entries.get(entry.key) !== entry || entry.generation !== generation) return;
    const identity = options.getAuthIdentity();
    entry.identity = identity;
    if (!identity) {
      clearData(entry);
      callStatus(entry, {
        state: "error",
        code: "auth-required",
        message: "Event access needs a signed-in staff session. Sign in again, then retry.",
        authRequired: true,
        retry: () => retry(entry),
      });
      return;
    }
    callStatus(entry, { state: "loading", message: "Loading events…", retry: () => retry(entry) });
    start(entry, generation, identity);
  };

  const handleAuth = (entry: Entry<T>, identity: string | null) => {
    if (entry.stopped || entries.get(entry.key) !== entry) return;
    // Firebase invokes onIdTokenChanged once on registration.  The initial
    // notification only records the identity; startAfterAuthReady owns the
    // first query after authReady resolves.  Later notifications (including a
    // refreshed token for the same uid) always restart the scoped query.
    if (!entry.authObserved) {
      const previousIdentity = entry.identity;
      entry.authObserved = true;
      if (entry.queryStarted && previousIdentity !== identity) {
        entry.generation += 1;
        entry.retryCount = 0;
        stopQuery(entry);
        stopRetryTimer(entry);
        clearData(entry);
        entry.identity = identity;
        if (!identity) {
          callStatus(entry, {
            state: "error",
            code: "auth-required",
            message: "Event access needs a signed-in staff session. Sign in again, then retry.",
            authRequired: true,
            retry: () => retry(entry),
          });
          return;
        }
        callStatus(entry, {
          state: "loading",
          message: "Refreshing events…",
          authTransition: true,
          retry: () => retry(entry),
        });
        start(entry, entry.generation, identity);
        return;
      }
      entry.identity = identity;
      if (!identity) {
        clearData(entry);
        callStatus(entry, {
          state: "error",
          code: "auth-required",
          message: "Event access needs a signed-in staff session. Sign in again, then retry.",
          authRequired: true,
          retry: () => retry(entry),
        });
      }
      return;
    }
    entry.generation += 1;
    entry.retryCount = 0;
    const authTransition = entry.identity !== identity;
    stopQuery(entry);
    stopRetryTimer(entry);
    clearData(entry);
    entry.identity = identity;
    if (!identity) {
      callStatus(entry, {
        state: "error",
        code: "auth-required",
        message: "Event access needs a signed-in staff session. Sign in again, then retry.",
        authRequired: true,
        retry: () => retry(entry),
      });
      return;
    }
    callStatus(entry, {
      state: "loading",
      message: "Refreshing events…",
      authTransition,
      retry: () => retry(entry),
    });
    start(entry, entry.generation, identity);
  };

  const unsubscribe = (entry: Entry<T>, subscriber: Subscriber<T>) => {
    if (entry.stopped || entries.get(entry.key) !== entry) return;
    entry.subscribers.delete(subscriber);
    if (entry.subscribers.size > 0) return;
    entry.stopped = true;
    entry.generation += 1;
    stopQuery(entry);
    stopRetryTimer(entry);
    if (entry.authUnsubscribe) {
      try { entry.authUnsubscribe(); } catch {}
      entry.authUnsubscribe = null;
    }
    entries.delete(entry.key);
  };

  return {
    subscribe(key, startQuery, onData, onStatus) {
      let entry = entries.get(key);
      if (!entry) {
        entry = {
          key,
          startQuery,
          subscribers: new Set(),
          identity: options.getAuthIdentity(),
          generation: 0,
          retryCount: 0,
          queryUnsubscribe: null,
          retryTimer: null,
          authUnsubscribe: null,
          stopped: false,
          authObserved: false,
          queryStarted: false,
          hasData: false,
          lastData: undefined,
          status: {
            state: "loading",
            message: "Loading events…",
            retry: noop,
          },
        };
        entries.set(key, entry);
        try {
          entry.authUnsubscribe = options.subscribeAuth((identity) => handleAuth(entry!, identity));
        } catch {
          // If auth observation cannot be installed, the normal authReady
          // check still prevents an anonymous query and reports a safe error.
        }
        void startAfterAuthReady(entry);
      }
      const subscriber: Subscriber<T> = { onData, onStatus };
      entry.subscribers.add(subscriber);
      // Auth callbacks are asynchronous in Firebase.  Do not replay a
      // previous user's payload into a subscriber that arrives in the small
      // window before onIdTokenChanged reports the identity transition.
      const currentIdentity = options.getAuthIdentity();
      if (entry.identity !== currentIdentity) {
        if (entry.authObserved) {
          handleAuth(entry, currentIdentity);
        } else {
          clearData(entry);
          entry.identity = currentIdentity;
        }
      }
      if (entry.hasData) {
        try { onData(entry.lastData as T); } catch (error) {
          console.warn("[hod-events-recent] replay data subscriber threw", error);
        }
      }
      if (onStatus) {
        try { onStatus(entry.status); } catch (error) {
          console.warn("[hod-events-recent] replay status subscriber threw", error);
        }
      }
      return () => unsubscribe(entry!, subscriber);
    },
  };
}
