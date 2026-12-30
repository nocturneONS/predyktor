// Formuła 1 we wspólnym mechanizmie kursów (właściciel, 29.12.2026, 20:15). Wydarzenie to wyścig albo cały sezon, a zakład wskazuje kierowcę lub zespół.
// Czego nie rozpoznamy jednoznacznie, tego nie zapisujemy; nieznane rynki trafiają do dziennika. Sprinty i treningi pomijamy.
import { norm, type RawMarket } from "./football";

export type F1Market = "winner" | "podium" | "top2" | "top4" | "top5" | "top6" | "top8" | "top10" | "car" | "pole" | "fastest_lap" | "duel" | "quali_duel" | "champion" | "team_champion";
export type F1Price = { market: F1Market; runner: string; price: number };
/** text: kategoria, turniej i nazwa razem; z tego rozpoznajemy wyścig albo sezon. */
export type RawF1Event = { id: string; text: string; name: string; start: unknown };
export type F1Event = { id: string; kind: "race" | "season"; name: string; start: string };
export const F1_BATCH = 5, F1_HORIZON = 370 * 86400e3;

/** Kierowcy i zespoły z F1DB (składy 2026 i 2027, także rezerwowi): te same nazwy co w wynikach. */
export const DRIVERS = ["alexander-albon", "arvid-lindblad", "ayumu-iwasa", "carlos-sainz-jr", "charles-leclerc", "colton-herta", "dino-beganovic", "esteban-ocon", "fernando-alonso", "franco-colapinto", "frederik-vesti", "gabriel-bortoleto", "gabriele-mini",
  "george-russell", "isack-hadjar", "jak-crawford", "kimi-antonelli", "lance-stroll", "lando-norris", "leonardo-fornaroli", "lewis-hamilton", "liam-lawson", "luke-browning", "max-verstappen", "nico-hulkenberg", "nikola-tsolov", "oliver-bearman", "oscar-piastri",
  "paul-aron", "pierre-gasly", "rafael-camara", "ryo-hirakawa", "sergio-perez", "stoffel-vandoorne", "valtteri-bottas", "yuki-tsunoda"];
export const TEAMS: Record<string, RegExp> = { alpine: /alpine/, "aston-martin": /aston martin/, audi: /audi/, cadillac: /cadillac/, ferrari: /ferrari/, haas: /haas/, mclaren: /mclaren/, mercedes: /mercedes/, "racing-bulls": /racing bulls|visa cash app|\brb\b/, "red-bull": /red bull/, williams: /williams/ };

export function driverId(label: unknown): string | null {
  const words = norm(String(label ?? "").replace(/\([^)]*\)/g, " ")).replace("lindbald", "lindblad").split(" ").filter((w) => w && w !== "jr");
  const hits = DRIVERS.filter((id) => {
    const [first, last] = id.split("-") as [string, string]; if (!words.includes(last)) return false;
    const rest = words.filter((w) => w !== last); return rest.length <= 3 && (!rest.length || rest.some((w) => w === first || (w.length === 1 && w === first[0]) || (w.length > 3 && first.startsWith(w))));
  });
  return hits.length === 1 ? hits[0]! : null;
}
export function teamId(label: unknown): string | null {
  const n = norm(label); if (driverId(label)) return null;
  // „Haas Ferrari”, „Williams Mercedes”: silnik w nazwie. Liczy się pierwszy zespół.
  const hits = Object.entries(TEAMS).map(([id, r]) => ({ id, at: n.search(r) })).filter((x) => x.at >= 0).sort((a, b) => a.at - b.at);
  return hits.length && n.length <= 60 ? hits[0]!.id : null;
}

