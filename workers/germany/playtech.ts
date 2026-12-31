// Placard i Solverde (Portugalia, 31.12.2026): ta sama platforma i ten sam format. Cała oferta to kilka publicznych, spakowanych plików: spis (/v2/getmeta) i części (/v2/getslice/…).
// Bez logowania, sesji i kanału na żywo. Każda część to tabele z kolumnami: liga, mecz, rynek, wynik i słownik nazw; kursy są w osobnej tabeli.
import { type RawMarket, type RawMatch } from "../shared/football";
import { type League } from "../shared/nba";
import { TENNIS } from "../shared/tennis-book";
import { politeBytes, remember, robotsAllow, type Fetcher } from "./http";
import { unlzma } from "./lzma";
import { signed, unknown, US, type Kind } from "./names";
import type { Book } from "./index";

type Any = Kind | "tennis";
export type Meta = { repositoryId: number; baseIndex: number; fullIndex: number; upd2fullIndex: number; partialIndex: number; fullPartitions: number; updateToFullPartitions?: number };
export const PLACARD = "https://sportswidget-cdn.placard.pt", SOLVERDE = "https://sportswidget-cdn.solverde.pt", GAP_PT = 700;
/** Spis plików w kolejności, w jakiej je składamy: stałe nazwy i ligi, pełna oferta, zmiany od pełnej oferty. */
export function files(m: Meta): string[] {
  const id = (v: unknown, max = 1e12) => { if (!Number.isSafeInteger(v) || (v as number) < 0 || (v as number) > max) throw new Error("nieznany spis oferty"); return v as number; }, name = (kind: number, index: number, part: number) => `/v2/getslice/${id(m.repositoryId)}_${kind}_pt_${id(index)}_${part}.bin`;
  return [name(8, m.baseIndex, 0), ...Array.from({ length: id(m.fullPartitions, 12) }, (_, i) => name(2, m.fullIndex, i)), ...(m.upd2fullIndex > m.fullIndex ? Array.from({ length: id(m.updateToFullPartitions ?? 1, 12) }, (_, i) => name(3, m.upd2fullIndex, i)) : [])];
}
type Column = { count: number; num(i: number): number; text(i: number): string };
/** Tabele jednego pliku; komórki czytamy dopiero, gdy są potrzebne. */
export function tables(b: Uint8Array): Record<string, Record<string, Column>> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), utf = new TextDecoder(), str = (o: number) => { const n = v.getUint16(o, true); return n ? utf.decode(b.subarray(o + 2, o + 2 + n)) : ""; }, out: Record<string, Record<string, Column>> = {};
  if (b[0] !== 201 || b[17] !== 202) throw new Error("nieznany plik oferty");
  for (let t = 0; t < v.getUint16(11, true); t++) {
    const at = v.getInt32(18 + 4 * t, true); if (!at) break; if (b[at] !== 203 || b[at + 9] !== 204) throw new Error("nieznana tabela oferty"); const n = v.getUint16(at + 7, true), columns: Record<string, Column> = {};
    for (let c = 0; c < n; c++) {
      const o = v.getInt32(at + 10 + 4 * c, true); if (b[o] !== 206 || b[o + 20] !== 207) throw new Error("nieznana kolumna oferty"); const from = o + v.getUint16(o + 5, true), type = b[o + 15]!;
      const num = (i: number) => (type === 0 ? b[from + i]! : type === 1 ? (b[from + (i >> 3)]! >> (i & 7)) & 1 : type === 2 ? v.getInt16(from + 2 * i, true) : type === 3 ? v.getUint16(from + 2 * i, true) : type === 5 || type === 6 ? v.getUint32(from + 4 * i, true) : type === 7 ? Number(v.getBigInt64(from + 8 * i, true)) : v.getInt32(from + 4 * i, true));
      columns[str(o + 21)] = { count: v.getInt32(o + 11, true), num, text: (i) => (type === 10 ? str(v.getInt32(from + 4 * i, true)) : String(num(i))) };
    }
    out[str(at + 10 + 4 * n)] = columns;
  }
  return out;
}
export type Outcome = { name: string; line: string; odds: number | null };
export type Found = { id: string; path: string[]; start: number; home: string; away: string; open: boolean; markets: Array<{ type: string; name: string; open: boolean; outcomes: Outcome[] }> };
/** Rynki, które czytamy, według kodu platformy. HCTG w hokeju to suma po 60 minutach, a w piłce gole w meczu. FHOT i FTPO to dalsze linie handicapu i sumy. Zwycięzcy kwarty nie bierzemy, bo remis oddaje tam stawkę. */
const TYPES = new Set(["MRES", "HCTG", "BTSC", "H2HT", "HCOT", "TPOT", "FHOT", "FTPO", "HTOH", "FTGO", "MSSF"]);
const LEAGUES: Array<[RegExp, Any, string, string]> = [
  [/^Futebol \/ Reino Unido \/ (Inglaterra - )?Premier League$/, "football", "Anglia", "Premier League"], [/^Futebol \/ Reino Unido \/ (Inglaterra - )?Championship$/, "football", "Anglia", "Championship"], [/^Futebol \/ Reino Unido \/ Escócia - Premiership$/, "football", "Szkocja", "Premiership"],
  [/^Futebol \/ Alemanha \/ (Alemanha - )?Bundesliga$/, "football", "Niemcy", "Bundesliga"], [/^Futebol \/ Itália \/ (Itália - )?S[eé]rie A$/, "football", "Włochy", "Serie A"], [/^Futebol \/ Espanha \/ (Espanha - )?L[aA] ?Liga$/, "football", "Hiszpania", "LaLiga"], [/^Futebol \/ França \/ (França - )?Ligue 1$/, "football", "Francja", "Ligue 1"],
  [/^Futebol \/ (Europa \/ Portugal - |Portugal \/ )(Primeira Liga|Liga Portugal( Betclic)?)$/, "football", "Portugalia", "Liga Portugal"], [/^Futebol \/ (Europa \/ Países Baixos - |Países Baixos \/ )Eredivisie$/, "football", "Holandia", "Eredivisie"], [/^Futebol \/ (Europa \/ Bélgica - |Bélgica \/ )(Jupiler )?(Pro League|First Division A|(1ª|Primeira) Divisão A)$/, "football", "Belgia", "Pro League"],
  [/^Futebol \/ (Europa \/ Turquia - |Turquia \/ )S[üu]per Lig$/, "football", "Turcja", "Super Lig"], [/^Futebol \/ (Europa \/ Grécia - |Grécia \/ )(Superliga|Super League)$/, "football", "Grecja", "Super League"], [/^Futebol \/ (Américas|Estados Unidos da América) \/ (Estados Unidos( da América)? - |EUA - )?(MLS|Major League Soccer)$/, "football", "USA", "MLS"],
  [/^Basquetebol \/ Estados Unidos da América \/ NBA$/, "nba", "USA", "NBA"], [/^Hóquei no Gelo \/ Estados Unidos da América \/ NHL$/, "nhl", "USA", "NHL"], [/^Futebol Americano \/ Estados Unidos da América \/ NFL$/, "nfl", "USA", "NFL"], [/^Basquetebol \/ .*(Euroliga|Euro ?league)( [Mm]asculina)?$/i, "euroleague", "", "Euroleague"] ];
