// Języki bota (właściciel, 31.12.2026, 20:39): każda wiadomość w języku wybranym na stronie. Nazwy zakładów i lig jak na stronie: workers/shared/server-text.ts.
import { serverText, WORDS } from "../shared/server-text";
export const LANGS = ["pl", "de", "es", "it", "pt", "us"] as const;
export type Lang = (typeof LANGS)[number];
/** Język i strefa czasowa odbiorcy. */
export interface Reader { lang: Lang; zone: string; label?: string }

const isLang = (v: unknown): v is Lang => (LANGS as readonly unknown[]).includes(v);
/** Język wybrany na stronie; kto go nie wybrał, dostaje angielski (właściciel, 31.12.2026, 20:50). „pl-PL” baza wpisuje sama każdemu nowemu kontu, więc to nie wybór, a „en” to dawna wersja United Kingdom. */
export const langOf = (locale: unknown): Lang => (isLang(locale) ? locale : "us");
/** Język aplikacji Telegram, gdy czat nie jest połączony z kontem. */
export const appLang = (code: unknown): Lang => { const c = String(code ?? "").toLowerCase().split("-")[0]!; return c === "en" ? "us" : isLang(c) ? c : "us"; };
const ZONES: Record<Lang, string> = { pl: "Europe/Warsaw", de: "Europe/Berlin", es: "Europe/Madrid", it: "Europe/Rome", pt: "Europe/Lisbon", us: "America/New_York" };
const known = (z: unknown): z is string => { if (typeof z !== "string" || !z || z === "auto") return false; try { new Intl.DateTimeFormat("en", { timeZone: z }); return true; } catch { return false; } };
/** Strefa czasowa z ustawień strony. Bez wyboru strona zapisuje przy pierwszym logowaniu domyślną dla języka; „auto” to strefa urządzenia, którą strona podaje przy wejściu (`device`). Gdy jej nie znamy, strefa języka, w USA z dopiskiem „ET”. */
export function readerOf(lang: Lang, timezone?: unknown, device?: unknown): Reader {
  const zone = [timezone, device].find(known); return zone ? { lang, zone } : { lang, zone: ZONES[lang], ...(lang === "us" ? { label: "ET" } : {}) };
}
export const POLISH: Reader = { lang: "pl", zone: "Europe/Warsaw" };
const LOCALES: Record<Lang, string> = { pl: "pl-PL", de: "de-DE", es: "es-ES", it: "it-IT", pt: "pt-PT", us: "en-US" };
export function when(v: unknown, r: Reader): string {
  const t = Date.parse(String(v ?? "")); if (!Number.isFinite(t)) return "";
  return new Intl.DateTimeFormat(LOCALES[r.lang], { timeZone: r.zone, day: "2-digit", month: "2-digit", hour: r.lang === "us" ? "numeric" : "2-digit", minute: "2-digit" }).format(new Date(t)).replace(/\u202f/g, " ") + (r.label ? " " + r.label : "");
}

const F1_NAMES: Record<string, string> = { F1_WINNER: "Zwycięzca wyścigu", F1_PODIUM: "Miejsce na podium", F1_TOP2: "Miejsce w top 2", F1_TOP4: "Miejsce w top 4", F1_TOP5: "Miejsce w top 5", F1_TOP6: "Miejsce w top 6", F1_TOP8: "Miejsce w top 8", F1_TOP10: "Miejsce w top 10",
  F1_POLE: "Pole position", F1_FASTEST_LAP: "Najszybsze okrążenie", F1_CAR: "Zwycięski zespół", F1_DUEL: "Pojedynek kierowców", F1_QUALI_DUEL: "Pojedynek w kwalifikacjach", F1_CHAMPION: "Mistrz świata kierowców", F1_TEAM_CHAMPION: "Mistrz świata konstruktorów" };
