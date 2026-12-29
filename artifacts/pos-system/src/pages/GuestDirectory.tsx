import { useEffect, useState } from "react";
import {
  guestList,
  guestAudit,
  guestCalls,
  guestImport,
  refreshCustomers,
  GROUP_LABEL,
  type Group,
  type GuestPage,
  type ArchiveReview,
  type ArchiveContact,
} from "@/lib/club-promo";
import { archiveContacts } from "@/lib/guest-archive";

const card = "border-2 border-black bg-white shadow-[3px_3px_0_#000]";
const btn =
  "border-2 border-black px-3 py-2 text-xs font-black disabled:opacity-50";
const fmt = (n: number) => n.toLocaleString("en-IN");
const date = (at: number) =>
  at
    ? new Date(at).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "Date unavailable";
const sources = [
  "answered",
  "missed",
  "tickets",
  "guestlist",
  "entry",
  "tables",
  "aggregators",
  "covers",
  "walkins",
  "waitlist",
  "express",
  "corporate",
  "chats",
  "billing",
  "archive",
] as const;
const label = (source: Group) =>
  source === "covers"
    ? "Wallets"
    : source === "tables"
      ? "Tables"
      : GROUP_LABEL[source];
const errorText = (e: unknown) =>
  e instanceof Error ? e.message : "Could not load contacts.";
