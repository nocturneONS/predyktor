// Fakty do analizy typu poza tenisem (25.12.2026): tabela, bilans i ostatnie mecze z tych samych plików, które widać w Rankingach (standings/*.json).
// Źródła wolno pokazywać: football-data.co.uk, Kaggle (CC0), MoneyPuck (zgoda), Valve/Liquipedia. Danych API-Sports tu nie ma. Kod liczy, model tylko pisze.
import { num, plural } from "./ai-facts";
import { VOICE_RULE } from "./voice";
import type { Offer, Selection } from "../user-api/sport-tips";

export const TABLE_OF: Record<string, string> = { "Premier League": "premier-league", Championship: "championship", "Scottish Premiership": "premiership", Bundesliga: "bundesliga", "Serie A": "serie-a", "La Liga": "laliga", LaLiga: "laliga", "Ligue 1": "ligue-1", Eredivisie: "eredivisie",
  "Jupiler Pro League": "jupiler", "Liga Portugal": "liga-portugal", "Süper Lig": "super-lig", "Super League (Grecja)": "super-league", "Super League": "super-league", Ekstraklasa: "ekstraklasa", MLS: "mls" };
export const tableId = (o: Pick<Offer, "sport" | "league">) => (o.sport === "football" ? TABLE_OF[o.league] ?? null : o.sport);

const fold = (v: unknown) => String(v ?? "").toLowerCase().replace(/ł/g, "l").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
/** Wiersz drużyny: numer ze źródła, potem dokładna nazwa. Bez zgadywania: brak pewnego trafienia = brak danych. */
export function findRow(rows: any[], names: string[]): any | null {
  const want = new Set(names.map(fold).filter(Boolean)), hits = rows.filter((r) => want.has(fold(r.id)) || want.has(fold(r.team)));
  return hits.length === 1 ? hits[0] : null;
}
const last5 = (r: any): string | null => {
  const form = String(r.form ?? ""); if (!form) return null;
  const n = (c: string) => [...form].filter((x) => x === c).length, w = n("w"), d = n("d"), l = n("l");
  const parts = [w ? `${w} ${plural(w, "wygrana", "wygrane", "wygranych")}` : null, d ? `${d} ${plural(d, "remis", "remisy", "remisów")}` : null, l ? `${l} ${plural(l, "porażka", "porażki", "porażek")}` : null].filter(Boolean);
  return `ostatnie ${form.length} ${plural(form.length, "mecz", "mecze", "meczów")}: ${parts.join(", ")}`;
};
const games = (r: any) => (Array.isArray(r.m) && r.m.length ? `wyniki od najstarszego: ${r.m.slice(-5).join("; ")}` : null);
const avg = (sum: unknown, n: unknown) => (Number(n) > 0 && Number.isFinite(Number(sum)) ? num(Number(sum) / Number(n), 2) : null);
const streak = (s: unknown) => { const m = /^([wl])(\d+)$/.exec(String(s ?? "")); return m && Number(m[2]) > 1 ? `seria ${m[2]} ${m[1] === "w" ? plural(Number(m[2]), "wygranej", "wygranych", "wygranych") : "porażek"}` : null; };

export function teamFacts(sport: string, name: string, r: any, table: string | null): string[] {
  const join = (...x: (string | null | undefined | false)[]) => `${name}: ${x.filter(Boolean).join(", ")}.`, out: string[] = [];
  if (sport === "football") out.push(join(`${r.pos}. miejsce w tabeli`, `${r.pts} pkt w ${r.p} ${plural(r.p, "meczu", "meczach", "meczach")}`, `bilans ${r.w}-${r.d}-${r.l} (wygrane-remisy-porażki)`), join(`średnio ${avg(r.gf, r.p)} gola strzelonego i ${avg(r.ga, r.p)} straconego na mecz`));
  else if (sport === "nba" || sport === "euroleague" || sport === "nfl") out.push(join(`${r.pos}. miejsce${table ? " (" + table + ")" : ""}`, `bilans ${r.w}-${r.l}${r.d ? "-" + r.d : ""}`, r.home && `u siebie ${r.home}`, r.away && `na wyjeździe ${r.away}`), join(r.diff != null && `średnia różnica punktów ${Number(r.diff) > 0 ? "+" : ""}${num(r.diff)}`, r.l10 && `ostatnie 10 meczów ${r.l10}`, streak(r.streak)));
  else if (sport === "nhl") out.push(join(`${r.pos}. miejsce${table ? " (" + table + ")" : ""}`, `${r.pts} pkt w ${r.p} meczach`, `średnio ${avg(r.gf, r.p)} gola strzelonego i ${avg(r.ga, r.p)} straconego na mecz`), join(r.l10 && `ostatnie 10 meczów ${r.l10} (wygrane-porażki-porażki po dogrywce)`, streak(r.streak)));
  else out.push(join(`${r.pos}. miejsce w rankingu`, `${r.pts} pkt`));
  const recent = [last5(r), games(r)].filter(Boolean); if (recent.length) out.push(join(...recent));
  return out.filter((x) => x !== `${name}: .`);
}

