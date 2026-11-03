import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { C, button, shadow } from "./meta-ui";

// Gumroad-style replacement for window.confirm on the Meta ads page.
// Usage: if (!(await metaConfirm({ title, lines, okLabel }))) return;

type Tone = "publish" | "danger" | "neutral";

export type ConfirmOptions = {
  title: string;
  lines?: string[];
  okLabel?: string;
  cancelLabel?: string;
  hideCancel?: boolean;
  tone?: Tone;
};

const TONE_BG: Record<Tone, string> = { publish: C.green, danger: "#FF5A5A", neutral: C.yellow };
const TONE_ICON: Record<Tone, string> = { publish: "🚀", danger: "🗑️", neutral: "⏸️" };

function ConfirmBox({ o, done }: { o: ConfirmOptions; done: (ok: boolean) => void }) {
  const tone = o.tone || "neutral";
  const okRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    okRef.current?.focus();
    const onKey = (ev: KeyboardEvent) => { if (ev.key === "Escape") done(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [done]);

  return (
    <div
      onClick={() => done(false)}
      style={{
        position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,0.45)",
        display: "flex", alignItems: "center", justifyContent: "center", padding: 16,
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="meta-confirm-title"
        onClick={ev => ev.stopPropagation()}
        style={{
          width: "100%", maxWidth: 440, background: C.paper, border: "3px solid #000",
          borderRadius: 14, boxShadow: shadow(8), overflow: "hidden", color: "#000",
        }}
      >
        <div style={{ background: TONE_BG[tone], borderBottom: "3px solid #000", padding: "14px 18px", display: "flex", gap: 10, alignItems: "center" }}>
          <span style={{ fontSize: 24 }}>{TONE_ICON[tone]}</span>
          <h3 id="meta-confirm-title" style={{ margin: 0, fontWeight: 900, fontSize: 18, lineHeight: 1.25 }}>{o.title}</h3>
        </div>
        <div style={{ padding: "16px 18px 18px" }}>
          {(o.lines || []).map((line, i) => (
            <p key={i} style={{ margin: "0 0 10px", fontWeight: 700, fontSize: 15, lineHeight: 1.4 }}>{line}</p>
          ))}
          <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", flexWrap: "wrap", marginTop: 8 }}>
            {!o.hideCancel && <button type="button" onClick={() => done(false)} style={{ ...button("#fff", "md"), flex: "1 1 120px", justifyContent: "center" }}>
              {o.cancelLabel || "Cancel"}
            </button>}
            <button ref={okRef} type="button" onClick={() => done(true)} style={{ ...button(TONE_BG[tone], "md"), flex: "1 1 160px", justifyContent: "center" }}>
              {o.okLabel || "OK"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function metaConfirm(o: ConfirmOptions): Promise<boolean> {
  return new Promise(resolve => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
      setTimeout(() => { root.unmount(); host.remove(); }, 0);
    };
    root.render(<ConfirmBox o={o} done={done} />);
  });
}
