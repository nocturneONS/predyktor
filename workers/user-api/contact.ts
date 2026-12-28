// Formularz kontaktowy w Pomocy (właściciel, 28.12.2026, 11:18). Wiadomość idzie e-mailem na support@owltips.app; nigdzie jej nie zapisujemy.
// Odpowiedź z poczty trafia prosto do piszącego (Reply-To). Limity: na adres IP i dzienny na całą stronę, bo konto ma 200 e-maili na dobę.
import type { Reply, WaitlistEnv } from "./waitlist";
export const PER_IP = 5, PER_DAY = 40, MIN = 10, MAX = 3000;
const EMAIL = /^[A-Za-z0-9][A-Za-z0-9._%+-]{0,63}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/;
const bump = async (db: D1Database, day: string, who: string) => Number((await db.prepare("INSERT INTO tries (day, who, n) VALUES (?, ?, 1) ON CONFLICT(day, who) DO UPDATE SET n = n + 1 RETURNING n").bind(day, who).first<{ n: number }>())?.n ?? 0);
/** Skrót adresu IP z dniem i sekretem: bez sekretu nie da się go odwrócić, a po północy jest inny. */
async function mark(secret: string, day: string, ip: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return "c:" + Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("contact:" + day + ":" + ip))), (x) => x.toString(16).padStart(2, "0")).join("").slice(0, 20);
}
export async function contact(env: WaitlistEnv, ip: string, input: Record<string, any> | null, now = Date.now()): Promise<Reply> {
  if (!env.WAITLIST || !env.GATE_SECRET || !env.EMAIL) return { status: 503, body: { error: "contact_not_configured" } };
  if (input?.website) return { status: 200, body: { ok: true } }; // pole-pułapka: wypełniają je tylko boty
  const email = String(input?.email ?? "").trim(), text = String(input?.message ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim(), lang = /^[a-z]{2}$/.test(String(input?.lang)) ? input!.lang : "?";
  if (email.length > 200 || email.includes("..") || !EMAIL.test(email)) return { status: 400, body: { error: "invalid_email" } };
  if (text.length < MIN || text.length > MAX) return { status: 400, body: { error: "invalid_message" } };
  const day = new Date(now).toISOString().slice(0, 10), db = env.WAITLIST;
  await db.prepare("DELETE FROM tries WHERE day < ?").bind(day).run();
  if (await bump(db, day, await mark(env.GATE_SECRET, day, ip)) > PER_IP || await bump(db, day, "contact") > PER_DAY) return { status: 429, body: { error: "too_many" } };
  try {
    await env.EMAIL.send({ from: { email: "no-reply@owltips.app", name: "Owltips: formularz" }, to: "support@owltips.app", replyTo: email, subject: "Wiadomość ze strony od " + email,
      text: text + "\n\n---\nOd: " + email + "\nJęzyk strony: " + lang + "\nOdpowiedź na tę wiadomość trafi do nadawcy. Adresu nie sprawdzaliśmy.\n" });
    return { status: 200, body: { ok: true } };
  } catch (e: any) { console.error(JSON.stringify({ event: "contact_mail_failed", code: String(e?.code ?? "unknown").slice(0, 60) })); return { status: 503, body: { error: "not_sent" } }; }
}
