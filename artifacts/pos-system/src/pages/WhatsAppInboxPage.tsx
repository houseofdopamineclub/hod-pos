import React, { useEffect, useState, useRef } from "react";
import {
  serverFetchWhatsAppConversations,
  serverFetchWhatsAppMessages,
  serverSendWhatsAppInboxReply,
  serverTakeOverWhatsAppConversation,
  serverResumeWhatsAppBot,
  serverMarkWhatsAppConversationRead,
  type WhatsAppInboxConversation,
  type WhatsAppInboxMessage,
  type WhatsAppInboxCursor,
} from "@/lib/staff-auth";

const SHADOW_SM = "2px 2px 0px #000";
const SHADOW_MD = "3px 3px 0px #000";
const SHADOW_LG = "4px 4px 0px #000";
const BOX: React.CSSProperties = { border: "2px solid #000", background: "#fff" };
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const ATTACHMENT_MIMES: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
};
const EMOJIS = ["😀", "😂", "😊", "😍", "🙏", "👍", "🎉", "❤️", "✅", "📍", "📞", "🍻", "🥂", "🔥", "✨", "👋"];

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

function formatTime(ms: number) {
  if (!ms) return "";
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString("en-IN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function WhatsAppInboxPage() {
  const [conversations, setConversations] = useState<WhatsAppInboxConversation[]>([]);
  const [convCursor, setConvCursor] = useState<WhatsAppInboxCursor | null>(null);
  const [hasMoreConv, setHasMoreConv] = useState(false);
  const [convLoading, setConvLoading] = useState(false);
  
  const [search, setSearch] = useState("");

  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<WhatsAppInboxMessage[]>([]);
  const [msgCursor, setMsgCursor] = useState<WhatsAppInboxCursor | null>(null);
  const [hasMoreMsg, setHasMoreMsg] = useState(false);
  const [msgLoading, setMsgLoading] = useState(false);

  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [attachment, setAttachment] = useState<{ file: File; mimeType: string } | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);

  const [lastSync, setLastSync] = useState<Date>(new Date());
  
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isFirstLoadRef = useRef(true);
  const pendingMarkReadRef = useRef<Set<string>>(new Set());
  
  // Guard against in-flight network requests overwriting a newly selected thread
  const activeThreadReqGenRef = useRef<number>(0);
  
  // Idempotency key for manual replies
  const pendingRequestKeyRef = useRef<{ payload: string, key: `${string}-${string}-${string}-${string}-${string}` } | null>(null);
  
  // Poll suppression flag
  const isPollingRef = useRef(false);

  const loadConvs = async (cursor: WhatsAppInboxCursor | null, append: boolean) => {
    try {
      const res = await serverFetchWhatsAppConversations(cursor, 30);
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
      setConvCursor(res.nextCursor);
      setHasMoreConv(!!res.nextCursor);
      setLastSync(new Date());
    } catch (e) {
      console.error("Failed to load conversations", e);
    }
  };

  const loadMsgs = async (threadId: string, reqGen: number, cursor: WhatsAppInboxCursor | null, append: boolean) => {
    try {
      const res = await serverFetchWhatsAppMessages(threadId, cursor, 50);
      if (activeThreadReqGenRef.current !== reqGen) return; // Stale request guard
      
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
      console.error("Failed to load messages", e);
    }
  };

  useEffect(() => {
    let alive = true;
    
    setConvLoading(true);
    loadConvs(null, false).finally(() => {
      if (alive) setConvLoading(false);
    });

    const pollInterval = setInterval(async () => {
      if (!alive || document.hidden || isPollingRef.current) return;
      isPollingRef.current = true;
      try {
        await loadConvs(null, true);
        if (activeThreadId) {
          await loadMsgs(activeThreadId, activeThreadReqGenRef.current, null, false);
        }
      } finally {
        isPollingRef.current = false;
      }
    }, 30000); // 30s polling interval

    return () => {
      alive = false;
      clearInterval(pollInterval);
    };
  }, [activeThreadId]);

  const handleManualRefresh = async () => {
    setConvLoading(true);
    await loadConvs(null, false);
    if (activeThreadId) {
      setMsgLoading(true);
      await loadMsgs(activeThreadId, activeThreadReqGenRef.current, null, false);
      setMsgLoading(false);
    }
    setConvLoading(false);
  };

  // Handle active thread change
  const handleSelectThread = (threadId: string) => {
    if (activeThreadId === threadId) return;
    activeThreadReqGenRef.current += 1;
    const reqGen = activeThreadReqGenRef.current;
    
    setActiveThreadId(threadId);
    setMessages([]);
    setMsgCursor(null);
    setHasMoreMsg(false);
    setDraft("");
    setAttachment(null);
    setEmojiOpen(false);
    pendingRequestKeyRef.current = null;
    if (fileInputRef.current) fileInputRef.current.value = "";
    setSendError("");
    isFirstLoadRef.current = true;
    
    // Immediately load messages for the selected thread
    setMsgLoading(true);
    loadMsgs(threadId, reqGen, null, false).finally(() => {
      if (activeThreadReqGenRef.current === reqGen) {
        setMsgLoading(false);
      }
    });
    
    const conv = conversations.find(c => c.id === threadId);
    if (conv && conv.unreadCount > 0 && !pendingMarkReadRef.current.has(threadId)) {
      pendingMarkReadRef.current.add(threadId);
      serverMarkWhatsAppConversationRead(threadId).then(() => {
        setConversations(prev => prev.map(c => c.id === threadId ? { ...c, unreadCount: 0 } : c));
      }).catch(e => console.error("Failed to mark read", e));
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

    try {
      const encodedAttachment = attachment ? {
        filename: attachment.file.name,
        mimeType: attachment.mimeType,
        base64: await fileToBase64(attachment.file),
      } : undefined;
      await serverSendWhatsAppInboxReply(activeThreadId, text, currentReqKey, encodedAttachment);
      
      if (activeThreadReqGenRef.current !== currentReqGen) return; // Thread changed
      
      setDraft("");
      setAttachment(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      pendingRequestKeyRef.current = null;
      
      // Optimistically reload messages after brief delay
      setTimeout(() => {
        if (activeThreadReqGenRef.current !== currentReqGen) return;
        serverFetchWhatsAppMessages(activeThreadId, null, 50).then(res => {
          if (activeThreadReqGenRef.current === currentReqGen) {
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
      setSendError(e.message || "Failed to send message");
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
    setEmojiOpen(false);
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  };

  const handleTakeOver = async () => {
    if (!activeThreadId) return;
    try {
      await serverTakeOverWhatsAppConversation(activeThreadId);
      setConversations(prev => prev.map(c => c.id === activeThreadId ? { ...c, botPaused: true } : c));
    } catch (e: any) {
      alert(e.message || "Failed to take over");
    }
  };

  const handleResumeBot = async () => {
    if (!activeThreadId) return;
    try {
      await serverResumeWhatsAppBot(activeThreadId);
      setConversations(prev => prev.map(c => c.id === activeThreadId ? { ...c, botPaused: false } : c));
    } catch (e: any) {
      alert(e.message || "Failed to resume bot");
    }
  };

  const loadMoreMessages = async () => {
    if (!activeThreadId || !msgCursor || msgLoading) return;
    const reqGen = activeThreadReqGenRef.current;
    setMsgLoading(true);
    try {
      const res = await serverFetchWhatsAppMessages(activeThreadId, msgCursor, 50);
      if (activeThreadReqGenRef.current !== reqGen) return; // Thread changed
      setMessages(prev => {
        const merged = [...res.data.reverse(), ...prev];
        return merged.filter((m, i, self) => i === self.findIndex(x => x.id === m.id));
      });
      setMsgCursor(res.nextCursor);
      setHasMoreMsg(!!res.nextCursor);
    } catch (e) {
      console.error(e);
    } finally {
      if (activeThreadReqGenRef.current === reqGen) setMsgLoading(false);
    }
  };

  const loadMoreConversations = async () => {
    if (!convCursor || convLoading) return;
    setConvLoading(true);
    try {
      const res = await serverFetchWhatsAppConversations(convCursor, 30);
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
      setConvCursor(res.nextCursor);
      setHasMoreConv(!!res.nextCursor);
    } catch (e) {
      console.error(e);
    } finally {
      setConvLoading(false);
    }
  };

  const activeConv = conversations.find(c => c.id === activeThreadId);

  const displayedConversations = conversations.filter(c => {
    if (!search) return true;
    const term = search.toLowerCase();
    return (c.profileName || "").toLowerCase().includes(term) || (c.phone || "").toLowerCase().includes(term);
  });

  return (
    <div className="flex flex-col h-[calc(100vh-140px)] w-full max-w-7xl mx-auto" style={{ ...BOX, boxShadow: SHADOW_LG }}>
      
      {/* Header Diagnostics */}
      <div className="flex items-center justify-between p-3 border-b-2 border-black bg-[#F4F4F0]">
        <div className="flex items-center gap-3">
          <div className="font-black uppercase text-lg">Inbox Cockpit</div>
          <div className="text-xs font-bold bg-white px-2 py-1 border-2 border-black">
            {conversations.length} Threads Loaded
          </div>
          {activeThreadId && (
            <div className="text-xs font-bold bg-white px-2 py-1 border-2 border-black">
              {messages.length} Msgs Loaded
            </div>
          )}
          <button 
            onClick={handleManualRefresh}
            disabled={convLoading || msgLoading}
            className="text-xs font-black uppercase bg-[#23A094] text-white px-3 py-1 border-2 border-black hover:-translate-y-px transition-transform"
            style={{ boxShadow: "2px 2px 0px #000" }}
          >
            {convLoading || msgLoading ? "Refreshing..." : "Refresh"}
          </button>
        </div>
        <div className="text-xs font-bold" style={{ color: "#555" }}>
          Last sync: {lastSync.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* Left Sidebar - Conversations */}
        <div className="w-80 flex flex-col border-r-2 border-black bg-[#FAFAFA]">
          <div className="p-3 border-b-2 border-black bg-white">
            <input 
              type="text"
              placeholder="Search phone or name..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="w-full p-2 text-sm font-bold border-2 border-black focus:outline-none focus:ring-2 focus:ring-[#FF90E8]"
            />
          </div>
          <div className="flex-1 overflow-y-auto">
            {displayedConversations.length === 0 && !convLoading && (
              <div className="p-4 text-center text-sm font-bold text-gray-500">No conversations found.</div>
            )}
            {displayedConversations.map(c => {
              const isActive = c.id === activeThreadId;
              return (
                <div 
                  key={c.id} 
                  onClick={() => handleSelectThread(c.id)}
                  className="p-3 border-b-2 border-black cursor-pointer transition-colors relative"
                  style={{ 
                    background: isActive ? "#FF90E8" : c.unreadCount > 0 ? "#fff" : "#FAFAFA",
                  }}
                >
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
                      <div className="bg-[#B83227] text-white text-[10px] font-black px-1.5 py-0.5 border border-black min-w-[20px] text-center">
                        {c.unreadCount}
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
                className="w-full p-3 text-xs font-black uppercase bg-[#F4F4F0] border-b-2 border-black hover:bg-[#EAEAEA]"
              >
                {convLoading ? "Loading..." : "Load More"}
              </button>
            )}
          </div>
        </div>

        {/* Right Pane - Messages */}
        <div className="flex-1 flex flex-col bg-white relative">
          {!activeThreadId ? (
            <div className="flex-1 flex items-center justify-center text-sm font-bold text-gray-400">
              Select a conversation to view messages.
            </div>
          ) : (
            <>
              {/* Thread Header */}
              <div className="p-3 border-b-2 border-black bg-[#F4F4F0] flex justify-between items-center z-10 shadow-sm">
                <div>
                  <div className="font-black text-lg">{activeConv?.profileName || activeConv?.phone}</div>
                  <div className="text-xs font-bold text-gray-600">{activeConv?.phone}</div>
                </div>
                <div>
                  {activeConv?.botPaused ? (
                    <button 
                      onClick={handleResumeBot}
                      className="px-3 py-1.5 text-xs font-black uppercase bg-[#23A094] text-white border-2 border-black hover:-translate-y-px transition-transform"
                      style={{ boxShadow: "2px 2px 0px #000" }}
                    >
                      Resume Bot
                    </button>
                  ) : (
                    <button 
                      onClick={handleTakeOver}
                      className="px-3 py-1.5 text-xs font-black uppercase bg-[#FFC900] text-black border-2 border-black hover:-translate-y-px transition-transform"
                      style={{ boxShadow: "2px 2px 0px #000" }}
                    >
                      Take Over
                    </button>
                  )}
                </div>
              </div>

              {/* Messages Area */}
              <div 
                className="flex-1 overflow-y-auto p-4 flex flex-col gap-3 bg-[#FAFAFA]" 
                ref={messagesContainerRef}
              >
                {hasMoreMsg && (
                  <button 
                    onClick={loadMoreMessages}
                    disabled={msgLoading}
                    className="mx-auto px-4 py-1 text-xs font-bold bg-white border-2 border-black"
                  >
                    {msgLoading ? "Loading..." : "Load Previous"}
                  </button>
                )}
                
                {messages.map((m, i) => {
                  const isOut = m.direction === "outbound";
                  const showSender = isOut && (m.senderType === "bot" || m.senderType === "staff");
                  
                  // Simple Date divider
                  const prevDate = i > 0 ? new Date(messages[i-1].createdAtMs).toDateString() : null;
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
                      <div className={`flex flex-col max-w-[75%] ${isOut ? "self-end items-end" : "self-start items-start"}`}>
                        
                        {showSender && (
                          <div className="text-[10px] font-bold text-gray-500 mb-0.5 px-1 uppercase">
                            {m.senderType === "bot" ? "HOD BOT" : `${m.staffName || "Staff"}`}
                          </div>
                        )}
                        
                        <div 
                          className={`p-3 text-sm font-medium whitespace-pre-wrap relative ${
                            isOut ? "bg-[#DCF8C6] border-2 border-[#128C7E]" : "bg-white border-2 border-black"
                          }`}
                          style={{ boxShadow: isOut ? "2px 2px 0px #128C7E" : "2px 2px 0px #000" }}
                        >
                          {(m.type === "image" || m.type === "document") && (
                            <div
                              className="mb-2 min-w-[220px] border-2 border-black bg-white p-2"
                              data-testid={`card-attachment-${m.id}`}
                            >
                              <div className="font-black">
                                {m.type === "image" ? "🖼️ Image" : "📄 Document"}
                              </div>
                              <div className="mt-1 break-all text-xs font-bold">{m.filename || "Attachment"}</div>
                              <div className="text-[10px] text-gray-600">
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
                              <span className="text-[10px] uppercase font-bold tracking-tight">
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

              {/* Input Area */}
              <div className="p-3 border-t-2 border-black bg-white flex flex-col gap-2">
                {sendError && (
                  <div className="p-2 text-xs font-bold text-[#B83227] bg-[#FFF0F0] border-2 border-[#B83227]">
                    {sendError}
                  </div>
                )}
                
                {activeConv && !activeConv.botPaused && (
                  <div className="text-xs font-bold text-[#856404] bg-[#FFFBEB] p-2 border-2 border-[#F2C744]">
                    WARNING: Bot is currently active. Sending a message will automatically pause the bot (Take Over).
                  </div>
                )}
                
                {attachment && (
                  <div className="flex items-center justify-between gap-3 border-2 border-black bg-[#F4F4F0] p-2" data-testid="status-selected-attachment">
                    <div className="min-w-0 text-xs font-bold">
                      <div className="truncate">{attachment.file.name}</div>
                      <div className="text-gray-600">{attachment.mimeType} · {formatBytes(attachment.file.size)}</div>
                    </div>
                    <button
                      type="button"
                      onClick={removeAttachment}
                      disabled={sending}
                      className="text-xs font-black uppercase text-[#B83227]"
                      data-testid="button-remove-attachment"
                    >
                      Remove
                    </button>
                  </div>
                )}

                <div className="flex gap-2 items-stretch">
                  <div className="relative flex gap-1">
                    <button
                      type="button"
                      onClick={() => setEmojiOpen(open => !open)}
                      disabled={sending}
                      aria-label="Choose emoji"
                      className="w-10 border-2 border-black bg-white text-lg font-black"
                      data-testid="button-emoji-picker"
                    >
                      😊
                    </button>
                    {emojiOpen && (
                      <div className="absolute bottom-full left-0 z-20 mb-2 grid w-48 grid-cols-4 gap-1 border-2 border-black bg-white p-2" style={{ boxShadow: SHADOW_MD }}>
                        {EMOJIS.map((emoji, index) => (
                          <button
                            type="button"
                            key={`${emoji}-${index}`}
                            onClick={() => insertEmoji(emoji)}
                            className="h-8 text-lg hover:bg-[#FF90E8]"
                            data-testid={`button-emoji-${index}`}
                          >
                            {emoji}
                          </button>
                        ))}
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
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={sending}
                      aria-label="Attach a file"
                      className="w-10 border-2 border-black bg-white text-lg font-black"
                      data-testid="button-attachment"
                    >
                      📎
                    </button>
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
                    placeholder="Type a message... (Enter to send, Shift+Enter for new line)"
                    className="flex-1 p-2 text-sm font-medium resize-none border-2 border-black focus:outline-none focus:ring-2 focus:ring-[#FF90E8]"
                    rows={2}
                    maxLength={attachment ? 1024 : 4096}
                    disabled={sending}
                    data-testid="input-whatsapp-message"
                  />
                  <button 
                    onClick={handleSend}
                    disabled={sending || (!draft.trim() && !attachment)}
                    className="px-6 font-black uppercase text-sm border-2 border-black transition-transform disabled:opacity-50 disabled:cursor-not-allowed"
                    style={{ 
                      background: "#F2C744", 
                      boxShadow: (!sending && (draft.trim() || attachment)) ? "3px 3px 0px #000" : "none",
                      transform: (!sending && (draft.trim() || attachment)) ? "translate(-1px,-1px)" : "none"
                    }}
                    data-testid="button-send-whatsapp"
                  >
                    {sending ? "Sending..." : "Send"}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

    </div>
  );
}
