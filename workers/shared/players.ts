// Linie zawodników: NBA (właściciel, 23.12.2026), NFL i NHL (30.12.2026, 9:44).
// Jedna główna linia na zawodnika i statystykę: ta, przy której oba kursy są najbliżej siebie. Double-double i triple-double mają zwykle tylko kurs na „tak”.
import { norm, type RawMarket } from "./football";
import { teamCode, type League } from "./nba";

export const STATS = ["pts", "reb", "ast", "3pt", "stl", "blk", "pr", "pa", "ra", "pra", "dd", "td"] as const;
export type Stat = (typeof STATS)[number];
export const NFL_STATS = ["pass_yds", "pass_cmp", "pass_att", "pass_td", "rush_yds", "carries", "rec_yds", "rec"] as const, NHL_STATS = ["goals", "assists", "points", "shots"] as const;
export type AnyStat = Stat | (typeof NFL_STATS)[number] | (typeof NHL_STATS)[number];
/** "zawodnik|statystyka" -> [linia, kurs powyżej, kurs poniżej]. */
export type PlayerLines = Record<string, [line: number, over: number | null, under: number | null]>;

// Szybki odsiew przed dokładnym czytaniem: bukmacher ma kilkaset rynków na mecz.
const MAYBE = /liczba|suma|points|rebounds|assists|three|steals|blocks|double/i;
const SKIP = /kwart|po[lł]ow|quarter|half|h2h|wi[eę]cej|najwi|łączn|laczn|pierwsz|ostatni|prowadz|wygra|zesp|dru[zż]yn|oddanych|woln|z gry|strat|faul|zawodnicy|zawodników|\d\+| \+ .* - |&/i;
const MAYBE_US: Partial<Record<League, RegExp>> = { nfl: /yard|jard|reception|completion|attempt|carries|passing touchdown|przyj[eę]|poda[nń]/i, nhl: /gol|goal|asyst|assist|punkt|point|strza[lł]|shot/i };
const SKIP_US = /najd[lł]u|longest|przedzia|parzyst|bramkarz|goalie|save|obron|minut|w przewadze|power ?play|bilans|na lodzie|\+\/-/i;
const TOO_MANY = 60;

/** Dokładnie jedna kategoria i jedna miara. Sumy („rushing + receiving yards”) to inny zakład, więc odpadają. */
function nflStat(text: string): AnyStat | null {
  const t = norm(text), pass = /\b(passing|pass|podan\w*|podania)\b/.test(t), rush = /\b(rushing|carries|bieg\w*)\b/.test(t), rec = /\b(receiving|receptions?|przyje\w*)\b/.test(t);
  if (Number(pass) + Number(rush) + Number(rec) !== 1) return /\bcompletions\b/.test(t) && !rush && !rec ? "pass_cmp" : null;
  if (/yards?\b|\bjard/.test(t)) return pass ? "pass_yds" : rush ? "rush_yds" : "rec_yds";
  if (/touchdowns?\b|\btd\b/.test(t)) return pass ? "pass_td" : null;
  if (/intercept|przechwy/.test(t)) return null;
  if (pass) return /completions?\b/.test(t) ? "pass_cmp" : /attempts?\b/.test(t) ? "pass_att" : null;
  return rush ? (/attempts?\b|carries\b/.test(t) ? "carries" : null) : /receptions?\b|\bprzyje/.test(t) ? "rec" : null;
}
function nhlStat(text: string): AnyStat | null {
  const t = norm(text), shot = /\b(strzal\w*|shots?)\b/.test(t), goal = /\b(gol\w*|goals?)\b/.test(t) && !shot, assist = /\b(asyst\w*|assists?)\b/.test(t), point = /\b(punkt\w*|points?)\b/.test(t);
  if (Number(shot) + Number(goal) + Number(assist) + Number(point) !== 1) return null;
  if (shot) return /celn|on goal|na bramke/.test(t) && !/niecel/.test(t) ? "shots" : null;
  return goal ? "goals" : assist ? "assists" : "points";
}

