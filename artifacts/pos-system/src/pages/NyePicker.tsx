import { useNyeBarControls } from "./useNyeBarControls";
import { nyeBarMenu } from "@/lib/nye-bar";
import { isConti, routeNyeLine } from "@/lib/nye-routing.js";
import { NyeItemEditor } from "./NyeItemEditor";
import { useEffect, useRef, useState } from "react";
import { createNyeMenu, chooseNyeCombo, type NyeRow } from "@/lib/nye-menu.js";
import {
  subscribeToMenuOverrides,
  menuOverrideKey,
  publishedMenuLines,
  isRtKitchenItem,
  isRtBarItem,
} from "@/lib/firestore";
import { useEffectiveMenu } from "@/lib/use-effective-menu";
import { type HodOrderItem, type MenuCategory } from "@/lib/firestore-hod";

export const nye = createNyeMenu();
export const nyeLive = (cats: MenuCategory[]) =>
  cats.some((c) => c.id === nye.id && c.isLive);
export function NyePicker({
  add,
  bar = false,
  categories,
  authorize,
}: {
  categories: MenuCategory[];
  authorize?: (reason: string) => Promise<boolean>;
  add?: (item: HodOrderItem) => void;
  bar?: boolean;
}) {
  useEffectiveMenu(); // Keep the existing shared venueMenu snapshot warm.
  const [stock, setStock] = useState<Record<string, { outOfStock?: boolean }>>(
    {},
  );
  const [tab, setTab] = useState(bar ? 1 : 0),
    [q, search] = useState("");
  const list = useRef<HTMLDivElement>(null),
    dialog = useRef<HTMLDialogElement | null>(null);
  useEffect(() => subscribeToMenuOverrides(setStock), []);
  useEffect(() => () => dialog.current?.close(), []);
  const edits = categories.find((c) => c.id === nye.id)?.nyeItems;
  const published = publishedMenuLines();
  const rows = nye.hydrate(
    published,
    (n) => !!stock[menuOverrideKey(n)]?.outOfStock,
    edits,
  );
  const barMenu = nyeBarMenu(nye.rows, published, isRtBarItem);
  const routes = useNyeBarControls(authorize, edits, barMenu.rt, tab === 5);
  const fries = rows.find((r) => r.key === "French Fries – Salted");
  function kitchenLabel(r: NyeRow) {
    const route = routeNyeLine(r, rows, published);
    if (isConti(r.n)) return "Rooftop Kitchen · Conti";
    if (route.nyeKitchen)
      return route.nyeKitchen === "rt_kitchen"
        ? "Rooftop Kitchen"
        : "Main Kitchen";
    const name = route.nyeRouteSource || r.n;
    const matched = published.some(
      (i) =>
        i.menuTab === "food" && menuOverrideKey(i.n) === menuOverrideKey(name),
    );
    return (
      (isRtKitchenItem(name) ? "Rooftop Kitchen" : "Main Kitchen") +
      (matched ? " · General menu" : " · No general match")
    );
  }
  const shown = rows.filter(
    (r) =>
      (!routes.selected || r.tab === tab) &&
      (!add || !r.out || !!r.groups) &&
      (q.trim()
        ? `${r.n} ${r.cat} ${r.groups?.flat(2).join(" ") || ""}`
            .toLowerCase()
            .includes(q.trim().toLowerCase())
        : r.tab === tab),
  );
  function pick(row: NyeRow) {
    if (!add || row.out) return;
    const send = (n: string) => {
      const item = routeNyeLine(nye.resolve(rows, n), rows, published);
      if (item) add({ ...item, qty: 1, nyeFixed: true });
    };
    if (row.groups) dialog.current = chooseNyeCombo(nye, row, send);
    else send(row.n);
  }
  return (
    <div
      style={{
        minHeight: 190,
        flex: 1,
        display: "flex",
        flexDirection: "column",
        maxHeight: add ? "65vh" : "max(76vh, 580px)",
        background: "#fff",
        padding: 10,
        color: "black",
      }}
    >
      <input
        placeholder="Search NYE menu"
        type="search"
        value={q}
        onChange={(e) => {
          search(e.target.value);
          list.current?.scrollTo(0, 0);
        }}
        style={{
          border: "2px solid",
          borderRadius: 8,
          padding: 9,
          width: "100%",
          fontSize: 16,
          background: "white",
          color: "black",
        }}
      />
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(3,minmax(0,1fr))",
          gap: 4,
          margin: "8px 0",
        }}
      >
        {nye.labels.map((label, i) => (
          <button
            key={label}
            type="button"
            disabled={routes.busy}
            aria-pressed={!q && tab === i}
            onClick={() => {
              routes.reset();
              setTab(i);
              search("");
              list.current?.scrollTo(0, 0);
            }}
            style={{
              background:
                !q && tab === i
                  ? [
                      "#ff90e8",
                      "#ffd644",
                      "#dad5fc",
                      "#7fe3c0",
                      "#ffb589",
                      "#c3b0ff",
                    ][i]
                  : "white",
              color: "black",
              border: "2px solid",
              borderRadius: 7,
              padding: "8px 1px",
              minHeight: 40,
              lineHeight: 1.1,
              fontSize: "clamp(10px,2vw,14px)",
              fontWeight: 900,
              cursor: "pointer",
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {(tab === 1 || tab === 3 || tab === 5) && routes.toolbar}
      {authorize && (routes.message || routes.busy) && (
        <b role="status" style={{ fontSize: 13, paddingBottom: 6 }}>
          {routes.busy ? "Checking…" : routes.message}
        </b>
      )}
      <div ref={list} style={{ overflowY: "auto", minHeight: 0 }}>
        {!shown.length && <p>No matching items available</p>}
        {shown.map((r, i) => (
          <div key={r.key}>
            {shown[i - 1]?.cat !== r.cat && (
              <div
                style={{
                  padding: 8,
                  fontWeight: 900,
                  background: "#f3eee8",
                  position: "sticky",
                  top: 0,
                }}
              >
                {r.cat}
              </div>
            )}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 9,
                borderBottom: "1px solid #ddd",
                padding: "9px 0",
              }}
            >
              {r.imageUrl && (
                <img
                  loading="lazy"
                  src={r.imageUrl}
                  alt=""
                  width={48}
                  height={48}
                  style={{ objectFit: r.imageFit || "cover", borderRadius: 6 }}
                  onError={(e) => (e.currentTarget.hidden = true)}
                />
              )}
              <div style={{ flex: 1, fontWeight: 700 }}>
                {r.n}
                {r.t === "food" && (
                  <small
                    style={{
                      display: "block",
                      color: r.v ? "#006747" : "#a42a18",
                    }}
                  >
                    {r.v ? "● Veg" : "● Non-veg"}
                    {!add && " · " + kitchenLabel(r)}
                  </small>
                )}
                {r.key === "French Fries – Salted" && !add && (
                  <small style={{ display: "block" }}>
                    Included in every combo
                  </small>
                )}
                {!add && (r.tab === 1 || r.tab === 3) && (
                  <small style={{ display: "block", color: "#43328c" }}>
                    Rooftop tables: {routes.effective(r) ? "RT BAR" : "FF BAR"}{" "}
                    ·{" "}
                    {r.nyeBar
                      ? "NYE override"
                      : "General: " + barMenu.match(r.n)}
                  </small>
                )}
                {r.out && " · OUT OF STOCK"}
                {!add && r.manualAvailable && !r.out && (
                  <small style={{ display: "block", color: "#006747" }}>
                    Available · NYE override
                  </small>
                )}
                {!add &&
                  r.inheritedOut &&
                  !r.manualAvailable &&
                  !r.manualOut && (
                    <small style={{ display: "block" }}>
                      From general menu
                    </small>
                  )}
                {!add && !r.imageUrl && (
                  <small style={{ display: "block", color: "#746b66" }}>
                    No matched photo
                  </small>
                )}
                {!add &&
                  r.groups?.map(([label, count, choices]) => (
                    <small key={label} style={{ display: "block" }}>
                      {label} ({count}): {choices.join(", ")}
                    </small>
                  ))}
                {!add && r.groups && (
                  <small style={{ display: "block", color: "#43328c" }}>
                    One bar ticket · Rooftop tables: {routes.effective(r) ? "RT BAR" : "FF BAR"} · {r.nyeBar ? "NYE override" : "Table floor default"}
                    {r.extra ? " · " + r.extra : ""}
                  </small>
                )}
                {r.included && (
                  <small style={{ display: "block" }}>
                    All 4 included: {r.included.join(" · ")}
                  </small>
                )}
                {!!r.unavailable?.length && (
                  <small
                    style={{ display: "block", color: "#a42a18", marginTop: 4 }}
                  >
                    Unavailable:{" "}
                    {r.unavailable
                      .map((n) =>
                        n === "French Fries" ? "French Fries – Salted" : n,
                      )
                      .join(", ")}
                    {r.unavailable.includes("French Fries") && (
                      <span style={{ display: "block" }}>
                        {fries?.inheritedOut &&
                          "General menu: check Salted French Fries. "}
                        {fries?.manualOut &&
                          "NYE Food: check French Fries – Salted. "}
                        {!add && (
                          <button
                            type="button"
                            style={{
                              background: "white",
                              border: "2px solid black",
                              borderRadius: 6,
                              padding: 6,
                              marginTop: 5,
                              fontWeight: 800,
                              color: "black",
                            }}
                            onClick={() => {
                              routes.reset();
                              setTab(0);
                              search("French Fries – Salted");
                              list.current?.scrollTo(0, 0);
                            }}
                          >
                            View NYE fries
                          </button>
                        )}
                      </span>
                    )}
                  </small>
                )}
              </div>
              <b>₹{r.p.toLocaleString("en-IN")}</b>
              {routes.control(r)}
              {authorize && !routes.selected && (
                <NyeItemEditor
                  row={r}
                  conti={r.t === "food" && isConti(r.n)}
                  edit={edits?.[r.key!]}
                  authorize={authorize}
                />
              )}
              {add && (
                <button
                  type="button"
                  disabled={!!r.out}
                  onClick={() => pick(r)}
                  style={{
                    background: r.out ? "#eee" : "#ff90e8",
                    border: "2px solid",
                    borderRadius: 7,
                    padding: 10,
                    color: "black",
                    fontWeight: 800,
                    cursor: r.out ? "not-allowed" : "pointer",
                  }}
                >
                  {r.out ? "Unavailable" : r.groups ? "Choose" : "Add +"}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function validNyeDraft(
  items: HodOrderItem[],
  cats: MenuCategory[],
  stock: Record<string, { outOfStock?: boolean }>,
) {
  if (!items.length) return true;
  const active = nyeLive(cats);
  const published = publishedMenuLines();
  const menu = active
    ? nye.hydrate(
        published,
        (n) => !!stock[menuOverrideKey(n)]?.outOfStock,
        cats.find((c) => c.id === nye.id)?.nyeItems,
      )
    : nye.rows;
  const valid = items.every((it) => {
    const row = routeNyeLine(nye.resolve(menu, it.n), menu, published);
    return active
      ? it.nyeFixed === true &&
          !!row &&
          row.p === it.p &&
          row.cat === it.cat &&
          row.v === it.v &&
          row.nyeRouteSource === it.nyeRouteSource &&
          row.nyeBar === it.nyeBar &&
          row.nyeKitchen === it.nyeKitchen &&
          JSON.stringify(row.nyePrep) === JSON.stringify(it.nyePrep)
      : !it.nyeFixed;
  });
  if (!valid)
    window.alert(
      "Menu or availability changed. Remove the pending items and choose again.",
    );
  return valid;
}