const when = (v: unknown): number => { const s = String(v ?? "").trim(); return v instanceof Date ? v.getTime() : /^\d{10,13}$/.test(s) ? Number(s) * (s.length === 10 ? 1000 : 1) : Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(s) ? s : s.replace(" ", "T") + "Z"); };
export function f1Event(raw: RawF1Event, now: number): F1Event | null {
  const start = when(raw.start), n = norm(raw.text); if (!raw.id || !(start > now && start <= now + F1_HORIZON)) return null;
  if (/sprint|trening|practice|w series|esport|wirtualn|formula [23e]\b|\bf[23]\b|specjaln|boost/.test(n)) return null;
  // „Grand Prix 2027” bez nazwy kraju (Betclic) to cały sezon, nie wyścig.
  const place = n.replace(/grand prix|\bgp\b|\bf1\b|formula 1|mistrzostwa swiata|\bms\b|\b20\d\d\b|zwyciezca|zaklady/g, " ").trim(), race = /grand prix|\bgp\b/.test(n) && place.length > 2, season = /sezonow|championship|konstruktor|mistrz|\bms\b|grand prix 20\d\d/.test(n);
  return race || season ? { id: String(raw.id), kind: race ? "race" : "season", name: String(raw.name || raw.text).trim().slice(0, 160), start: new Date(start).toISOString() } : null;
}

/** „Top 1-5”, „miejsce 1-5”, „ukończy w pierwszej piątce”: do którego miejsca. Pierwsza trójka to podium. */
const WORD: Record<string, number> = { dwoj: 2, troj: 3, czwor: 4, piat: 5, szost: 6, osem: 8, dziesiat: 10 };
function topN(n: string): F1Market | null {
  const t = n.replace(/^(kierowca |zawodnik )?(ukonczy|zajmie|dojedzie|finiszuje)( wyscig)?( na)? /, "").replace(/^(miejsc[ea]|pozycj[ai]) /, "").replace(/^(w|na) /, "").replace(/ (wyscigu|wyscig|tak nie)$/, "");
  const digits = /^(?:top |miejscach |miejscu |pozycji |pozycjach )?(?:1 )?(\d{1,2})$/.exec(t), word = /^pierwsz(?:a|ej) (dwoj|troj|czwor|piat|szost|osem|dziesiat)(?:ka|ce|k|c)e?$/.exec(t);
  const k = digits && /top|miejsc|pozycj|^1 /.test(n.replace(/^(ukonczy|zajmie) /, "")) ? Number(digits[1]) : word ? WORD[word[1]!]! : 0;
  return k === 3 ? "podium" : [2, 4, 5, 6, 8, 10].includes(k) ? ("top" + k) as F1Market : null;
}
export function f1Kind(name: string, kind: F1Event["kind"], who: "driver" | "team"): F1Market | null {
  const n = norm(name); if (/sprint|trening|okrazeniu|bez |pierwsz\w* (okrazen|postoj)/.test(n)) return null;
  const team = /konstruktor|zespol|samochod|bolid|team|constructor/.test(n);
  if (kind === "season") {
    if (!/^(zwyciezca|zwyciezca klasyfikacji( generalnej| koncowej| kierowcow| konstruktorow)?|zwyciezca( mistrzostw)?( swiata)?( f1| formuly 1)?( 20\d\d)?|(najlepszy|zwycieski) (kierowca|konstruktor|zespol)|mistrz( swiata)?( kierowcow| konstruktorow)?( 20\d\d)?|(drivers|constructors) championship( 20\d\d)?)$/.test(n)) return null;
    return who === "team" ? "team_champion" : team ? null : "champion";
  }
  const pole = /pole position|kwalifikacj/.test(n), base = n.replace(/^(wyscig|grand prix( \w+){0,2}) (?=.)/, "");
  if (pole) return who === "driver" && /^(pole position|zdobywca pole position|(zwyciezca|wygra) kwalifikacj[ei]|kwalifikacje( zwyciezca)?|zdobedzie pole position)$/.test(base) ? "pole" : null;
  if (who === "team") return /^(zwycieski (samochod|konstruktor|zespol|bolid)|zwyciezca( konstruktor| zespol)?|najlepszy (konstruktor|zespol))$/.test(base) ? "car" : null;
  if (/^(zwyciezca( wyscigu| grand prix)?|wygra wyscig|wyscig)$/.test(base)) return "winner";
  if (/^(top 3|podium|(miejsce |zajmie miejsce )?(na podium|w top 3|1 3)|ukonczy( wyscig)? (na podium|w top 3)|pierwsza trojka|w pierwszej trojce)$/.test(base)) return "podium";
  if (/^((ukonczy( wyscig)? |miejsce )?(w )?top 6|(w )?pierwsz(a|ej) szost(ka|ce))$/.test(base)) return "top6";
  if (/^((ukonczy( wyscig)? |miejsce )?(w )?top 10|(w )?pierwsz(a|ej) dziesiat(ka|ce)|(ukonczy )?w punktach|zdobedzie punkty|punktowane miejsce)$/.test(base)) return "top10";
  const top = topN(base); if (top) return top;
  if (/^(najszybsze okrazenie( wyscigu)?|zdobywca najszybszego okrazenia)$/.test(base)) return "fastest_lap";
  return null;
}
const DUEL = /pojedyn|kto (bedzie )?(wyzej|lepszy|lepiej)|head to head|h2h|kierowca vs|wyzsze miejsce|lepsza pozycja/;

