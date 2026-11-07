import React, { useEffect, useLayoutEffect, useState, useRef } from "react";
import { UserRound } from "lucide-react";
import { useStaff } from "@/lib/staff-context";
import { auth } from "@/lib/firebase";
import {
  IdentityScopedMemoryCache,
  registerInboxPerformanceLifecycle,
} from "@/lib/inbox-performance-cache";
import {
  serverFetchWhatsAppConversation,
  serverFetchWhatsAppConversations,
  serverFetchWhatsAppMessages,
  serverSendWhatsAppInboxReply,
  serverTakeOverWhatsAppConversation,
  serverResumeWhatsAppBot,
  serverMarkWhatsAppConversationRead,
  serverAcknowledgeWhatsAppBotFailure,
  serverMoveWhatsAppMessages,
  type InboxWorkspace,
  type WhatsAppInboxConversation,
  type WhatsAppInboxMessage,
  type WhatsAppInboxCursor,
} from "@/lib/staff-auth";
import { AcademyLeadDetails, AcademyTemplateFollowUp } from "@/components/academy/AcademyInboxPanels";

/** Club uses "#thread=ID"; Academy uses "#workspace=academy&thread=ID". A hash for the other inbox is ignored. */
export function threadFromHash(hash: string, workspace: InboxWorkspace): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const ws = params.get("workspace") || "club";
  if (ws !== workspace) return null;
  return params.get("thread") || null;
}
export function threadHash(threadId: string, workspace: InboxWorkspace) {
  return workspace === "academy" ? `#workspace=academy&thread=${threadId}` : `#thread=${threadId}`;
}
const MSG_WS_LABEL: Record<string, string> = { club: "Club", academy: "Academy", review: "Needs routing" };

const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const ATTACHMENT_MIMES: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
};
const EMOJIS = ["😀", "😂", "😊", "😍", "🙏", "👍", "🎉", "❤️", "✅", "📍", "📞", "🍻", "🥂", "🔥", "✨", "👋"];
const WHATSAPP_FIRST_PAGE_KEY = "conversations:first";

// Only show staff-facing explanations. Server reason codes are never inserted as HTML.
const BOT_FAILURE_REASONS: Record<string, string> = {
  interrupted_unknown_outcome: "The bot was interrupted; the outcome of its last action is unknown.",
  sender_not_configured: "The WhatsApp sender is not configured.",
  processing_failed: "The bot could not process this message.",
  send_failed_or_fenced: "The bot could not complete its response.",
  no_reply_attempted: "The bot did not attempt a reply.",
};

function botFailureDescription(reason: string): string {
  return BOT_FAILURE_REASONS[reason] || "The bot could not complete this message.";
}

type ConversationPage = {
  data: WhatsAppInboxConversation[];
  nextCursor: WhatsAppInboxCursor | null;
};

type MessagePage = {
  data: WhatsAppInboxMessage[];
  nextCursor: WhatsAppInboxCursor | null;
};

// These caches are deliberately process-local and identity-scoped. They are
// never persisted to localStorage/sessionStorage because inbox rows contain
// customer contact information.
const conversationCache = new IdentityScopedMemoryCache<ConversationPage>({
  maxEntries: 24,
  maxAgeMs: 20_000,
  staleWhileRevalidateMs: 90_000,
});
const messageCache = new IdentityScopedMemoryCache<MessagePage>({
  maxEntries: 48,
  maxAgeMs: 20_000,
  staleWhileRevalidateMs: 90_000,
});

function cursorCacheKey(cursor: WhatsAppInboxCursor | null): string {
  return cursor ? `cursor:${cursor.atMs}:${cursor.id}` : WHATSAPP_FIRST_PAGE_KEY;
}

