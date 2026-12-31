import { useRef, useState } from "react";
import type { NyeRow, NyeEdit, NyeKitchen } from "@/lib/nye-menu.js";
import { saveNyeItem } from "@/lib/firestore-hod";

const button = {
  border: "2px solid #17121b",
  borderRadius: 8,
  background: "white",
  color: "#17121b",
  fontWeight: 800,
  padding: "9px 11px",
  cursor: "pointer",
} as const;
type Props = {
  row: NyeRow;
  conti?: boolean;
  edit?: NyeEdit;
  authorize: (reason: string) => Promise<boolean>;
};
export function NyeItemEditor({ row, edit, authorize, conti }: Props) {
  const [draft, setDraft] = useState<{
    price: string;
    out: boolean;
    veg: boolean;
    kitchen: NyeKitchen | "";
    revision: number;
    reset?: boolean;
  }>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const locked = useRef(false);
  const food = row.t === "food";
  if (!draft)
    return (
      <button
        type="button"
        style={{ ...button, background: "#ff90e8" }}
        onClick={() => {
          setError("");
          setDraft({
            price: String(row.p),
            out: !!row.manualOut,
            veg: !!row.v,
            kitchen: row.nyeKitchen || "",
            revision: edit?.revision || 0,
          });
        }}
      >
        Edit
      </button>
    );
  const d = draft;
  async function save() {
    if (locked.current) return;
    const price = Number(d.price);
    if (!d.reset && (!Number.isInteger(price) || price < 1 || price > 999999)) {
      setError("Enter a whole rupee price from ₹1 to ₹9,99,999.");
      return;
    }
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      const patch: NyeEdit = d.reset
        ? {}
        : {
            ...(price === row.basePrice ? {} : { price }),
            out: d.out,
            ...(food ? { veg: d.veg } : {}),
            ...(d.kitchen ? { kitchen: d.kitchen } : {}),
          };
      if (
        !(await authorize(
          `${d.reset ? "Reset" : "Update"} NYE only: ${row.n}${d.reset ? "" : ` · ₹${price} · ${d.out ? "Out of stock" : "Available"}`}`,
        ))
      )
        return;
      await saveNyeItem(row.key!, patch, d.revision);
      setDraft(undefined);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Save failed. Please try again.",
      );
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  function option(
    text: string,
    active: boolean,
    onClick: () => void,
    color = "#ffda52",
  ) {
    return (
      <button
        type="button"
        aria-pressed={active}
        style={{ ...button, background: active ? color : "white" }}
        onClick={onClick}
      >
        {text}
      </button>
    );
  }
  return (
    <fieldset
      disabled={busy}
      style={{
        flexBasis: "100%",
        minWidth: 0,
        margin: 0,
        background: "#faf6ed",
        padding: 12,
        border: "2px solid",
        borderRadius: 12,
        display: "grid",
        gap: 10,
        fontSize: 14,
      }}
    >
      <legend style={{ fontWeight: 900 }}>NYE only</legend>
      {d.reset ? (
        <p>
          Restore the original price (₹{row.basePrice}), availability, dietary
          label and standard routing?
        </p>
      ) : (
        <>
          <label style={{ fontWeight: 800 }}>
            Price ₹{" "}
            <input
              type="number"
              min={1}
              max={999999}
              inputMode="numeric"
              style={{ ...button, fontSize: 16, width: 126, cursor: "text" }}
              value={d.price}
              onChange={(e) => setDraft({ ...d, price: e.target.value })}
            />
          </label>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {option(
              "Available",
              !d.out,
              () => setDraft({ ...d, out: false }),
              "#80e4c4",
            )}
            {option(
              "Out of stock",
              d.out,
              () => setDraft({ ...d, out: true }),
              "#ffac95",
            )}
          </div>
          {food && (
            <>
              <div style={{ display: "flex", gap: 6 }}>
                {option(
                  "Veg",
                  d.veg,
                  () => setDraft({ ...d, veg: true }),
                  "#80e4c4",
                )}
                {option(
                  "Non-veg",
                  !d.veg,
                  () => setDraft({ ...d, veg: false }),
                  "#ffac95",
                )}
              </div>
              {conti ? (
                <strong>NYE routing: Rooftop Kitchen · Conti</strong>
              ) : (
                <>
                  <strong>Kitchen routing</strong>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {option("Follow general menu", !d.kitchen, () =>
                      setDraft({ ...d, kitchen: "" }),
                    )}
                    {option("Main Kitchen", d.kitchen === "kitchen", () =>
                      setDraft({ ...d, kitchen: "kitchen" }),
                    )}
                    {option("Rooftop Kitchen", d.kitchen === "rt_kitchen", () =>
                      setDraft({ ...d, kitchen: "rt_kitchen" }),
                    )}
                  </div>
                </>
              )}
            </>
          )}
          {row.inheritedOut && (
            <b>Unavailable in the general menu. Restore stock there first.</b>
          )}
          {!!row.unavailable?.length && (
            <b>Unavailable components: {row.unavailable.join(", ")}</b>
          )}
          {row.included && (
            <div>
              Each included starter follows its own Food settings. French Fries
              uses Salted.
            </div>
          )}
          <button
            style={{ ...button, justifySelf: "start", fontSize: 12 }}
            type="button"
            onClick={() => setDraft({ ...d, reset: true })}
          >
            Reset NYE overrides
          </button>
        </>
      )}
      {error && (
        <b role="alert" style={{ color: "#971520" }}>
          {error}
        </b>
      )}
      <div style={{ display: "flex", gap: 8 }}>
        <button
          type="button"
          style={button}
          onClick={() => setDraft(undefined)}
        >
          Cancel
        </button>
        <button
          type="button"
          style={{ ...button, background: "#ff90e8" }}
          onClick={save}
        >
          {busy ? "Checking…" : d.reset ? "Confirm reset" : "Save with PIN"}
        </button>
      </div>
    </fieldset>
  );
}
