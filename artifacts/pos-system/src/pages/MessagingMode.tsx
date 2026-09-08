import { useState, useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { useStaff } from "@/lib/staff-context";
import { canAccessBossMode } from "@/lib/mode-access";
import WhatsAppInboxPage from "./WhatsAppInboxPage";
import DmEnquiriesPage from "./DmEnquiriesPage";

const SHADOW_SM = "2px 2px 0px #000";

export default function MessagingMode() {
  const { currentStaff, logout } = useStaff();
  const [, setLocation] = useLocation();
  const [tab, setTab] = useState<"whatsapp-inbox" | "dm-enquiries">("whatsapp-inbox");
  const shellRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (currentStaff && !canAccessBossMode(currentStaff)) {
      setLocation("/");
    }
  }, [currentStaff, setLocation]);

  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;

    // Phones can exceed Tailwind's md breakpoint in landscape. Limit this
    // viewport ownership to touch-first devices so desktop mouse layouts keep
    // their normal 100dvh behavior.
    const mobileQuery = window.matchMedia("(max-width: 767px), (hover: none) and (pointer: coarse)");
    const viewport = window.visualViewport;
    const html = document.documentElement;
    const body = document.body;
    const originalHtmlOverflow = html.style.overflow;
    const originalHtmlOverscroll = html.style.overscrollBehavior;
    const originalBodyOverflow = body.style.overflow;
    const originalBodyOverscroll = body.style.overscrollBehavior;
    let mobileStylesApplied = false;
    let animationFrame = 0;
    const retryTimers = new Set<number>();

    const restoreMobileStyles = () => {
      if (!mobileStylesApplied) return;
      shell.style.removeProperty("position");
      shell.style.removeProperty("top");
      shell.style.removeProperty("left");
      shell.style.removeProperty("width");
      shell.style.removeProperty("height");
      shell.style.removeProperty("--messaging-visible-height");
      html.style.overflow = originalHtmlOverflow;
      html.style.overscrollBehavior = originalHtmlOverscroll;
      body.style.overflow = originalBodyOverflow;
      body.style.overscrollBehavior = originalBodyOverscroll;
      mobileStylesApplied = false;
    };

    const updateVisibleViewport = () => {
      animationFrame = 0;
      if (!mobileQuery.matches) {
        restoreMobileStyles();
        return;
      }

      // 100dvh can continue to describe Chrome's layout viewport while the
      // keyboard covers part of it. Anchor this absolute shell to the actual
      // visual viewport instead, so the document cannot pan the composer away.
      const visibleHeight = viewport?.height || window.innerHeight;
      const visibleWidth = viewport?.width || window.innerWidth;
      const documentTop = window.scrollY + (viewport?.offsetTop || 0);
      const documentLeft = window.scrollX + (viewport?.offsetLeft || 0);

      if (!Number.isFinite(visibleHeight) || visibleHeight <= 0) return;

      if (!mobileStylesApplied) {
        html.style.overflow = "hidden";
        html.style.overscrollBehavior = "none";
        body.style.overflow = "hidden";
        body.style.overscrollBehavior = "none";
        mobileStylesApplied = true;
      }

      shell.style.position = "absolute";
      shell.style.top = `${documentTop}px`;
      shell.style.left = `${documentLeft}px`;
      shell.style.width = `${visibleWidth}px`;
      shell.style.height = `${visibleHeight}px`;
      shell.style.setProperty("--messaging-visible-height", `${visibleHeight}px`);
    };

    const scheduleViewportUpdate = () => {
      if (animationFrame) cancelAnimationFrame(animationFrame);
      animationFrame = requestAnimationFrame(updateVisibleViewport);
    };

    const retryDuringKeyboardTransition = () => {
      scheduleViewportUpdate();
      for (const delay of [100, 300, 600]) {
        const timer = window.setTimeout(() => {
          retryTimers.delete(timer);
          scheduleViewportUpdate();
        }, delay);
        retryTimers.add(timer);
      }
    };

    viewport?.addEventListener("resize", scheduleViewportUpdate);
    viewport?.addEventListener("scroll", scheduleViewportUpdate);
    window.addEventListener("resize", scheduleViewportUpdate);
    window.addEventListener("scroll", scheduleViewportUpdate, { passive: true });
    document.addEventListener("focusin", retryDuringKeyboardTransition);
    document.addEventListener("focusout", retryDuringKeyboardTransition);
    mobileQuery.addEventListener("change", scheduleViewportUpdate);
    updateVisibleViewport();

    return () => {
      viewport?.removeEventListener("resize", scheduleViewportUpdate);
      viewport?.removeEventListener("scroll", scheduleViewportUpdate);
      window.removeEventListener("resize", scheduleViewportUpdate);
      window.removeEventListener("scroll", scheduleViewportUpdate);
      document.removeEventListener("focusin", retryDuringKeyboardTransition);
      document.removeEventListener("focusout", retryDuringKeyboardTransition);
      mobileQuery.removeEventListener("change", scheduleViewportUpdate);
      if (animationFrame) cancelAnimationFrame(animationFrame);
      retryTimers.forEach(timer => window.clearTimeout(timer));
      restoreMobileStyles();
    };
  }, [currentStaff]);

  if (!currentStaff) return null;
  if (!canAccessBossMode(currentStaff)) return null;

  return (
    <div ref={shellRef} className="h-[100dvh] min-h-0 min-w-0 w-full overflow-hidden bg-[#F4F4F0] text-black flex flex-col font-sans">
      <div className="global-messaging-header flex-none p-3 md:p-4 pb-0 bg-[#F4F4F0] border-b-2 border-black sticky top-0 z-40">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3 md:mb-4">
          <div className="flex items-center gap-3">
            <button onClick={() => setLocation("/")} className="px-2 md:px-3 py-1 text-xs md:text-sm font-black uppercase transition-transform hover:-translate-y-px active:translate-y-0 focus:outline-none bg-white" style={{ border: "2px solid #000", boxShadow: SHADOW_SM }} data-testid="button-back-home">
              ← Back
            </button>
            <h1 className="text-lg md:text-xl font-black uppercase">Messaging</h1>
          </div>
          <div className="flex items-center gap-2 md:gap-3">
            <span className="text-xs md:text-sm font-bold uppercase tracking-wider truncate max-w-[120px] md:max-w-none">{currentStaff.name}</span>
            <button onClick={() => logout()} className="px-2 md:px-3 py-1 text-[10px] md:text-xs font-black uppercase transition-transform hover:-translate-y-px active:translate-y-0 focus:outline-none bg-white" style={{ border: "2px solid #000", boxShadow: SHADOW_SM }} data-testid="button-logout">
              Log Out
            </button>
          </div>
        </div>

        <div className="flex gap-2 overflow-x-auto pb-3 md:pb-4" style={{ msOverflowStyle: "none", scrollbarWidth: "none" }}>
          {[
            { id: "whatsapp-inbox", label: "WhatsApp Inbox" },
            { id: "dm-enquiries", label: "DM Enquiries" },
          ].map(t => (
            <button key={t.id} onClick={() => setTab(t.id as any)}
              className={`px-3 md:px-4 py-1.5 md:py-2 text-xs md:text-sm font-black uppercase whitespace-nowrap transition-transform active:translate-y-0 focus:outline-none ${
                tab === t.id
                  ? 'bg-[#FF90E8] shadow-[2px_2px_0px_#000] md:shadow-[3px_3px_0px_#000] -translate-x-[2px] -translate-y-[2px]'
                  : 'bg-white shadow-[2px_2px_0px_#000]'
              }`}
              style={{
                border: "2px solid #000",
                cursor: "pointer"
              }}
              data-testid={`tab-${t.id}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 min-h-0 min-w-0 flex flex-col p-0 md:p-4 lg:p-6 overflow-hidden">
        {tab === "whatsapp-inbox" && <WhatsAppInboxPage />}
        {tab === "dm-enquiries" && <DmEnquiriesPage />}
      </div>
    </div>
  );
}
