/** Central API base for HOD backend functions & Firestore/Storage compat gateway. */
const env = (import.meta as { env?: Record<string, string | undefined> }).env;
export const HOD_API_BASE = (env?.VITE_HOD_API_BASE || env?.VITE_FUNCTIONS_BASE || "https://api.hodclub.in").replace(/\/+$/, "");
