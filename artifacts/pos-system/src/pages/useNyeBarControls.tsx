import { useRef, useState } from "react";
import { saveNyeBarRoutes } from "@/lib/firestore-hod";
import type { NyeEdits, NyeRow } from "@/lib/nye-menu.js";

const style = {
  border: "2px solid #17121b",
  borderRadius: 7,
  padding: "8px 10px",
  fontSize: 12,
  fontWeight: 900,
  color: "#17121b",
  background: "white",
  cursor: "pointer",
};
const flex = {
  display: "flex",
  gap: 6,
  flexWrap: "wrap",
  alignItems: "center",
} as const;
type Route = "rt_bar" | "ff_bar" | null;
export function useNyeBarControls(
  authorize: ((reason: string) => Promise<boolean>) | undefined,
  edits: NyeEdits | undefined,
  rt: (name: string) => boolean,
  combos: boolean,
) {
  const [selected, setSelected] = useState<Map<string, number> | null>(null);
  const [busy, setBusy] = useState(false),
    locked = useRef(false);
  const [message, setMessage] = useState("");
  function reset() {
    setSelected(null);
    setMessage("");
  }
  function toggle(key: string) {
    const next = new Map(selected);
    if (next.has(key)) next.delete(key);
    else next.set(key, edits?.[key]?.revision ?? 0);
    setSelected(next);
    setMessage("");
  }
  async function save(bar: Route, key?: string, combo = combos) {
    if (!authorize || locked.current) return;
    const keys = key
      ? new Map([[key, edits?.[key]?.revision ?? 0]])
      : new Map(selected);
    if (!keys.size) return;
    const label =
      bar === "rt_bar"
        ? "RT BAR"
        : bar === "ff_bar"
          ? "FF BAR"
          : combo ? "Table floor" : "Follow general menu";
    locked.current = true;
    setBusy(true);
    setMessage("");
    try {
      if (
        !(await authorize(
          `NYE rooftop tables only: ${key || `${keys.size} ${combo ? 'combos' : 'drinks'}`} → ${label}`,
        ))
      )
        return;
      await saveNyeBarRoutes(keys, bar);
      setSelected(null);
      setMessage(`${key || `${keys.size} ${combo ? 'combos' : 'drinks'}`} · ${label} saved`);
    } catch (e) {
      setMessage(
        e instanceof Error ? e.message : "Not saved. Please try again.",
      );
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  const disabled = busy || !selected?.size;
  const toolbar = authorize && (
    <div style={{ ...flex, paddingBottom: 8 }}>
      {selected ? (
        <>
          <b>{selected.size} selected</b>
          <button
            type="button"
            style={{ ...style, background: disabled ? "#eee" : "#ff90e8" }}
            disabled={disabled}
            onClick={() => save("rt_bar")}
          >
            Route to RT BAR
          </button>
          <button
            type="button"
            style={style}
            disabled={disabled}
            onClick={() => save("ff_bar")}
          >
            Route to FF BAR
          </button>
          <button
            type="button"
            style={style}
            disabled={disabled}
            onClick={() => save(null)}
          >
            {combos ? "Use table floor" : "Follow general menu"}
          </button>
          <button type="button" style={style} disabled={busy} onClick={reset}>
            Cancel
          </button>
        </>
      ) : (
        <button
          type="button"
          disabled={busy}
          style={{ ...style, background: "#ff90e8" }}
          onClick={() => {
            setSelected(new Map());
            setMessage("");
          }}
        >
          ☑ SELECT {combos ? "COMBOS" : "DRINKS"} → RT BAR
        </button>
      )}
      <small>Rooftop tables only · {combos ? "Default: RT BAR" : "Standalone drinks"}</small>
    </div>
  );
  function effective(r: NyeRow) {
    return r.nyeBar ? r.nyeBar === "rt_bar" : !!r.groups || rt(r.n);
  }
  function control(r: NyeRow) {
    if (!authorize || ![1, 3, 5].includes(r.tab)) return null;
    const active = effective(r),
      key = r.key!;
    return selected ? (
      <input
        type="checkbox"
        aria-label={"Select " + r.n}
        style={{ width: 23, height: 23, accentColor: "#17121b" }}
        disabled={busy}
        checked={selected.has(key)}
        onChange={() => toggle(key)}
      />
    ) : (
      <div style={flex}>
        <button
          type="button"
          disabled={busy}
          aria-label={`${r.n}: ${active ? "RT BAR" : "FF BAR"}`}
          style={{ ...style, background: active ? "#B5E5FB" : "white" }}
          onClick={() => save(active ? "ff_bar" : "rt_bar", key, !!r.groups)}
        >
          {active ? "🍸 RT BAR" : "🍸 FF BAR"}
        </button>
        {r.nyeBar && (
          <button
            type="button"
            disabled={busy}
            style={{ ...style, fontSize: 11 }}
            onClick={() => save(null, key, !!r.groups)}
          >
            {r.groups ? "Use table floor" : "Follow general menu"}
          </button>
        )}
      </div>
    );
  }
  return { reset, toolbar, control, effective, selected, busy, message };
}
