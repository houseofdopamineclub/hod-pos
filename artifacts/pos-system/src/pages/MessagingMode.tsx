import { useState, useEffect } from "react";
import { useLocation } from "wouter";
import { useStaff } from "@/lib/staff-context";
import { canAccessBossMode } from "@/lib/mode-access";
import WhatsAppInboxPage from "./WhatsAppInboxPage";
import DmEnquiriesPage from "./DmEnquiriesPage";

const SHADOW_MD = "3px 3px 0px #000";
const SHADOW_LG = "4px 4px 0px #000";
const BOX: React.CSSProperties = { border: "2px solid #000", background: "#fff" };

export default function MessagingMode() {
  const { currentStaff, logout } = useStaff();
  const [, setLocation] = useLocation();
  const [tab, setTab] = useState<"whatsapp-inbox" | "dm-enquiries">("whatsapp-inbox");

  useEffect(() => {
    if (currentStaff && !canAccessBossMode(currentStaff)) {
      setLocation("/");
    }
  }, [currentStaff, setLocation]);

  if (!currentStaff) return null;
  if (!canAccessBossMode(currentStaff)) return null;

  return (
    <div className="min-h-screen bg-[#F4F4F0] text-black flex flex-col font-sans">
      <div className="flex-none p-4 pb-0 bg-[#F4F4F0] border-b-2 border-black sticky top-0 z-40">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
          <div className="flex items-center gap-4">
            <button onClick={() => setLocation("/")} className="px-3 py-1 text-sm font-black uppercase transition-transform hover:-translate-y-px active:translate-y-0 focus:outline-none" style={{ ...BOX, boxShadow: SHADOW_MD }}>
              ← Back
            </button>
            <h1 className="text-xl font-black uppercase">Messaging</h1>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm font-bold uppercase tracking-wider">{currentStaff.name}</span>
            <button onClick={() => logout()} className="px-3 py-1 text-xs font-black uppercase transition-transform hover:-translate-y-px active:translate-y-0 focus:outline-none" style={{ ...BOX, boxShadow: SHADOW_MD }}>
              Log Out
            </button>
          </div>
        </div>
        
        <div className="flex gap-2 overflow-x-auto pb-4" style={{ msOverflowStyle: "none", scrollbarWidth: "none" }}>
          {[
            { id: "whatsapp-inbox", label: "WhatsApp Inbox" },
            { id: "dm-enquiries", label: "DM Enquiries" },
          ].map(t => (
            <button key={t.id} onClick={() => setTab(t.id as any)} className="px-4 py-2 text-sm font-black uppercase whitespace-nowrap transition-transform active:translate-y-0 focus:outline-none"
              style={{
                ...BOX,
                background: tab === t.id ? "#FF90E8" : "#fff",
                boxShadow: tab === t.id ? SHADOW_LG : "2px 2px 0px #000",
                transform: tab === t.id ? "translate(-2px, -2px)" : "none",
                cursor: "pointer"
              }}>
              {t.label}
            </button>
          ))}
        </div>
      </div>
      
      <div className="flex-1 p-4 lg:p-6 overflow-x-hidden">
        {tab === "whatsapp-inbox" && <WhatsAppInboxPage />}
        {tab === "dm-enquiries" && <DmEnquiriesPage />}
      </div>
    </div>
  );
}
