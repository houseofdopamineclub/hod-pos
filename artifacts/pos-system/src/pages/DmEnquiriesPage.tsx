import React, { useEffect, useMemo, useRef, useState } from "react";
import { type HodBusinessEnquiry, type HodBusinessEnquiryCursor, type HodBusinessEnquiryStatus } from "@/lib/firestore-hod";
import { serverFetchBusinessEnquiriesPage, serverUpdateBusinessEnquiryStatus, serverUpdateBusinessEnquiryNotes } from "@/lib/staff-auth";
import { useStaff } from "@/lib/staff-context";
import { auth } from "@/lib/firebase";
import {
  IdentityScopedMemoryCache,
  registerInboxPerformanceLifecycle,
} from "@/lib/inbox-performance-cache";

const SHADOW = "3px 3px 0px #000";
const BOX: React.CSSProperties = { border: "2px solid #000", background: "#fff" };

const STATUS_COLORS: Record<string, string> = {
  new: "#FFC900",
  reviewing: "#FF90E8",
  contacted: "#23A094",
  approved: "#4CAF50",
  declined: "#B83227",
  spam: "#888888",
  incomplete: "#DDDDDD",
};

const DM_PAGE_SIZE = 40;
const DM_FIRST_PAGE_KEY = "enquiries:first";

type EnquiryPage = {
  data: HodBusinessEnquiry[];
  nextCursor: HodBusinessEnquiryCursor | null;
};

const enquiryCache = new IdentityScopedMemoryCache<EnquiryPage>({
  maxEntries: 64,
  maxAgeMs: 30_000,
  staleWhileRevalidateMs: 120_000,
});

function enquiryCursorKey(cursor: HodBusinessEnquiryCursor | null): string {
  return cursor ? `cursor:${cursor.createdAtMs}:${cursor.id}` : DM_FIRST_PAGE_KEY;
}

function clearEnquiryCache(): void {
  enquiryCache.clearAll();
}