/** Sam kierowca albo zespół bez polskiej końcówki, tak jak shortBet na stronie. */
const f1Pick = (s: string) => s.replace(/ (?:w kwalifikacjach)$/, "").replace(/ (?:wygra wyścig|na podium|w pierwszej (?:szóstce|dziesiątce)|w top \d+|z (?:pole position|najszybszym okrążeniem)|mistrzem świata)$/, "").replace(/^(.+) przed (.+)$/, "$1 (vs. $2)");
/** Nazwa zakładu, rynku albo ligi w języku odbiorcy. */
export function say(text: unknown, lang: Lang): string {
  const s = String(text ?? ""); if (lang === "pl") return s;
  return serverText(lang, s.replace(/(\d)\.(\d+) (gem|set)(?:ów|y|a)$/, "$1,$2 $3a").replace(/ (gem|set)(?:ów|y)$/, " $1a"));
}
/** Cały zakład w jednym wierszu. Formuła 1: „Race winner: Lando Norris”, bo samo nazwisko nie mówi, na co jest typ. */
export function sayBet(label: unknown, market: unknown, lang: Lang): string {
  const s = String(label ?? ""), f1 = F1_NAMES[String(market)]; return lang !== "pl" && f1 ? `${say(f1, lang)}: ${f1Pick(s)}` : say(s, lang);
}
export const sayF1 = (label: unknown, lang: Lang) => (lang === "pl" ? String(label) : f1Pick(String(label)));
export const over = (up: boolean, size: string, lang: Lang) => say(`${up ? "Powyżej" : "Poniżej"} ${size}`, lang);
export const number = (n: number, lang: Lang) => (lang !== "pl" && WORDS[lang].point ? String(n) : String(n).replace(".", ","));

