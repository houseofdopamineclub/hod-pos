import { useState } from "react";
import {
  SEO_APPLY_MAX, seoApply, seoConnect, seoList, seoSave, seoScan,
  type SeoRow, type SeoState, type SeoText,
} from "@/lib/youtube-shorts";
import { C, box, button, chip, fieldLabel, input, sectionTitle } from "./meta-ui";
import { metaConfirm } from "./meta-confirm";

// Owner review of public YouTube copy. Nothing runs on its own: the owner
// loads drafts, edits, saves, then approves up to 5 at a time.

const STATE: Record<SeoState, { label: string; bg: string; note?: string }> = {
  pending: { label: "WAITING FOR YOU", bg: C.cream },
  applying: { label: "UPDATING…", bg: C.sky, note: "Started earlier. After ten minutes, select and approve again to verify without resending." },
  verified: { label: "VERIFIED ON YOUTUBE", bg: C.mint },
  skipped: { label: "SKIPPED", bg: "#E8E8E4", note: "This video is unavailable or changed since review. It was left alone; use YouTube Studio for further edits." },
  quota_limited: { label: "TRY TOMORROW", bg: C.cream, note: "YouTube's daily edit limit was reached. Approve again tomorrow." },
  failed: { label: "FAILED", bg: "#FFC2C2" },
  uncertain: { label: "CHECK YOUTUBE", bg: "#FFC2C2", note: "Select and approve again to verify the result without resending an uncertain update." },
};
const CAN_APPLY: SeoState[] = ["pending", "failed", "quota_limited", "uncertain", "applying"];
const tagsToText = (t: string[]) => t.join(", ");
const textToTags = (s: string) => s.split(",").map(t => t.trim()).filter(Boolean);
const same = (a: SeoText, b: SeoText) => a.title === b.title && a.description === b.description && tagsToText(a.tags) === tagsToText(b.tags);

type Draft = { title: string; description: string; tags: string };
const toDraft = (p: SeoText): Draft => ({ title: p.title, description: p.description, tags: tagsToText(p.tags) });
const fromDraft = (d: Draft): SeoText => ({ title: d.title.trim(), description: d.description, tags: textToTags(d.tags) });

