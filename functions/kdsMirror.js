const functions = require("firebase-functions");
const admin = require("firebase-admin");

if (!admin.apps.length) admin.initializeApp();
const db = admin.firestore();

function normalizeItemKey(name) {
  return String(name || "").toLowerCase().trim().replace(/\s+/g, " ");
}

function operationalNight(value) {
  const date = value && typeof value.toDate === "function" ? value.toDate() : new Date();
  const shifted = new Date(date.getTime() - 7 * 60 * 60 * 1000);
  return shifted.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

function stationFor(item, tabletFloor) {
  const dest = String(item.dest || "").toLowerCase();
  if (dest === "rt_kitchen") return "rt";
  if (dest === "gf_bar") return "gf_bar";
  if (dest === "ff_bar") return "ff_bar";
  if (dest === "rt_bar") return "rt_bar";
  if (String(item.t || "").toLowerCase() === "food") return "main";
  return tabletFloor === "ground" ? "gf_bar" : "ff_bar";
}

/** Every durable paper-KOT document must also produce KDS rows. This closes
 * the old fire-and-forget gap where printing succeeded but the independent
 * browser KDS mirror failed silently. Stable IDs match the current browser
 * writer, so both paths can race without duplicating a kitchen item. */
const mirrorPosKotToKds = functions
  .region("asia-south1")
  .firestore.document("posKOTs/{kotId}")
  .onCreate(async (snap, context) => {
    const kot = snap.data() || {};
    // Rollout gate: legacy POS bundles still write posKDSItems directly.
    // Mirroring those documents can create a second logical row in Bar/cover/NC
    // flows because their old browser IDs use different source-specific fields.
    // Only bundles that explicitly hand KDS ownership to this trigger may mirror.
    if (Number(kot.kdsMirrorVersion || 0) !== 1) return null;
    if (kot.kind || !Array.isArray(kot.items) || kot.items.length === 0) return null;
    const items = kot.items.filter((item) => {
      const dest = String((item && item.dest) || "").toLowerCase();
      const isFood = String((item && item.t) || "").toLowerCase() === "food";
      return item && item.n && item.n !== "Bill copy" && !dest.endsWith("_bill")
        && (!kot.kdsFoodOnly || isFood);
    });
    if (items.length === 0) return null;

    const base = String(kot.reservationId || kot.coverDocId || `${kot.tableId || "kot"}_${context.params.kotId}`)
      .replace(/\//g, "_");
    const roundNum = Number(kot.roundNum || 1);
    const nonce = String(kot.kdsNonce || "").replace(/[^a-z0-9]/gi, "").slice(0, 48);
    const noncePart = nonce ? `_${nonce}` : "";
    const firedAt = kot.createdAt || admin.firestore.FieldValue.serverTimestamp();
    const opNight = operationalNight(kot.createdAt);
    let created = 0;

    await Promise.all(items.map(async (item, index) => {
      const itemName = String(item.n || "");
      const key = normalizeItemKey(itemName);
      const docId = `${base}_r${roundNum}${noncePart}_i${index}_${key.slice(0, 24).replace(/[^a-z0-9]/g, "")}`.slice(0, 1400);
      const row = {
        itemName,
        itemKey: key,
        qty: Number(item.qty || 1),
        itemType: String(item.t || "").toLowerCase() === "food" ? "food" : "drink",
        note: String(item.note || kot.roundNote || "").trim().slice(0, 120),
        station: stationFor(item, kot.tabletFloor),
        tableLabel: String(kot.tableId || "—"),
        floorLabel: String(kot.floorLabel || ""),
        customerName: String(kot.customerName || ""),
        staff: String(kot.staff || ""),
        reservationId: String(kot.reservationId || ""),
        coverDocId: String(kot.coverDocId || ""),
        kotId: context.params.kotId,
        roundNum,
        status: "pending",
        firedAt,
        opNight,
      };
      try {
        await db.collection("posKDSItems").doc(docId).create(row);
        created++;
      } catch (error) {
        const code = Number(error && error.code);
        if (code !== 6 && code !== 409) throw error;
      }
    }));

    functions.logger.info("mirrorPosKotToKds completed", {
      kotId: context.params.kotId,
      reservationId: String(kot.reservationId || ""),
      rows: items.length,
      created,
    });
    return null;
  });

module.exports = { mirrorPosKotToKds, _test: { stationFor } };