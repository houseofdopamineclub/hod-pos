import type React from "react";

// Shared Gumroad-style look for the Meta ads page: thick black borders,
// hard offset shadows and flat pink / yellow / blue / green blocks.

export const C = {
  ink: "#000",
  paper: "#F4F4F0",
  pink: "#FF90E8",
  yellow: "#FFC900",
  blue: "#90A8ED",
  green: "#23A094",
  mint: "#C7F5D9",
  cream: "#FFF4C2",
  sky: "#DCE5FF",
  red: "#B00020",
  amber: "#8A5A00",
};

export const shadow = (n = 4) => `${n}px ${n}px 0 #000`;

export const box = (bg = "#fff", lift = 4): React.CSSProperties => ({
  background: bg,
  border: "2px solid #000",
  borderRadius: 10,
  padding: "clamp(12px, 3.5vw, 18px)",
  marginBottom: 18,
  boxShadow: shadow(lift),
});

export const input: React.CSSProperties = {
  border: "2px solid #000",
  borderRadius: 8,
  padding: "8px 10px",
  fontSize: 16, // 16px stops iPhone Safari zooming in on every tap
  fontWeight: 700,
  background: "#fff",
  color: "#000",
  boxSizing: "border-box",
};

export const button = (bg: string = C.pink, size: "sm" | "md" | "lg" = "md"): React.CSSProperties => ({
  background: bg,
  border: "2px solid #000",
  borderRadius: 8,
  padding: size === "lg" ? "12px 22px" : size === "sm" ? "5px 10px" : "8px 16px",
  fontWeight: 900,
  fontSize: size === "lg" ? 16 : size === "sm" ? 12 : 14,
  cursor: "pointer",
  color: "#000",
  boxShadow: shadow(size === "sm" ? 2 : 3),
  textDecoration: "none",
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  whiteSpace: "nowrap",
});

export const fieldLabel: React.CSSProperties = {
  display: "block",
  fontSize: 11,
  fontWeight: 900,
  letterSpacing: 0.6,
  textTransform: "uppercase",
  marginBottom: 6,
};

export const chip = (bg: string): React.CSSProperties => ({
  background: bg,
  border: "2px solid #000",
  borderRadius: 999,
  padding: "2px 10px",
  fontSize: 12,
  fontWeight: 900,
  display: "inline-block",
});

export const sectionTitle: React.CSSProperties = { margin: 0, fontWeight: 900, fontSize: 20, letterSpacing: -0.3 };
