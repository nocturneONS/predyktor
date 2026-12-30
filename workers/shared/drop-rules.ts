// Reguły spadków Wojtka (24.12.2026, decyzja właściciela). Wynik reguły to PROPOZYCJA do poczekalni w panelu admina: nic nie publikuje się samo.
// Żelazna zasada: spadek musi być potwierdzony u co najmniej 3 bukmacherów. Kurs otwarcia = pierwszy zapisany u danego bukmachera.
// Remis nigdy nie jest typem; w regule na underdoga w piłce jest tylko warunkiem. Jedyny wyjątek: MLS (właściciel, 30.12.2026, 12:34).
import type { Book, Market, Offer, Selection, TotalMove } from "../user-api/sport-tips";
import { fairProbs } from "./value-differences";

export const MIN_BOOKS = 3;
/** MLS, remis: nasz model daje remisowi co najmniej 3 pp więcej niż mediana kursów bez marży, a najlepszy kurs mieści się w przedziale.
 *  Test na 923 zakładach z sezonów 2019–2026 (football/mls_report.json, main): −0,8% przy średnim kursie zamknięcia, +4,9% przy najwyższym, błąd ±11 pp. Zysk nieudowodniony. */
export const MLS_DRAW = { rule: "MLS remis", league: "MLS", edge_pp: 3, odds: [3, 4.5] as const };
export type RuleSport = Offer["sport"] | "tennis";
export type RuleOffer = Omit<Offer, "sport"> & { sport: RuleSport; event_id?: string; draw?: Book[] };
export type Evidence = { rule: string; text: string; signal: string | null; open: number | null; current: number | null; drop_pct: number | null; books: Array<{ provider: string; open: number; current: number; drop_pct: number }>; note?: string };
export type Proposal = { bet_key: string; sport: RuleSport; offer: RuleOffer; market_key: string; selection: Selection; rules: string[]; evidence: Evidence[] };
/** Średnie punktów drużyny i ostatnie mecze zawodnika (public.nba_form). */
export type TeamForm = { games: number; for: number; against: number };
export type PlayerForm = { name: string; team: string; last_game: string; pts: number[] };
export type NbaForm = { teams: Map<string, TeamForm>; players: Map<string, PlayerForm> };
/** Linia punktów zawodnika u bukmachera: [linia, powyżej, poniżej] z otwarcia i teraz. */
export type PlayerRow = { provider: string; id: string; open: Record<string, [number, number | null, number | null]>; current: Record<string, [number, number | null, number | null]> };

const E = 1e-9;
export const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
const dropOf = (b: { open: number; current: number }) => (b.open - b.current) / b.open * 100;
const round = (v: number, d = 2) => Number(v.toFixed(d));
const num = (v: number) => String(v).replace(".", ",");
const pl = (v: number) => num(round(v, 1)) + "%";

export type Signal = { open: number; current: number; drop: number; books: Evidence["books"] };
/** Spadek potwierdzony u co najmniej 3 bukmacherów; open i current to mediany wszystkich, drop to mediana spadku u potwierdzających. */
export function signal(books: Array<{ provider: string; open: number; current: number }> | undefined, min: number, strict = false): Signal | null {
  const all = (books ?? []).filter((b) => b.open > 1 && b.current > 1), hit = all.filter((b) => (strict ? dropOf(b) > min + E : dropOf(b) >= min - E));
  if (hit.length < MIN_BOOKS) return null;
  return { open: median(all.map((b) => b.open)), current: median(all.map((b) => b.current)), drop: median(hit.map(dropOf)),
    books: hit.map((b) => ({ provider: b.provider, open: b.open, current: b.current, drop_pct: round(dropOf(b)) })).sort((x, y) => y.drop_pct - x.drop_pct) };
}
const within = (v: number, a: number, b: number) => v >= a - E && v <= b + E;
const market = (o: RuleOffer, key: string) => o.markets.filter((m) => m.market_key === key);
const pick = (m: Market | undefined, side: string) => m?.selections.find((s) => s.selection_key === side);
/** Główna linia: najwięcej bukmacherów, potem najbardziej wyrównane kursy obu stron. */
function mainLine(list: Market[]): Market | undefined {
  const gap = (m: Market) => { const [a, b] = m.selections; return a?.best && b?.best ? Math.abs(1 / a.best.odds - 1 / b.best.odds) : 9; };
  return [...list].sort((a, b) => Math.max(0, ...b.selections.map((s) => s.books.length)) - Math.max(0, ...a.selections.map((s) => s.books.length)) || gap(a) - gap(b))[0];
}