function statOf(text: string): Stat | null {
  const t = norm(text);
  if (/double double/.test(t)) return "dd"; if (/triple double/.test(t)) return "td";
  const three = /rzut\w* za (3|trzy)|three point/.test(t), rest = t.replace(/rzut\w* za (3pkt|3 punkty|3 pkt|trzy punkty|3)/g, " ").replace(/three point\w*( made)?/g, " ");
  const p = /\b(punkt\w*|points?)\b/.test(rest), r = /\b(zbior\w*|rebounds?)\b/.test(rest), a = /\b(asyst\w*|assists?)\b/.test(rest), s = /\b(przechwyt\w*|steals?)\b/.test(rest), b = /\b(blok\w*|blocks?)\b/.test(rest);
  if (three) return p || r || a || s || b ? null : "3pt";
  if (s || b) return p || r || a || (s && b) ? null : s ? "stl" : "blk";
  return p && r && a ? "pra" : p && r ? "pr" : p && a ? "pa" : r && a ? "ra" : p ? "pts" : r ? "reb" : a ? "ast" : null;
}
/** Kolejność imienia i nazwiska bywa różna, więc kluczem są posortowane człony bez dopisków (Jr., III). */
export function playerKey(name: string, league: League = "nba"): string | null {
  const parts = norm(name).split(" ").filter((x) => x && !/^(jr|sr|ii|iii|iv)$/.test(x));
  return parts.length < 2 || parts.length > 5 || parts.some((x) => /\d/.test(x)) || teamCode(name, league) ? null : parts.sort().join(" ");
}
/** Zawodnik w nazwie rynku i reszta nazwy, albo null, gdy zawodnicy są w wynikach. */
function fromName(name: string, league: League): { player: string; rest: string } | null {
  // LV BET: „(Baltimore Ravens) Mark Andrews Receiving Yards”, w hokeju tak samo ze strzałami i asystami.
  const us = league === "nba" ? null : /^\([^)]*\) (.+?) ((?:Total )?(?:Passing|Pass|Rushing|Receiving|Receptions|Carries|Completions|Goals?|Assists?|Points?|Shots?)\b.*)$/.exec(name); if (us) return { player: us[1]!, rest: us[2]! };
  const lv = /^(.+?) \([^)]*\) ((?:Points|Rebounds|Assists|Three|Steals|Blocks).*)$/.exec(name); if (lv) return { player: lv[1]!, rest: lv[2]! };
  const pl = /^(.+?)(?:: | - | )((?:liczba|suma|zdobędzie|zanotuje) .*)$/i.exec(name);
  return pl && !/^(zawodnik|mecz)$/i.test(pl[1]!.trim()) ? { player: pl[1]!, rest: pl[2]! } : null;
}
const number = (s: string) => { const m = /[+-]?(\d+(?:[.,]\d+)?)/.exec(s); return m ? Number(m[1]!.replace(",", ".")) : null; };

export function playerLines(markets: RawMarket[], league: League = "nba"): PlayerLines {
  const maybe = MAYBE_US[league] ?? MAYBE, us = league !== "nba", top = league === "nfl" ? 600 : 100;
  const found = new Map<string, Map<number, [number | null, number | null]>>();
  const put = (player: string, stat: AnyStat, line: number, i: 0 | 1, odds: number | null) => {
    const key = playerKey(player, league); if (!key || !odds || odds <= 1) return;
    const id = key + "|" + stat, lines = found.get(id) ?? new Map<number, [number | null, number | null]>(); found.set(id, lines);
    const pair = lines.get(line) ?? [null, null]; lines.set(line, pair); pair[i] ??= odds;
  };
  for (const m of markets) {
    const name = m.name.replace(/\s+/g, " ").trim(); if (!maybe.test(name) || SKIP.test(name) || (us && SKIP_US.test(name)) || m.outcomes.length > TOO_MANY) continue;
    const named = fromName(name, league), text0 = named?.rest ?? name, stat: AnyStat | null = league === "nfl" ? nflStat(text0) : league === "nhl" ? nhlStat(text0) : statOf(text0); if (!stat) continue;
    if (!named && !/zawodnik/i.test(name)) continue; // suma drużyny albo meczu
    const yes = stat === "dd" || stat === "td";
    for (const o of m.outcomes) {
      const labels = o.labels.filter((v) => v != null && v !== "").map((v) => String(v).trim());
      if (yes) {
        const l = named ? named.player : labels.find((x) => playerKey(x.replace(/\s*(1\+|- ?(Tak|Nie))$/i, ""))); if (!l) continue;
        const no = labels.some((x) => /(^|- ?)nie$/i.test(x)); put(l.replace(/\s*(1\+|- ?(Tak|Nie))$/i, ""), stat, 0.5, no ? 1 : 0, o.odds); continue;
      }
      const split = named ? null : labels.map((x) => /^(.+?)(?: -)? (powyżej|poniżej) ([\d.,]+)$/i.exec(x)).find(Boolean) ?? null; if (!named && !split) continue;
      const text = split ? split[2]! + " " + split[3]! : labels.find((x) => /^(powyżej|poniżej|więcej|mniej|over|under)\b|^[+-]\d/i.test(x)); if (!text) continue;
      const over = /^(powyżej|więcej|over)|^\+/i.test(text), line = number(text) ?? Number(m.line);
      if (line > 0 && line < top && line % 1 === 0.5) put(split ? split[1]! : named!.player, stat, line, over ? 0 : 1, o.odds);
    }
  }
  const out: PlayerLines = {};
  for (const [id, lines] of found) {
    if (/\|(dd|td)$/.test(id)) { const p = lines.get(0.5)!; if (p[0]) out[id] = [0.5, p[0], p[1]]; continue; }
    const best = [...lines].flatMap(([line, [x, y]]) => { if (!x || !y) return []; const s = 1 / x + 1 / y; return s < 0.97 || s > 1.25 ? [] : [{ line, x, y, gap: Math.abs(1 / x - 1 / y) }]; }).sort((p, q) => p.gap - q.gap || p.line - q.line)[0];
    if (best) out[id] = [best.line, best.x, best.y];
  }
  return out;
}