export default function DmEnquiriesPage() {
  const { currentStaff } = useStaff();
  const staffId = currentStaff?.id || null;
  const firebaseUid = auth.currentUser?.uid || null;
  const sessionIdentity = staffId ? `${staffId}:${firebaseUid || "firebase-pending"}` : null;
  const [allRows, setAllRows] = useState<HodBusinessEnquiry[]>([]);
  const [cursor, setCursor] = useState<HodBusinessEnquiryCursor | null>(null);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [searching, setSearching] = useState(false);
  const [updating, setUpdating] = useState(false);

  const [category, setCategory] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const [notesDraft, setNotesDraft] = useState("");
  const [savingNotes, setSavingNotes] = useState(false);
  const identityRef = useRef<string | null>(sessionIdentity);
  const identityEffectRef = useRef<string | null>(sessionIdentity);
  const authGenerationRef = useRef(0);
  const requestGenerationRef = useRef(0);
  const allRowsRef = useRef<HodBusinessEnquiry[]>([]);

  const rowMutationRef = useRef<Set<string>>(new Set());

  if (identityRef.current !== sessionIdentity) {
    identityRef.current = sessionIdentity;
    authGenerationRef.current += 1;
  }

  useEffect(() => registerInboxPerformanceLifecycle(() => {
    authGenerationRef.current += 1;
    requestGenerationRef.current += 1;
    rowMutationRef.current.clear();
    replaceRows([]);
    setCursor(null);
    setHasMore(false);
    setExpandedId(null);
    setNotesDraft("");
  }), []);

  const replaceRows = (rows: HodBusinessEnquiry[]) => {
    allRowsRef.current = rows;
    setAllRows(rows);
  };

  const mergeRows = (existing: HodBusinessEnquiry[], incoming: HodBusinessEnquiry[]) => {
    const merged = [...existing];
    for (const row of incoming) {
      const index = merged.findIndex(item => item.id === row.id);
      if (index >= 0) merged[index] = row;
      else merged.push(row);
    }
    return merged;
  };

  const loadPage = async (
    reset = false,
    options: { useCache?: boolean; retainRows?: boolean } = {},
  ) => {
    const identity = sessionIdentity;
    if (!identity) return;
    const authGeneration = authGenerationRef.current;
    const requestGeneration = ++requestGenerationRef.current;
    const filtered = category !== "all" || statusFilter !== "all" || !!search.trim();
    const isCurrent = () =>
      identityRef.current === identity &&
      authGenerationRef.current === authGeneration &&
      requestGenerationRef.current === requestGeneration;

    setLoading(true);
    setSearching(filtered);
    setUpdating(!!options.retainRows);
    setLoadError("");
    if (reset && !options.retainRows) {
      replaceRows([]);
      setCursor(null);
      setHasMore(false);
    }

    let nextCursor: HodBusinessEnquiryCursor | null = reset ? null : cursor;
    let rows = reset ? (options.retainRows ? allRowsRef.current : []) : allRowsRef.current;

    if (reset && options.useCache !== false) {
      const cached = enquiryCache.read(identity, DM_FIRST_PAGE_KEY);
      if (cached && isCurrent()) {
        rows = cached.value.data;
        replaceRows(rows);
        nextCursor = cached.value.nextCursor;
        setCursor(nextCursor);
        setHasMore(!!nextCursor);
      }
    }

    try {
      if (!isCurrent()) return;
      // A cached first page is display data only; always revalidate it from
      // the beginning instead of accidentally starting at its old cursor.
      const pageCursor = reset ? null : nextCursor;
      const res = await serverFetchBusinessEnquiriesPage(pageCursor, DM_PAGE_SIZE);
      if (!isCurrent()) return;
      enquiryCache.write(identity, enquiryCursorKey(pageCursor), {
        data: [...res.data],
        nextCursor: res.nextCursor,
      });
      rows = reset ? [...res.data] : mergeRows(rows, res.data);
      replaceRows(rows);
      nextCursor = res.nextCursor;
      setCursor(nextCursor);
      setHasMore(!!nextCursor);
    } catch (err) {
      if (!isCurrent()) return;
      console.error(err);
      setLoadError("Could not load DM enquiries. Check the connection and try again.");
    } finally {
      if (isCurrent()) {
        setLoading(false);
        setSearching(false);
        setUpdating(false);
      }
    }
  };

  useEffect(() => {
    const identityChanged = identityEffectRef.current !== sessionIdentity;
    identityEffectRef.current = sessionIdentity;
    if (!sessionIdentity) {
      requestGenerationRef.current += 1;
      clearEnquiryCache();
      replaceRows([]);
      setCursor(null);
      setHasMore(false);
      setExpandedId(null);
      setNotesDraft("");
      return;
    }
    if (identityChanged) {
      requestGenerationRef.current += 1;
      clearEnquiryCache();
      replaceRows([]);
      setCursor(null);
      setHasMore(false);
      setExpandedId(null);
      setNotesDraft("");
    }
  }, [sessionIdentity]);

  useEffect(() => {
    if (!sessionIdentity) return;
    void loadPage(true);
  }, [sessionIdentity]);

  const shown = useMemo(() => {
    const visibleRows = sessionIdentity && identityEffectRef.current === sessionIdentity ? allRows : [];
    return visibleRows.filter(r => {
      if (category !== "all" && r.category !== category) return false;
      if (statusFilter !== "all" && (r.status || "new") !== statusFilter) return false;
      if (search) {
        const term = search.toLowerCase();
        const match = [
          r.artistName, r.instagramUsername, r.phone, r.proposal, r.city, r.genre
        ].some(val => (val || "").toLowerCase().includes(term));
        if (!match) return false;
      }
      return true;
    });
  }, [allRows, category, statusFilter, search, sessionIdentity]);

  const handleStatusChange = async (id: string, newStatus: HodBusinessEnquiryStatus) => {
    if (!currentStaff) return;
    if (rowMutationRef.current.has(id)) return;
    rowMutationRef.current.add(id);
    const identity = sessionIdentity;
    const authGeneration = authGenerationRef.current;
    setUpdating(true);
    try {
      await serverUpdateBusinessEnquiryStatus(id, newStatus);
      if (identityRef.current !== identity || authGenerationRef.current !== authGeneration) return;
      replaceRows(allRowsRef.current.map(r => r.id === id ? { ...r, status: newStatus as any } : r));
      enquiryCache.update(identity, page => ({
        ...page,
        data: page.data.map(r => r.id === id ? { ...r, status: newStatus as any } : r),
      }));
      enquiryCache.markStale(identity, DM_FIRST_PAGE_KEY);
    } catch (e) {
      alert("Failed to update status.");
      if (identityRef.current === identity && authGenerationRef.current === authGeneration) setUpdating(false);
    } finally {
      rowMutationRef.current.delete(id);
      if (identityRef.current === identity && authGenerationRef.current === authGeneration) setUpdating(false);
    }
  };

  const handleSaveNotes = async (id: string) => {
    if (!currentStaff) return;
    if (rowMutationRef.current.has(id)) return;
    rowMutationRef.current.add(id);
    const identity = sessionIdentity;
    const authGeneration = authGenerationRef.current;
    const notesToSave = notesDraft;
    setSavingNotes(true);
    try {
      await serverUpdateBusinessEnquiryNotes(id, notesToSave);
      if (identityRef.current !== identity || authGenerationRef.current !== authGeneration) return;
      replaceRows(allRowsRef.current.map(r => r.id === id ? { ...r, staffNotes: notesToSave } : r));
      enquiryCache.update(identity, page => ({
        ...page,
        data: page.data.map(r => r.id === id ? { ...r, staffNotes: notesToSave } : r),
      }));
      enquiryCache.markStale(identity, DM_FIRST_PAGE_KEY);
      // Keep notesDraft untouched: the operator may still be typing in the
      // expanded lead and this mutation does not justify reloading page one.
    } catch (e) {
      alert("Failed to save notes.");
    } finally {
      rowMutationRef.current.delete(id);
      if (identityRef.current === identity && authGenerationRef.current === authGeneration) setSavingNotes(false);
    }
  };

  const toggleExpand = (r: HodBusinessEnquiry) => {
    if (expandedId === r.id) {
      setExpandedId(null);
    } else {
      setExpandedId(r.id);
      setNotesDraft(r.staffNotes || "");
    }
  };

  const formatDate = (iso?: string) => {
    if (!iso) return "—";
    try {
      return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "2-digit" });
    } catch {
      return "—";
    }
  };

  const CAT_FILTERS = ["all", "collaboration", "dj"];
  const STAT_FILTERS: Array<"all" | HodBusinessEnquiryStatus> = ["all", "incomplete", "new", "reviewing", "contacted", "approved", "declined", "spam"];

  return (
    <div className="flex-1 min-h-0 min-w-0 max-w-7xl mx-auto pb-20 w-full overflow-y-auto overflow-x-hidden p-2 md:p-0" style={{ WebkitOverflowScrolling: "touch" }} data-testid="dm-enquiries-page">
      <div className="p-4 mb-4 flex flex-wrap items-center gap-3" style={{ ...BOX, background: "#F4F4F0", boxShadow: SHADOW }}>
        <div>
          <div className="text-lg font-black uppercase">Inbox Leads</div>
          <div className="text-xs font-medium" style={{ color: "#444" }}>
            Triage real Instagram and WhatsApp partnership/DJ leads directly inside POS.
          </div>
        </div>
        <div className="ml-auto flex min-w-0 w-full sm:w-auto items-center gap-2">
          <input
            type="text"
            placeholder="Search name, phone, handle..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="px-3 py-2 md:py-1.5 text-sm font-bold min-w-0 w-full sm:w-64"
            aria-label="Search DM enquiries"
            style={{ ...BOX, boxShadow: "2px 2px 0px #000", outline: "none" }}
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-4 mb-4 items-center">
        <div className="flex flex-wrap gap-2">
          {CAT_FILTERS.map(c => (
            <button
              key={c}
              onClick={() => setCategory(c)}
              className="px-3 py-1.5 text-xs font-black uppercase transition-all hover:-translate-y-px active:translate-y-0 focus:outline-none focus:ring-2 focus:ring-black"
              style={{
                ...BOX,
                background: category === c ? "#FF90E8" : "#fff",
                boxShadow: category === c ? SHADOW : "2px 2px 0px #000",
                transform: category === c ? "translate(-1px,-1px)" : "none",
                cursor: "pointer",
              }}
            >
              {c}
            </button>
          ))}
        </div>
        <div className="w-px h-6 bg-black opacity-20"></div>
        <div className="flex gap-2 flex-wrap">
          {STAT_FILTERS.map(s => (
            <button
              key={s}
              onClick={() => setStatusFilter(s)}
              className="px-3 py-1.5 text-xs font-black uppercase transition-all hover:-translate-y-px active:translate-y-0 focus:outline-none focus:ring-2 focus:ring-black"
              style={{
                ...BOX,
                background: statusFilter === s ? (STATUS_COLORS[s] || "#fff") : "#fff",
                color: (statusFilter === s && (s === "approved" || s === "declined" || s === "contacted" || s === "spam")) ? "#fff" : "#000",
                boxShadow: statusFilter === s ? SHADOW : "2px 2px 0px #000",
                transform: statusFilter === s ? "translate(-1px,-1px)" : "none",
                cursor: "pointer",
              }}
            >
              {s}
            </button>
          ))}
        </div>
      </div>

      {loadError && (
        <div className="mb-4 flex items-center justify-between gap-3 p-3 font-bold" style={{ ...BOX, background: "#FFF0F0", borderColor: "#B83227" }}>
          <span>{loadError}</span>
          <button type="button" onClick={() => loadPage(true)} className="px-3 py-1 text-xs font-black uppercase" style={{ ...BOX, boxShadow: "2px 2px 0px #000" }}>
            Retry
          </button>
        </div>
      )}

      {(loading || updating || searching) && (
        <div
          className="mb-3 p-2 text-xs font-black uppercase bg-[#FFF9C4] border-2 border-black"
          data-testid={searching ? "status-dm-searching" : updating ? "status-dm-updating" : "status-dm-loading"}
        >
          {searching
            ? "Filtering loaded enquiries…"
            : updating
              ? "Updating enquiries…"
              : "Loading enquiries…"}
        </div>
      )}
      {(category !== "all" || statusFilter !== "all" || search.trim()) && hasMore && !loading && (
        <div className="mb-3 p-2 text-xs font-bold text-[#856404] bg-[#FFF9C4] border-2 border-[#F2C744]" data-testid="status-filter-coverage">
          Filters apply to the loaded results. Load More to search older enquiries.
        </div>
      )}

      <p className="md:hidden mb-2 text-xs font-bold text-gray-600" id="dm-swipe-hint">Swipe the table left or right to see all columns and actions.</p>
      <div
        className="w-full min-w-0 max-w-full overflow-x-auto overscroll-x-contain focus-visible:outline focus-visible:outline-2 focus-visible:outline-black"
        style={{ ...BOX, boxShadow: SHADOW, WebkitOverflowScrolling: "touch" }}
        role="region"
        aria-label="DM enquiries table, scroll horizontally for all columns"
        tabIndex={0}
        data-testid="dm-enquiries-table-scroll"
      >
        <table className="w-full min-w-[900px] text-sm" style={{ borderCollapse: "collapse", color: "#000" }}>
          <thead>
            <tr style={{ background: "#000", color: "#fff" }}>
              <th className="text-left px-3 py-2 font-black uppercase">Date</th>
              <th className="text-left px-3 py-2 font-black uppercase">Category</th>
              <th className="text-left px-3 py-2 font-black uppercase">Profile</th>
              <th className="text-left px-3 py-2 font-black uppercase">Ask</th>
              <th className="text-left px-3 py-2 font-black uppercase">Status</th>
              <th className="text-left px-3 py-2 font-black uppercase">Source</th>
              <th className="text-right px-3 py-2 font-black uppercase">Actions</th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && !loading && (
              <tr><td colSpan={7} className="px-3 py-6 text-center font-bold text-gray-500">No leads found.</td></tr>
            )}
            {shown.map((r, i) => {
              const isExp = expandedId === r.id;
              const sColor = STATUS_COLORS[r.status || "new"] || "#ddd";
              return (
                <React.Fragment key={r.id}>
                  <tr
                    onClick={() => toggleExpand(r)}
                    style={{ borderTop: "2px solid #000", cursor: "pointer" }}
                    className={`transition-colors ${isExp ? "bg-gray-100" : (i % 2 ? "bg-[#F4F4F0]" : "bg-white")} hover:bg-[#EAEAEA]`}
                  >
                    <td className="px-3 py-2 font-bold text-gray-600 whitespace-nowrap">{formatDate(r.submittedAt || r.createdAt)}</td>
                    <td className="px-3 py-2 font-black uppercase">
                      {r.category === "dj" ? "DJ" : "Collab"}
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-black text-base max-w-sm break-words [overflow-wrap:anywhere]">{r.artistName || r.instagramUsername || "—"}</div>
                      {r.followerCount ? <div className="text-xs font-bold text-gray-500">{r.followerCount.toLocaleString("en-IN")} followers</div> : null}
                      {r.phone ? <div className="text-xs font-black text-gray-700">📱 {r.phone}</div> : null}
                    </td>
                    <td className="px-3 py-2 font-bold">
                      {r.collaborationType === "barter" ? "Barter" : 
                       (r.expectedAmount || r.preferredAmount) ? `Rs. ${(r.expectedAmount || r.preferredAmount)?.toLocaleString("en-IN")}` : "Open / Negotiable"}
                    </td>
                    <td className="px-3 py-2">
                      <span className="px-2 py-1 text-xs font-black uppercase border-2 border-black" style={{ background: sColor, color: (r.status === "approved" || r.status === "declined" || r.status === "contacted" || r.status === "spam") ? "#fff" : "#000" }}>
                        {r.status || "new"}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-bold uppercase text-xs">
                      {r.source}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <div className="flex items-center justify-end gap-2" onClick={e => e.stopPropagation()}>
                        {r.instagramUsername && (
                          <a href={`https://instagram.com/${r.instagramUsername.replace("@", "")}`} target="_blank" rel="noreferrer"
                             className="px-2 py-1 text-xs font-black uppercase bg-white border-2 border-black hover:-translate-y-px hover:shadow-[2px_2px_0px_#000] active:translate-y-0 active:shadow-none focus:outline-none focus:ring-2 focus:ring-[#FF90E8] transition-all">
                            IG
                          </a>
                        )}
                        {r.phone && (
                          <a href={`https://wa.me/${r.phone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer"
                             className="px-2 py-1 text-xs font-black uppercase bg-[#25D366] text-white border-2 border-black hover:-translate-y-px hover:shadow-[2px_2px_0px_#000] active:translate-y-0 active:shadow-none focus:outline-none focus:ring-2 focus:ring-[#FF90E8] transition-all">
                            WA
                          </a>
                        )}
                        {r.phone && (
                          <a href={`tel:${r.phone}`}
                             className="px-2 py-1 text-xs font-black uppercase bg-black text-white border-2 border-black hover:-translate-y-px hover:shadow-[2px_2px_0px_#000] active:translate-y-0 active:shadow-none focus:outline-none focus:ring-2 focus:ring-[#FF90E8] transition-all">
                            Call
                          </a>
                        )}
                      </div>
                    </td>
                  </tr>
                  {isExp && (
                    <tr style={{ background: "#FAFAFA", borderBottom: "4px solid #000" }}>
                      <td colSpan={7} className="p-4">
                        <div className="flex flex-col md:flex-row gap-6 max-md:w-[calc(100vw-4.5rem)]">
                          
                          {/* Left: Details */}
                          <div className="flex-1 min-w-0 space-y-4">
                            <div>
                              <div className="text-xs font-black text-gray-500 uppercase mb-1">Proposal / Pitch</div>
                              <div className="text-sm font-medium whitespace-pre-wrap break-words [overflow-wrap:anywhere] p-3 border-2 border-black bg-white">
                                {r.proposal || r.originalMessage || "No proposal provided."}
                              </div>
                            </div>
                            
                            <div className="grid grid-cols-2 gap-4">
                              <div>
                                <div className="text-xs font-black text-gray-500 uppercase mb-1">Genre / Style</div>
                                <div className="text-sm font-bold">{r.genre || "—"}</div>
                              </div>
                              <div>
                                <div className="text-xs font-black text-gray-500 uppercase mb-1">City</div>
                                <div className="text-sm font-bold">{r.city || "—"}</div>
                              </div>
                              <div>
                                <div className="text-xs font-black text-gray-500 uppercase mb-1">Media Link</div>
                                <div className="text-sm font-bold truncate">
                                  {r.mediaLink ? <a href={r.mediaLink} target="_blank" rel="noreferrer" className="underline text-blue-600">Link</a> : "—"}
                                </div>
                              </div>
                              <div>
                                <div className="text-xs font-black text-gray-500 uppercase mb-1">Phone Number</div>
                                <div className="text-sm font-black">
                                  {r.phone ? <a href={`tel:${r.phone}`} className="underline">{r.phone}</a> : "—"}
                                </div>
                              </div>
                            </div>
                          </div>

                          {/* Right: Actions / Notes */}
                          <div className="w-full md:w-80 space-y-4">
                            <div>
                              <div className="text-xs font-black text-gray-500 uppercase mb-1">Update Status</div>
                              <select 
                                value={r.status || "new"}
                                 onChange={(e) => handleStatusChange(r.id, e.target.value as HodBusinessEnquiryStatus)}
                                className="w-full p-2 border-2 border-black font-bold text-sm bg-white cursor-pointer outline-none"
                              >
                                {STAT_FILTERS.filter(s => s !== "all").map(s => (
                                  <option key={s} value={s}>{s.toUpperCase()}</option>
                                ))}
                              </select>
                            </div>
                            
                            <div>
                              <div className="text-xs font-black text-gray-500 uppercase mb-1">Staff Notes (Internal)</div>
                              <textarea 
                                value={notesDraft}
                                onChange={e => setNotesDraft(e.target.value)}
                                className="w-full h-24 p-2 border-2 border-black text-sm bg-white font-medium outline-none resize-none mb-2"
                                placeholder="Add internal triage notes..."
                              />
                              <button 
                                onClick={() => handleSaveNotes(r.id)}
                                disabled={savingNotes || notesDraft === (r.staffNotes || "")}
                                className="w-full px-3 py-2 text-sm font-black uppercase border-2 border-black transition-all"
                                style={{
                                  background: (notesDraft !== (r.staffNotes || "")) ? "#FFC900" : "#ddd",
                                  boxShadow: (notesDraft !== (r.staffNotes || "")) ? "2px 2px 0px #000" : "none",
                                  transform: (notesDraft !== (r.staffNotes || "")) ? "translate(-1px,-1px)" : "none",
                                  cursor: (notesDraft !== (r.staffNotes || "")) ? "pointer" : "not-allowed"
                                }}
                              >
                                {savingNotes ? "Saving..." : "Save Notes"}
                              </button>
                            </div>
                          </div>

                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {hasMore && (
        <div className="mt-4 text-center">
          <button 
            onClick={() => loadPage(false)}
            disabled={loading}
            className="px-6 py-2 text-sm font-black uppercase border-2 border-black bg-white transition-all hover:-translate-y-px active:translate-y-0 focus:outline-none focus:ring-2 focus:ring-black"
            style={{ boxShadow: SHADOW, cursor: loading ? "wait" : "pointer" }}
          >
            {loading ? "Loading..." : "Load More"}
          </button>
        </div>
      )}

    </div>
  );
}