export interface SportFacts { user: string; used: string[]; missing: string[] }
export function sportFacts(o: Offer, pick: Selection, marketName: string, table: any | null, stats: string[] = []): SportFacts {
  const used: string[] = [], missing: string[] = [], facts: string[] = [];
  const date = new Date(o.start_at).toLocaleDateString("pl-PL", { timeZone: "Europe/Warsaw", day: "2-digit", month: "2-digit", year: "numeric" });
  const all: { r: any; title: string | null }[] = (table?.tables ?? []).flatMap((t: any) => (t.rows ?? []).map((r: any) => ({ r, title: t.title ?? null })));
  let found = 0;
  for (const [name, key] of [[o.home, o.home_key], [o.away, o.away_key]] as const) {
    const row = table ? findRow(all.map((x) => x.r), [key, name]) : null;
    if (!row) { missing.push(name); continue; }
    found++; facts.push(...teamFacts(o.sport, name, row, all.find((x) => x.r === row)?.title ?? null));
  }
  if (found) used.push(o.sport === "cs2" ? "ranking i forma" : "tabela, bilans i forma");
  if (stats.length) { facts.push(...stats); used.push("statystyki"); }
  const best = pick.best && pick.books.find((b) => b.provider === pick.best!.provider);
  if (pick.books.length) {
    facts.push(`Kursy na ten typ porównane u ${pick.books.length} ${plural(pick.books.length, "bukmachera", "bukmacherów", "bukmacherów")}; najwyższy ${num(pick.best?.odds, 2)}.`);
    const down = pick.books.filter((b) => b.current < b.open).length, up = pick.books.filter((b) => b.current > b.open).length;
    if (best && (down || up)) facts.push(`Ruch kursu od pierwszego zapisu: spadł u ${down}, wzrósł u ${up} z ${pick.books.length}. Powód ruchu jest nieznany.`);
    used.push("kursy");
  }
  if (table?.as_of && found) facts.push(`Stan tabeli i wyników: ${new Date(table.as_of + "T12:00:00Z").toLocaleDateString("pl-PL", { timeZone: "UTC", day: "2-digit", month: "2-digit", year: "numeric" })}.`);
  const user = [`TYP: ${pick.label} (${marketName})${pick.best ? `, kurs ${num(pick.best.odds, 2)}` : ""}.`, `MECZ: ${o.home} (gospodarz) – ${o.away}, ${o.league}, ${date}.`, "FAKTY:", ...facts.map((f) => "- " + f)].join("\n");
  return { user, used, missing };
}

export const SPORT_SYSTEM_PROMPT = [
  "Jesteś analitykiem sportowym serwisu Owltips. Piszesz krótką analizę typu po polsku: 80–130 słów, 2 akapity, bez nagłówków, list i emoji.",
  "Zasady bezwzględne:",
  "- Używaj WYŁĄCZNIE faktów z listy FAKTY. Niczego nie licz sam i nie dodawaj innych liczb, nazwisk, kontuzji, składów, motywacji ani stylu gry.",
  "- Liczby przepisuj dokładnie tak, jak są zapisane w FAKTACH (przecinek dziesiętny). Liczby zapisuj cyframi.",
  "- Nie używaj słów: pewniak, pewny, gwarancja, gwarantowany, murowany, zakład.",
  VOICE_RULE,
  "- Każdą liczbę podaj najwyżej raz. Ostatnie zdanie o ryzyku nie może powtarzać wcześniejszego faktu.",
  "- Gdy TYP dotyczy zawodnika: 50–80 słów, pierwsze zdanie o nim i o naszej prognozie, porównaj ją z linią, a miejsca i bilanse drużyn pomiń. Nie opisuj, co analizujesz.",
  "- Pisz rzeczowo, poprawną polszczyzną. Nazwy drużyn możesz odmieniać.",
  "- Wybierz 4–6 najważniejszych faktów, w typie na mecz porównaj drużyny, i wyjaśnij, co przemawia za typem. Jeśli fakty za nim nie przemawiają, napisz to wprost.",
  "- Ostatnie zdanie: krótko o ryzyku, oparte na FAKTACH.",
  "Zwróć sam tekst analizy.",
].join("\n");
