import { useState, useEffect, useRef } from "react";
import { auth } from "@/lib/firebase";
import { uploadPromoMedia } from "@/lib/club-promo";

type DeliveryMode = "off" | "test" | "live";
type Feature = {
  headline: string;
  full: string;
  compact: string;
  start: number;
  end: number;
  url: string;
};
type Form = {
  id: string;
  headline: string;
  poster: string;
  block: string;
  start: string;
  end: string;
  enabled: boolean;
  whatsapp: boolean;
  instagram: boolean;
  missed: boolean;
  answered: boolean;
};
type Campaign = Form & {
  posterUrl: string;
  feature: Feature;
  calls: boolean;
  revision: number;
  pauseReason: string;
  attempts: number;
  stops: number;
  failed: number;
};
type Night = { id: string; date: string; title: string };
type Lead = {
  ref: string;
  phone: string;
  created: number;
  department: string;
  result: string;
  permission: string;
  state: string;
  reason: string;
  delivery: string;
};
type Data = {
  config: Campaign | null;
  events: Night[];
  leads: Lead[];
  next: string;
  utility?: {
    mode: DeliveryMode;
    revision: number;
    lastFour: string;
    expires: number;
    consent: string;
    supportsTeamManaged?: boolean;
    teamManaged?: boolean;
    prompt: string;
    button: string;
    body: string;
    reason: string;
  };
};
type Check = {
  quality: string;
  ready: boolean;
  verified: boolean;
};
const card = "border-2 border-black bg-white p-4 shadow-[3px_3px_0_black]";
const button =
  "border-2 border-black rounded-md px-3 py-2 font-black text-xs shadow-[2px_2px_0_black] active:shadow-none disabled:opacity-40";
const input =
  "block w-full min-w-0 p-2 text-sm font-medium rounded-md border-2 border-black bg-white mt-1";
const label = "text-xs font-bold block";
const format = (ms: number) =>
  new Date(ms).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
