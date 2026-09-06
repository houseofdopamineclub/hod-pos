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

  const [lastSync, setLastSync] = useState<Date>(new Date());
  
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const isFirstLoadRef = useRef(true);
  const pendingMarkReadRef = useRef<Set<string>>(new Set());
  
  // Guard against in-flight network requests overwriting a newly selected thread
  const activeThreadReqGenRef = useRef<number>(0);
  
  // Idempotency key for manual replies
  const pendingRequestKeyRef = useRef<{ text: string, key: `${string}-${string}-${string}-${string}-${string}` } | null>(null);
  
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
    if (!text || !activeThreadId) return;
    
    setSending(true);
    setSendError("");
    
    // Maintain idempotency key per send attempt
    if (!pendingRequestKeyRef.current || pendingRequestKeyRef.current.text !== text) {
      pendingRequestKeyRef.current = { text, key: crypto.randomUUID() as `${string}-${string}-${string}-${string}-${string}` };
    }
    const currentReqKey = pendingRequestKeyRef.current.key;
    const currentReqGen = activeThreadReqGenRef.current;

    try {
      await serverSendWhatsAppInboxReply(activeThreadId, text, currentReqKey);
      
      if (activeThreadReqGenRef.current !== currentReqGen) return; // Thread changed
      
      setDraft("");
      pendingRequestKeyRef.current = null;
      
      // Optimistically reload messages after brief delay
      setTimeout(() => {
        if (activeThreadReqGenRef.current !== currentReqGen) return;
        serverFetchWhatsAppMessages(activeThreadId, null, 50).then(res => {
          if (activeThreadReqGenRef.current === currentReqGen) {
            setMessages(res.data.reverse());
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
                          {m.text}
                          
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
                
                <div className="flex gap-2">
                  <textarea 
                    value={draft}
                    onChange={e => setDraft(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        handleSend();
                      }
                    }}
                    placeholder="Type a message... (Enter to send, Shift+Enter for new line)"
                    className="flex-1 p-2 text-sm font-medium resize-none border-2 border-black focus:outline-none focus:ring-2 focus:ring-[#FF90E8]"
                    rows={2}
                    disabled={sending}
                  />
                  <button 
                    onClick={handleSend}
                    disabled={sending || !draft.trim()}
                    className="px-6 font-black uppercase text-sm border-2 border-black transition-transform disabled:opacity-50 disabled:cursor-not-allowed"
                    style={{ 
                      background: "#F2C744", 
                      boxShadow: (!sending && draft.trim()) ? "3px 3px 0px #000" : "none",
                      transform: (!sending && draft.trim()) ? "translate(-1px,-1px)" : "none"
                    }}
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
