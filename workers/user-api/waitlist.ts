// Lista oczekujących na otwarcie (26.12.2026, decyzja właściciela): zapis, potwierdzenie linkiem z e-maila, wypisanie. Dane w D1 predyktor-waitlist.
// Odpowiedź na zapis jest zawsze taka sama, więc nie zdradza, czy adres jest już na liście. Linki są podpisane, nie trzymamy ich w bazie.
export interface WaitlistEnv { WAITLIST?: D1Database; EMAIL?: { send(message: unknown): Promise<unknown> }; GATE_SECRET?: string }
type Row = Record<string, any>;
export type Reply = { status: number; body: Row };
/** Konto może wysłać 200 e-maili na dobę, razem z logowaniem i płatnościami. Reszta zapisów czeka w kolejce. */
export const MAIL_CAP = 150, TRIES_CAP = 10, MAX_SENDS = 3, RESEND_MS = 10 * 60e3, KEEP_UNCONFIRMED_MS = 14 * 86400e3;
const EMAIL = /^[a-z0-9][a-z0-9._%+-]{0,63}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;

type Text = { subject: string; hello: string; ask: string; button: string; gift: string; ignore: string; leave: string; info: string; privacy: string };
export const TEXT: Record<string, Text> = {
  pl: { subject: "Potwierdź zapis na listę Owltips", hello: "Dzięki za zapis na listę Owltips.", ask: "Potwierdź swój adres e-mail:", button: "Potwierdzam zapis", gift: "Otwieramy 14 stycznia 2027. Od 14 do 20 stycznia masz Premium za darmo na koncie Owltips założonym z tym adresem e-mail.", ignore: "Jeśli to nie Ty, zignoruj tę wiadomość. Bez potwierdzenia usuniemy adres po 14 dniach.", leave: "Wypisz mnie z listy", info: "Napiszemy do Ciebie, gdy otworzymy Owltips.", privacy: "Polityka prywatności" },
  en: { subject: "Confirm your place on the Owltips waitlist", hello: "Thanks for joining the Owltips waitlist.", ask: "Confirm your e-mail address:", button: "Confirm", gift: "We open on 14 January 2027. From 14 to 20 January you get Premium for free on an Owltips account created with this e-mail address.", ignore: "If this wasn't you, ignore this message. Without confirmation we delete the address after 14 days.", leave: "Take me off the list", info: "We'll write to you when Owltips opens.", privacy: "Privacy policy" },
  us: { subject: "Confirm your place on the Owltips waitlist", hello: "Thanks for joining the Owltips waitlist.", ask: "Confirm your email address:", button: "Confirm", gift: "We open on January 14, 2027. From January 14 to 20 you get Premium for free on an Owltips account created with this email address.", ignore: "If this wasn't you, ignore this message. Without confirmation we delete the address after 14 days.", leave: "Take me off the list", info: "We'll write to you when Owltips opens.", privacy: "Privacy policy" },
  de: { subject: "Bestätige deinen Platz auf der Owltips-Warteliste", hello: "Danke für deinen Eintrag auf der Owltips-Warteliste.", ask: "Bestätige deine E-Mail-Adresse:", button: "Bestätigen", gift: "Wir öffnen am 14. Januar 2027. Vom 14. bis 20. Januar hast du Premium kostenlos, wenn du dein Owltips-Konto mit dieser E-Mail-Adresse anlegst.", ignore: "Wenn du das nicht warst, ignoriere diese Nachricht. Ohne Bestätigung löschen wir die Adresse nach 14 Tagen.", leave: "Von der Liste streichen", info: "Wir schreiben dir, wenn Owltips öffnet.", privacy: "Datenschutzrichtlinie" },
  es: { subject: "Confirma tu sitio en la lista de espera de Owltips", hello: "Gracias por apuntarte a la lista de espera de Owltips.", ask: "Confirma tu correo electrónico:", button: "Confirmar", gift: "Abrimos el 14 de enero de 2027. Del 14 al 20 de enero tendrás Premium gratis en la cuenta de Owltips creada con este correo.", ignore: "Si no has sido tú, ignora este mensaje. Sin confirmación borramos la dirección a los 14 días.", leave: "Quitarme de la lista", info: "Te escribiremos cuando abramos Owltips.", privacy: "Política de privacidad" },
  it: { subject: "Conferma il tuo posto nella lista d'attesa di Owltips", hello: "Grazie per esserti iscritto alla lista d'attesa di Owltips.", ask: "Conferma il tuo indirizzo e-mail:", button: "Conferma", gift: "Apriamo il 14 gennaio 2027. Dal 14 al 20 gennaio hai Premium gratis sull'account Owltips creato con questo indirizzo e-mail.", ignore: "Se non sei stato tu, ignora questo messaggio. Senza conferma eliminiamo l'indirizzo dopo 14 giorni.", leave: "Toglimi dalla lista", info: "Ti scriveremo quando apriremo Owltips.", privacy: "Informativa sulla privacy" },
  pt: { subject: "Confirma o teu lugar na lista de espera do Owltips", hello: "Obrigado por entrares na lista de espera do Owltips.", ask: "Confirma o teu endereço de e-mail:", button: "Confirmar", gift: "Abrimos a 14 de janeiro de 2027. De 14 a 20 de janeiro tens Premium grátis na conta Owltips criada com este e-mail.", ignore: "Se não foste tu, ignora esta mensagem. Sem confirmação, apagamos o endereço ao fim de 14 dias.", leave: "Retirar-me da lista", info: "Vamos escrever-te quando o Owltips abrir.", privacy: "Política de privacidade" },
  uk: { subject: "Підтвердьте запис до списку очікування Owltips", hello: "Дякуємо за запис до списку очікування Owltips.", ask: "Підтвердьте свою адресу електронної пошти:", button: "Підтвердити", gift: "Відкриваємось 14 січня 2027. З 14 до 20 січня ви матимете Premium безкоштовно в обліковому записі Owltips із цією адресою.", ignore: "Якщо це були не ви, проігноруйте цей лист. Без підтвердження ми видалимо адресу через 14 днів.", leave: "Видалити мене зі списку", info: "Ми напишемо вам, коли відкриється Owltips.", privacy: "Політика конфіденційності" },
};
const hex = (b: ArrayBuffer | Uint8Array) => Array.from(b instanceof Uint8Array ? b : new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
async function sign(secret: string, text: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("waitlist:" + text)));
}
export const tokenFor = async (secret: string, id: string) => id + "." + (await sign(secret, "id:" + id)).slice(0, 40);
async function idFrom(secret: string, token: unknown): Promise<string | null> {
  const m = /^([0-9a-f]{24})\.[0-9a-f]{40}$/.exec(String(token ?? "")); if (!m) return null;
  const want = await tokenFor(secret, m[1]!); let diff = 0; for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ String(token).charCodeAt(i);
  return diff ? null : m[1]!;
}
const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);
/** Dolicza do dziennego licznika i zwraca nową wartość. */
const bump = async (db: D1Database, day: string, who: string) => Number((await db.prepare("INSERT INTO tries (day, who, n) VALUES (?, ?, 1) ON CONFLICT(day, who) DO UPDATE SET n = n + 1 RETURNING n").bind(day, who).first<Row>())?.n ?? 0);

