// Convenience only: never a session, role claim, PIN, or authentication bypass.
const KEY = "hod.remembered-owner.v1";
export function readRememberedOwner(): string {
  try {
    const id = localStorage.getItem(KEY) || "";
    return /^[A-Z0-9_-]{1,64}$/.test(id) ? id : "";
  } catch { return ""; }
}
export function saveRememberedOwner(id: string): boolean {
  try {
    localStorage.setItem(KEY, id);
    return true;
  } catch { return false; }
}
export function forgetRememberedOwner(): void {
  try { localStorage.removeItem(KEY); } catch { /* Storage may be unavailable. */ }
}