/** Profil drużyny: ofensywny, gdy w jej meczach pada więcej punktów niż średnio w lidze (atak mocniejszy od obrony), inaczej defensywny. */
export function profile(t: TeamForm, form: NbaForm): "ofensywny" | "defensywny" {
  const all = [...form.teams.values()], league = all.reduce((s, x) => s + x.for + x.against, 0) / all.length;
  return t.for + t.against > league ? "ofensywny" : "defensywny";
}
/** Dwie ofensywne = over, dwie defensywne = under, mieszane = strona, na którą spada kurs sumy u min. 3 bukmacherów (linia w górę to spadek kursu na over). */
export function totalDirection(h: TeamForm, a: TeamForm, form: NbaForm, moves: TotalMove[] = []): { side: "over" | "under"; why: string } | null {
  const x = profile(h, form), y = profile(a, form);
  if (x === y) return x === "ofensywny" ? { side: "over", why: "Obie drużyny ofensywne" } : { side: "under", why: "Obie drużyny defensywne" };
  let over = 0, under = 0;
  for (const m of moves) {
    const o = dropOf({ open: m.over[0], current: m.over[1] }), u = dropOf({ open: m.under[0], current: m.under[1] });
    const d = m.line !== m.open_line ? m.line - m.open_line : Math.max(o, u) > E ? o - u : 0;
    if (d > E) over++; else if (d < -E) under++;
  }
  const side = over > under ? "over" : "under", n = Math.max(over, under);
  return over === under || n < MIN_BOOKS ? null : { side, why: `Gospodarze: profil ${x}, goście: ${y}; kurs sumy spada na ${side} u ${n} bukmacherów` };
}