export async function message(secret: string, p: { id: string; email: string; lang: string }) {
  const lang = Object.hasOwn(TEXT, p.lang) ? p.lang : "en", t = TEXT[lang]!, token = await tokenFor(secret, p.id), yes = "https://owltips.app/#confirm=" + token, no = "https://owltips.app/#leave=" + token, policy = "https://owltips.app/" + (lang === "pl" ? "" : lang + "/") + "privacy/";
  return {
    from: { email: "no-reply@owltips.app", name: "Owltips" }, to: p.email, replyTo: "support@owltips.app", subject: t.subject,
    text: [t.hello, t.ask + "\n" + yes, t.gift + " " + t.info, t.ignore, t.leave + ": " + no + "\n" + t.privacy + ": " + policy].join("\n\n") + "\n",
    html: `<!doctype html><html lang="${lang === "us" ? "en-US" : lang}"><meta charset="utf-8"><body style="font:16px/1.6 Arial,sans-serif;color:#111827;max-width:560px;margin:0 auto;padding:24px"><p><b>${t.hello}</b></p><p>${t.ask}</p>`
      + `<p><a href="${yes}" style="display:inline-block;padding:13px 22px;border-radius:10px;background:#d2f51d;color:#0b0e12;font-weight:bold;text-decoration:none">${t.button}</a></p><p>${t.gift} ${t.info}</p><p style="font-size:14px;color:#4b5563">${t.ignore}</p><p style="font-size:14px"><a href="${no}" style="color:#4b5563">${t.leave}</a> · <a href="${policy}" style="color:#4b5563">${t.privacy}</a></p></body></html>`,
  };
}
/** Wysyła potwierdzenie, jeśli mieści się w dziennej puli. Zwraca false, gdy wiadomość musi poczekać. */
async function deliver(env: WaitlistEnv, p: Row, now: number): Promise<boolean> {
  const db = env.WAITLIST!; if (!env.EMAIL || await bump(db, dayOf(now), "mail") > MAIL_CAP) return false;
  // Najpierw zajęcie wiersza, żeby dwa równoległe zapisy nie wysłały dwóch wiadomości.
  const claim = await db.prepare("UPDATE people SET sends = sends + 1, sent = ? WHERE id = ? AND sends = ? RETURNING id").bind(now, p.id, p.sends).first<Row>(); if (!claim) return true;
  try { await env.EMAIL.send(await message(env.GATE_SECRET!, p as any)); return true; }
  catch (e: any) {
    const code = String(e?.code ?? e?.message ?? e).slice(0, 80); console.error(JSON.stringify({ event: "waitlist_mail_failed", code }));
    // Chwilowy błąd: wiersz wraca do kolejki. Odrzucony adres zostaje bez ponowień.
    if (/LIMIT|INTERNAL|UNAVAILABLE|TIMEOUT/i.test(code)) { await db.prepare("UPDATE people SET sends = ?, sent = ? WHERE id = ?").bind(p.sends, p.sent ?? null, p.id).run(); return false; }
    return true;
  }
}
/** Kolejka: zapisy, dla których zabrakło dziennej puli. Rusza przy każdym nowym zapisie i przy otwarciu panelu. */
export async function flush(env: WaitlistEnv, now = Date.now()): Promise<number> {
  if (!env.WAITLIST || !env.EMAIL || !env.GATE_SECRET) return 0;
  // Polityka prywatności: lista znika najpóźniej 14.02.2027.
  if (now >= Date.parse("2027-02-14T00:00:00Z")) { await env.WAITLIST.prepare("DELETE FROM people").run(); return 0; } let n = 0;
  const sent = Number((await env.WAITLIST.prepare("SELECT n FROM tries WHERE day = ? AND who = 'mail'").bind(dayOf(now)).first<Row>())?.n ?? 0); if (sent >= MAIL_CAP) return 0;
  const { results } = await env.WAITLIST.prepare("SELECT id, email, lang, sends, sent FROM people WHERE confirmed IS NULL AND sends = 0 AND created < ? ORDER BY created LIMIT 20").bind(now - 60e3).all<Row>();
  for (const p of results) { if (!(await deliver(env, p, now))) break; n++; } return n;
}
export async function join(env: WaitlistEnv, ip: string, input: Row | null, now = Date.now()): Promise<Reply> {
  if (!env.WAITLIST || !env.GATE_SECRET) return { status: 503, body: { error: "waitlist_not_configured" } };
  const email = String(input?.email ?? "").trim().toLowerCase(), lang = Object.hasOwn(TEXT, String(input?.lang)) ? String(input!.lang) : "en";
  if (email.length > 200 || email.includes("..") || !EMAIL.test(email)) return { status: 400, body: { error: "invalid_email" } };
  if (input?.website) return { status: 200, body: { ok: true } }; // pole-pułapka: wypełniają je tylko boty
  const db = env.WAITLIST, day = dayOf(now), who = (await sign(env.GATE_SECRET, "ip:" + day + ":" + ip)).slice(0, 20);
  if (await bump(db, day, who) > TRIES_CAP) return { status: 429, body: { error: "too_many" } };
  await db.batch([db.prepare("DELETE FROM tries WHERE day < ?").bind(day), db.prepare("DELETE FROM people WHERE confirmed IS NULL AND created < ?").bind(now - KEEP_UNCONFIRMED_MS),
    db.prepare("INSERT INTO people (id, email, lang, created) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO NOTHING").bind(hex(crypto.getRandomValues(new Uint8Array(12))), email, lang, now)]);
  const p = await db.prepare("SELECT id, email, lang, sends, sent, confirmed FROM people WHERE email = ?").bind(email).first<Row>();
  if (p && !p.confirmed && p.sends < MAX_SENDS && (!p.sent || now - p.sent >= RESEND_MS)) await deliver(env, p, now);
  return { status: 200, body: { ok: true } };
}
export async function confirm(env: WaitlistEnv, token: unknown, now = Date.now()): Promise<Reply> {
  const id = env.WAITLIST && env.GATE_SECRET ? await idFrom(env.GATE_SECRET, token) : null;
  const row = id && await env.WAITLIST!.prepare("UPDATE people SET confirmed = COALESCE(confirmed, ?) WHERE id = ? RETURNING id").bind(now, id).first<Row>();
  return row ? { status: 200, body: { ok: true } } : { status: 404, body: { error: "invalid_link" } };
}
export async function leave(env: WaitlistEnv, token: unknown): Promise<Reply> {
  const id = env.WAITLIST && env.GATE_SECRET ? await idFrom(env.GATE_SECRET, token) : null; if (!id) return { status: 404, body: { error: "invalid_link" } };
  await env.WAITLIST!.prepare("DELETE FROM people WHERE id = ?").bind(id).run(); return { status: 200, body: { ok: true } };
}
export async function report(env: WaitlistEnv, withPeople: boolean, now = Date.now()): Promise<Row> {
  const db = env.WAITLIST!, [t, langs, mail, people] = (await db.batch<Row>([
    db.prepare("SELECT COUNT(confirmed) AS confirmed, COUNT(*) - COUNT(confirmed) AS pending, COALESCE(SUM(confirmed IS NULL AND sends = 0), 0) AS queued FROM people"),
    db.prepare("SELECT lang AS k, COUNT(*) AS n FROM people WHERE confirmed IS NOT NULL GROUP BY 1 ORDER BY n DESC"), db.prepare("SELECT n FROM tries WHERE day = ? AND who = 'mail'").bind(dayOf(now)),
    ...(withPeople ? [db.prepare("SELECT email, lang, confirmed FROM people WHERE confirmed IS NOT NULL ORDER BY confirmed")] : []),
  ])).map((r) => r.results);
  return { ...t![0], langs, mail_today: Math.min(MAIL_CAP, Number(mail![0]?.n ?? 0)), mail_cap: MAIL_CAP, ...(people ? { people } : {}) };
}
