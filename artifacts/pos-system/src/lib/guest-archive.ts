// Parse quoted Google Sheets CSV, retaining only contact columns.
export function archiveContacts(text: string) {
  const out: { phone: string; name: string }[] = [];
  let row: string[] = [],
    value = "",
    quoted = false,
    phone = -1,
    name = -1;
  const consume = () => {
    row.push(value);
    value = "";
    if (row.some((s) => s.trim())) {
      if (phone < 0) {
        const cols = row.map((s) => s.toLowerCase().replace(/[^a-z]/g, ""));
        phone = cols.findIndex((s) =>
          [
            "phone",
            "phonenumber",
            "mobile",
            "mobilenumber",
            "number",
            "guestphone",
            "customerphone",
            "whatsappnumber",
          ].includes(s),
        );
        name = cols.findIndex((s) =>
          ["name", "customername", "guestname", "fullname"].includes(s),
        );
        if (phone < 0)
          throw Error("CSV needs a Phone, Mobile or Number heading.");
      } else
        out.push({
          phone: (row[phone] || "").trim().slice(0, 64),
          name: (row[name] || "").trim().slice(0, 72),
        });
    }
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') {
        value += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && ch === ",") {
      row.push(value);
      value = "";
    } else if (!quoted && ch === "\n") consume();
    else if (ch !== "\r") value += ch;
  }
  if (quoted) throw Error("CSV has an unclosed quoted value.");
  consume();
  if (!out.length || out.length > 60000)
    throw Error("Choose a CSV with 1 to 60,000 contacts.");
  return out;
}
