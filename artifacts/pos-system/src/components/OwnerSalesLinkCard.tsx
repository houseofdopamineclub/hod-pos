import { useEffect, useRef, useState } from "react";
import { centeredConfirm } from "@/lib/centered-ui";
import { serverChangeOwnerSalesLink, serverGetOwnerSalesLink } from "@/lib/owner-sales-private";
import { prepareOwnerSalesHistory, refreshCurrentOwnerSales } from "@/lib/owner-sales-backfill";

const SHADOW = "3px 3px 0 #000";

function sharedUrl(token: string): string {
  const base = import.meta.env.BASE_URL.endsWith("/") ? import.meta.env.BASE_URL : `${import.meta.env.BASE_URL}/`;
  return `${window.location.origin}${base}venue-sales#${token}`;
}

export default function OwnerSalesLinkCard() {
  const [expanded, setExpanded] = useState(false);
  const [active, setActive] = useState<boolean | null>(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyMessage, setHistoryMessage] = useState("Checking owner history…");
  const [historyError, setHistoryError] = useState(false);
  const mounted = useRef(true);
  const historyErrorRef = useRef(false);

  useEffect(() => {
    let alive = true;
    serverGetOwnerSalesLink()
      .then((result) => { if (alive) setActive(result.active); })
      .catch(() => { if (alive) { setActive(false); setMessage("Could not check the private link."); } });
    return () => { alive = false; };
  }, []);

  const prepareHistory = async () => {
    if (!mounted.current) return;
    setHistoryBusy(true);
    setHistoryError(false);
    historyErrorRef.current = false;
    try {
      const result = await prepareOwnerSalesHistory((progress) => {
        if (mounted.current) setHistoryMessage(`${progress.message} ${progress.completed}/${progress.total} ready`);
      });
      if (!mounted.current) return;
      if (result.missing.length) {
        setHistoryError(true);
        historyErrorRef.current = true;
        setHistoryMessage(`${result.ready}/${result.total} nights ready. ${result.missing.length} deferred nights will retry automatically.`);
      } else {
        setHistoryMessage(`Owner history ready: ${result.total} nights published. Current sales refresh every 3 minutes while this page is open.`);
      }
    } catch {
      if (!mounted.current) return;
      setHistoryError(true);
      historyErrorRef.current = true;
      setHistoryMessage("Owner history paused by the connection. It will resume automatically; completed nights are safe.");
    } finally {
      if (mounted.current) setHistoryBusy(false);
    }
  };

  useEffect(() => {
    let alive = true;
    void prepareHistory();
    const currentId = window.setInterval(() => {
      if (alive && !document.hidden) void refreshCurrentOwnerSales().catch(() => { /* automatic retry handles transient failures */ });
    }, 180_000);
    const repairId = window.setInterval(() => {
      if (alive && !document.hidden && historyErrorRef.current) void prepareHistory();
    }, 60_000);
    const resume = () => {
      if (alive && !document.hidden && historyErrorRef.current) void prepareHistory();
    };
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      alive = false;
      mounted.current = false;
      window.clearInterval(currentId);
      window.clearInterval(repairId);
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
    };
    // Run once when the authenticated owner-sales controls mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const change = async (action: "create" | "rotate" | "revoke") => {
    if (action === "rotate" && !(await centeredConfirm(
      "ROTATE PRIVATE SALES LINK",
      "The old link will stop working immediately. Create a replacement?",
      "ROTATE",
      "CANCEL",
      true,
    ))) return;
    if (action === "revoke" && !(await centeredConfirm(
      "REVOKE PRIVATE SALES LINK",
      "Anyone using the current link will lose access immediately.",
      "REVOKE",
      "CANCEL",
      true,
    ))) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await serverChangeOwnerSalesLink(action);
      setActive(result.active);
      if (result.token) {
        const url = sharedUrl(result.token);
        setLink(url);
        setMessage("New private link created. Copy it now—the token is shown only once.");
      } else {
        setLink("");
        setMessage("Private sales link revoked.");
      }
    } catch {
      setMessage("Could not update the private link. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setMessage("Private sales link copied.");
    } catch {
      setMessage("Copy failed. Select and copy the link below.");
    }
  };

  return (
    <section
      data-testid="card-owner-sales-link"
      style={{ background: "#fff", border: "2px solid #000", borderRadius: 14, padding: 16, marginBottom: 18, boxShadow: SHADOW }}
    >
      <button
        type="button"
        data-testid="toggle-owner-sales-link"
        aria-expanded={expanded}
        aria-controls="owner-sales-link-content"
        onClick={() => setExpanded(value => !value)}
        style={{ display: "flex", width: "100%", justifyContent: "space-between", alignItems: "center", gap: 14, flexWrap: "wrap", border: 0, padding: 0, background: "transparent", color: "#000", textAlign: "left", cursor: "pointer" }}
      >
        <span style={{ fontSize: 15, fontWeight: 950, letterSpacing: 0.5 }}>🔐 PRIVATE OWNER SALES LINK</span>
        <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span
          data-testid="status-owner-sales-link"
          style={{ border: "2px solid #000", borderRadius: 999, padding: "5px 10px", fontSize: 11, fontWeight: 900, background: active ? "#B7F4C0" : "#FFD6D6" }}
        >
          {active == null ? "CHECKING…" : active ? "ACTIVE" : "OFF"}
        </span>
        <span aria-hidden="true" style={{ fontSize: 18 }}>{expanded ? "▴" : "▾"}</span>
        </span>
      </button>
      <div id="owner-sales-link-content" hidden={!expanded}>
      <div style={{ fontSize: 12, fontWeight: 700, color: "#5F5F5F", marginTop: 9, maxWidth: 760 }}>
        No login required. View-only Venue Sales and Sales Report summaries—no guest, staff, phone, table, or invoice data.
      </div>
      <div style={{ display: "flex", gap: 9, flexWrap: "wrap", marginTop: 14 }}>
        {!active ? (
          <button data-testid="button-create-owner-sales-link" disabled={busy || active == null} onClick={() => { void change("create"); }}
            style={{ padding: "10px 16px", border: "2px solid #000", borderRadius: 8, background: "#FF90E8", fontWeight: 900, cursor: busy ? "wait" : "pointer" }}>
            CREATE PRIVATE LINK
          </button>
        ) : (
          <>
            <button data-testid="button-rotate-owner-sales-link" disabled={busy} onClick={() => { void change("rotate"); }}
              style={{ padding: "10px 16px", border: "2px solid #000", borderRadius: 8, background: "#FF90E8", fontWeight: 900, cursor: busy ? "wait" : "pointer" }}>
              ROTATE LINK
            </button>
            <button data-testid="button-revoke-owner-sales-link" disabled={busy} onClick={() => { void change("revoke"); }}
              style={{ padding: "10px 16px", border: "2px solid #000", borderRadius: 8, background: "#fff", color: "#B3261E", fontWeight: 900, cursor: busy ? "wait" : "pointer" }}>
              REVOKE
            </button>
          </>
        )}
        {link ? (
          <button data-testid="button-copy-owner-sales-link" disabled={busy} onClick={() => { void copy(); }}
            style={{ padding: "10px 16px", border: "2px solid #000", borderRadius: 8, background: "#23A094", color: "#fff", fontWeight: 900, cursor: "pointer" }}>
            COPY LINK
          </button>
        ) : null}
      </div>
      {link ? (
        <input data-testid="input-owner-sales-link" readOnly value={link} onFocus={(event) => event.currentTarget.select()}
          style={{ width: "100%", boxSizing: "border-box", marginTop: 12, padding: "10px 12px", border: "2px solid #000", borderRadius: 8, fontSize: 12, background: "#F4F4F0" }} />
      ) : active ? (
        <div style={{ marginTop: 10, fontSize: 11.5, fontWeight: 700, color: "#6B6B6B" }}>
          For security, the existing token cannot be displayed again. Rotate the link to get a new copyable URL.
        </div>
      ) : null}
      <div
        data-testid="status-owner-sales-history"
        style={{ marginTop: 14, padding: 11, border: "2px solid #000", borderRadius: 9, background: historyError ? "#FFD6D6" : historyBusy ? "#FFF4D6" : "#B7F4C0", fontSize: 12, fontWeight: 800 }}
      >
        {historyMessage}
        {(historyError || !historyBusy) ? (
          <button
            data-testid="button-prepare-owner-sales-history"
            disabled={historyBusy}
            onClick={() => { void prepareHistory(); }}
            style={{ marginLeft: 10, padding: "6px 10px", border: "2px solid #000", borderRadius: 7, background: "#fff", fontWeight: 900, cursor: historyBusy ? "wait" : "pointer" }}
          >
            {historyError ? "RETRY NOW" : "RECHECK"}
          </button>
        ) : null}
      </div>
      {message ? <div data-testid="status-owner-sales-link-message" style={{ marginTop: 10, fontSize: 12, fontWeight: 800 }}>{message}</div> : null}
      </div>
    </section>
  );
}