export function readF1(markets: RawMarket[], event: Pick<F1Event, "kind">): { prices: F1Price[]; hints: string[] } {
  const found = new Map<string, { market: F1Market; runner: string; odds: Set<number> }>(), hints: string[] = [];
  const add = (market: F1Market, runner: string, odds: number) => { const k = market + "|" + runner, x = found.get(k) ?? { market, runner, odds: new Set<number>() }; found.set(k, x); x.odds.add(odds); };
  for (const m of markets) {
    const rows = m.outcomes.map((o) => ({ odds: o.odds, driver: o.labels.map(driverId).find(Boolean) ?? null, team: o.labels.map(teamId).find(Boolean) ?? null, label: o.labels.filter(Boolean)[0] }));
    const drivers = rows.filter((x) => x.driver).length, teams = rows.filter((x) => x.team).length, who = drivers > teams ? "driver" : "team", open = rows.filter((x) => x.odds && x.odds > 1), n = norm(m.name);
    if (rows.length === 2 && drivers === 2 && event.kind === "race" && rows[0]!.driver !== rows[1]!.driver && !/sprint|trening|okraz|postoj|pit/.test(n) && (DUEL.test(n) || rows.every((x) => n.includes(x.driver!.split("-")[1]!)))) {
      const duel: F1Market = /kwalifik|qualif/.test(n) ? "quali_duel" : "duel";
      if (open.length === 2) { add(duel, rows[0]!.driver + ">" + rows[1]!.driver, rows[0]!.odds!); add(duel, rows[1]!.driver + ">" + rows[0]!.driver, rows[1]!.odds!); } continue;
    }
    const kind = rows.length >= 3 && Math.max(drivers, teams) >= rows.length / 2 ? f1Kind(m.name, event.kind, who) : null;
    if (!kind) { hints.push(m.name + ": " + rows.slice(0, 2).map((x) => x.label + "@" + x.odds).join(" | ")); continue; }
    for (const x of rows) { const id = who === "driver" ? x.driver : x.team; if (id && x.odds && x.odds > 1) add(kind, id, x.odds); else if (!id && x.odds) hints.push("nieznany: " + m.name + " / " + x.label); }
  }
  return { prices: [...found.values()].filter((x) => x.odds.size === 1).map((x) => ({ market: x.market, runner: x.runner, price: [...x.odds][0]! })), hints: [...new Set(hints)] };
}

export function validF1Refs(value: unknown): F1Event[] {
  if (!Array.isArray(value) || !value.length || value.length > F1_BATCH) throw new Error("matches must contain 1 to " + F1_BATCH + " references");
  return value.map((m, i) => {
    if (typeof m?.id !== "string" || !/^[\w:.-]{1,80}$/.test(m.id) || !["race", "season"].includes(m.kind) || typeof m.name !== "string" || !m.name.trim() || m.name.length > 160 || !(Date.parse(m.start) > 0)) throw new Error("invalid_match_reference at index " + i);
    return { id: m.id, kind: m.kind, name: m.name, start: m.start };
  });
}
