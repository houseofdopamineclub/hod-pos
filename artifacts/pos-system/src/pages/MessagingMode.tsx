import { useState, useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { useStaff } from "@/lib/staff-context";
import { canAccessBossMode } from "@/lib/mode-access";
import { serverAcknowledgeWhatsAppBotFailure, serverFetchBotInboundFailures, type BotInboundFailure, type WhatsAppInboxCursor } from "@/lib/staff-auth";
import WhatsAppInboxPage from "./WhatsAppInboxPage";
import DmEnquiriesPage from "./DmEnquiriesPage";
import AcademyCampaign, { type AcademyView } from "./AcademyCampaign";
import ClubPromos from "./ClubPromos";
import CallDesk from "./CallDesk";
import { DEFAULT_CAMPAIGN_ID } from "@/lib/academy-campaign";

type Group = "club" | "academy";
type ClubTab = "whatsapp-inbox" | "promos" | "calls" | "dm-enquiries" | "bot-failures";
type AcademyTab = "inbox" | AcademyView;
const CLUB_TABS: { id: ClubTab; label: string }[] = [
  { id: "whatsapp-inbox", label: "Inbox" },
  { id: "promos", label: "Promos" },
  { id: "calls", label: "Call Leads" },
  { id: "dm-enquiries", label: "DM Enquiries" },
  { id: "bot-failures", label: "Bot Failures" },
];
const ACADEMY_TABS: { id: AcademyTab; label: string }[] = [
  { id: "inbox", label: "Inbox" },
  { id: "leads", label: "Leads" },
  { id: "campaigns", label: "Campaigns" },
  { id: "templates", label: "Templates" },
];

const SHADOW_SM = "2px 2px 0px #000";

const FAILURE_REASONS: Record<string, string> = {
  interrupted_unknown_outcome: "Bot interrupted; outcome unknown",
  sender_not_configured: "WhatsApp sender not configured",
  processing_failed: "Bot could not process message",
  send_failed_or_fenced: "Bot could not complete response",
  no_reply_attempted: "Bot did not attempt a reply",
};

function BotFailuresPanel({ onOpenInbox }: { onOpenInbox: (failure: BotInboundFailure) => void }) {
  const { currentStaff } = useStaff();
  const [failures, setFailures] = useState<BotInboundFailure[]>([]);
  const [cursor, setCursor] = useState<WhatsAppInboxCursor | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [acknowledging, setAcknowledging] = useState<string | null>(null);
  const requestRef = useRef(0);
  const mountedRef = useRef(true);
  const staffRef = useRef(currentStaff?.id);
  staffRef.current = currentStaff?.id;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
    };
  }, []);

  const load = async (nextCursor: WhatsAppInboxCursor | null = null) => {
    const request = ++requestRef.current;
    const staffId = currentStaff?.id;
    setLoading(true);
    setError("");
    try {
      const result = await serverFetchBotInboundFailures(nextCursor);
      if (!mountedRef.current || requestRef.current !== request || staffRef.current !== staffId) return;
      setFailures(previous => nextCursor
        ? [...previous, ...result.data.filter(item => !previous.some(old => old.id === item.id))]
        : result.data);
      setCursor(result.nextCursor);
    } catch (e) {
      if (mountedRef.current && requestRef.current === request && staffRef.current === staffId) {
        setError(e instanceof Error ? e.message : "Could not load bot failures.");
      }
    } finally {
      if (mountedRef.current && requestRef.current === request && staffRef.current === staffId) setLoading(false);
    }
  };

  useEffect(() => {
    setFailures([]);
    setCursor(null);
    void load();
  }, [currentStaff?.id]);

  const acknowledge = async (failure: BotInboundFailure) => {
    if (acknowledging) return;
    const staffId = currentStaff?.id;
    setAcknowledging(failure.id);
    setError("");
    try {
      await serverAcknowledgeWhatsAppBotFailure(
        failure.channel === "whatsapp" ? failure.conversationKey : "",
        failure.id,
      );
      if (!mountedRef.current || staffRef.current !== staffId) return;
      setFailures(previous => previous.map(item => item.id === failure.id ? { ...item, unresolved: false } : item));
      // Refresh the authoritative page (and any newly arrived failures).
      await load();
    } catch (e) {
      if (mountedRef.current && staffRef.current === staffId) {
        setError(e instanceof Error ? e.message : "Could not mark failure reviewed.");
      }
    } finally {
      if (mountedRef.current && staffRef.current === staffId) setAcknowledging(null);
    }
  };

  return (
    <div className="flex flex-1 min-h-0 flex-col bg-white md:border-2 md:border-black md:shadow-[4px_4px_0px_#000] max-w-7xl w-full mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-black bg-[#F4F4F0] p-3">
        <div>
          <h2 className="text-sm font-black uppercase">Bot failures · WhatsApp &amp; Instagram</h2>
          <p className="text-xs font-medium">Review the conversation before marking it reviewed. This does not replay a message or resume the bot.</p>
        </div>
        <button type="button" onClick={() => void load()} disabled={loading} className="border-2 border-black bg-[#23A094] px-3 py-1.5 text-xs font-black uppercase text-white disabled:opacity-50" data-testid="button-refresh-bot-failures">Refresh</button>
      </div>
      <div className="flex-1 overflow-y-auto p-3 md:p-4">
        {error && <p role="alert" className="mb-3 border-2 border-[#B83227] bg-[#FFF0F0] p-2 text-xs font-bold text-[#B83227]" data-testid="error-bot-failures">{error}</p>}
        {loading && failures.length === 0 && <p className="text-xs font-bold" data-testid="status-bot-failures-loading">Loading failures…</p>}
        {!loading && failures.length === 0 && !error && <p className="text-xs font-bold" data-testid="status-bot-failures-empty">No bot failures found.</p>}
        <div className="flex flex-col gap-2">
          {failures.map(failure => (
            <div key={failure.id} className={`border-2 border-black p-3 text-xs ${failure.unresolved ? "bg-[#FFF9C4]" : "bg-[#F4F4F0]"}`} data-testid={`card-bot-failure-${failure.id}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-black uppercase" data-testid={`status-bot-failure-${failure.id}`}>{failure.unresolved ? "Needs review" : "Reviewed"}</span>
                <span className="border border-black bg-white px-1 font-black uppercase">{failure.channel === "instagram" ? "Instagram" : "WhatsApp"}</span>
                <span className="font-bold break-all" data-testid={`text-bot-failure-contact-${failure.id}`}>{failure.conversationKey}</span>
                {Number.isFinite(failure.atMs) && <time className="ml-auto font-medium" dateTime={new Date(failure.atMs).toISOString()}>{new Date(failure.atMs).toLocaleString("en-IN")}</time>}
              </div>
              <p className="mt-1 font-semibold" data-testid={`text-bot-failure-reason-${failure.id}`}>{FAILURE_REASONS[failure.reason] || "Bot could not complete this message"}</p>
              {failure.channel === "instagram" && <p className="mt-1 font-medium">Review this conversation in Instagram using the account ID above before marking reviewed.</p>}
              <div className="mt-2 flex flex-wrap gap-2">
                {failure.channel === "whatsapp" && <button type="button" onClick={() => onOpenInbox(failure)} className="border-2 border-black bg-white px-2 py-1 font-black uppercase" data-testid={`button-open-bot-failure-${failure.id}`}>Open WhatsApp thread</button>}
                {failure.unresolved && (
                  <button type="button" onClick={() => void acknowledge(failure)} disabled={!!acknowledging} className="border-2 border-black bg-[#23A094] px-2 py-1 font-black uppercase text-white disabled:opacity-50" data-testid={`button-ack-bot-failure-${failure.id}`}>
                    {acknowledging === failure.id ? "Marking…" : "Mark reviewed"}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
        {cursor && <button type="button" onClick={() => void load(cursor)} disabled={loading} className="mt-3 border-2 border-black bg-white px-3 py-2 text-xs font-black uppercase disabled:opacity-50" data-testid="button-more-bot-failures">Load more</button>}
      </div>
    </div>
  );
}

export default function MessagingMode() {
  const { currentStaff, logout } = useStaff();
  const [, setLocation] = useLocation();
  const initialAcademy = /(^|[#&])workspace=academy(&|$)/.test(window.location.hash);
  const [group, setGroup] = useState<Group>(initialAcademy ? "academy" : "club");
  const [tab, setTab] = useState<ClubTab>("whatsapp-inbox");
  const [aTab, setATab] = useState<AcademyTab>("inbox");
  // Shared so the selected campaign survives Leads / Campaigns / Templates navigation.
  const [campaignId, setCampaignId] = useState(DEFAULT_CAMPAIGN_ID);
  const [templatesFromCampaign, setTemplatesFromCampaign] = useState(false);
  const goAcademy = (t: AcademyTab) => { setGroup("academy"); setATab(t); if (t !== "templates") setTemplatesFromCampaign(false); };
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
      <div className="global-messaging-header flex-none p-2 md:px-3 pb-0 bg-[#F4F4F0] border-b-2 border-black sticky top-0 z-40">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2 md:pr-72">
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

        <div className="flex flex-col gap-2 pb-2">
          <div className="flex gap-2 md:absolute md:top-2 md:right-3" role="tablist" aria-label="Workspace">
            {([["club", "HOD Club"], ["academy", "DJ Academy"]] as [Group, string][]).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={group === id} onClick={() => setGroup(id)}
                className={`px-3 py-1 text-xs font-black uppercase tracking-wider border-2 border-black ${group === id ? (id === "club" ? "bg-[#F2C744]" : "bg-[#FF90E8]") + " shadow-[3px_3px_0px_#000] -translate-x-[2px] -translate-y-[2px]" : "bg-white shadow-[2px_2px_0px_#000]"}`}
                data-testid={`tab-group-${id}`}>{label}</button>
            ))}
          </div>
          <div className="flex gap-2 overflow-x-auto" style={{ msOverflowStyle: "none", scrollbarWidth: "none" }}>
            {group === "club"
              ? CLUB_TABS.map(t => (
                <button key={t.id} onClick={() => setTab(t.id)} aria-pressed={tab === t.id}
                  className={`px-3 py-1 text-[11px] md:text-xs font-black uppercase whitespace-nowrap border-2 border-black ${tab === t.id ? "bg-black text-white" : "bg-white"}`}
                  data-testid={`tab-${t.id}`}>{t.label}</button>
              ))
              : ACADEMY_TABS.map(t => (
                <button key={t.id} onClick={() => goAcademy(t.id)} aria-pressed={aTab === t.id}
                  className={`px-3 py-1 text-[11px] md:text-xs font-black uppercase whitespace-nowrap border-2 border-black ${aTab === t.id ? "bg-black text-white" : "bg-white"}`}
                  data-testid={`tab-academy-${t.id}`}>{t.label}</button>
              ))}
          </div>
        </div>
      </div>

      <div className="flex-1 min-h-0 min-w-0 flex flex-col p-0 md:p-2 overflow-hidden">
        {group === "club" && tab === "whatsapp-inbox" && <WhatsAppInboxPage key="club" workspace="club" />}
        {group === "club" && tab === "promos" && <ClubPromos />}
        {group === "club" && tab === "calls" && <CallDesk key={currentStaff.id} />}
        {group === "club" && tab === "dm-enquiries" && <DmEnquiriesPage />}
        {group === "academy" && aTab === "inbox" && <WhatsAppInboxPage key="academy" workspace="academy" />}
        {group === "academy" && aTab !== "inbox" && <AcademyCampaign
          view={aTab}
          campaignId={campaignId}
          onCampaignChange={setCampaignId}
          onOpenTemplates={() => { setTemplatesFromCampaign(true); setATab("templates"); }}
          onReturnToCampaign={templatesFromCampaign ? () => { setTemplatesFromCampaign(false); setATab("campaigns"); } : undefined}
          onOpenInbox={phone => {
            window.location.hash = `#workspace=academy&thread=${phone}`;
            goAcademy("inbox");
          }} />}
        {group === "club" && tab === "bot-failures" && <BotFailuresPanel onOpenInbox={failure => {
          window.location.hash = `#thread=${failure.conversationKey}`;
          setTab("whatsapp-inbox");
        }} />}
      </div>
    </div>
  );
}
