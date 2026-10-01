const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

const source = fs.readFileSync("artifacts/pos-system/src/lib/event-drive.ts", "utf8");
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const exportsForTest = {};
new Function("require", "exports", js)(name => {
  assert.equal(name, "./firebase");
  return { auth: { currentUser: null } };
}, exportsForTest);
const { describeDriveError, EventDriveApiError } = exportsForTest;

const geminiCases = [
  ["gemini_auth_failed", /credentials/],
  ["gemini_permission_denied", /denied access/],
  ["gemini_rate_limited", /quota limit/],
  ["gemini_model_unavailable", /model/],
  ["gemini_invalid_request", /rejected.*request/],
  ["gemini_unavailable", /could not read/],
  ["gemini_timeout", /too long/],
  ["gemini_network_error", /could not connect/],
  ["gemini_not_configured", /not configured/],
];
for (const [code, expected] of geminiCases) {
  test(`preserves ${code} even when backend returns 503`, () => {
    const error = describeDriveError(503, {
      ok: false, error: code, message: "PRIVATE KEY https://internal.invalid",
    });
    assert.ok(error instanceof EventDriveApiError);
    assert.equal(error.code, code);
    assert.equal(error.status, 503);
    assert.match(error.message, expected);
    assert.ok(error.message.endsWith(`(${code})`));
    assert.doesNotMatch(error.message, /PRIVATE|internal\.invalid|not deployed/);
  });
}

test("resource 404 is not mistaken for a missing function", () => {
  const error = describeDriveError(404, { ok: false, error: "drive_file_not_found" });
  assert.equal(error.code, "drive_file_not_found");
  assert.match(error.message, /folder or poster was not found/);
  assert.doesNotMatch(error.message, /endpoint|service.*address|not deployed/);
});

test("storage, parsing and known client errors retain safe actionable messages", () => {
  for (const [code, status, expected] of [
    ["storage_unavailable", 503, /storage/],
    ["vision_invalid_json", 502, /usable event details/],
    ["invalid_folder_url", 400, /folder link/],
    ["forbidden", 403, /Boss/],
    ["drive_timeout", 504, /Drive took too long/],
    ["service_unavailable", 503, /could not complete/],
  ]) {
    const error = describeDriveError(status, { error: code });
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    assert.match(error.message, expected);
  }
});

test("unknown, malformed and inherited-looking codes never echo arbitrary server content", () => {
  for (const data of [
    null, undefined, "PRIVATE", [], { error: { message: "PRIVATE" } },
    { error: "PRIVATE_KEY", message: "PRIVATE_TOKEN" },
    { error: "constructor" }, { error: "toString" }, { error: "__proto__" },
  ]) {
    const error = describeDriveError(503, data);
    assert.equal(error.code, "api_error");
    assert.match(error.message, /HTTP 503/);
    assert.doesNotMatch(error.message, /PRIVATE|constructor|toString|__proto__|not deployed/);
  }
});

test("unstructured 404, auth and rate errors use bounded status-specific fallbacks", () => {
  for (const [status, expected] of [
    [404, /configured address/], [401, /Sign in/], [403, /Boss/],
    [429, /limit/], [500, /diagnostics/],
  ]) {
    assert.match(describeDriveError(status, {}).message, expected);
  }
  assert.equal(describeDriveError(NaN, null).status, 0);
  assert.doesNotMatch(describeDriveError(NaN, null).message, /NaN/);
});

test("caller uses the safe mapper and keeps network failure separate from backend errors", () => {
  assert.match(source, /throw describeDriveError\(res\.status, data\)/);
  assert.match(source, /new EventDriveApiError\("network_error", 0,/);
  assert.doesNotMatch(source, /endpoint is not deployed|data\?\.message/);
});