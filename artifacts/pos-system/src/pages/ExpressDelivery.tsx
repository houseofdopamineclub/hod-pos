import { useEffect, useRef, useState } from "react";
import { QrCode, Send, Mail } from "lucide-react";
import { centeredPinPrompt } from "@/lib/centered-ui";
import { checkManagerPin } from "@/lib/manager-pin";

type Props = {
  id: string;
  phone: string;
  reference: string;
  request: (
    op: string,
    id: string,
    params?: object,
  ) => Promise<{ link?: string; phone?: string; accepted?: boolean }>;
};

export default function ExpressDelivery({
  id,
  phone,
  reference,
  request,
}: Props) {
  const [panel, setPanel] = useState<"qr" | "email" | "whatsapp" | "">("");
  const [qr, setQr] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const lock = useRef(false),
    active = useRef(true),
    approved = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (!qr) return;
    const timer = setTimeout(() => {
      setQr("");
      setPanel("");
    }, 60000);
    return () => clearTimeout(timer);
  }, [qr]);
  async function run(mode: "qr" | "email" | "whatsapp") {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    setError("");
    setQr("");
    setPanel(mode);
    try {
      if (mode !== "whatsapp" && !approved.current) {
        const pin = await centeredPinPrompt(
          "Manager PIN required to " +
            (mode === "qr"
              ? "show the wallet QR."
              : "email this private wallet link."),
          true,
        );
        if (!pin) {
          setPanel("");
          return;
        }
        if (!(await checkManagerPin(pin)))
          throw Error("Incorrect manager PIN.");
        approved.current = true;
      }
      if (!active.current) return;
      if (mode === "email") {
        const result = await request("walletEmail", id, {
          email: email.trim(),
        });
        if (!result.accepted)
          throw Error("Email not confirmed. Show the QR instead.");
        setPanel("");
        setMessage("Email accepted for delivery to " + email.trim() + ".");
        return;
      }
      const data = await request("walletLink", id);
      const url = data.link && new URL(data.link);
      if (
        !url ||
        url.origin !== "https://hodclub.in" ||
        url.searchParams.get("wallet") !== reference ||
        !url.searchParams.get("s") ||
        data.phone !== phone
      )
        throw Error("Wallet not verified. Reopen the linked guest.");
      if (!active.current) return;
      if (mode === "qr") {
        const code = await import("qrcode");
        setQr(await code.toDataURL(url.href, { width: 420, margin: 4 }));
      } else {
        const text = `House of Dopamine · ${reference}\nOpen your private wallet and QR code:\n${url.href}\nPlease do not forward this link.`;
        setMessage(
          "Tap Send in WhatsApp. If it doesn’t open, check that this device is linked.",
        );
        window.location.assign(
          "https://wa.me/" + phone + "?text=" + encodeURIComponent(text),
        );
      }
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Delivery unavailable. Try another option.",
      );
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  const button =
    "flex w-full gap-3 items-center text-left rounded-lg border-2 border-black px-3 py-3 font-black text-sm text-black disabled:opacity-60";
  return (
    <section
      className="space-y-2 text-left"
      aria-label="Manual wallet delivery"
    >
      <div className="text-xs font-bold tracking-wide mt-4 mb-2">
        GIVE THIS GUEST THEIR WALLET
      </div>
      <button
        type="button"
        className={button + " bg-[#FFDC48]"}
        disabled={busy}
        onClick={() => (qr ? (setQr(""), setPanel("")) : run("qr"))}
      >
        <QrCode size={23} />
        {qr ? "HIDE WALLET QR" : "SHOW WALLET QR"}
      </button>
      {panel === "qr" && qr && (
        <div className="bg-white text-center rounded-md border-2 border-black p-2">
          <img
            className="mx-auto w-60 max-w-full"
            src={qr}
            alt="Private wallet QR"
          />
          <p className="text-sm font-semibold">
            Scan with the phone camera · Hides in 60s
          </p>
        </div>
      )}
      <button
        type="button"
        className={button + " bg-[#9EEAC5]"}
        disabled={busy}
        onClick={() => run("whatsapp")}
      >
        <Send size={22} />
        <span>
          SEND VIA WHATSAPP <span className="text-xs">(THIS DEVICE)</span>
          <small className="block font-medium">
            Opens +{phone} · Tap Send in WhatsApp
          </small>
        </span>
      </button>
      <button
        type="button"
        className={button + " bg-white"}
        aria-expanded={panel === "email"}
        disabled={busy}
        onClick={() => {
          setPanel(panel === "email" ? "" : "email");
          setMessage("");
          setError("");
          setQr("");
        }}
      >
        <Mail size={22} />
        SEND VIA EMAIL
      </button>
      {panel === "email" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run("email");
          }}
          className="space-y-2 bg-white rounded-lg p-3 border-2 border-black"
        >
          <label className="font-bold text-sm">
            Confirm the email with the guest
            <input
              className="block w-full p-3 border-2 border-black rounded mt-1 font-medium text-base"
              type="email"
              placeholder="guest@example.com"
              autoComplete="off"
              required
              autoFocus
              maxLength={120}
              pattern=".+@.+[.].+"
              value={email}
              disabled={busy}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <button
            disabled={busy}
            className={button + " bg-[#FF90E8] justify-center"}
          >
            Send wallet link
          </button>
        </form>
      )}
      {error && (
        <p className="text-red-800 font-bold text-sm" role="alert">
          {error}
        </p>
      )}
      <div role="status" className="text-sm font-semibold break-words">
        {busy ? "Please wait…" : message}
      </div>
    </section>
  );
}