export default function YouTubeSeoReview({ connected }: { connected: boolean }) {
  const [rows, setRows] = useState<SeoRow[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [msgs, setMsgs] = useState<Record<string, string>>({});
  const [sel, setSel] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [canWrite, setCanWrite] = useState<boolean | null>(null);
  const [cursor, setCursor] = useState<string>("");
  const [listed, setListed] = useState(false);
  const [scanToken, setScanToken] = useState<string>("");
  const [scanDone, setScanDone] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  function merge(incoming: SeoRow[], resetDrafts = true) {
    setRows(rs => {
      const map = new Map(rs.map(r => [r.videoId, r]));
      for (const r of incoming) map.set(r.videoId, r);
      return Array.from(map.values());
    });
    if (resetDrafts) setDrafts(d => { const n = { ...d }; for (const r of incoming) delete n[r.videoId]; return n; });
  }

  async function run(tag: string, fn: () => Promise<void>) {
    setBusy(tag); setError(""); setNotice("");
    try { await fn(); } catch (e: any) { setError(e?.message || "Something went wrong."); } finally { setBusy(""); }
  }

  const loadList = (more: boolean) => run(more ? "more" : "list", async () => {
    const r = await seoList(more ? cursor : undefined);
    if (!more) { setRows([]); setDrafts({}); setSel([]); setMsgs({}); }
    merge(r.rows); setCursor(r.nextCursor || ""); setCanWrite(r.canWrite); setListed(true);
    if (r.scanNextPageToken) { setScanToken(r.scanNextPageToken); setScanDone(false); }
  });

  const scan = () => run("scan", async () => {
    const r = await seoScan(scanToken || undefined);
    merge(r.rows); setCanWrite(r.canWrite); setListed(true);
    setScanToken(r.nextPageToken || ""); setScanDone(!r.nextPageToken);
    setNotice(r.nextPageToken ? `Checked ${r.rows.length} videos. More uploads are left: press Scan next 50.` : "Every upload on the channel has been checked.");
  });

  async function permission() {
    setError("");
    const tab = window.open("about:blank", "_blank");
    try {
      const { url } = await seoConnect();
      if (tab) tab.location.href = url; else window.location.href = url;
      setNotice("Allow editing in the new tab, then press Refresh. Uploads keep working the whole time.");
    } catch (e: any) { tab?.close(); setError(e.message); }
  }

  const draftOf = (r: SeoRow) => drafts[r.videoId] ?? toDraft(r.proposed);
  const dirty = (r: SeoRow) => !!drafts[r.videoId] && !same(fromDraft(drafts[r.videoId]), r.proposed);

  async function saveOne(r: SeoRow): Promise<SeoRow> {
    const p = fromDraft(draftOf(r));
    if (!p.title) throw new Error("Title can't be empty.");
    if (p.title.length > 100) throw new Error("Title can be at most 100 characters.");
    const { row } = await seoSave(r.videoId, r.revision, p);
    merge([row]);
    return row;
  }

  const saveDraft = (r: SeoRow) => run("save:" + r.videoId, async () => {
    await saveOne(r); setMsgs(m => ({ ...m, [r.videoId]: "Draft saved." }));
  });

  async function approve() {
    const chosen = rows.filter(r => sel.includes(r.videoId));
    if (!chosen.length) return;
    const ok = await metaConfirm({
      title: `Update ${chosen.length} video${chosen.length > 1 ? "s" : ""} on YouTube?`,
      lines: [
        ...chosen.map(r => `“${r.original.title}” → “${draftOf(r).title.trim()}”`),
        "Only title, description and tags change. Video, privacy and schedule stay as they are.",
        "Old text is kept here so you can copy it back if needed.",
      ],
      okLabel: "Approve and update", tone: "publish",
    });
    if (!ok) return;
    await run("apply", async () => {
      const items: { videoId: string; revision: number }[] = [];
      for (const r of chosen) {
        setMsgs(m => ({ ...m, [r.videoId]: dirty(r) ? "Saving draft…" : "Queued…" }));
        try {
          const row = dirty(r) ? await saveOne(r) : r;
          if (row.state === "skipped") { setMsgs(m => ({ ...m, [r.videoId]: "Skipped: changed on YouTube." })); continue; }
          items.push({ videoId: row.videoId, revision: row.revision });
          setMsgs(m => ({ ...m, [r.videoId]: "Updating on YouTube…" }));
        } catch (e: any) { setMsgs(m => ({ ...m, [r.videoId]: e?.message || "Save failed." })); }
      }
      if (!items.length) return;
      try {
        const res = await seoApply(items);
        merge(res.rows);
        setMsgs(m => {
          const n = { ...m };
          for (const i of items) n[i.videoId] = "Not attempted in this batch. Select again to resume.";
          for (const row of res.rows) n[row.videoId] = row.state === "verified" ? "Done." : row.error || STATE[row.state].label;
          return n;
        });
        setSel([]);
        const okN = res.rows.filter(x => x.state === "verified").length;
        setNotice(`${okN} of ${items.length} updated on YouTube.`);
      } catch (e: any) {
        setMsgs(m => { const n = { ...m }; for (const i of items) n[i.videoId] = "Not confirmed. Press Refresh."; return n; });
        throw e;
      }
    });
  }

  const toggle = (id: string) => setSel(s => s.includes(id) ? s.filter(x => x !== id) : s.length >= SEO_APPLY_MAX ? s : [...s, id]);
  const running = busy !== "";
  const counts = rows.reduce<Record<string, number>>((a, r) => { a[r.state] = (a[r.state] || 0) + 1; return a; }, {});

  return (
    <div style={box()} data-testid="card-seo-review">
      <h2 style={sectionTitle}>Video titles and descriptions</h2>
      <p style={{ margin: "6px 0 10px", fontSize: 13, fontWeight: 600 }}>
        The bot drafts clearer public text for videos already on the channel. You read each one, edit anything, and approve up to {SEO_APPLY_MAX} at a time. Nothing changes on YouTube without your approval.
      </p>
      <div style={{ ...box(C.cream, 2), fontSize: 12, fontWeight: 700 }}>
        Only the title, description and tags change. The video, privacy and schedule are never touched. Better text helps people find the club but does not guarantee views or ranking. There is no automatic undo: the old text stays visible here so you can copy it back.
      </div>

      {error && <div style={box("#FFC2C2", 2)} role="alert"><b>{error}</b></div>}
      {notice && <div style={box(C.mint, 2)}><b>{notice}</b></div>}

      {canWrite === false && (
        <div style={box(C.yellow, 2)}>
          <b>The bot can upload but is not yet allowed to edit text.</b>
          <div style={{ fontSize: 13, fontWeight: 600, margin: "4px 0 10px" }}>Give permission once with the channel's Google account. The current connection stays.</div>
          <button style={button("#fff")} onClick={permission} disabled={running} data-testid="button-seo-permission">Allow text editing</button>
        </div>
      )}

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 14 }}>
        <button style={button(C.blue)} onClick={() => loadList(false)} disabled={running || !connected} data-testid="button-seo-refresh">
          {busy === "list" ? "Loading…" : listed ? "Refresh drafts" : "Show saved drafts"}
        </button>
        <button style={button("#fff")} onClick={scan} disabled={running || !connected} data-testid="button-seo-scan">
          {busy === "scan" ? "Scanning…" : scanDone ? "Rescan channel" : scanToken ? "Scan next 50 uploads" : "Scan uploads (50)"}
        </button>
        {!connected && <span style={{ fontWeight: 800, fontSize: 13, alignSelf: "center" }}>Connect YouTube first.</span>}
      </div>

      {listed && rows.length > 0 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
          {(Object.keys(STATE) as SeoState[]).filter(s => counts[s]).map(s => (
            <span key={s} style={chip(STATE[s].bg)}>{STATE[s].label} {counts[s]}</span>
          ))}
        </div>
      )}

      {listed && rows.length === 0 && busy === "" && (
        <div style={box(C.paper, 2)}><b>No drafts yet.</b><div style={{ fontSize: 13, fontWeight: 600 }}>Press Scan uploads to have the bot read the channel and draft text.</div></div>
      )}

      {rows.map(r => {
        const d = draftOf(r);
        const s = STATE[r.state];
        const applicable = CAN_APPLY.includes(r.state) && canWrite !== false;
        const editable = ["pending", "failed", "quota_limited"].includes(r.state) && !r.sentAt;
        const isOpen = open === r.videoId;
        const checked = sel.includes(r.videoId);
        return (
          <div key={r.videoId} style={{ ...box(checked ? C.sky : "#fff", 2), marginBottom: 10 }} data-testid={`row-seo-${r.videoId}`}>
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <input type="checkbox" checked={checked} disabled={running || !applicable || (!checked && sel.length >= SEO_APPLY_MAX)}
                onChange={() => toggle(r.videoId)} style={{ width: 20, height: 20, accentColor: "#000" }} aria-label="Select for approval"
                data-testid={`checkbox-seo-${r.videoId}`} />
              <div style={{ flex: 1, minWidth: 180 }}>
                <div style={{ fontWeight: 900, fontSize: 14, wordBreak: "break-word" }}>{d.title || r.original.title}</div>
                <div style={{ fontSize: 12, fontWeight: 700, color: "#555", wordBreak: "break-word" }}>Original: {r.original.title}</div>
              </div>
              <span style={chip(s.bg)}>{s.label}</span>
              {r.missingContext && <span style={chip(C.yellow)}>NEEDS DETAILS</span>}
              {dirty(r) && <span style={chip(C.pink)}>UNSAVED</span>}
              <a href={`https://www.youtube.com/watch?v=${r.videoId}`} target="_blank" rel="noreferrer" style={button("#fff", "sm")}>Watch</a>
              <button style={button("#fff", "sm")} onClick={() => setOpen(isOpen ? null : r.videoId)} data-testid={`button-seo-open-${r.videoId}`}>
                {isOpen ? "Close" : "Review"}
              </button>
            </div>
            {(s.note || r.error) && <div style={{ fontSize: 12, fontWeight: 800, marginTop: 6, color: r.state === "failed" ? C.red : "#000" }}>{r.error || s.note}</div>}
            {r.missingContext && <div style={{ fontSize: 12, fontWeight: 800, marginTop: 4, color: C.amber }}>Footage details are unknown. Keep the venue-level copy, or add only details you can confirm.</div>}
            {msgs[r.videoId] && <div style={{ fontSize: 12, fontWeight: 900, marginTop: 4 }} data-testid={`status-seo-${r.videoId}`}>{msgs[r.videoId]}</div>}

            {isOpen && (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12, marginTop: 12 }}>
                <div style={box(C.paper, 0)}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                    <b style={{ fontSize: 12, letterSpacing: 0.6 }}>ORIGINAL (AT SCAN TIME)</b>
                    <button style={button("#fff", "sm")} data-testid={`button-seo-copy-${r.videoId}`}
                      onClick={() => navigator.clipboard?.writeText(`${r.original.title}\n\n${r.original.description}\n\nTags: ${tagsToText(r.original.tags)}`)
                        .then(() => setMsgs(m => ({ ...m, [r.videoId]: "Original text copied." })), () => {})}>Copy original</button>
                  </div>
                  <Field label="Title" value={r.original.title} />
                  <Field label="Description" value={r.original.description} pre />
                  <Field label="Tags" value={tagsToText(r.original.tags) || "none"} />
                  <button style={button("#fff", "sm")} disabled={running || !editable}
                    onClick={() => setDrafts(x => ({ ...x, [r.videoId]: toDraft(r.original) }))}>Put original back into draft</button>
                </div>
                <div style={box("#fff", 0)}>
                  <b style={{ fontSize: 12, letterSpacing: 0.6, display: "block", marginBottom: 8 }}>AFTER (YOUR DRAFT)</b>
                  <label style={{ display: "block", marginBottom: 10 }}>
                    <span style={fieldLabel}>Title ({d.title.length}/100)</span>
                    <input value={d.title} maxLength={100} disabled={running || !editable} style={{ ...input, width: "100%" }}
                      onChange={e => setDrafts(x => ({ ...x, [r.videoId]: { ...d, title: e.target.value } }))} data-testid={`input-seo-title-${r.videoId}`} />
                  </label>
                  <label style={{ display: "block", marginBottom: 10 }}>
                    <span style={fieldLabel}>Description</span>
                    <textarea value={d.description} rows={6} disabled={running || !editable} style={{ ...input, width: "100%", fontSize: 14, resize: "vertical" }}
                      onChange={e => setDrafts(x => ({ ...x, [r.videoId]: { ...d, description: e.target.value } }))} data-testid={`input-seo-description-${r.videoId}`} />
                  </label>
                  <label style={{ display: "block", marginBottom: 10 }}>
                    <span style={fieldLabel}>Tags (comma separated)</span>
                    <input value={d.tags} disabled={running || !editable} style={{ ...input, width: "100%" }}
                      onChange={e => setDrafts(x => ({ ...x, [r.videoId]: { ...d, tags: e.target.value } }))} data-testid={`input-seo-tags-${r.videoId}`} />
                  </label>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button style={button(C.yellow, "sm")} disabled={running || !dirty(r)} onClick={() => saveDraft(r)} data-testid={`button-seo-save-${r.videoId}`}>
                      {busy === "save:" + r.videoId ? "Saving…" : "Save draft"}
                    </button>
                    {dirty(r) && <button style={button("#fff", "sm")} disabled={running}
                      onClick={() => setDrafts(x => { const n = { ...x }; delete n[r.videoId]; return n; })}>Discard edits</button>}
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {cursor && (
        <button style={button("#fff")} onClick={() => loadList(true)} disabled={running} data-testid="button-seo-more">
          {busy === "more" ? "Loading…" : "Show more drafts"}
        </button>
      )}

      {rows.length > 0 && (
        <div style={{ marginTop: 14, ...box(C.yellow, 3), marginBottom: 0, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <b style={{ flex: 1, minWidth: 160 }}>{sel.length} of {SEO_APPLY_MAX} selected</b>
          {sel.length > 0 && <button style={button("#fff", "sm")} onClick={() => setSel([])} disabled={running}>Clear</button>}
          <button style={button(C.green, "lg")} onClick={approve} disabled={running || sel.length === 0 || canWrite === false} data-testid="button-seo-approve">
            {busy === "apply" ? "Updating…" : "Approve selected"}
          </button>
        </div>
      )}
    </div>
  );
}

function Field({ label, value, pre }: { label: string; value: string; pre?: boolean }) {
  return (
    <div style={{ marginBottom: 10 }}>
      <span style={fieldLabel}>{label}</span>
      <div style={{ fontSize: 13, fontWeight: 600, whiteSpace: pre ? "pre-wrap" : "normal", wordBreak: "break-word", maxHeight: 180, overflow: "auto" }}>{value || "(empty)"}</div>
    </div>
  );
}
