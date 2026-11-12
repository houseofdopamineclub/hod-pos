import type { ReactNode } from "react";
import { createPortal } from "react-dom";

export const INK = "#000";
export const PINK = "#FF90E8";
export const TEAL = "#23A094";
export const ORANGE = "#FF5733";
export const RED = "#E11900";
export const CREAM = "#FFFDF5";

export const btn = (bg: string, fg = INK, disabled = false): React.CSSProperties => ({
  background: disabled ? "#E8E8E2" : bg,
  color: disabled ? "#9A9A93" : fg,
  border: `2px solid ${disabled ? "#CFCFC8" : INK}`,
  fontWeight: 900,
  letterSpacing: 0.3,
  textTransform: "uppercase",
  borderRadius: 8,
  padding: "10px 14px",
  fontSize: 12,
  minHeight: 44,
  cursor: disabled ? "not-allowed" : "pointer",
});

interface Props {
  title: string;
  subtitle?: string;
  onClose: () => void;
  closeDisabled?: boolean;
  width?: number;
  children: ReactNode;
  footer?: ReactNode;
  testId?: string;
}

export default function PhotoModalShell({ title, subtitle, onClose, closeDisabled, width = 560, children, footer, testId }: Props) {
  return createPortal(
    <div
      data-testid={testId}
      onClick={(e) => { if (e.target === e.currentTarget && !closeDisabled) onClose(); }}
      style={{ position: "fixed", inset: 0, zIndex: 9998, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}>
      <div style={{ width: "100%", maxWidth: width, maxHeight: "92dvh", display: "flex", flexDirection: "column", background: CREAM, border: `3px solid ${INK}`, borderRadius: 12, boxShadow: `6px 6px 0 ${INK}` }}>
        <div style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "14px 16px", borderBottom: `2px solid ${INK}`, background: PINK, borderRadius: "9px 9px 0 0" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 900, fontSize: 15, letterSpacing: 0.4, textTransform: "uppercase", color: INK }}>{title}</div>
            {subtitle && <div style={{ fontSize: 12, fontWeight: 700, color: "#3D3D3D", marginTop: 2 }}>{subtitle}</div>}
          </div>
          <button
            data-testid="button-photo-modal-close"
            aria-label="Close"
            disabled={closeDisabled}
            onClick={onClose}
            style={{ ...btn("#fff", INK, closeDisabled), padding: 0, width: 44, height: 44, fontSize: 16 }}>✕</button>
        </div>
        <div style={{ padding: 16, overflowY: "auto", flex: 1 }}>{children}</div>
        {footer && <div style={{ padding: 12, borderTop: `2px solid ${INK}`, display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
