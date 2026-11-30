// Run from the owner's existing functions folder. No credentials are displayed.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const PROJECT = "hod-tickets";
async function main() {
  if (!fs.existsSync("index.js") || !fs.existsSync("whatsappBot.js")) throw new Error("Run this inside your existing functions folder.");
  const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
  const auth = require(path.join(globalRoot, "firebase-tools/lib/auth.js"));
  const account = auth.getGlobalDefaultAccount();
  if (!account?.tokens?.refresh_token) throw new Error("Run firebase login first.");
  const credential = await auth.getAccessToken(account.tokens.refresh_token, ["https://www.googleapis.com/auth/cloud-platform"]);
  const googleCall = async (url, method = "GET", body) => {
    const res = await fetch(url, { method, headers: { Authorization: `Bearer ${credential.access_token}`,
      "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await res.json();
    if (!res.ok) throw new Error(`Google setup request failed: HTTP ${res.status}. Check your Firebase project access.`);
    return data;
  };
  const secret = `https://secretmanager.googleapis.com/v1/projects/${PROJECT}/secrets/INSTAGRAM_ACCESS_TOKEN`;
  console.log("Checking live functions and configuring Instagram renewal permissions...");
  const base = `https://cloudfunctions.googleapis.com/v2/projects/${PROJECT}/locations/asia-south1/functions/`;
  const webhook = await googleCall(base + "whatsappWebhook");
  const retry = await googleCall(base + "retryPendingBotInbound");
  const project = await googleCall(`https://cloudresourcemanager.googleapis.com/v1/projects/${PROJECT}`);
  const schedulerSA = `${project.projectNumber}-compute@developer.gserviceaccount.com`;
  const policy = await googleCall(secret + ":getIamPolicy");
  policy.bindings ||= [];
  for (const [role, emails] of [
    ["roles/secretmanager.secretAccessor", [webhook.serviceConfig.serviceAccountEmail, retry.serviceConfig.serviceAccountEmail, schedulerSA]],
    ["roles/secretmanager.secretVersionAdder", [schedulerSA]],
  ]) {
    let binding = policy.bindings.find(b => b.role === role && !b.condition);
    if (!binding) { binding = { role, members: [] }; policy.bindings.push(binding); }
    for (const email of emails.filter(Boolean)) if (!binding.members.includes(`serviceAccount:${email}`)) binding.members.push(`serviceAccount:${email}`);
  }
  await googleCall(secret + ":setIamPolicy", "POST", { policy });
  console.log("Instagram-only secret permissions configured.");

  const tokenBinding = webhook.serviceConfig.secretEnvironmentVariables.find(s => s.key === "WHATSAPP_TOKEN");
  if (!tokenBinding) throw new Error("Cannot locate the existing bot WhatsApp credential binding.");
  const tokenData = await googleCall(`https://secretmanager.googleapis.com/v1/projects/${PROJECT}/secrets/${tokenBinding.secret}/versions/${tokenBinding.version}:access`);
  const token = Buffer.from(tokenData.payload.data, "base64").toString().trim();
  const graph = async (route, method = "GET", body) => {
    const res = await fetch("https://graph.facebook.com/v23.0/" + route, {
      method, headers: { Authorization: `Bearer ${token}`, ...(body instanceof FormData ? {} : { "Content-Type": "application/json" }) },
      ...(body ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
    });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(`Meta Flow setup failed: HTTP ${res.status}, code ${Number(data.error?.code) || 0}. No token was logged.`);
    return data;
  };
  const stateFile = ".hod-bot-date-correction-state.json";
  const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : {};
  const source = fs.readFileSync("whatsappBot.js", "utf8");
  if (!state.flowId) {
    console.log("Creating replacement WhatsApp table form...");
    const oldId = source.match(/DEFAULT_TABLE_FLOW_ID = "(\d+)"/)?.[1];
    const old = await graph(`${oldId}?fields=whatsapp_business_account`);
    if (!old.whatsapp_business_account?.id) throw new Error("Cannot resolve existing Flow's WhatsApp business account.");
    const created = await graph(`${old.whatsapp_business_account.id}/flows`, "POST", {
      name: "HOD Table Rooftop Default " + Date.now(), categories: ["APPOINTMENT_BOOKING"],
    });
    if (!created.id) throw new Error("Meta did not return a Flow ID.");
    state.flowId = created.id;
    fs.writeFileSync(stateFile, JSON.stringify(state));
  }
  const status = await graph(`${state.flowId}?fields=status`);
  if (status.status !== "PUBLISHED") {
    console.log("Uploading and validating replacement form with Meta...");
    const form = new FormData();
    form.append("name", "flow.json"); form.append("asset_type", "FLOW_JSON");
    form.append("file", new Blob([fs.readFileSync("table-booking-flow.json")], { type: "application/json" }), "flow.json");
    const uploaded = await graph(`${state.flowId}/assets`, "POST", form);
    if (uploaded.validation_errors?.length) {
      console.log(JSON.stringify(uploaded.validation_errors));
      throw new Error("Meta rejected the form. Deployment stopped; old live form unchanged.");
    }
    await graph(`${state.flowId}/publish`, "POST", {});
  }
  const published = await graph(`${state.flowId}?fields=status`);
  if (published.status !== "PUBLISHED") throw new Error("Replacement Flow is not published; deployment stopped.");
  // Config overrides both the old built-in ID and any legacy Firebase config.
  const envFile = ".env.hod-tickets";
  let env = fs.existsSync(envFile) ? fs.readFileSync(envFile, "utf8") : "";
  env = env.replace(/^WHATSAPP_TABLE_FLOW_ID=.*\r?\n?/gm, "");
  fs.writeFileSync(envFile, env.trimEnd() + `\nWHATSAPP_TABLE_FLOW_ID=${state.flowId}\n`);
  let index = fs.readFileSync("index.js", "utf8");
  if (!/exports\.renewInstagramToken\s*=/.test(index)) {
    fs.appendFileSync("index.js", '\nexports.renewInstagramToken = require("./instagramToken").renewInstagramToken;\n');
  }
  console.log("Replacement form validated and published. Rooftop default configured.");
  console.log("Setup complete. Now run the Firebase deploy command in README.");
}
main().catch(() => {
  console.error("SETUP STOPPED. Do not deploy yet. Share the preceding non-secret output for help.");
  process.exitCode = 1;
});