const nye = "2026-12-31";
const posterUrl = import.meta.env.BASE_URL + "hod-portal-call.jpg";
const defaults = (e?: Night): Form => ({
  id: e?.id || "",
  start: new Date(Date.now() + 19800000).toISOString().slice(0, 16),
  end: e ? e.date + "T23:59" : "",
  headline: e?.date === nye ? "The Portal to Future — NYE 2027" : "",
  poster: "",
  block: "",
  enabled: false,
  whatsapp: true,
  instagram: true,
  missed: true,
  answered: true,
});
const pretty = (s: string) => s.replaceAll("_", " ");
async function api<T>(action: string, fields: object = {}) {
  const user = auth.currentUser;
  if (!user) throw Error("Please sign in again as Boss.");
  const res = await fetch(
    "https://asia-south1-hod-tickets.cloudfunctions.net/hodCallDesk",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${await user.getIdToken()}`,
      },
      body: JSON.stringify({ action, ...fields }),
      signal: AbortSignal.timeout(150000),
    },
  );
  const data = await res.json();
  if (!res.ok) throw Error(pretty(data.error || "Request failed."));
  if (auth.currentUser?.uid !== user.uid) throw Error("Session changed.");
  return data as T;
}
function List({ rows }: { rows: Lead[] }) {
  const [filter, choose] = useState("all");
  const [search, setSearch] = useState("");
  const visible = rows.filter(
    (l) =>
      (filter === "all" ||
        filter === l.result ||
        (filter === "review" && !["missed", "answered"].includes(l.result))) &&
      `${l.phone} ${l.department}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  return (
    <section className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        {["all", "missed", "answered", "review"].map((k, i) => (
          <button
            key={k}
            aria-pressed={filter === k}
            onClick={() => choose(k)}
            className={`border-2 border-black rounded-lg p-3 text-left ${filter === k ? "shadow-[3px_3px_0_black]" : "opacity-75"}`}
            style={{ background: ["#fff", "#ffb7d9", "#94e5c1", "#ffe181"][i] }}
          >
            <span className="font-bold text-xs uppercase">
              {k === "all" ? "All calls" : k === "review" ? "Unconfirmed" : k}
            </span>
            <strong className="block text-3xl">
              {
                rows.filter(
                  (l) =>
                    k === "all" ||
                    l.result === k ||
                    (k === "review" &&
                      !["missed", "answered"].includes(l.result)),
                ).length
              }
            </strong>
          </button>
        ))}
      </div>
      <div className={card}>
        <label className={label}>
          Find a number or department in loaded calls
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={input}
            type="search"
            placeholder="Search call leads"
          />
        </label>
        <p className="text-xs my-3">
          {visible.length} shown · Times in IST · Calls retained for 30 days
        </p>
        {visible.map((l) => (
          <article
            key={l.ref}
            className="border-t border-black/20 py-3 grid gap-2 md:grid-cols-[1.1fr_1fr_1fr] text-sm"
          >
            <div>
              <strong>
                {l.phone ? "+" + l.phone : "Awaiting caller details"}
              </strong>
              <div className="text-xs">
                {format(l.created)} · {l.department || "No department"}
              </div>
            </div>
            <div>
              <b className="capitalize">{l.result}</b>
              <div className="text-xs">
                Permission: {pretty(l.permission || "unverified")}
              </div>
            </div>
            <div className="break-words">
              <b className="capitalize">{pretty(l.delivery || l.state)}</b>
              <div className="text-xs">{pretty(l.reason)}</div>
            </div>
          </article>
        ))}
        {!visible.length && (
          <p className="py-6 text-center font-bold">
            {rows.length
              ? "No matching calls."
              : "No new calls yet. Previous diagnostic calls are not imported."}
          </p>
        )}
      </div>
    </section>
  );
}
export default function CallDesk() {
  const [data, setData] = useState<Data | null>(null),
    [mode, setMode] = useState<"calls" | "event" | "automation">("calls");
  const [form, update] = useState<Form>(defaults()),
    [preview, setPreview] = useState<Campaign | null>(null),
    [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [note, setNote] = useState(""),
    [mobile, setMobile] = useState(""),
    [check, setCheck] = useState<Check | null>(null);
  const guard = useRef(false);
  const current = data?.config,
    revision = current?.revision || 0;
  function load(d: Data) {
    setData(d);
    setDirty(false);
    setCheck(null);
    update(
      d.config || defaults(d.events.find((e) => e.date === nye) || d.events[0]),
    );
    setPreview(d.config);
  }
  async function run(name: string, fn: () => Promise<void>) {
    if (guard.current) return;
    guard.current = true;
    setBusy(name);
    setNote("");
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      guard.current = false;
      setBusy("");
    }
  }
  function refresh() {
    if (dirty && !confirm("Discard your unsaved edits?")) return;
    return run("Refreshing", async () => load(await api<Data>("workspace")));
  }
  useEffect(() => {
    void refresh();
  }, []);
  function edit(next: Partial<Form>) {
    update((old) => ({ ...old, ...next }));
    setDirty(true);
    setPreview(null);
    setCheck(null);
  }
  const night = data?.events.find((e) => e.id === form.id);
  const [photo, setPhoto] = useState("");
  async function upload(file: File) {
    const p = await uploadPromoMedia(file, "IMAGE", () => {});
    edit({ poster: p.storagePath });
    setPhoto(URL.createObjectURL(file));
  }
  useEffect(
    () => () => {
      if (photo) URL.revokeObjectURL(photo);
    },
    [photo],
  );
  function action(key: string) {
    return run("Saving", async () => {
      load(
        await api<Data>(key, {
          revision,
          confirm: key === "enable" ? "ENABLE" : "",
        }),
      );
      setNote(
        key === "enable"
          ? "Follow-ups enabled for eligible new calls only."
          : "Event highlight disabled. Call mode is unchanged.",
      );
    });
  }
  const utility = data?.utility;
  const [clock, tick] = useState(Date.now());
  useEffect(() => {
    if (!utility?.expires) return;
    const timer = setInterval(() => tick(Date.now()), 5000);
    return () => clearInterval(timer);
  }, [utility?.expires]);
  const delivery =
    utility?.mode === "test" && clock >= utility.expires
      ? "off"
      : utility?.mode;
  const active = delivery === "live";
  function changeMode(next: DeliveryMode) {
    if (!utility) return;
    if (
      next === "test" &&
      !confirm(
        "Start a private test for your own number? Customer follow-ups will be off.",
      )
    )
      return;
    if (
      next === "live" &&
      !confirm(
        "Enable automatic replies? Your team handles verbal permission. Every eligible answered call will trigger a message without an agent check. Missed calls require prior WhatsApp permission. Meta charges may apply.",
      )
    )
      return;
    return run("Updating call replies", async () => {
      const result = await api<Data>("utilityMode", {
        mode: next,
        revision: utility.revision,
        teamManaged: next === "live",
        phone: next === "test" ? mobile : undefined,
        confirm: next === "live" ? "LIVE" : "",
      });
      setData(result);
      setCheck(null);
      setMobile("");
      tick(Date.now());
      setNote(
        next === "off"
          ? "Call replies are off."
          : next === "test"
            ? "Test started. Send the test request below before calling."
            : "Live for eligible new calls.",
      );
    });
  }
  function copyRequest(text: string) {
    return run("Copying", async () => {
      await navigator.clipboard.writeText(
        "https://wa.me/919686444906?text=" + encodeURIComponent(text),
      );
      setNote(
        "WhatsApp link copied. The phone owner must send the prefilled message.",
      );
    });
  }
  return (
    <main className="flex-1 overflow-y-auto min-h-0 text-black p-3 pb-24">
      <div className="max-w-5xl mx-auto space-y-4">
        <header className="flex flex-wrap gap-3 items-center justify-between">
          <div>
            <h1 className="font-black text-2xl tracking-tight">Call leads</h1>
            <p className="text-xs">MyOperator · HOD Club · All departments</p>
          </div>
          <div className="flex flex-wrap gap-2 items-center">
            <b
              className={`text-xs border border-black rounded-full px-3 py-1 ${active ? "bg-[#94e5c1]" : "bg-[#FFE181]"}`}
            >
              {!data
                ? "Checking status"
                : !utility
                  ? "Update Firebase first"
                  : active
                    ? "Live · Utility"
                    : delivery === "test"
                      ? "Test only · " + utility.lastFour
                      : "Auto-send off"}
            </b>
            {utility && delivery !== "off" && (
              <button
                className={button + " bg-[#ffadac]"}
                disabled={!!busy}
                onClick={() => changeMode("off")}
              >
                Turn off
              </button>
            )}
            <button
              className={button + " bg-white"}
              disabled={!!busy}
              onClick={refresh}
            >
              Refresh
            </button>
          </div>
        </header>
        <nav className="flex gap-1 flex-wrap">
          {(["calls", "event", "automation"] as const).map((k, i) => (
            <button
              key={k}
              className={
                button + (mode === k ? " bg-black text-white" : " bg-white")
              }
              onClick={() => setMode(k)}
            >
              {["Incoming calls", "Featured event", "WhatsApp setup"][i]}
            </button>
          ))}
        </nav>
        {busy && <p role="status">{busy}…</p>}
        {error && (
          <p role="alert" className="bg-[#ffd2ce] p-3 font-bold">
            {error}
          </p>
        )}
        {note && (
          <p role="status" className="bg-[#b6e9d1] p-3 font-bold">
            {note}
          </p>
        )}
        {data && (
          <fieldset disabled={!!busy} className="space-y-4 min-w-0">
            {mode === "calls" && (
              <>
                <List rows={data.leads} />
                {data.next && (
                  <button
                    className={button + " bg-white"}
                    onClick={() =>
                      run("Loading", async () => {
                        const page = await api<Data>("workspace", {
                          before: data.next,
                        });
                        setData({
                          ...data,
                          next: page.next,
                          leads: [...data.leads, ...page.leads],
                        });
                      })
                    }
                  >
                    Load older calls
                  </button>
                )}
              </>
            )}
            {mode === "event" && (
              <div className="grid gap-4 md:grid-cols-2">
                <section className={card + " space-y-3 min-w-0"}>
                  <h2 className="font-black text-lg">
                    Choose a featured night
                  </h2>
                  <label className={label}>
                    Published event
                    <select
                      className={input}
                      value={form.id}
                      onChange={(e) => {
                        setPhoto("");
                        edit({
                          ...defaults(
                            data.events.find((x) => x.id === e.target.value),
                          ),
                          block: form.block,
                        });
                      }}
                    >
                      <option value="" disabled>
                        Choose an event
                      </option>
                      {data.events.map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.date} — {e.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className={label}>
                    Headline
                    <input
                      className={input}
                      placeholder="Use event title"
                      value={form.headline}
                      maxLength={85}
                      onChange={(e) => edit({ headline: e.target.value })}
                    />
                  </label>
                  {(["start", "end"] as const).map((k) => (
                    <label className={label} key={k}>
                      {k === "start" ? "Start" : "Last minute"} · IST
                      <input
                        className={input}
                        type="datetime-local"
                        value={form[k]}
                        max={night?.date + "T23:59"}
                        onChange={(e) => edit({ [k]: e.target.value })}
                      />
                    </label>
                  ))}
                  <label className={label}>
                    Poster · JPEG or PNG
                    <input
                      className={input}
                      type="file"
                      accept="image/png,image/jpeg"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void run("Uploading", () => upload(file));
                      }}
                    />
                  </label>
                  {night?.date === nye && !form.poster && (
                    <button
                      className={button + " bg-[#ff90e8]"}
                      onClick={() =>
                        run("Uploading", async () => {
                          const response = await fetch(posterUrl);
                          if (!response.ok) throw Error("Poster unavailable");
                          await upload(
                            new File([await response.blob()], "portal.jpg", {
                              type: "image/jpeg",
                            }),
                          );
                        })
                      }
                    >
                      Use NYE artist poster
                    </button>
                  )}
                  {form.poster && (
                    <button
                      className="text-xs underline"
                      onClick={() => {
                        setPhoto("");
                        edit({ poster: "" });
                      }}
                    >
                      Remove poster
                    </button>
                  )}
                  <p className="text-xs">
                    Event prices, redemption terms and booking links come from
                    the booking system. These optional chat highlights do not
                    change the Utility call message.
                  </p>
                  {(
                    [
                      ["enabled", "Publish featured event"],
                      ["whatsapp", "WhatsApp enquiry replies"],
                      ["instagram", "Instagram enquiry replies"],
                    ] as const
                  ).map(([key, text]) => (
                    <label
                      key={key}
                      className="flex gap-2 text-sm items-center font-semibold"
                    >
                      <input
                        type="checkbox"
                        checked={form[key]}
                        onChange={(e) => edit({ [key]: e.target.checked })}
                      />
                      {text}
                    </label>
                  ))}
                  <label className={label}>
                    Exclude staff and internal numbers · one per line
                    <textarea
                      className={input}
                      value={form.block}
                      onChange={(e) => edit({ block: e.target.value })}
                    />
                  </label>
                  <div className="flex gap-2 flex-wrap">
                    <button
                      className={button + " bg-white"}
                      onClick={() =>
                        run("Previewing", async () =>
                          setPreview(
                            (
                              await api<{ preview: Campaign }>("preview", {
                                edit: form,
                              })
                            ).preview,
                          ),
                        )
                      }
                    >
                      Preview only
                    </button>
                    <button
                      disabled={!night}
                      className={button + " bg-[#f2c744]"}
                      onClick={() => {
                        void run("Saving", async () => {
                          load(
                            await api<Data>("save", { edit: form, revision }),
                          );
                          setPhoto("");
                          setNote(
                            "Chat settings saved. Call mode is unchanged.",
                          );
                        });
                      }}
                    >
                      Save settings
                    </button>
                    {current?.enabled && (
                      <button
                        className={button + " bg-white"}
                        onClick={() => action("disable")}
                      >
                        Disable feature
                      </button>
                    )}
                  </div>
                </section>
                <aside className={card + " space-y-3 self-start"}>
                  <h2 className="font-black text-lg">Message preview</h2>
                  <p className="text-xs">
                    No messages are sent from this preview.
                  </p>
                  {(preview?.posterUrl || photo) && (
                    <img
                      alt="Selected event poster"
                      className="max-h-64 mx-auto object-contain"
                      src={preview?.posterUrl || photo}
                    />
                  )}
                  {preview ? (
                    <>
                      <div className="rounded-lg bg-[#e7ffdb] border border-black p-3 text-sm break-words">
                        <p className="whitespace-pre-wrap">
                          {preview.feature.full}
                        </p>
                      </div>
                      <strong className="text-xs">
                        Compact enquiry highlight
                      </strong>
                      <p className="whitespace-pre-wrap break-words text-sm">
                        {preview.feature.compact}
                      </p>
                    </>
                  ) : (
                    <p>Choose Preview only to check both messages.</p>
                  )}
                </aside>
              </div>
            )}
            {mode === "automation" &&
              (!utility ? (
                <section className={card}>
                  Install the Firebase call update first, then refresh.
                </section>
              ) : (
                <div className="grid gap-4 md:grid-cols-2 items-start">
                  <section className={card + " space-y-4"}>
                    <h2 className="font-black text-lg">Call replies</h2>
                    <p className="text-sm">
                      All departments · Eligible calls queue as soon as the final
                      call summary arrives. Event details follow only when the
                      caller chooses Continue Enquiry.
                    </p>
                    <div className="rounded-lg border border-black bg-[#e7ffdb] p-3 text-sm">
                      <p className="whitespace-pre-wrap">{utility.body}</p>
                      <p className="mt-3 border-t border-black/25 pt-2 text-center font-bold text-[#086558]">
                        {utility.button}
                      </p>
                    </div>
                    <p className="text-xs">
                      Utility only. No event or poster required. The chatbot
                      answers when guests reply.
                    </p>
                    {utility.reason && (
                      <p role="alert">Paused: {pretty(utility.reason)}</p>
                    )}
                    <button
                      className={button + " bg-white"}
                      onClick={() =>
                        run("Checking Meta", async () =>
                          setCheck(await api<Check>("utilityCheck")),
                        )
                      }
                    >
                      Check approval & sender
                    </button>
                    {check && (
                      <p role="status" className="font-bold text-sm">
                        {check.verified
                          ? "Utility approved"
                          : "Template unavailable"}{" "}
                        · {check.quality} ·{" "}
                        {check.ready ? "Ready" : "Sending blocked"}
                      </p>
                    )}
                    <hr />
                    <label className={label}>
                      Your mobile number for a private test
                      <input
                        className={input}
                        type="tel"
                        inputMode="tel"
                        autoComplete="off"
                        value={mobile}
                        onChange={(e) => setMobile(e.target.value)}
                        placeholder="10-digit Indian mobile"
                      />
                    </label>
                    <button
                      className={button + " bg-[#ffe181]"}
                      disabled={!mobile.trim()}
                      onClick={() => changeMode("test")}
                    >
                      Test my number
                    </button>
                    <p className="text-xs">
                      Test lasts one hour. One message per call type, only to
                      your verified phone. It never switches to Live
                      automatically.
                    </p>
                    {delivery === "test" && (
                      <div className="bg-[#fff3bd] p-3 text-sm space-y-3">
                        <b>
                          Testing •••• {utility.lastFour} until{" "}
                          {format(utility.expires)} IST
                        </b>
                        <p>
                          From that phone, send this exact text to +91 96864
                          44906 before calling:
                        </p>
                        <p className="font-bold">{utility.prompt}</p>
                        <button
                          className={button + " bg-white"}
                          onClick={() => copyRequest(utility.prompt)}
                        >
                          Copy test link
                        </button>
                        <p>
                          Wait for the reply. Let one call ring out, then have
                          staff answer the next one. Refresh Incoming calls to
                          see results.
                        </p>
                      </div>
                    )}
                  </section>
                  <section className={card + " space-y-4"}>
                    <h2 className="font-black text-lg">
                      Live for eligible callers
                    </h2>
                    <p className="text-sm">
                      <b>Answered:</b> Your team handles verbal permission. No agent
                      click or prior chat is required in team-managed mode.
                    </p>
                    {!utility.supportsTeamManaged ? (
                      <p role="alert">Update Call Desk Functions before enabling team-managed replies.</p>
                    ) : active && !utility.teamManaged ? (
                      <p role="alert">Currently using prior permission for all calls. Turn off and go live again to switch to team-managed replies.</p>
                    ) : null}
                    <p className="text-sm">
                      <b>Missed:</b> Only callers who already requested WhatsApp
                      follow-ups receive this message. Share this optional link
                      before a call:
                    </p>
                    <p className="bg-[#f4f4f0] p-3 text-sm">
                      {utility.consent}
                    </p>
                    <button
                      className={button + " bg-white"}
                      onClick={() => copyRequest(utility.consent)}
                    >
                      Copy customer permission link
                    </button>
                    <p className="text-sm">
                      One follow-up per number per 24 hours. STOP, staff
                      takeover, active bookings and exclusions take priority. No
                      earlier calls are replayed.
                    </p>
                    <button
                      className={button + " bg-[#94e5c1]"}
                      disabled={active || !check?.ready || !utility.supportsTeamManaged}
                      onClick={() => changeMode("live")}
                    >
                      {active ? "Live for eligible callers" : "Go live"}
                    </button>
                    {!active && !check?.ready && (
                      <p className="text-xs">
                        Check approval & sender before going live.
                      </p>
                    )}
                  </section>
                </div>
              ))}
          </fieldset>
        )}
      </div>
    </main>
  );
}