function clearAllWhatsAppCaches(): void {
  conversationCache.clearAll();
  messageCache.clearAll();
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read the selected attachment"));
    reader.onload = () => {
      const result = String(reader.result || "");
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
}

/** Keep replacement message data and its pagination boundary from one response. */
export function messageReloadState(
  response: { data: WhatsAppInboxMessage[]; nextCursor: WhatsAppInboxCursor | null },
) {
  return { messages: [...response.data].reverse(), msgCursor: response.nextCursor, hasMoreMsg: !!response.nextCursor };
}

import { fillInboxPage } from "@/lib/inbox-page-fill";

// Scoped pages can be empty while the raw cursor continues (e.g. old campaign
// outbounds filling the first pages). Follow at most 5 empty pages per request.
const MAX_EMPTY_PAGE_HOPS = 5;
async function fetchUntilRows<T>(
  first: WhatsAppInboxCursor | null,
  fetchPage: (c: WhatsAppInboxCursor | null) => Promise<{ data: T[]; nextCursor: WhatsAppInboxCursor | null }>,
  stillCurrent: () => boolean,
) {
  let res = await fetchPage(first);
  let hops = 0;
  while (res.data.length === 0 && res.nextCursor && hops < MAX_EMPTY_PAGE_HOPS && stillCurrent()) {
    hops += 1;
    res = await fetchPage(res.nextCursor);
  }
  return res;
}

function formatTime(ms: number) {
  if (!ms) return "";
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString("en-IN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function WhatsAppInboxPage({ workspace = "club" }: { workspace?: InboxWorkspace } = {}) {
  const { currentStaff } = useStaff();
  const staffId = currentStaff?.id || null;
  const firebaseUid = auth.currentUser?.uid || null;
  // Workspace is part of the identity so caches, fences and drafts never mix Club and Academy.
  const sessionIdentity = staffId ? `${staffId}:${firebaseUid || "firebase-pending"}:${workspace}` : null;
  const [moveMode, setMoveMode] = useState(false);
  const [selectedMsgs, setSelectedMsgs] = useState<Set<string>>(new Set());
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState("");
  const [showDetails, setShowDetails] = useState(false);
  const [conversations, setConversations] = useState<WhatsAppInboxConversation[]>([]);
  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;
  const [convCursor, setConvCursor] = useState<WhatsAppInboxCursor | null>(null);
  const [hasMoreConv, setHasMoreConv] = useState(false);
  const [convLoading, setConvLoading] = useState(false);
  const [convError, setConvError] = useState("");
  const [reviewingFailure, setReviewingFailure] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<{ conversationId: string; failureId: string; message: string } | null>(null);

  const [search, setSearch] = useState("");
  const [inboxFilter,setInboxFilter]=useState("all");
  // Summary for a deep-linked thread that is not in the loaded list page.
  const [deepLinked, setDeepLinked] = useState<{ identity: string; conv: WhatsAppInboxConversation } | null>(null);
  const deepLinkAttemptRef = useRef<string | null>(null);

  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<WhatsAppInboxMessage[]>([]);
  const [msgCursor, setMsgCursor] = useState<WhatsAppInboxCursor | null>(null);
  const [hasMoreMsg, setHasMoreMsg] = useState(false);
  const [msgLoading, setMsgLoading] = useState(false);
  const [msgError, setMsgError] = useState("");

  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [attachment, setAttachment] = useState<{ file: File; mimeType: string } | null>(null);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);

  const [lastSync, setLastSync] = useState<Date>(new Date());

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isFirstLoadRef = useRef(true);
  const pendingMarkReadRef = useRef<Set<string>>(new Set());
  const activeThreadRef = useRef<string | null>(null);
  const identityRef = useRef<string | null>(sessionIdentity);
  const identityEffectRef = useRef<string | null>(sessionIdentity);
  const authGenerationRef = useRef(0);
  const draftByThreadRef = useRef<Map<string, string>>(new Map());

  // Guard against in-flight network requests overwriting a newly selected thread
  const activeThreadReqGenRef = useRef<number>(0);

  // Idempotency key for manual replies
  const pendingRequestKeyRef = useRef<{ payload: string, key: `${string}-${string}-${string}-${string}-${string}` } | null>(null);

  // Poll suppression flag
  const isPollingRef = useRef(false);
  const convRequestGenRef = useRef(0);
  const convCursorRef = useRef<WhatsAppInboxCursor | null>(null);
  const moreConversationsInFlight = useRef(false);
  const convLoadedOlderRef = useRef(false);

  const updateConvCursor = (next: WhatsAppInboxCursor | null) => {
    convCursorRef.current = next;
    setConvCursor(next);
  };

  // A staff change is a security boundary, not a normal refresh. Incrementing
  // the generation during render fences callbacks even before the cleanup
  // effect runs; the effect then clears the old user's rows and cache.
  if (identityRef.current !== sessionIdentity) {
    identityRef.current = sessionIdentity;
    authGenerationRef.current += 1;
  }

  useEffect(() => registerInboxPerformanceLifecycle(() => {
    authGenerationRef.current += 1;
    convRequestGenRef.current += 1;
    activeThreadReqGenRef.current += 1;
    activeThreadRef.current = null;
    setConversations([]);
    setMessages([]);
    setActiveThreadId(null);
    convLoadedOlderRef.current = false;
    updateConvCursor(null);
    setMsgCursor(null);
    setHasMoreConv(false);
    setHasMoreMsg(false);
    draftByThreadRef.current.clear();
    pendingMarkReadRef.current.clear();
    setDraft("");
    setSendError("");
    setReviewError(null);
    setReviewingFailure(null);
    setAttachment(null);
  }), []);

  useEffect(() => {
    const identityChanged = identityEffectRef.current !== sessionIdentity;
    identityEffectRef.current = sessionIdentity;
    if (!sessionIdentity) {
      clearAllWhatsAppCaches();
      setConversations([]);
      setMessages([]);
      setActiveThreadId(null);
      convLoadedOlderRef.current = false;
      updateConvCursor(null);
      setMsgCursor(null);
      setHasMoreConv(false);
      setHasMoreMsg(false);
      draftByThreadRef.current.clear();
      pendingMarkReadRef.current.clear();
      setDraft("");
      setSendError("");
      setReviewError(null);
      setReviewingFailure(null);
      setAttachment(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }
    if (!identityChanged) return;
    // A genuine user switch must not leave the previous user's private data
    // in the component while the new identity is bootstrapping.
    clearAllWhatsAppCaches();
    setConversations([]);
    setMessages([]);
    setActiveThreadId(null);
    updateConvCursor(null);
    setMsgCursor(null);
    setHasMoreConv(false);
    setHasMoreMsg(false);
    draftByThreadRef.current.clear();
    pendingMarkReadRef.current.clear();
    setDraft("");
    setSendError("");
    setReviewError(null);
    setReviewingFailure(null);
    setAttachment(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [sessionIdentity]);

  // Close plus menu if clicking outside
  useEffect(() => {
    if (!plusMenuOpen) return;
    const handleClick = () => setPlusMenuOpen(false);
    window.addEventListener("click", handleClick);
    return () => window.removeEventListener("click", handleClick);
  }, [plusMenuOpen]);

  // Sync hash state with active thread to provide browser back behavior
  const historyPushedRef = useRef(false);

  useEffect(() => {
    const onHashChange = () => {
      const hash = window.location.hash;
      const threadId = threadFromHash(hash, workspace);
      if (threadId !== activeThreadId) {
        if (!threadId) historyPushedRef.current = false;
        handleSelectThreadInternal(threadId);
      }
    };
    window.addEventListener("hashchange", onHashChange);

    // Initial check
    const initialHash = window.location.hash;
    const initialThreadId = threadFromHash(initialHash, workspace);
    if (initialThreadId && initialThreadId !== activeThreadId) {
      handleSelectThreadInternal(initialThreadId);
    }

    return () => window.removeEventListener("hashchange", onHashChange);
  }, [activeThreadId, conversations]);

  // Expose body class for mobile global header hiding
  useEffect(() => {
    if (activeThreadId) document.body.classList.add("mobile-thread-open");
    else document.body.classList.remove("mobile-thread-open");
    return () => document.body.classList.remove("mobile-thread-open");
  }, [activeThreadId]);

  // Android Chrome's keyboard can leave only a short visual viewport. Grow a
  // touch composer to show a few draft lines, then let the textarea itself
  // scroll instead of pushing the Send control below that viewport.
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const touchQuery = window.matchMedia("(max-width: 767px), (hover: none) and (pointer: coarse)");
    const viewport = window.visualViewport;

    const resizeDraft = () => {
      if (!touchQuery.matches) {
        textarea.style.removeProperty("height");
        textarea.style.removeProperty("max-height");
        textarea.style.removeProperty("overflow-y");
        return;
      }

      const visibleHeight = viewport?.height || window.innerHeight;
      // 96px fits roughly three text-sm lines. On a very short landscape
      // viewport, reserve room for the thread header and composer controls.
      const maxHeight = Math.max(48, Math.min(96, visibleHeight - 180));
      textarea.style.height = "auto";
      const nextHeight = Math.min(Math.max(48, textarea.scrollHeight), maxHeight);
      textarea.style.height = `${nextHeight}px`;
      textarea.style.maxHeight = `${maxHeight}px`;
      textarea.style.overflowY = textarea.scrollHeight > maxHeight ? "auto" : "hidden";
    };

    resizeDraft();
    viewport?.addEventListener("resize", resizeDraft);
    window.addEventListener("resize", resizeDraft);
    touchQuery.addEventListener("change", resizeDraft);
    return () => {
      viewport?.removeEventListener("resize", resizeDraft);
      window.removeEventListener("resize", resizeDraft);
      touchQuery.removeEventListener("change", resizeDraft);
      textarea.style.removeProperty("height");
      textarea.style.removeProperty("max-height");
      textarea.style.removeProperty("overflow-y");
    };
  }, [draft, activeThreadId]);

  const loadConvs = async (
    cursor: WhatsAppInboxCursor | null,
    append: boolean,
    useCached = false,
  ) => {
    const identity = sessionIdentity;
    const authGeneration = authGenerationRef.current;
    const requestGeneration = ++convRequestGenRef.current;
    if (!identity) return;
    const isCurrent = () =>
      identityRef.current === identity &&
      authGenerationRef.current === authGeneration &&
      convRequestGenRef.current === requestGeneration;

    setConvError("");
    if (useCached && !cursor) {
      const cached = conversationCache.read(identity, WHATSAPP_FIRST_PAGE_KEY);
      if (cached && isCurrent()) {
        setConversations(cached.value.data);
        convLoadedOlderRef.current = false;
        updateConvCursor(cached.value.nextCursor);
        setHasMoreConv(!!cached.value.nextCursor);
      }
    }

    try {
      // Poll just the newest raw page; keep older rows/cursor already loaded.
      // Initial load fills a visible page even when most raw rows are Academy.
      const refreshing = append && !cursor && conversationsRef.current.length > 0;
      const res = refreshing
        ? await serverFetchWhatsAppConversations(null, 25, workspace)
        : await fillInboxPage(cursor, (c, size) => serverFetchWhatsAppConversations(c, size, workspace), isCurrent);
      if (!isCurrent()) return;
      const page: ConversationPage = { data: [...res.data], nextCursor: res.nextCursor };
      if (!refreshing) conversationCache.write(identity, cursorCacheKey(cursor), page);
      setConversations(prev => {
        if (!append) return res.data;
        const merged = [...prev];
        for (const c of res.data) {
          const idx = merged.findIndex(x => x.id === c.id);
          if (idx >= 0) {
            merged[idx] = c;
          } else {
            merged.push(c);
          }
        }
        return merged.sort((a, b) => b.lastActivityAtMs - a.lastActivityAtMs);
      });
      const preserveDeepestCursor = refreshing;
      const nextCursor = preserveDeepestCursor ? convCursorRef.current : res.nextCursor;
      updateConvCursor(nextCursor);
      setHasMoreConv(!!nextCursor);
      if (!append) convLoadedOlderRef.current = false;
      setLastSync(new Date());
    } catch (e) {
      if (isCurrent()) setConvError("Could not load WhatsApp conversations. Check the connection and retry.");
      console.error("Failed to load conversations", e);
    }
  };

  const loadMsgs = async (threadId: string, reqGen: number, cursor: WhatsAppInboxCursor | null, append: boolean) => {
    const identity = sessionIdentity;
    const authGeneration = authGenerationRef.current;
    if (!identity) return;
    const isCurrent = () =>
      identityRef.current === identity &&
      authGenerationRef.current === authGeneration &&
      activeThreadRef.current === threadId &&
      activeThreadReqGenRef.current === reqGen;
    setMsgError("");
    try {
      const res = await fetchUntilRows(cursor, c => serverFetchWhatsAppMessages(threadId, c, 50, workspace), isCurrent);
      if (!isCurrent()) return; // Stale request guard
      const page: MessagePage = { data: [...res.data], nextCursor: res.nextCursor };
      messageCache.write(identity, `messages:${threadId}:${cursorCacheKey(cursor)}`, page);

      setMessages(prev => {
        if (!append) return res.data.reverse();
        const merged = [...res.data.reverse(), ...prev];
        const unique = merged.filter((m, i, self) => i === self.findIndex(x => x.id === m.id));
        return unique;
      });
      setMsgCursor(res.nextCursor);
      setHasMoreMsg(!!res.nextCursor);

      if (!append && isFirstLoadRef.current) {
        setTimeout(() => {
          if (messagesEndRef.current) {
            messagesEndRef.current.scrollIntoView({ behavior: "instant" });
          }
        }, 50);
        isFirstLoadRef.current = false;
      }
    } catch (e) {
      if (isCurrent()) setMsgError("Could not load messages. Check the connection and retry.");
      console.error("Failed to load messages", e);
    }
  };

  useEffect(() => {
    activeThreadRef.current = activeThreadId;
  }, [activeThreadId]);

  // List polling is intentionally independent from the selected thread.
  // Selecting a thread must not restart the list effect and fetch the first
  // page again. Both resources are polled concurrently below.
  useEffect(() => {
    let alive = true;
    if (!sessionIdentity) return () => { alive = false; };

    setConvLoading(true);
    isPollingRef.current = true;
    void loadConvs(null, false, true).finally(() => {
      if (alive) { setConvLoading(false); isPollingRef.current = false; }
    });

    const pollInterval = setInterval(async () => {
      if (!alive || document.hidden || isPollingRef.current || moreConversationsInFlight.current) return;
      isPollingRef.current = true;
      try {
        setConvLoading(true);
        const threadId = activeThreadRef.current;
        const threadReqGen = activeThreadReqGenRef.current;
        await Promise.allSettled([
          loadConvs(null, true),
          ...(threadId ? [loadMsgs(threadId, threadReqGen, null, false)] : []),
        ]);
      } finally {
        if (alive) setConvLoading(false);
        isPollingRef.current = false;
      }
    }, 30000); // 30s polling interval

    return () => {
      alive = false;
      clearInterval(pollInterval);
    };
  }, [sessionIdentity]);

  const handleManualRefresh = async () => {
    if (!sessionIdentity) return;
    conversationCache.invalidate(sessionIdentity, WHATSAPP_FIRST_PAGE_KEY);
    setConvLoading(true);
    setConvError("");
    await loadConvs(null, conversationsRef.current.length > 0);
    if (activeThreadId) {
      messageCache.invalidate(sessionIdentity, `messages:${activeThreadId}:${WHATSAPP_FIRST_PAGE_KEY}`);
      setMsgLoading(true);
      setMsgError("");
      await loadMsgs(activeThreadId, activeThreadReqGenRef.current, null, false);
      setMsgLoading(false);
    }
    setConvLoading(false);
  };

  // Handle active thread change via URL hash
  const handleSelectThread = (threadId: string) => {
    if (activeThreadId) {
      // Replace state to avoid double back button history
      window.history.replaceState(null, "", threadHash(threadId, workspace));
      handleSelectThreadInternal(threadId);
    } else {
      window.location.hash = threadHash(threadId, workspace);
      historyPushedRef.current = true;
    }
  };

  const handleSelectThreadInternal = (threadId: string | null) => {
    if (activeThreadId === threadId) return;
    if (activeThreadId) draftByThreadRef.current.set(activeThreadId, draft);
    // Set synchronously before starting any request; the effect below is
    // intentionally only a polling/reflection aid and cannot fence a
    // completion that resolves in the same turn as a click.
    activeThreadRef.current = threadId;
    activeThreadReqGenRef.current += 1;
    const reqGen = activeThreadReqGenRef.current;

    setActiveThreadId(threadId);
    setMessages([]);
    setMsgCursor(null);
    setHasMoreMsg(false);
    setDraft(threadId ? (draftByThreadRef.current.get(threadId) || "") : "");
    setAttachment(null);
    setPlusMenuOpen(false);
    pendingRequestKeyRef.current = null;
    if (fileInputRef.current) fileInputRef.current.value = "";
    setSendError("");
    setReviewError(null);
    setMoveMode(false);
    setSelectedMsgs(new Set());
    setMoveError("");
    setShowDetails(false);

    if (threadId) {
      isFirstLoadRef.current = true;
      setMsgError("");
      setMsgLoading(true);
      const identity = sessionIdentity;
      const cached = identity
        ? messageCache.read(identity, `messages:${threadId}:${WHATSAPP_FIRST_PAGE_KEY}`)
        : null;
      if (cached && identityRef.current === identity && activeThreadReqGenRef.current === reqGen) {
        const reload = messageReloadState(cached.value);
        setMessages(reload.messages);
        setMsgCursor(reload.msgCursor);
        setHasMoreMsg(reload.hasMoreMsg);
      }
      void loadMsgs(threadId, reqGen, null, false).finally(() => {
        if (activeThreadReqGenRef.current === reqGen) {
          setMsgLoading(false);
        }
      });

      const conv = conversations.find(c => c.id === threadId);
      if (conv && conv.unreadCount > 0 && !pendingMarkReadRef.current.has(threadId)) {
        pendingMarkReadRef.current.add(threadId);
        const authGeneration = authGenerationRef.current;
        serverMarkWhatsAppConversationRead(threadId, workspace).then(() => {
          if (identityRef.current !== sessionIdentity || authGenerationRef.current !== authGeneration) return;
          conversationCache.update(sessionIdentity, page => ({
            ...page,
            data: page.data.map(c => c.id === threadId ? { ...c, unreadCount: 0 } : c),
          }));
          conversationCache.markStale(sessionIdentity, WHATSAPP_FIRST_PAGE_KEY);
          setConversations(prev => prev.map(c => c.id === threadId ? { ...c, unreadCount: 0 } : c));
        }).catch(e => console.error("Failed to mark read", e));
      }
    } else {
      setMsgLoading(false);
    }
  };

  const handleBackToList = () => {
    if (historyPushedRef.current && threadFromHash(window.location.hash, workspace) !== null) {
      window.history.back();
      // historyPushedRef will be set to false in hashchange listener
    } else {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      historyPushedRef.current = false;
      handleSelectThreadInternal(null);
    }
  };

  const handleSend = async () => {
    const text = draft.trim();
    if ((!text && !attachment) || !activeThreadId) return;
    if (attachment && text.length > 1024) {
      setSendError("Image captions are limited to 1,024 characters.");
      return;
    }

    setSending(true);
    setSendError("");

    // Maintain idempotency key per send attempt
    const payloadFingerprint = `${text}\n${attachment ? `${attachment.file.name}:${attachment.file.size}:${attachment.file.lastModified}:${attachment.mimeType}` : ""}`;
    if (!pendingRequestKeyRef.current || pendingRequestKeyRef.current.payload !== payloadFingerprint) {
      pendingRequestKeyRef.current = { payload: payloadFingerprint, key: crypto.randomUUID() as `${string}-${string}-${string}-${string}-${string}` };
    }
    const currentReqKey = pendingRequestKeyRef.current.key;
    const currentReqGen = activeThreadReqGenRef.current;
    const currentIdentity = sessionIdentity;
    const currentAuthGeneration = authGenerationRef.current;

    try {
      const encodedAttachment = attachment ? {
        filename: attachment.file.name,
        mimeType: attachment.mimeType,
        base64: await fileToBase64(attachment.file),
      } : undefined;
      // FileReader can outlive a logout, Firebase UID transition, or thread
      // switch. Re-check all fences immediately before the side-effecting
      // send rather than relying only on the pre-encode snapshot.
      if (
        identityRef.current !== currentIdentity ||
        authGenerationRef.current !== currentAuthGeneration ||
        activeThreadRef.current !== activeThreadId ||
        activeThreadReqGenRef.current !== currentReqGen
      ) return;
      await serverSendWhatsAppInboxReply(activeThreadId, text, currentReqKey, encodedAttachment, workspace);

      if (
        activeThreadReqGenRef.current !== currentReqGen ||
        identityRef.current !== currentIdentity ||
        authGenerationRef.current !== currentAuthGeneration
      ) return; // Thread or staff changed

      setDraft("");
      setAttachment(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      pendingRequestKeyRef.current = null;
      messageCache.invalidate(currentIdentity, `messages:${activeThreadId}:${WHATSAPP_FIRST_PAGE_KEY}`);
      conversationCache.markStale(currentIdentity, WHATSAPP_FIRST_PAGE_KEY);

      // Optimistically reload messages after brief delay
      setTimeout(() => {
        if (
          activeThreadReqGenRef.current !== currentReqGen ||
          identityRef.current !== currentIdentity ||
          authGenerationRef.current !== currentAuthGeneration ||
          activeThreadRef.current !== activeThreadId
        ) return;
        serverFetchWhatsAppMessages(activeThreadId, null, 50, workspace).then(res => {
          if (
            activeThreadReqGenRef.current === currentReqGen &&
            identityRef.current === currentIdentity &&
            authGenerationRef.current === currentAuthGeneration &&
            activeThreadRef.current === activeThreadId
          ) {
            messageCache.write(currentIdentity, `messages:${activeThreadId}:${WHATSAPP_FIRST_PAGE_KEY}`, {
              data: [...res.data],
              nextCursor: res.nextCursor,
            });
            const reload = messageReloadState(res);
            setMessages(reload.messages);
            setMsgCursor(reload.msgCursor);
            setHasMoreMsg(reload.hasMoreMsg);
            setTimeout(() => {
              if (messagesEndRef.current) messagesEndRef.current.scrollIntoView({ behavior: "smooth" });
            }, 50);
          }
        }).catch(e => console.error("Optimistic reload failed", e));
      }, 500);
    } catch (e: any) {
      if (identityRef.current === currentIdentity && authGenerationRef.current === currentAuthGeneration) {
        setSendError(e.message || "Failed to send message");
      }
    } finally {
      setSending(false);
    }
  };

  const handleFileSelection = (file: File | undefined) => {
    setSendError("");
    if (!file) return;
    const extension = file.name.includes(".") ? file.name.split(".").pop()!.toLowerCase() : "";
    const mimeType = ATTACHMENT_MIMES[extension];
    if (!mimeType || (file.type && file.type.toLowerCase() !== mimeType)) {
      setAttachment(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      setSendError("Unsupported attachment. Use JPEG, PNG, or WebP.");
      return;
    }
    if (file.size <= 0 || file.size > MAX_ATTACHMENT_BYTES) {
      setAttachment(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      setSendError("Attachment must be no larger than 5 MiB.");
      return;
    }
    setAttachment({ file, mimeType });
    pendingRequestKeyRef.current = null;
  };

  const removeAttachment = () => {
    setAttachment(null);
    pendingRequestKeyRef.current = null;
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const insertEmoji = (emoji: string) => {
    const textarea = textareaRef.current;
    const start = textarea?.selectionStart ?? draft.length;
    const end = textarea?.selectionEnd ?? draft.length;
    setDraft(`${draft.slice(0, start)}${emoji}${draft.slice(end)}`);
    setPlusMenuOpen(false);
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  };

  const handleTakeOver = async () => {
    if (!activeThreadId) return;
    const identity = sessionIdentity;
    const authGeneration = authGenerationRef.current;
    try {
      await serverTakeOverWhatsAppConversation(activeThreadId);
      if (identityRef.current !== identity || authGenerationRef.current !== authGeneration) return;
      setConversations(prev => prev.map(c => c.id === activeThreadId ? { ...c, botPaused: true } : c));
      conversationCache.update(identity, page => ({
        ...page,
        data: page.data.map(c => c.id === activeThreadId ? { ...c, botPaused: true } : c),
      }));
      conversationCache.markStale(identity, WHATSAPP_FIRST_PAGE_KEY);
    } catch (e: any) {
      alert(e.message || "Failed to take over");
    }
  };

  const handleResumeBot = async () => {
    if (!activeThreadId || workspace !== "club") return; // Academy never resumes the venue bot
    const identity = sessionIdentity;
    const authGeneration = authGenerationRef.current;
    try {
      await serverResumeWhatsAppBot(activeThreadId);
      if (identityRef.current !== identity || authGenerationRef.current !== authGeneration) return;
      setConversations(prev => prev.map(c => c.id === activeThreadId ? { ...c, botPaused: false } : c));
      conversationCache.update(identity, page => ({
        ...page,
        data: page.data.map(c => c.id === activeThreadId ? { ...c, botPaused: false } : c),
      }));
      conversationCache.markStale(identity, WHATSAPP_FIRST_PAGE_KEY);
    } catch (e: any) {
      alert(e.message || "Failed to resume bot");
    }
  };

  const handleAcknowledgeFailure = async (conversationId: string, failureId: string) => {
    if (!sessionIdentity || reviewingFailure) return;
    const identity = sessionIdentity;
    const authGeneration = authGenerationRef.current;
    setReviewingFailure(failureId);
    setReviewError(null);
    try {
      await serverAcknowledgeWhatsAppBotFailure(conversationId, failureId);
      if (identityRef.current !== identity || authGenerationRef.current !== authGeneration) return;
      const reviewed = (c: WhatsAppInboxConversation) =>
        c.id === conversationId && c.botFailure?.id === failureId
          ? { ...c, botFailure: { ...c.botFailure, unresolved: false } }
          : c;
      setConversations(prev => prev.map(reviewed));
      conversationCache.update(identity, page => ({ ...page, data: page.data.map(reviewed) }));
      conversationCache.markStale(identity);
      // Fetch the authoritative list; the acknowledgement neither replays the
      // message nor changes the bot's paused/takeover state.
      await loadConvs(null, true);
    } catch (e) {
      if (identityRef.current === identity && authGenerationRef.current === authGeneration) {
        setReviewError({
          conversationId,
          failureId,
          message: e instanceof Error ? e.message : "Could not mark bot failure reviewed. Please retry.",
        });
      }
    } finally {
      if (identityRef.current === identity && authGenerationRef.current === authGeneration) setReviewingFailure(null);
    }
  };

  const handleMoveMessages = async (target: InboxWorkspace) => {
    if (!activeThreadId || moving || selectedMsgs.size === 0) return;
    const identity = sessionIdentity;
    const authGeneration = authGenerationRef.current;
    const threadId = activeThreadId;
    const reqGen = activeThreadReqGenRef.current;
    const ids = [...selectedMsgs];
    const fresh = () => identityRef.current === identity && authGenerationRef.current === authGeneration &&
      activeThreadRef.current === threadId && activeThreadReqGenRef.current === reqGen;
    setMoving(true);
    setMoveError("");
    try {
      await serverMoveWhatsAppMessages(threadId, ids, target);
      if (!fresh()) return;
      setSelectedMsgs(new Set());
      setMoveMode(false);
      if (identity) {
        messageCache.invalidate(identity, `messages:${threadId}:${WHATSAPP_FIRST_PAGE_KEY}`);
        conversationCache.markStale(identity, WHATSAPP_FIRST_PAGE_KEY);
      }
      await handleManualRefresh();
    } catch (e) {
      if (fresh()) setMoveError(e instanceof Error ? e.message : "Could not move messages.");
    } finally {
      if (identityRef.current === identity && authGenerationRef.current === authGeneration) setMoving(false);
    }
  };

  const loadMoreMessages = async () => {
    if (!activeThreadId || !msgCursor || msgLoading) return;
    const reqGen = activeThreadReqGenRef.current;
    const identity = sessionIdentity;
    const authGeneration = authGenerationRef.current;
    if (!identity) return;
    setMsgLoading(true);
    setMsgError("");
    try {
      const res = await fetchUntilRows(msgCursor, c => serverFetchWhatsAppMessages(activeThreadId, c, 50, workspace), () =>
        activeThreadReqGenRef.current === reqGen && identityRef.current === identity && authGenerationRef.current === authGeneration);
      if (
        activeThreadReqGenRef.current !== reqGen ||
        identityRef.current !== identity ||
        authGenerationRef.current !== authGeneration ||
        activeThreadRef.current !== activeThreadId
      ) return; // Thread or staff changed
      messageCache.write(identity, `messages:${activeThreadId}:${cursorCacheKey(msgCursor)}`, {
        data: [...res.data],
        nextCursor: res.nextCursor,
      });
      setMessages(prev => {
        const merged = [...res.data.reverse(), ...prev];
        return merged.filter((m, i, self) => i === self.findIndex(x => x.id === m.id));
      });
      setMsgCursor(res.nextCursor);
      setHasMoreMsg(!!res.nextCursor);
    } catch (e) {
      if (
        activeThreadReqGenRef.current === reqGen &&
        identityRef.current === identity &&
        authGenerationRef.current === authGeneration
      ) setMsgError("Could not load previous messages. Check the connection and retry.");
      console.error(e);
    } finally {
      if (
        activeThreadReqGenRef.current === reqGen &&
        identityRef.current === identity &&
        authGenerationRef.current === authGeneration
      ) setMsgLoading(false);
    }
  };

  const loadMoreConversations = async () => {
    if (!convCursor || convLoading || moreConversationsInFlight.current) return;
    if (!sessionIdentity) return;
    moreConversationsInFlight.current = true;
    const identity = sessionIdentity;
    const authGeneration = authGenerationRef.current;
    const requestGeneration = ++convRequestGenRef.current;
    setConvLoading(true);
    setConvError("");
    try {
      const res = await fillInboxPage(convCursor, (c, size) => serverFetchWhatsAppConversations(c, size, workspace), () =>
        identityRef.current === identity && authGenerationRef.current === authGeneration && convRequestGenRef.current === requestGeneration);
      if (
        identityRef.current !== identity ||
        authGenerationRef.current !== authGeneration ||
        convRequestGenRef.current !== requestGeneration
      ) return;
      conversationCache.write(identity, cursorCacheKey(convCursor), {
        data: [...res.data],
        nextCursor: res.nextCursor,
      });
      setConversations(prev => {
        const merged = [...prev];
        for (const c of res.data) {
          const idx = merged.findIndex(x => x.id === c.id);
          if (idx >= 0) {
            merged[idx] = c;
          } else {
            merged.push(c);
          }
        }
        return merged.sort((a, b) => b.lastActivityAtMs - a.lastActivityAtMs);
      });
      convLoadedOlderRef.current = true;
      updateConvCursor(res.nextCursor);
      setHasMoreConv(!!res.nextCursor);
    } catch (e) {
      if (
        identityRef.current === identity &&
        authGenerationRef.current === authGeneration &&
        convRequestGenRef.current === requestGeneration
      ) setConvError("Could not load more conversations. Check the connection and retry.");
      console.error(e);
    } finally {
      moreConversationsInFlight.current = false;
      if (
        identityRef.current === identity &&
        authGenerationRef.current === authGeneration &&
        convRequestGenRef.current === requestGeneration
      ) setConvLoading(false);
    }
  };

  // Fetch a single conversation summary once per (identity, thread) when a
  // deep link targets a thread outside the loaded page. No retry loop.
  useEffect(() => {
    if (!sessionIdentity || !activeThreadId || convLoading) return;
    if (conversations.some(c => c.id === activeThreadId)) return;
    const attemptKey = `${sessionIdentity}|${activeThreadId}`;
    if (deepLinkAttemptRef.current === attemptKey) return;
    deepLinkAttemptRef.current = attemptKey;
    const identity = sessionIdentity;
    const authGeneration = authGenerationRef.current;
    const threadId = activeThreadId;
    const uid = auth.currentUser?.uid || null;
    serverFetchWhatsAppConversation(threadId, workspace).then(conv => {
      if (identityRef.current !== identity || authGenerationRef.current !== authGeneration) return;
      if ((auth.currentUser?.uid || null) !== uid || activeThreadRef.current !== threadId) return;
      if (conv && conv.id === threadId) setDeepLinked({ identity, conv });
    }).catch(e => {
      if (identityRef.current === identity && activeThreadRef.current === threadId) {
        setMsgError(e instanceof Error ? e.message : "Could not load this conversation.");
      }
    });
  }, [sessionIdentity, activeThreadId, convLoading, conversations]);

  useEffect(() => { setDeepLinked(null); deepLinkAttemptRef.current = null; }, [sessionIdentity]);

  // During an identity transition the effect that clears state runs after
  // render. Do not paint the previous staffer's rows or selected thread for
  // that single transition render.
  const identityReadyForView = !!sessionIdentity && identityEffectRef.current === sessionIdentity;
  const viewActiveThreadId = identityReadyForView ? activeThreadId : null;
  const viewConversations = identityReadyForView ? conversations : [];
  const viewMessages = identityReadyForView ? messages : [];
  const activeConv = viewConversations.find(c => c.id === viewActiveThreadId)
    || (deepLinked && deepLinked.identity === sessionIdentity && deepLinked.conv.id === viewActiveThreadId ? deepLinked.conv : undefined);

  const academy = workspace === "academy";
  const blocked = academy && activeConv?.academyBlocked === true;
  const metaTs = activeConv?.lastInboundMetaTimestampMs;
  const closesAtMs = activeConv?.replyWindowClosesAtMs || (metaTs ? metaTs + 24 * 60 * 60 * 1000 : 0);
  // Server field is authoritative; the Meta-timestamp check is a fallback during rollout.
  const windowClosed = activeConv?.replyWindowOpen === false || (activeConv?.replyWindowOpen === undefined && !!metaTs && Date.now() >= closesAtMs);
  const panelGuard = (() => {
    const id = sessionIdentity; const gen = authGenerationRef.current; const t = viewActiveThreadId;
    return () => identityRef.current === id && authGenerationRef.current === gen && activeThreadRef.current === t;
  })();
  const panelKey = `${sessionIdentity}|${viewActiveThreadId}`;
  const activePhone = activeConv?.phone || viewActiveThreadId || "";

  const displayedConversations = viewConversations.filter(c => {
    if(inboxFilter==="unread"&&!(c.unreadCount>0))return false;
    if(inboxFilter==="needs-reply"&&c.lastMessageDirection!=="inbound")return false;
    if(inboxFilter==="qualified"&&!c.academyQualified)return false;
    if (!search) return true;
    const term = search.toLowerCase();
    return (c.profileName || "").toLowerCase().includes(term) || (c.phone || "").toLowerCase().includes(term);
  });

  return (
    <div className="flex flex-col flex-1 min-h-0 min-w-0 w-full mx-auto overflow-hidden bg-white md:border-2 md:border-black md:shadow-[4px_4px_0px_#000]">

      {/* Header Diagnostics */}
          <div className={`items-center justify-between p-2 md:p-3 border-b-2 border-black bg-[#F4F4F0] ${viewActiveThreadId ? 'hidden md:flex' : 'flex'}`}>
        <div className="flex flex-wrap items-center gap-2 md:gap-3">
          <div className="font-black uppercase text-sm md:text-lg" data-testid="text-inbox-title">{academy ? "Academy Inbox" : "Club Inbox"}</div>
          <div className="text-[10px] md:text-xs font-bold bg-white px-2 py-1 border-2 border-black">
            {conversations.length} Threads
          </div>
          {viewActiveThreadId && (
            <div className="hidden md:block text-[10px] md:text-xs font-bold bg-white px-2 py-1 border-2 border-black">
              {viewMessages.length} Msgs
            </div>
          )}
          {convLoading && conversations.length > 0 && (
            <div className="text-[10px] md:text-xs font-black uppercase text-[#856404]" data-testid="status-conversations-updating">
              Updating…
            </div>
          )}
          <button
            onClick={handleManualRefresh}
            disabled={convLoading || msgLoading}
            className="text-[10px] md:text-xs font-black uppercase bg-[#23A094] text-white px-2 md:px-3 py-1 border-2 border-black hover:-translate-y-px transition-transform shadow-[2px_2px_0px_#000] active:translate-y-0 active:shadow-none"
            data-testid="button-refresh"
          >
            {convLoading || msgLoading ? "Wait..." : "Refresh"}
          </button>
        </div>
        <div className="text-[10px] md:text-xs font-bold text-[#555] hidden sm:block">
          Sync: {lastSync.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
        </div>
      </div>

      <div className="flex flex-1 min-h-0 overflow-hidden relative">
        {/* Left Sidebar - Conversations */}
        <div className={`w-full min-w-0 min-h-0 md:w-80 md:shrink-0 flex-col border-black bg-[#F4F4F0] ${viewActiveThreadId ? 'hidden md:flex md:border-r-2' : 'flex'}`}>
          <div className="p-2 md:p-3 bg-[#F4F4F0] sticky top-0 z-10">
            <input
              type="text"
              placeholder="Search phone or name..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="w-full p-2 text-xs md:text-sm font-bold border-2 border-black focus:outline-none focus:ring-2 focus:ring-[#FF90E8] shadow-[2px_2px_0px_#000]"
              data-testid="input-search-conversations"
            />
            <select aria-label="Filter conversations" value={inboxFilter} onChange={e=>setInboxFilter(e.target.value)}
              className="mt-2 w-full border-2 border-black bg-white px-2 py-1 text-xs font-bold" data-testid="select-inbox-filter">
              <option value="all">All conversations</option><option value="unread">Unread</option>
              <option value="needs-reply">Needs reply</option>{workspace==="academy"&&<option value="qualified">Qualified leads</option>}
            </select>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-2 pb-2 md:px-3 md:pb-3 flex flex-col gap-2" style={{ WebkitOverflowScrolling: "touch", overflowAnchor: "none" }}
            data-testid="conversation-scroll-list"
            onScroll={e => {
              const list=e.currentTarget;
              if (hasMoreConv && !convError && list.scrollHeight-list.scrollTop-list.clientHeight < 220) void loadMoreConversations();
            }}>
            {convError && (
              <div className="p-2 text-xs font-bold text-[#B83227] bg-[#FFF0F0] border-2 border-[#B83227]" data-testid="error-conversations">
                {convError}
              </div>
            )}
            {search.trim() && hasMoreConv && (
              <div className="p-2 text-[10px] font-bold text-[#856404] bg-[#FFF9C4] border-2 border-[#F2C744]" data-testid="status-search-coverage">
                Search covers loaded threads. Load more to search older conversations.
              </div>
            )}
            {displayedConversations.length === 0 && !convLoading && (
              <div className="p-4 text-center text-sm font-bold text-gray-500" data-testid="status-conversations-empty">{hasMoreConv ? "No conversations in the loaded pages. Older ones may exist; use Load More." : "No conversations found."}</div>
            )}
            {displayedConversations.map(c => {
              const isActive = c.id === viewActiveThreadId;
              const isUnread = c.unreadCount > 0;
              return (
                <div
                  key={c.id}
                  onClick={() => handleSelectThread(c.id)}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isActive}
                  onKeyDown={event => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      handleSelectThread(c.id);
                    }
                  }}
                  className={`p-3 border-2 border-black cursor-pointer transition-all relative flex items-start gap-2.5 shrink-0 min-w-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black ${
                    isActive
                      ? 'bg-[#FF90E8] shadow-[3px_3px_0px_#000] -translate-y-[1px] -translate-x-[1px] z-10'
                      : isUnread
                        ? 'bg-[#FFF9C4] shadow-[3px_3px_0px_#000] -translate-y-[1px] -translate-x-[1px]'
                        : 'bg-white shadow-[1px_1px_0px_#000] hover:shadow-[3px_3px_0px_#000] hover:-translate-y-[1px] hover:-translate-x-[1px]'
                  }`}
                  data-testid={`conversation-item-${c.id}`}
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 border-black bg-white/70" aria-hidden="true" data-testid="conversation-avatar">
                    <UserRound className="h-5 w-5" strokeWidth={2} />
                  </span>
                  <div className="min-w-0 flex-1 flex flex-col gap-1">
                  <div className="flex justify-between items-start mb-1">
                    <div className="font-black text-sm truncate flex-1 pr-2">
                      {c.profileName || c.phone}
                    </div>
                    <div className="text-[10px] font-bold whitespace-nowrap pt-0.5">
                      {formatTime(c.lastActivityAtMs)}
                    </div>
                  </div>

                  {c.profileName && (
                    <div className="text-[10px] font-bold text-gray-600 mb-1">{c.phone}</div>
                  )}

                  <div className="flex justify-between items-end gap-2">
                    <div className="text-xs truncate font-medium flex-1" style={{ color: isActive ? "#000" : "#444" }}>
                      {c.lastMessageDirection === "outbound" ? "↳ " : ""}{c.lastMessageText || "—"}
                    </div>
                    {c.unreadCount > 0 && (
                      <div className="bg-[#B83227] text-white text-[10px] font-black px-1.5 py-0.5 border border-black min-w-[20px] text-center" data-testid={`unread-badge-${c.id}`}>
                        {c.unreadCount}
                      </div>
                    )}
                  </div>
                  {(c.needsRouting || c.academyBlocked) && (
                    <div className="flex flex-wrap gap-1">
                      {c.needsRouting && <span className="border border-black bg-[#E0D6FF] px-1.5 py-0.5 text-[10px] font-black uppercase" data-testid={`badge-needs-routing-${c.id}`}>Needs routing</span>}
                      {academy && c.academyBlocked && <span className="border border-black bg-[#D9D9D2] px-1.5 py-0.5 text-[10px] font-black uppercase" data-testid={`badge-academy-blocked-${c.id}`}>Opted out</span>}
                    </div>
                  )}
                  {c.botFailure?.unresolved === true && (
                    <div className="self-start border border-[#B83227] bg-[#FFF0F0] px-1.5 py-0.5 text-[10px] font-black text-[#B83227]" data-testid={`badge-bot-failure-${c.id}`}>
                      Bot needs review
                    </div>
                  )}
                  </div>

                  {c.botPaused && (
                    <div className="absolute top-2 right-2 flex gap-1">
                      <div className="w-2 h-2 rounded-full bg-[#FFC900] border border-black" title="Bot Paused / Staff Takeover" />
                    </div>
                  )}
                </div>
              );
            })}

            {hasMoreConv && (
              <button
                onClick={loadMoreConversations}
                disabled={convLoading}
                className="w-full mt-2 p-3 text-xs font-black uppercase bg-white border-2 border-black hover:bg-[#FAFAFA] hover:shadow-[3px_3px_0px_#000] hover:-translate-y-[1px] hover:-translate-x-[1px] transition-all min-h-[44px]"
                data-testid="button-load-more-conversations"
              >
                {convLoading ? "Loading..." : "Load More"}
              </button>
            )}
          </div>
        </div>

        {/* Right Pane - Messages */}
        <div className={`flex-1 min-w-0 min-h-0 flex-col overflow-hidden bg-white relative ${!viewActiveThreadId ? 'hidden md:flex' : 'flex'}`}>
          {!viewActiveThreadId ? (
            <div className="flex-1 flex items-center justify-center text-sm font-bold text-gray-400 p-4 text-center">
              Select a conversation to view messages.
            </div>
          ) : (
            <>
              {/* Thread Header */}
              <div className="flex-none p-2 md:p-3 border-b-2 border-black bg-[#F4F4F0] flex justify-between items-center z-10 shadow-sm min-h-[56px]">
                <div className="flex items-center gap-2 md:gap-3 flex-1 min-w-0">
                  <button
                    onClick={handleBackToList}
                    className="md:hidden px-3 py-1.5 text-xs font-black uppercase bg-white border-2 border-black shadow-[2px_2px_0px_#000] active:translate-y-0 active:shadow-none transition-all flex-shrink-0"
                    data-testid="button-back-to-list"
                  >
                    Back
                  </button>
                  <div className="min-w-0">
                    <div className="font-black text-sm md:text-lg truncate">{activeConv?.profileName || activeConv?.phone}</div>
                    <div className="text-[10px] md:text-xs font-bold text-gray-600 truncate">{activeConv?.phone}</div>
                  </div>
                </div>
                <div className="flex-shrink-0 ml-2 flex items-center gap-2">
                  {academy && (
                    <button
                      onClick={() => setShowDetails(v => !v)}
                      aria-pressed={showDetails}
                      className="xl:hidden px-2 md:px-3 py-1.5 text-[10px] md:text-xs font-black uppercase bg-white border-2 border-black shadow-[2px_2px_0px_#000]"
                      data-testid="button-toggle-lead-details"
                    >
                      {showDetails ? "Chat" : "Lead"}
                    </button>
                  )}
                  <button
                    onClick={() => { setMoveMode(v => !v); setSelectedMsgs(new Set()); setMoveError(""); }}
                    aria-pressed={moveMode}
                    className={`px-2 md:px-3 py-1.5 text-[10px] md:text-xs font-black uppercase border-2 border-black shadow-[2px_2px_0px_#000] ${moveMode ? "bg-black text-white" : "bg-white"}`}
                    data-testid="button-move-mode"
                  >
                    {moveMode ? "Cancel move" : "Move"}
                  </button>
                  {academy ? (
                    activeConv?.botPaused
                      ? <span className="px-2 py-1.5 text-[10px] md:text-xs font-black uppercase bg-[#F4F4F0] border-2 border-black" data-testid="status-academy-bot-paused">Venue bot off</span>
                      : <button onClick={handleTakeOver} className="px-2 md:px-3 py-1.5 text-[10px] md:text-xs font-black uppercase bg-[#FFC900] text-black border-2 border-black shadow-[2px_2px_0px_#000]" data-testid="button-take-over">Take Over</button>
                  ) : activeConv?.botPaused ? (
                    <button
                      onClick={handleResumeBot}
                      className="px-2 md:px-3 py-1.5 text-[10px] md:text-xs font-black uppercase bg-[#23A094] text-white border-2 border-black hover:-translate-y-px transition-transform shadow-[2px_2px_0px_#000] active:translate-y-0 active:shadow-none"
                      data-testid="button-resume-bot"
                    >
                      Resume
                    </button>
                  ) : (
                    <button
                      onClick={handleTakeOver}
                      className="px-2 md:px-3 py-1.5 text-[10px] md:text-xs font-black uppercase bg-[#FFC900] text-black border-2 border-black hover:-translate-y-px transition-transform shadow-[2px_2px_0px_#000] active:translate-y-0 active:shadow-none"
                      data-testid="button-take-over"
                    >
                      Take Over
                    </button>
                  )}
                </div>
              </div>

              {activeConv?.botFailure?.unresolved === true && (
                <div className="flex-none border-b-2 border-[#B83227] bg-[#FFF0F0] p-3 text-xs text-[#82251F]" role="alert" data-testid={`alert-bot-failure-${activeConv.id}`}>
                  <div className="font-black uppercase">Bot needs review</div>
                  <p className="mt-1 font-semibold" data-testid={`text-bot-failure-reason-${activeConv.id}`}>
                    {botFailureDescription(activeConv.botFailure.reason)}
                    {activeConv.botFailure.atMs > 0 && ` · ${formatTime(activeConv.botFailure.atMs)}`}
                  </p>
                  <p className="mt-1">Review the customer message and booking before responding. Marking reviewed does not retry the bot or resume a staff takeover.</p>
                  {reviewError?.conversationId === activeConv.id && reviewError.failureId === activeConv.botFailure.id && (
                    <p className="mt-2 font-bold" data-testid={`error-bot-failure-${activeConv.id}`}>{reviewError.message}</p>
                  )}
                  <button
                    type="button"
                    onClick={() => handleAcknowledgeFailure(activeConv.id, activeConv.botFailure!.id)}
                    disabled={!!reviewingFailure}
                    className="mt-2 border-2 border-black bg-white px-3 py-1.5 font-black uppercase text-black shadow-[2px_2px_0px_#000] disabled:opacity-50"
                    data-testid={`button-ack-bot-failure-${activeConv.id}`}
                  >
                    {reviewingFailure === activeConv.botFailure.id ? "Marking reviewed…" : "Mark reviewed"}
                  </button>
                </div>
              )}

              {moveMode && (
                <div className="flex-none border-b-2 border-black bg-[#E0D6FF] p-2 text-xs flex flex-wrap items-center gap-2" data-testid="panel-move-messages">
                  <span className="font-black">{selectedMsgs.size} selected.</span>
                  <span className="font-bold">Moves only the selected messages. History is kept and the bot is not resumed.</span>
                  {(["club", "academy"] as InboxWorkspace[]).map(target => (
                    <button key={target} type="button" disabled={moving || selectedMsgs.size === 0}
                      onClick={() => void handleMoveMessages(target)}
                      className="border-2 border-black bg-white px-2 py-1 font-black uppercase shadow-[2px_2px_0px_#000] disabled:opacity-50"
                      data-testid={`button-move-to-${target}`}>
                      {moving ? "Moving…" : `Move to ${target === "club" ? "Club" : "Academy"}`}
                    </button>
                  ))}
                  {moveError && <span role="alert" className="basis-full font-bold text-[#B83227]" data-testid="error-move">{moveError}</span>}
                </div>
              )}

              {academy && showDetails && (
                <div className="xl:hidden flex-1 min-h-0 overflow-y-auto bg-white">
                  <AcademyLeadDetails key={`m-${panelKey}`} phone={activePhone} isCurrent={panelGuard} />
                </div>
              )}

              {/* Messages Area */}
              <div
                className={`${academy && showDetails ? "hidden xl:flex" : "flex"} flex-1 min-h-0 overflow-x-hidden overflow-y-auto p-3 md:p-4 flex-col gap-3 bg-[#FAFAFA]`}
                ref={messagesContainerRef}
                style={{ WebkitOverflowScrolling: "touch", overflowAnchor: "none" }}
              >
                {msgError && (
                  <div className="mx-auto p-2 text-xs font-bold text-[#B83227] bg-[#FFF0F0] border-2 border-[#B83227]" data-testid="error-messages">
                    {msgError}
                  </div>
                )}
                {msgLoading && messages.length === 0 && !msgError && (
                  <div className="mx-auto text-xs font-bold text-gray-500" data-testid="status-messages-loading">
                    Loading messages…
                  </div>
                )}
                {hasMoreMsg && viewMessages.length === 0 && !msgLoading && (
                  <div className="mx-auto text-xs font-bold text-gray-500" data-testid="status-messages-partial">No messages for this inbox in the loaded pages. Load previous to check older history.</div>
                )}
                {hasMoreMsg && (
                  <button
                    onClick={loadMoreMessages}
                    disabled={msgLoading}
                    className="mx-auto px-4 py-2 text-xs font-bold bg-white border-2 border-black min-h-[40px] shadow-[2px_2px_0px_#000]"
                    data-testid="button-load-more-messages"
                  >
                    {msgLoading ? "Loading..." : "Load Previous"}
                  </button>
                )}

                {viewMessages.map((m, i) => {
                  const isOut = m.direction === "outbound";
                  const showSender = isOut && (m.senderType === "bot" || m.senderType === "staff");

                  // Simple Date divider
                    const prevDate = i > 0 ? new Date(viewMessages[i-1].createdAtMs).toDateString() : null;
                  const currDate = new Date(m.createdAtMs).toDateString();
                  const showDate = prevDate !== currDate;

                  return (
                    <React.Fragment key={m.id}>
                      {showDate && (
                        <div className="text-center my-2">
                          <span className="text-[10px] font-black uppercase bg-gray-200 px-2 py-1 rounded border border-gray-300 text-gray-600">
                            {currDate}
                          </span>
                        </div>
                      )}
                      <div className={`flex min-w-0 flex-col max-w-[90%] md:max-w-[75%] ${isOut ? "self-end items-end" : "self-start items-start"}`}>
                        {(moveMode || (m.workspace && m.workspace !== workspace)) && (
                          <div className="flex items-center gap-1 mb-0.5">
                            {moveMode && (
                              <input type="checkbox" checked={selectedMsgs.has(m.id)} aria-label="Select message to move"
                                onChange={e => setSelectedMsgs(prev => { const n = new Set(prev); if (e.target.checked) n.add(m.id); else n.delete(m.id); return n; })}
                                className="h-4 w-4 accent-black" data-testid={`checkbox-move-${m.id}`} />
                            )}
                            {m.workspace && (moveMode || m.workspace !== workspace) && (
                              <span className={`border border-black px-1 text-[9px] font-black uppercase ${m.workspace === "review" ? "bg-[#E0D6FF]" : "bg-white"}`} data-testid={`label-workspace-${m.id}`}>{MSG_WS_LABEL[m.workspace] || m.workspace}</span>
                            )}
                          </div>
                        )}

                        {showSender && (
                          <div className="text-[10px] font-bold text-gray-500 mb-0.5 px-1 uppercase">
                            {m.senderType === "bot" ? "HOD BOT" : `${m.staffName || "Staff"}`}
                          </div>
                        )}

                        <div
                          className={`max-w-full break-words [overflow-wrap:anywhere] p-2 md:p-3 text-xs md:text-sm font-medium whitespace-pre-wrap relative ${
                            isOut ? "bg-[#DCF8C6] border-2 border-[#128C7E]" : "bg-white border-2 border-black"
                          }`}
                          style={{ boxShadow: isOut ? "2px 2px 0px #128C7E" : "2px 2px 0px #000" }}
                        >
                          {(m.type === "image" || m.type === "document") && (
                            <div
                              className="mb-2 min-w-0 w-full max-w-[240px] border-2 border-black bg-white p-2"
                              data-testid={`card-attachment-${m.id}`}
                            >
                              <div className="font-black text-xs md:text-sm">
                                {m.type === "image" ? "🖼️ Image" : "📄 Document"}
                              </div>
                              <div className="mt-1 break-all text-[10px] md:text-xs font-bold">{m.filename || "Attachment"}</div>
                              <div className="text-[9px] md:text-[10px] text-gray-600">
                                {[m.mimeType, typeof m.byteSize === "number" ? formatBytes(m.byteSize) : ""].filter(Boolean).join(" · ")}
                              </div>
                            </div>
                          )}
                          {(m.text || m.caption) && <div data-testid={`text-message-${m.id}`}>{m.text || m.caption}</div>}

                          <div className="flex items-center gap-1 justify-end mt-1 opacity-70">
                            <span className="text-[9px] font-bold">
                              {formatTime(m.createdAtMs)}
                            </span>
                            {isOut && (
                              <span className="text-[9px] uppercase font-bold tracking-tight">
                                {m.status === "failed" ? "FAILED"
                                 : m.status === "read" ? "READ"
                                 : m.status === "delivered" ? "DELIVERED"
                                 : m.status === "sent" ? "SENT"
                                 : "PENDING"}
                              </span>
                            )}
                          </div>
                        </div>

                        {m.status === "failed" && m.errorCode && (
                          <div className="text-[10px] font-bold text-[#B83227] mt-0.5 max-w-full text-right">
                            Failed: {m.errorCode}
                          </div>
                        )}

                      </div>
                    </React.Fragment>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>

              {blocked ? (
                <div className="flex-shrink-0 border-t-2 border-black bg-[#D9D9D2] p-3 text-xs font-bold" data-testid="status-composer-blocked">
                  This person opted out of HOD DJ Academy messages. Replies and templates are disabled. Do not contact them from another number.
                </div>
              ) : windowClosed ? (
                <div className="flex-shrink-0 border-t-2 border-black bg-white p-3 text-xs flex flex-col gap-2 max-h-[70%] overflow-y-auto" data-testid="status-window-closed">
                  <p className="font-bold">The 24-hour reply window is closed, so a normal message cannot be sent. Reading your message, opening the waitlist link or submitting the website form does not reopen it. The customer needs to reply on WhatsApp.</p>
                  {academy
                    ? <AcademyTemplateFollowUp key={`t-${panelKey}`} phone={activePhone} defaultName={activeConv?.profileName || ""} isCurrent={panelGuard} onSent={() => void handleManualRefresh()} />
                    : <p className="font-bold">Wait for the customer to message again.</p>}
                </div>
              ) : (
              /* Input Area */
              <div className="flex-shrink-0 max-h-[calc(var(--messaging-visible-height,100dvh)-56px)] overflow-visible p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:p-4 border-t-2 border-black bg-white flex flex-col gap-2">
                <div className="max-h-20 shrink overflow-y-auto flex flex-col gap-2">
                  {sendError && (
                    <div className="p-2 text-xs font-bold text-[#B83227] bg-[#FFF0F0] border-2 border-[#B83227]" data-testid="error-send">
                      {sendError}
                    </div>
                  )}

                  {activeConv && !activeConv.botPaused && (
                    <div className="text-[10px] md:text-xs font-bold text-[#856404] bg-[#FFFBEB] p-2 border-2 border-[#F2C744]">
                      WARNING: Bot is currently active. Sending a message will automatically pause the bot (Take Over).
                    </div>
                  )}

                  {attachment && (
                    <div className="flex items-center justify-between gap-2 border-2 border-black bg-[#F4F4F0] p-2 shadow-[2px_2px_0px_#000]" data-testid="status-selected-attachment">
                      <div className="min-w-0 text-[10px] md:text-xs font-bold">
                        <div className="truncate">{attachment.file.name}</div>
                        <div className="text-gray-600 truncate">{attachment.mimeType} · {formatBytes(attachment.file.size)}</div>
                      </div>
                      <button
                        type="button"
                        onClick={removeAttachment}
                        disabled={sending}
                        className="text-[10px] md:text-xs font-black uppercase text-[#B83227] p-1 hover:bg-[#FFF0F0] transition-colors"
                        data-testid="button-remove-attachment"
                      >
                        Remove
                      </button>
                    </div>
                  )}
                </div>

                <div className="flex min-w-0 gap-2 md:gap-3 items-end">
                  <div className="relative flex-shrink-0">
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); setPlusMenuOpen(open => !open); }}
                      disabled={sending}
                      aria-label="Add attachment or emoji"
                      className="w-12 h-12 md:w-14 md:h-14 border-2 border-black bg-white text-xl md:text-2xl font-black flex items-center justify-center hover:bg-[#F4F4F0] active:bg-gray-200 transition-colors shadow-[2px_2px_0px_#000] z-10"
                      data-testid="button-plus-menu"
                    >
                      +
                    </button>
                    {plusMenuOpen && (
                      <div
                        className="absolute bottom-full left-0 mb-3 w-[260px] md:w-[320px] border-2 border-black bg-white shadow-[4px_4px_0px_#000] z-30 flex flex-col"
                        onClick={e => e.stopPropagation()}
                      >
                        <button
                          className="flex items-center gap-3 p-3 md:p-4 border-b-2 border-black hover:bg-[#FF90E8] font-black text-xs md:text-sm uppercase transition-colors"
                          onClick={() => { setPlusMenuOpen(false); fileInputRef.current?.click(); }}
                        >
                          <span className="text-lg">📎</span> Attach File / Image
                        </button>

                        <div className="p-3 bg-[#FAFAFA]">
                          <div className="text-[10px] md:text-xs font-black uppercase text-gray-500 mb-2">Quick Emojis</div>
                          <div className="grid grid-cols-6 gap-1 md:gap-2">
                            {EMOJIS.map((emoji, index) => (
                              <button
                                type="button"
                                key={`${emoji}-${index}`}
                                onClick={() => insertEmoji(emoji)}
                                className="h-10 md:h-12 text-xl hover:bg-white flex items-center justify-center border-2 border-transparent hover:border-black rounded transition-all hover:-translate-y-px hover:shadow-[2px_2px_0px_#000]"
                                data-testid={`button-emoji-${index}`}
                              >
                                {emoji}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}
                    <input
                      ref={fileInputRef}
                      type="file"
                      className="hidden"
                      accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                      onChange={event => handleFileSelection(event.target.files?.[0])}
                      disabled={sending}
                      data-testid="input-attachment"
                    />
                  </div>

                  <textarea
                    ref={textareaRef}
                    value={draft}
                    onChange={e => {
                      setDraft(e.target.value);
                      pendingRequestKeyRef.current = null;
                    }}
                    onKeyDown={e => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        handleSend();
                      }
                    }}
                    disabled={sending}
                    placeholder="Type a message..."
                    className="flex-1 min-w-0 resize-none border-2 border-black p-3 md:p-4 text-sm md:text-base font-medium focus:outline-none focus:ring-2 focus:ring-[#FF90E8] min-h-[48px] md:min-h-[56px] max-h-[160px] shadow-[2px_2px_0px_#000]"
                    rows={1}
                    maxLength={attachment ? 1024 : 4096}
                    data-testid="input-whatsapp-message"
                  />

                  <button
                    onClick={handleSend}
                    disabled={sending || (!draft.trim() && !attachment)}
                    className="h-12 md:h-14 px-4 md:px-6 text-xs md:text-sm font-black uppercase border-2 border-black transition-all flex items-center justify-center flex-shrink-0"
                    style={{
                      background: sending ? "#ddd" : (!draft.trim() && !attachment) ? "#FAFAFA" : "#FF90E8",
                      boxShadow: (!draft.trim() && !attachment || sending) ? "none" : "3px 3px 0px #000",
                      transform: (!draft.trim() && !attachment || sending) ? "none" : "translate(-3px, -3px)",
                      color: (!draft.trim() && !attachment || sending) ? "#aaa" : "#000",
                    }}
                    data-testid="button-send-whatsapp"
                  >
                    {sending ? "..." : "Send"}
                  </button>
                </div>
                {academy && !!closesAtMs && (
                  <p className="text-[10px] font-bold text-gray-600" data-testid="text-window-closes">Reply window closes {formatTime(closesAtMs)}.</p>
                )}
              </div>
              )}
            </>
          )}
        </div>
        {academy && viewActiveThreadId && (
          <aside className="hidden xl:flex w-72 shrink-0 flex-col border-l-2 border-black bg-[#F4F4F0] overflow-y-auto" data-testid="aside-lead-details">
            <AcademyLeadDetails key={`d-${panelKey}`} phone={activePhone} isCurrent={panelGuard} />
          </aside>
        )}
      </div>
    </div>
  );
}