export function evaluateOffer(o: RuleOffer, form?: NbaForm): Proposal[] {
  const out = new Map<string, Proposal>();
  const add = (rule: string, text: string, market_key: string, sel: Selection | undefined, sig: { label: string; s: Signal } | null, note?: string) => {
    if (!sel?.best) return;
    const bet_key = [o.sport, o.match_key, market_key, sel.selection_key, sel.line ?? ""].join(":");
    const p = out.get(bet_key) ?? { bet_key, sport: o.sport, offer: o, market_key, selection: sel, rules: [], evidence: [] }; out.set(bet_key, p);
    if (p.rules.includes(rule)) return;
    p.rules.push(rule); p.evidence.push({ rule, text, signal: sig?.label ?? null, open: sig ? round(sig.s.open) : null, current: sig ? round(sig.s.current) : null, drop_pct: sig ? round(sig.s.drop) : null, books: sig?.s.books ?? [], ...(note ? { note } : {}) });
  };
  const winner = (key: string, sides: [string, string]) => { const m = market(o, key)[0]; return sides.map((side, i) => ({ side, sel: pick(m, side), other: pick(m, sides[1 - i]!) })).filter((x): x is { side: string; sel: Selection; other: Selection | undefined } => !!x.sel); };

  if (o.sport === "tennis") {
    const W = "TENNIS_MATCH_WINNER";
    for (const { side, sel } of winner(W, ["player_a", "player_b"])) {
      const five = signal(sel.books, 5), ten = signal(sel.books, 10), sig = (s: Signal) => ({ label: sel.label, s });
      if (five && within(five.open, 1.5, 1.9)) add("Tenis 1", "Otwarcie 1,50–1,90 i spadek min. 5%: faworyt", W, sel, sig(five));
      if (five && five.open > 1.9 + E && five.open <= 2.3 + E) {
        if (five.drop <= 8 + E) add("Tenis 2", "Otwarcie 1,91–2,30 i spadek 5–8%: +1,5 seta", "TENNIS_MATCH_SET_HANDICAP", market(o, "TENNIS_MATCH_SET_HANDICAP").flatMap((m) => m.selections).find((s) => s.selection_key === side && s.line === 1.5), sig(five));
        else add("Tenis 2", "Otwarcie 1,91–2,30 i spadek ponad 8%: zwycięstwo", W, sel, sig(five));
      }
      if (ten && ten.open > 2.3 + E && ten.open <= 4 + E) add("Tenis 3", "Otwarcie 2,31–4,00 i spadek min. 10%: over gemów", "TENNIS_MATCH_TOTAL_GAMES", pick(mainLine(market(o, "TENNIS_MATCH_TOTAL_GAMES")), "over"), sig(ten));
    }
    const best = market(o, "TENNIS_MATCH_SET_SCORE").flatMap((m) => m.selections).map((sel) => ({ sel, s: signal(sel.books, 5) })).filter((x): x is { sel: Selection; s: Signal } => !!x.s).sort((a, b) => b.s.drop - a.s.drop)[0];
    if (best) add("Tenis 4", "Dokładny wynik ze spadkiem min. 5%", "TENNIS_MATCH_SET_SCORE", best.sel, { label: best.sel.label, s: best.s });
  }

  if (o.sport === "football") {
    const W = "FOOTBALL_1X2";
    for (const { sel, other } of winner(W, ["home", "away"])) {
      const five = signal(sel.books, 5), ten = signal(sel.books, 10, true), sig = (s: Signal) => ({ label: sel.label, s });
      if (five && within(five.open, 1.5, 1.9)) add("Piłka 1", "Otwarcie 1,50–1,90 i spadek min. 5%: faworyt", W, sel, sig(five));
      if (five && five.open > 1.9 + E && five.open <= 2.3 + E && five.drop <= 8 + E) {
        // Over albo BTTS: ten, którego kurs spadł mocniej; ten spadek też musi być u 3 bukmacherów.
        const goals = [["FOOTBALL_TOTAL_GOALS", pick(market(o, "FOOTBALL_TOTAL_GOALS")[0], "over")], ["FOOTBALL_BTTS", pick(market(o, "FOOTBALL_BTTS")[0], "yes")]] as Array<[string, Selection | undefined]>;
        const top = goals.map(([key, s]) => ({ key, s, d: signal(s?.books, 0, true) })).filter((x) => x.s && x.d).sort((a, b) => b.d!.drop - a.d!.drop)[0];
        if (top) add("Piłka 2", "Otwarcie 1,91–2,30 i spadek 5–8%: over goli albo BTTS, zależnie od większego spadku", top.key, top.s, sig(five), `${top.s!.label}: spadek ${pl(top.d!.drop)} u ${top.d!.books.length} bukmacherów`);
      }
      const rival = (other?.books ?? []).map((b) => b.open).filter((v) => v > 1), draw = (o.draw ?? []).filter((b) => b.open > 1 && b.current > 1);
      if (ten && rival.length >= MIN_BOOKS && draw.length >= MIN_BOOKS && ten.open > median(rival)) {
        const d = median(draw.map(dropOf)), mine = median(sel.books.filter((b) => b.open > 1).map(dropOf));
        if (d <= mine / 2) add("Piłka 3", "Underdog ze spadkiem ponad 10%, remis spada znacznie słabiej albo wcale", W, sel, sig(ten), d > 0 ? `Remis: spadek ${pl(d)}` : `Remis: bez spadku (${d < 0 ? "kurs wzrósł o " + pl(-d) : "0%"})`);
      }
    }
  }

  if (o.sport === "football" && o.league === MLS_DRAW.league && o.p_draw != null) {
    const m = market(o, "FOOTBALL_1X2")[0], sel = pick(m, "draw"), price = (side: string, provider: string) => pick(m, side)?.books.find((b) => b.provider === provider)?.current;
    const fair = (sel?.books ?? []).flatMap((b) => { const p = fairProbs([price("home", b.provider), b.current, price("away", b.provider)]); return p ? [p[1]!] : []; });
    if (sel?.best && fair.length >= MIN_BOOKS && within(sel.best.odds, ...MLS_DRAW.odds)) {
      const market_p = median(fair), diff = (o.p_draw - market_p) * 100;
      if (diff >= MLS_DRAW.edge_pp - E) add(MLS_DRAW.rule, `Nasz model daje remisowi ${pl(o.p_draw * 100)}, kursy bez marży ${pl(market_p * 100)} (mediana ${fair.length} bukmacherów): różnica ${num(round(diff, 1))} pp`, "FOOTBALL_1X2", sel, null, "Test na dawnych sezonach nie potwierdził zysku. Model nie zna składów ani kontuzji.");
    }
  }

  if (o.sport === "nba") {
    const W = "NBA_WINNER";
    for (const { side, sel } of winner(W, ["home", "away"])) {
      const five = signal(sel.books, 5), eight = signal(sel.books, 8), sig = (s: Signal) => ({ label: sel.label, s });
      if (eight && within(eight.open, 1.5, 3)) add("NBA 1", "Otwarcie 1,50–3,00 i spadek min. 8%: główna linia", W, sel, sig(eight));
      if (five && five.open > 3 + E) {
        const hcp = pick(mainLine(market(o, "NBA_Q1_HANDICAP")), side);
        add("NBA 2", "Otwarcie powyżej 3,00 i spadek min. 5%: 1. kwarta dla underdoga", hcp?.best ? "NBA_Q1_HANDICAP" : "NBA_Q1_WINNER", hcp?.best ? hcp : pick(market(o, "NBA_Q1_WINNER")[0], side), sig(five));
      }
      const h = form?.teams.get(o.home_key), a = form?.teams.get(o.away_key);
      if (eight && form && h && a && h.games >= 10 && a.games >= 10) {
        // Oczekiwana suma: atak jednej drużyny z obroną drugiej, po równo. Kierunek z profilu drużyn musi zgadzać się ze średnimi.
        const total = (h.for + a.against) / 2 + (a.for + h.against) / 2, m = mainLine(market(o, "NBA_WINNER_TOTAL")), way = totalDirection(h, a, form, o.total_moves);
        if (m?.line != null && way && (way.side === "over" ? total - m.line : m.line - total) >= TOTAL_MARGIN - E)
          add("NBA 4", "Spadek min. 8%, profil i średnie punktów obu drużyn: zwycięzca + " + way.side, "NBA_WINNER_TOTAL", pick(m, side + "_" + way.side), sig(eight), `${way.why}. Średnie obu drużyn dają ${num(round(total, 1))} punktu, linia ${num(m.line)}`);
      }
    }
  }

  if (o.sport === "nhl") {
    const W = "NHL_WINNER";
    for (const { sel } of winner(W, ["home", "away"])) {
      const s = signal(sel.books, 8); if (!s) continue;
      if (within(s.open, 1.5, 2.3)) add("NHL 1", "Otwarcie 1,50–2,30 i spadek min. 8%: główna linia", W, sel, { label: sel.label, s });
      if (s.open > 3 + E && s.current < 3 - E) add("NHL 2", "Otwarcie powyżej 3,00, teraz poniżej 3,00 i spadek min. 8%: underdog (z dogrywką i karnymi)", W, sel, { label: sel.label, s });
    }
  }

  if (o.sport === "cs2") for (const { sel } of winner("CS2_WINNER", ["home", "away"])) {
    const s = signal(sel.books, 8);
    if (s && within(s.open, 1.5, 1.9)) add("CS2 1", "Otwarcie 1,50–1,90 i spadek min. 8%", "CS2_WINNER", sel, { label: sel.label, s });
  }
  return [...out.values()];
}