function CallDetails({ phone }: { phone: string }) {
  const [log, setLog] = useState<Awaited<ReturnType<typeof guestCalls>>>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    guestCalls(phone)
      .then((r) => {
        if (active) setLog(r);
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [phone]);
  if (!log) return <p role="status">{error || "Loading calls…"}</p>;
  return (
    <div className="mt-2 max-h-48 overflow-auto">
      <b>
        MyOperator · {log.total} calls{log.total > 100 ? " · latest 100" : ""}
      </b>
      {log.calls.map((c, i) => (
        <div key={i} className="capitalize">
          {c.result} · {date(c.at)}
        </div>
      ))}
    </div>
  );
}
export default function GuestDirectory() {
  const [page, setPage] = useState<GuestPage>();
  const [source, setSource] = useState("");
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [version, reload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [expanded, setExpanded] = useState("");
  const [review, setReview] = useState<{
    rows: ArchiveContact[];
    summary: ArchiveReview;
  }>();
  const busy = !!action || loading;
  useEffect(() => {
    let active = true;
    setLoading(true);
    setExpanded("");
    setError("");
    guestList(source, search, offset)
      .then((p) => {
        if (active) setPage(p);
      })
      .catch((e) => {
        if (active) {
          setError(errorText(e));
          setPage(undefined);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [source, search, offset, version]);
  const refresh = () => {
    setOffset(0);
    reload((v) => v + 1);
  };
  const run = async (title: string, fn: () => Promise<void>) => {
    setAction(title);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setAction("");
    }
  };
  const audit = () =>
    run("Comparing Firebase records without saving…", async () => {
      const r = await guestAudit();
      const sum = (v: Record<string, number>) =>
        Object.values(v).reduce((a, b) => a + b, 0);
      setNotice(
        `Preview only: ${fmt(r.unique)} unique numbers · ${fmt(r.gaps)} new · ${fmt(r.calls)} calls · ${fmt(sum(r.missing))} skipped records · ${fmt(sum(r.conflicts))} multi-number records. Nothing saved.`,
      );
    });
  const sync = () =>
    run(
      "Checking existing records… This can take several minutes.",
      async () => {
        await refreshCustomers();
        setNotice("Sync finished. New contacts are saved automatically.");
        refresh();
      },
    );
  return (
    <div className="space-y-4 text-sm">
      <section className={card + " p-4 space-y-3"}>
        <div className="flex flex-wrap items-center gap-3">
          <div className="mr-auto">
            <div className="font-black text-2xl">
              {page ? fmt(page.total) : "—"} unique contacts
            </div>
            <p className="text-xs">
              One profile per phone number · New contacts sync automatically
            </p>
          </div>
          <button disabled={busy} className={btn} onClick={refresh}>
            Refresh
          </button>
          <button
            disabled={busy}
            className={btn + " bg-[#FFC900]"}
            onClick={sync}
          >
            {page?.synced ? "Recheck records" : "Sync existing records"}
          </button>
          <button className={btn} disabled={busy} onClick={audit}>
            Preview sync
          </button>
        </div>
        {page && !page.synced && (
          <p className="bg-[#fff3bd] p-2 font-bold">
            First setup: sync existing records to include past guests and
            available call history.
          </p>
        )}
        {page?.report && (
          <details className="text-xs">
            <summary className="cursor-pointer font-bold">
              Last full sync: {date(page.synced)} IST · {fmt(page.report.calls)}{" "}
              calls · {page.report.gaps} missing valid numbers
            </summary>
            <p className="my-2">
              Skipped includes blanks, invalid numbers and non-guest records.
              Multiple numbers on one record are flagged for review.
            </p>
            <table className="w-full text-left">
              <thead>
                <tr>
                  <th>Source</th>
                  <th>Checked</th>
                  <th>Skipped</th>
                  <th>Multiple</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(page.report.scanned).map(([s, n]) => (
                  <tr key={s}>
                    <td className="break-all">
                      {s.includes("/") ? "MyOperator" : s}
                    </td>
                    <td>{fmt(n)}</td>
                    <td>{page.report!.missing[s] || 0}</td>
                    <td>{page.report!.conflicts[s] || 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}
        <details className="border-t border-black/20 pt-2">
          <summary className="cursor-pointer font-bold">
            Import historical contacts
          </summary>
          <p className="my-2 text-xs">
            Choose an HOD Archive CSV with a phone column. Only names and phone
            numbers are imported, never visits, spend or marketing permission.
          </p>
          <input
            className="max-w-full text-xs"
            type="file"
            accept=".csv,text/csv"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              setReview(undefined);
              if (file)
                void run("Checking archive…", async () => {
                  if (file.size > 25000000)
                    throw Error("Choose a CSV smaller than 25 MB.");
                  const rows = archiveContacts(await file.text());
                  setReview({ rows, summary: await guestImport(rows) });
                });
            }}
          />
          {review && (
            <div className="bg-[#f4f4f0] p-3 mt-2">
              <b>
                {fmt(review.summary.added)} new · {fmt(review.summary.existing)}{" "}
                existing
              </b>
              <p>
                {review.summary.duplicates} duplicates ·{" "}
                {review.summary.invalid} invalid · {review.summary.conflicts}{" "}
                name differences. Existing names take priority.
              </p>
              <button
                className={btn + " mt-2 bg-[#FF90E8]"}
                disabled={
                  busy || !(review.summary.added + review.summary.existing)
                }
                onClick={() =>
                  run("Saving contacts…", async () => {
                    const r = await guestImport(
                      review.rows,
                      review.summary.revision,
                    );
                    setReview(undefined);
                    setNotice(
                      `${r.added} new contacts saved. No messages sent.`,
                    );
                    refresh();
                  })
                }
              >
                Confirm import
              </button>{" "}
              <button
                disabled={busy}
                className={btn}
                onClick={() => setReview(undefined)}
              >
                Cancel
              </button>
            </div>
          )}
        </details>
      </section>
      {error && (
        <p role="alert" className="border-2 border-black p-3 bg-red-100">
          {error}
        </p>
      )}
      {(action || notice) && (
        <p role="status" className="font-bold">
          {action || notice}
        </p>
      )}
      <section className={card + " p-3 space-y-3"}>
        <form
          className="flex gap-2 flex-wrap"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(text.trim());
            refresh();
          }}
        >
          <input
            aria-label="Search contacts"
            placeholder="Search name or phone number"
            className="flex-1 min-w-36 border-2 border-black px-3 py-2"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button className={btn + " bg-black text-white"} disabled={busy}>
            Search
          </button>
          <button
            type="button"
            className={btn}
            onClick={() => {
              setSearch("");
              setText("");
              setSource("");
              refresh();
            }}
          >
            Clear
          </button>
        </form>
        <div className="flex flex-wrap gap-2">
          {(["", ...sources, "stopped"] as const).map((k) => (
            <button
              key={k}
              className={btn + (k === source ? " bg-[#FF90E8]" : " bg-white")}
              aria-pressed={source === k}
              onClick={() => {
                setOffset(0);
                setSource(k);
              }}
            >
              {k === "stopped" ? "STOP" : k ? label(k) : "All"}{" "}
              {page ? fmt(k ? page.counts[k] || 0 : page.total) : ""}
            </button>
          ))}
        </div>
        <p className="text-xs">
          Use these sources in Messaging → Promos. A call is not a visit or
          permission to send offers. STOP always applies.
        </p>
        {loading ? (
          <p role="status">Loading contacts…</p>
        ) : (
          page && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <b className="mr-auto">
                  {page.count
                    ? `${fmt(offset + 1)}–${fmt(Math.min(offset + 100, page.count))} of ${fmt(page.count)}`
                    : "No matching contacts"}
                </b>
                <button
                  className={btn}
                  disabled={!offset || busy}
                  onClick={() => setOffset(offset - 100)}
                >
                  Previous
                </button>
                <button
                  className={btn}
                  disabled={offset + 100 >= page.count || busy}
                  onClick={() => setOffset(offset + 100)}
                >
                  Next
                </button>
              </div>
              <div className="divide-y divide-black/20">
                {page.rows.map((r) => (
                  <div
                    className="grid sm:grid-cols-[1fr_1.2fr_1fr] gap-2 py-3 items-start"
                    key={r.phone}
                  >
                    <div className="min-w-0 break-words">
                      <b>{r.name || "Guest"}</b>
                      <br />
                      <button
                        className="underline"
                        onClick={() =>
                          run("Copying…", async () => {
                            await navigator.clipboard.writeText("+" + r.phone);
                            setNotice("Phone number copied.");
                          })
                        }
                      >
                        +{r.phone}
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {r.sources.map((t) => (
                        <span
                          key={t}
                          className="text-xs font-bold px-2 py-1 bg-[#f4f4f0]"
                        >
                          {label(t)}
                        </span>
                      ))}
                    </div>
                    <div className="text-xs">
                      <div>{date(r.last)}</div>
                      <span
                        className={
                          r.status === "STOP"
                            ? "text-red-700 font-black"
                            : "font-bold"
                        }
                      >
                        WhatsApp opt-in: {r.status}
                      </span>
                      <br />
                      {r.sources.some(
                        (t) => t === "answered" || t === "missed",
                      ) && (
                        <button
                          className="underline font-bold mt-1"
                          onClick={() =>
                            setExpanded(expanded === r.phone ? "" : r.phone)
                          }
                        >
                          {expanded === r.phone ? "Hide calls" : "View calls"}
                        </button>
                      )}
                      {expanded === r.phone && <CallDetails phone={r.phone} />}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )
        )}
      </section>
    </div>
  );
}