export function place(path: string[]): { kind: Any; country: string; tournament: string } | null {
  const p = path.join(" / "), l = LEAGUES.find((x) => x[0].test(p)); if (l) return { kind: l[1], country: l[2], tournament: l[3] };
  return path[0] === "Ténis" && !/Pares|Duplas|Encontro|UTR|ITF/i.test(p) ? { kind: "tennis", country: "", tournament: path.slice(1).join(" ") } : null;
}
/** Składa ofertę z plików po kolei. Zostawia tylko nasze ligi i rynki, więc duży plik nie zajmuje pamięci. */
export class Offer {
  private names = new Map<number, string>(); private odds = new Map<number, number>(); private types = new Map<number, string>(); private nodes = new Map<number, [parent: number, name: number]>();
  private events = new Map<number, { parent: number; start: number; home: number; away: number; open: boolean }>(); private rows = new Map<number, { event: number; type: number; name: number; open: boolean }>(); private results = new Map<number, { market: number; name: number; line: number; odd: number }>();
  private paths = new Map<number, string[]>();
  private path(node: number): string[] { const had = this.paths.get(node); if (had) return had; const out: string[] = []; for (let n = node, i = 0; i < 12; i++) { const x = this.nodes.get(n); if (!x) break; out.unshift(this.names.get(x[1]) ?? "?"); n = x[0]; } this.paths.set(node, out); return out; }
  /** Kolejność danych między częściami bywa różna (31.12.2026, 13:38: opisy lig po meczach), więc każdą część czytamy w czterech przejściach: nazwy i ligi, mecze, rynki, wyniki. */
  add(b: Uint8Array, pass?: 1 | 2 | 3 | 4) {
    const t = tables(b), on = (n: number) => pass === undefined || pass === n, each = (name: string, f: (c: (k: string, i: number) => number, i: number, x: Record<string, Column>) => void) => { const x = t[name]; if (!x) return; const n = Object.values(x)[0]?.count ?? 0, c = (k: string, i: number) => x[k]?.num(i) ?? 0; for (let i = 0; i < n; i++) f(c, i, x); };
    if (on(1)) { each("DictionaryEntry", (c, i, x) => this.names.set(c("id", i), x.value!.text(i))); each("OddMap", (c, i) => this.odds.set(c("id", i), c("dec", i) / 1000)); each("MarketType", (c, i, x) => this.types.set(c("id", i), x.market_type!.text(i))); }
    if (on(1)) { each("Structure", (c, i) => this.nodes.set(c("node_id", i), [c("parent_node_id", i), c("dictionary_id", i)])); if (t.Structure || t.DictionaryEntry) this.paths.clear(); }
    if (on(2)) { each("Event", (c, i) => { const parent = c("parent_node_id", i); if (place(this.path(parent))) this.events.set(c("node_id", i), { parent, start: c("start_date", i), home: c("participant_home_dictionary_id", i), away: c("participant_away_dictionary_id", i), open: !!c("is_active", i) && !!c("is_displayed", i) }); }); }
    if (on(2)) { each("EventSmall", (c, i) => { const e = this.events.get(c("node_id", i)); if (e) e.open = !!c("is_active", i) && !!c("is_displayed", i); }); }
    if (on(3)) { each("Market", (c, i) => { const event = c("parent_node_id", i), type = c("market_type_id", i); if (this.events.has(event) && TYPES.has(this.types.get(type) ?? "")) this.rows.set(c("node_id", i), { event, type, name: c("dictionary_id", i), open: !!c("is_active", i) && !!c("is_displayed", i) }); }); }
    if (on(3)) { each("MarketSmall", (c, i) => { const m = this.rows.get(c("node_id", i)); if (m) m.open = !!c("is_active", i) && !!c("is_displayed", i); }); }
    if (on(4)) { each("Result", (c, i) => { const market = c("parent_node_id", i); if (this.rows.has(market)) this.results.set(c("node_id", i), { market, name: c("dictionary_id", i), line: c("handicap_dictionary_id", i), odd: c("odd_map_id", i) }); }); }
    if (on(4)) { each("ResultSmall", (c, i) => { const r = this.results.get(c("node_id", i)); if (r) r.odd = c("odd_map_id", i); }); }
  }
  list(): { found: Found[]; leagues: string[] } {
    const out = new Map<number, Found>(), byMarket = new Map<number, Found["markets"][number]>(), text = (id: number) => this.names.get(id) ?? "";
    for (const [id, e] of this.events) out.set(id, { id: String(id), path: this.path(e.parent), start: e.start, home: text(e.home), away: text(e.away), open: e.open, markets: [] });
    for (const [id, m] of this.rows) { const x = { type: this.types.get(m.type) ?? "", name: text(m.name), open: m.open, outcomes: [] as Outcome[] }; byMarket.set(id, x); out.get(m.event)?.markets.push(x); }
    for (const r of this.results.values()) byMarket.get(r.market)?.outcomes.push({ name: text(r.name), line: text(r.line), odds: this.odds.get(r.odd) ?? null });
    return { found: [...out.values()], leagues: [...new Set([...this.nodes.keys()].map((n) => this.path(n).join(" / ")))].filter((p) => / \/ .* \/ /.test(p) && /^(Futebol|Basquetebol|Hóquei no Gelo|Futebol Americano) \//.test(p)) };
  }
}
export function matches(list: Found[], kind: Any): RawMatch[] {
  return list.flatMap((e): RawMatch[] => { const p = place(e.path); return p?.kind === kind && e.open && e.home && e.away ? [{ id: e.id, country: p.country, tournament: p.tournament, start: String(e.start), home: e.home, away: e.away }] : []; });
}
export function markets(e: Found, kind: Any): RawMarket[] {
  return e.markets.filter((m) => m.outcomes.length).map((m): RawMarket => {
    // „{0}||1|1|” i „{1}||2|5|”: gospodarze i goście; „Empate” to remis, „Mais de” powyżej, „Menos de” poniżej.
    const plain = (o: Outcome) => o.name.split("|")[0]!.trim(), who = (o: Outcome) => (o.name.startsWith("{0}|") ? "1" : o.name.startsWith("{1}|") ? "2" : o.name.startsWith("Empate|") ? "X" : plain(o) === e.home ? "1" : plain(o) === e.away ? "2" : ""), price = (o: Outcome) => (e.open && m.open ? o.odds : null), line = (o: Outcome) => { const n = Number(o.line.replace(",", ".")); return o.line && Number.isFinite(n) ? n : null; };
    const one = (name: string): RawMarket => ({ name, outcomes: m.outcomes.map((o) => ({ labels: [who(o)], odds: price(o) })) });
    const sum = (name: string): RawMarket => ({ name, outcomes: m.outcomes.flatMap((o) => { const l = line(o), d = /^(Mais|Menos)( de)?\|/.exec(o.name)?.[1]; return d && l !== null ? [{ labels: [name === TENNIS.games ? (d === "Mais" ? "Powyżej" : "Poniżej") : `${d === "Mais" ? "Powyżej" : "Poniżej"} ${l}`], line: l, odds: price(o) }] : []; }) });
    const spread = (name: string): RawMarket => ({ name, outcomes: m.outcomes.flatMap((o) => { const l = line(o), t = who(o); return l !== null && (t === "1" || t === "2") ? [{ labels: [`${t === "1" ? e.home : e.away} (${signed(l)})`], odds: price(o) }] : []; }) });
    const us = kind === "football" || kind === "tennis" ? null : US[kind], two = m.outcomes.length === 2;
    if (m.type === "MRES" && (kind === "football" || kind === "nhl") && m.outcomes.length === 3) return one("Wynik meczu");
    if (kind === "football" && m.type === "HCTG" && /^Total de golos( - Mais\/Menos)?$/.test(m.name)) return sum("Liczba goli");
    if (kind === "football" && m.type === "BTSC") return { name: "Obie drużyny strzelą", outcomes: m.outcomes.map((o) => ({ labels: [o.name.startsWith("Sim|") ? "Tak" : o.name.startsWith("Não|") ? "Nie" : ""], odds: price(o) })) };
    if (kind === "nhl" && m.type === "HCTG" && /60 min/.test(m.name)) return sum("Liczba goli w 60 minutach");
    if (us && two && m.type === "H2HT") return one(us.winner); if (us && two && (m.type === "HCOT" || m.type === "FHOT")) return spread(us.handicap); if (us && two && (m.type === "TPOT" || m.type === "FTPO")) return sum(us.total);
    if (kind === "tennis" && two && m.type === "HTOH") return one(TENNIS.winner); if (kind === "tennis" && m.type === "FTGO") return sum(TENNIS.games);
    if (kind === "tennis" && m.type === "MSSF") return { name: TENNIS.hcp, outcomes: m.outcomes.map((o) => ({ labels: [who(o)], line: line(o), odds: price(o) })) };
    return { name: unknown(`${m.type} ${m.name}`), outcomes: m.outcomes.map((o) => ({ labels: [`${o.name.split("|")[0]} ${o.line}`.trim()], odds: o.odds })) };
  });
}
export const playtech = (origin: string) => (_get: unknown, base: Pick<Book["football"], "provider" | "role">, env: { EGRESS?: Fetcher }): Book => {
  const bytes = politeBytes(base.provider, origin, env.EGRESS!, GAP_PT, { "accept-language": "pt-PT" }), utf = new TextDecoder();
  const load = remember(async () => {
    const rules = await bytes("/robots.txt").then((b) => utf.decode(b), (e) => { if (/HTTP (404|410)$/.test(String(e?.message))) return ""; throw e; }), read = (path: string) => { if (!/^\s*</.test(rules) && !robotsAllow(rules, path)) throw new Error(`${base.provider} HTTP 403 (robots.txt zamyka ${path})`); return bytes(path); };
    const meta = JSON.parse(utf.decode(await read("/v2/getmeta"))) as Meta, offer = new Offer(), parts: Uint8Array[] = []; for (const f of files(meta)) parts.push(await read(f));
    // Trzymamy części spakowane i rozpakowujemy je w każdym przejściu, żeby nie zająć całej pamięci Workera.
    for (const pass of [1, 2, 3, 4] as const) for (const b of parts) offer.add(unlzma(b), pass);
    return offer.list();
  });
  const make = (kind: Any) => ({ ...base,
    async discover() { const { found, leagues } = await load("all"), mine = found.filter((e) => place(e.path)?.kind === kind), closed = mine.filter((e) => !e.open).length;
      return { matches: matches(found, kind), seen: [`${kind}: ${mine.length} meczów, zamkniętych ${closed}, wszystkich w pliku ${found.length}`, ...(kind === "football" ? leagues.filter((l) => /^Futebol \/ (Reino Unido|Alemanha|Itália|Espanha|França|Portugal|Europa|Américas|Estados|Países|Bélgica|Turquia|Grécia)/.test(l)) : leagues.filter((l) => !l.startsWith("Futebol /")))] }; },
    async markets(list: Array<{ id: string }>) { const { found } = await load("all"), by = new Map(found.map((e) => [e.id, e])); return new Map(list.map((m): [string, RawMarket[] | Error] => { const e = by.get(m.id); return [m.id, e ? markets(e, kind) : new Error("not_in_offer")]; })); } });
  return { football: make("football"), us: (l: League) => make(l), tennis: make("tennis") };
};