/** Różnica między oczekiwaną sumą a linią, od której kierunek (over/under) uznajemy za wyraźny. */
export const TOTAL_MARGIN = 4;
/** Zawodnik "pokrywa linię": co najmniej 65% z ostatnich (do 20) meczów i co najmniej 3 z ostatnich 5. */
export const COVER = 0.65;
const MIN_GAMES = 10, FRESH_DAYS = 12;

/** NBA 3: linia punktów zawodnika, którą pokrywał w ostatnich meczach, z choćby małym spadkiem kursu na tej samej linii u co najmniej 3 bukmacherów. */
export function evaluatePlayers(o: RuleOffer, rows: PlayerRow[], form: NbaForm, now: number): Proposal[] {
  const mine = rows.filter((r) => o.refs.some((x) => x.provider === r.provider && x.id === r.id)), out: Proposal[] = [];
  for (const id of new Set(mine.flatMap((r) => Object.keys(r.current).filter((k) => k.endsWith("|pts"))))) {
    const key = id.slice(0, -4), p = form.players.get(key);
    if (!p || (p.team !== o.home_key && p.team !== o.away_key) || p.pts.length < MIN_GAMES || now - Date.parse(p.last_game) > FRESH_DAYS * 86400e3) continue;
    for (const line of new Set(mine.flatMap((r) => (r.current[id] ? [r.current[id]![0]] : [])))) for (const [i, side, word] of [[1, "over", "powyżej"], [2, "under", "poniżej"]] as const) {
      const books = mine.flatMap((r) => { const c = r.current[id], b = r.open[id]; return c && c[0] === line && c[i] ? [{ provider: r.provider, open: b && b[0] === line && b[i] ? b[i]! : c[i]!, current: c[i]! }] : []; });
      const s = signal(books, 0, true), covered = p.pts.map((v) => (side === "over" ? v > line : v < line)), n = covered.filter(Boolean).length, last = covered.slice(-5).filter(Boolean).length;
      if (!s || n / covered.length < COVER || last < 3) continue;
      const sorted = books.map((b): Book => ({ ...b, change_pct: round(-dropOf(b)), history: [] })).sort((x, y) => y.current - x.current);
      const selection: Selection = { selection_key: key + "|" + side, line, label: `${p.name} ${word} ${num(line)} punktu`, best: { provider: sorted[0]!.provider, odds: sorted[0]!.current }, books: sorted };
      out.push({ bet_key: ["nba", o.match_key, "NBA_PLAYER_POINTS", selection.selection_key, line].join(":"), sport: "nba", offer: o, market_key: "NBA_PLAYER_POINTS", selection, rules: ["NBA 3"],
        evidence: [{ rule: "NBA 3", text: "Linia punktów zawodnika pokrywana w ostatnich meczach", signal: selection.label, open: round(s.open), current: round(s.current), drop_pct: round(s.drop), books: s.books,
          note: `Pokrył w ${n} z ostatnich ${covered.length} meczów, w tym ${last} z ostatnich 5; średnia ${num(round(p.pts.reduce((x, y) => x + y, 0) / p.pts.length, 1))} punktu` }] });
    }
  }
  return out;
}

/** Mecz ma dość bukmacherów, żeby uznać, że warunki NAPRAWDĘ przestały być spełnione (a nie że zabrakło odczytu). */
export const judged = (o: RuleOffer): boolean => o.markets.some((m) => /WINNER$|1X2$/.test(m.market_key) && !m.market_key.includes("Q1") && m.selections.some((s) => s.books.length >= MIN_BOOKS));