interface Texts {
  odds: string; drop: string; more: string; test: string; works: string; on: string; off: string; fromDrop: string; premium: string; none: string; picks: string; crowd: string; fromYes: string; crowdYes: string; crowdNo: string; drops: string; quiet: string; settings: string;
  help: string; expired: string; linked: string; change: string; stopped: string; alertsOn: string; alertsOff: string; unlinked: string; deleted: string; commands: [string, string, string];
}
// {p}: droga do ustawień na stronie, tymi samymi słowami co w menu.
const T: Record<Lang, Texts> = {
  pl: { odds: "Kurs", drop: "Spadek kursu", more: "+{n} więcej na stronie Owltips.", test: "Test alertów Owltips", works: "Połączenie działa.", on: "włączone", off: "wyłączone", fromDrop: "włączone, spadek od {n}%", premium: "w planie Premium", none: "brak", picks: "Typy redakcji", crowd: "Typy społeczności", fromYes: "włączone, od {n}% głosów na TAK", crowdYes: "Społeczność: <b>{n}% na TAK</b>", crowdNo: "Społeczność: <b>{n}% na NIE</b>", drops: "Dropping Odds", quiet: "Ciche godziny", settings: "Ustawienia → Powiadomienia na Telegramie",
    help: "To bot alertów Owltips.\n\nPołącz go z kontem na stronie Owltips: <b>{p}</b>. Tam wybierzesz, jakie sygnały chcesz dostawać.\n\n/status — Twoje ustawienia\n/stop — wyłącz alerty", expired: "Ten link wygasł albo został już użyty. Wygeneruj nowy na stronie Owltips: {p}.", linked: "Połączono z kontem Owltips.", change: "Ustawienia zmienisz na stronie Owltips: {p}. /stop wyłącza alerty.",
    stopped: "Alerty wyłączone. Włączysz je ponownie na stronie Owltips: {p}.", alertsOn: "Alerty włączone.", alertsOff: "Alerty wyłączone.", unlinked: "Konto Owltips zostało odłączone od tego czatu. Alerty nie będą już wysyłane.", deleted: "Konto Owltips zostało usunięte. Alerty nie będą już wysyłane.", commands: ["Jakie alerty dostajesz", "Wyłącz alerty", "Pomoc"] },
  us: { odds: "Odds", drop: "Odds drop", more: "+{n} more on Owltips.", test: "Owltips alert test", works: "The connection works.", on: "on", off: "off", fromDrop: "on, drops of {n}% or more", premium: "with Premium", none: "none", picks: "Editors’ picks", crowd: "Community picks", fromYes: "on, from {n}% YES votes", crowdYes: "Community: <b>{n}% say YES</b>", crowdNo: "Community: <b>{n}% say NO</b>", drops: "Dropping odds", quiet: "Quiet hours", settings: "Settings → Telegram notifications",
    help: "This is the Owltips alert bot.\n\nConnect it to your account on Owltips: <b>{p}</b>. There you choose which alerts you get.\n\n/status — your settings\n/stop — turn alerts off", expired: "This link has expired or has already been used. Get a new one on Owltips: {p}.", linked: "Connected to your Owltips account.", change: "You can change your settings on Owltips: {p}. /stop turns alerts off.",
    stopped: "Alerts are off. You can turn them back on at Owltips: {p}.", alertsOn: "Alerts are on.", alertsOff: "Alerts are off.", unlinked: "Your Owltips account has been disconnected from this chat. You won’t get any more alerts.", deleted: "Your Owltips account has been deleted. You won’t get any more alerts.", commands: ["Which alerts you get", "Turn alerts off", "Help"] },
  de: { odds: "Quote", drop: "Quotenrückgang", more: "+{n} weitere auf Owltips.", test: "Test der Owltips-Benachrichtigungen", works: "Die Verbindung funktioniert.", on: "an", off: "aus", fromDrop: "an, Rückgang ab {n} %", premium: "mit Premium", none: "keine", picks: "Tipps der Redaktion", crowd: "Tipps der Community", fromYes: "an, ab {n} % JA-Stimmen", crowdYes: "Community: <b>{n} % sagen JA</b>", crowdNo: "Community: <b>{n} % sagen NEIN</b>", drops: "Dropping odds", quiet: "Ruhezeiten", settings: "Einstellungen → Telegram-Benachrichtigungen",
    help: "Das ist der Benachrichtigungs-Bot von Owltips.\n\nVerbinde ihn auf Owltips mit deinem Konto: <b>{p}</b>. Dort wählst du aus, welche Benachrichtigungen du bekommst.\n\n/status — deine Einstellungen\n/stop — Benachrichtigungen ausschalten", expired: "Dieser Link ist abgelaufen oder wurde schon benutzt. Einen neuen bekommst du auf Owltips: {p}.", linked: "Mit deinem Owltips-Konto verbunden.", change: "Die Einstellungen änderst du auf Owltips: {p}. /stop schaltet die Benachrichtigungen aus.",
    stopped: "Benachrichtigungen sind aus. Du kannst sie auf Owltips wieder einschalten: {p}.", alertsOn: "Benachrichtigungen sind an.", alertsOff: "Benachrichtigungen sind aus.", unlinked: "Dein Owltips-Konto wurde von diesem Chat getrennt. Du bekommst keine Benachrichtigungen mehr.", deleted: "Dein Owltips-Konto wurde gelöscht. Du bekommst keine Benachrichtigungen mehr.", commands: ["Welche Benachrichtigungen du bekommst", "Benachrichtigungen ausschalten", "Hilfe"] },
  es: { odds: "Cuota", drop: "Caída de la cuota", more: "+{n} más en Owltips.", test: "Prueba de alertas de Owltips", works: "La conexión funciona.", on: "activado", off: "desactivado", fromDrop: "activado, caídas desde el {n} %", premium: "con Premium", none: "ninguna", picks: "Pronósticos de la redacción", crowd: "Pronósticos de la comunidad", fromYes: "activado, desde el {n} % de votos SÍ", crowdYes: "Comunidad: <b>{n} % vota SÍ</b>", crowdNo: "Comunidad: <b>{n} % vota NO</b>", drops: "Dropping odds", quiet: "Horas de silencio", settings: "Ajustes → Notificaciones de Telegram",
    help: "Este es el bot de alertas de Owltips.\n\nConéctalo a tu cuenta en Owltips: <b>{p}</b>. Allí eliges qué alertas quieres recibir.\n\n/status — tus ajustes\n/stop — desactivar las alertas", expired: "Este enlace ha caducado o ya se ha usado. Genera uno nuevo en Owltips: {p}.", linked: "Conectado a tu cuenta de Owltips.", change: "Puedes cambiar los ajustes en Owltips: {p}. /stop desactiva las alertas.",
    stopped: "Alertas desactivadas. Puedes volver a activarlas en Owltips: {p}.", alertsOn: "Alertas activadas.", alertsOff: "Alertas desactivadas.", unlinked: "Tu cuenta de Owltips se ha desconectado de este chat. Ya no recibirás alertas.", deleted: "Tu cuenta de Owltips se ha eliminado. Ya no recibirás alertas.", commands: ["Qué alertas recibes", "Desactivar las alertas", "Ayuda"] },
  it: { odds: "Quota", drop: "Calo della quota", more: "+{n} altri su Owltips.", test: "Test degli avvisi Owltips", works: "La connessione funziona.", on: "attivo", off: "disattivato", fromDrop: "attivo, cali dal {n}%", premium: "con Premium", none: "nessuna", picks: "Pronostici della redazione", crowd: "Pronostici della community", fromYes: "attivo, dal {n}% di voti SÌ", crowdYes: "Community: <b>{n}% vota SÌ</b>", crowdNo: "Community: <b>{n}% vota NO</b>", drops: "Dropping odds", quiet: "Ore silenziose", settings: "Impostazioni → Notifiche su Telegram",
    help: "Questo è il bot degli avvisi di Owltips.\n\nCollegalo al tuo account su Owltips: <b>{p}</b>. Lì scegli quali avvisi ricevere.\n\n/status — le tue impostazioni\n/stop — disattiva gli avvisi", expired: "Questo link è scaduto o è già stato usato. Creane uno nuovo su Owltips: {p}.", linked: "Collegato al tuo account Owltips.", change: "Puoi cambiare le impostazioni su Owltips: {p}. /stop disattiva gli avvisi.",
    stopped: "Avvisi disattivati. Puoi riattivarli su Owltips: {p}.", alertsOn: "Avvisi attivi.", alertsOff: "Avvisi disattivati.", unlinked: "Il tuo account Owltips è stato scollegato da questa chat. Non riceverai più avvisi.", deleted: "Il tuo account Owltips è stato eliminato. Non riceverai più avvisi.", commands: ["Quali avvisi ricevi", "Disattiva gli avvisi", "Aiuto"] },
  pt: { odds: "Odd", drop: "Descida da odd", more: "+{n} no Owltips.", test: "Teste de alertas Owltips", works: "A ligação funciona.", on: "ativo", off: "desativado", fromDrop: "ativo, descidas a partir de {n}%", premium: "com Premium", none: "nenhuma", picks: "Prognósticos da redação", crowd: "Prognósticos da comunidade", fromYes: "ativo, a partir de {n}% de votos SIM", crowdYes: "Comunidade: <b>{n}% vota SIM</b>", crowdNo: "Comunidade: <b>{n}% vota NÃO</b>", drops: "Dropping odds", quiet: "Horas de silêncio", settings: "Definições → Notificações no Telegram",
    help: "Este é o bot de alertas do Owltips.\n\nLigue-o à sua conta no Owltips: <b>{p}</b>. Aí escolhe que alertas quer receber.\n\n/status — as suas definições\n/stop — desativar os alertas", expired: "Este link expirou ou já foi usado. Crie um novo no Owltips: {p}.", linked: "Ligado à sua conta Owltips.", change: "Pode alterar as definições no Owltips: {p}. /stop desativa os alertas.",
    stopped: "Alertas desativados. Pode voltar a ativá-los no Owltips: {p}.", alertsOn: "Alertas ativos.", alertsOff: "Alertas desativados.", unlinked: "A sua conta Owltips foi desligada deste chat. Não receberá mais alertas.", deleted: "A sua conta Owltips foi eliminada. Não receberá mais alertas.", commands: ["Que alertas recebe", "Desativar os alertas", "Ajuda"] },
};
export const words = (lang: Lang) => T[lang];
export const line = (lang: Lang, key: Exclude<keyof Texts, "commands">, n?: number) => T[lang][key].replace("{p}", T[lang].settings).replace("{n}", String(n ?? ""));
