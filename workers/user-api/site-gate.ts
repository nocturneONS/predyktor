// Licznik do otwarcia (26.12.2026, decyzja właściciela): do SITE_OPEN_AT dane widzi tylko admin i redaktor. Potem blokada znika sama, bez wdrożenia.
// Bez zmiennej SITE_OPEN_AT (testy, staging) API działa jak zwykle.
export interface GateEnv { SITE_OPEN_AT?: string; GATE_SECRET?: string }

export function siteClosed(env: GateEnv, now = Date.now()): boolean {
  const at = Date.parse(env.SITE_OPEN_AT ?? ""); return Number.isFinite(at) && now < at;
}
// Statystyki strony z licznikiem oraz pliki o losowych nazwach (obrazków nie da się pobrać z tokenem).
export const OPEN_WHEN_CLOSED = /^\/(?:stats\/(?:view|time)|news\/cover\/[a-z0-9-]+\.webp|avatars?\/[\w./-]+)$/;

/** Przepustka zespołu wystawiana przez stronę (functions/gate.js w predyktor-www): „<koniec>.<hmac>”. Serwer strony dołącza ją, gdy sam pobiera news. */
export async function validPass(value: string | null, secret: string | undefined, now = Date.now()): Promise<boolean> {
  const m = /^(\d{13})\.([0-9a-f]{64})$/.exec(value ?? ""); if (!m || !secret || Number(m[1]) < now) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, Uint8Array.from(m[2]!.match(/../g)!, (h) => parseInt(h, 16)), new TextEncoder().encode("owl-gate:" + m[1]));
}
export async function isStaff(sql: any, userId: string): Promise<boolean> {
  const rows = await sql`SELECT (p.role = 'admin' OR ed.auth_user_id IS NOT NULL) AS staff FROM app_private.user_profiles p
    LEFT JOIN app_private.editors ed ON ed.auth_user_id = p.auth_user_id WHERE p.auth_user_id = ${userId}::uuid AND p.status = 'active' LIMIT 1` as { staff: boolean }[];
  return rows[0]?.staff === true;
}
