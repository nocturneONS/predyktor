// NBA we wspólnym mechanizmie kursów: rozpoznanie ligi i drużyn wspólne dla wszystkich bukmacherów.
import { norm, type RawMatch } from "./football";

const TEAMS: Record<string, RegExp> = {
  ATL: /hawks/, BOS: /celtics/, BKN: /nets/, CHA: /hornets/, CHI: /bulls/, CLE: /cavaliers|cavs/, DAL: /mavericks|mavs/, DEN: /nuggets/, DET: /pistons/, GSW: /warriors/,
  HOU: /rockets/, IND: /pacers/, LAC: /clippers/, LAL: /lakers/, MEM: /grizzlies/, MIA: /heat/, MIL: /bucks/, MIN: /timberwolves|wolves/, NOP: /pelicans/, NYK: /knicks/,
  OKC: /thunder/, ORL: /magic/, PHI: /76ers|sixers/, PHX: /suns/, POR: /blazers/, SAC: /kings/, SAS: /spurs/, TOR: /raptors/, UTA: /jazz/, WAS: /wizards/ };
export type NbaMatch = { id: string; start: string; home: string; away: string; home_code: string; away_code: string };
export function teamCode(name: unknown): string | null {
  const n = norm(name); const hits = Object.entries(TEAMS).filter(([, r]) => new RegExp("\\b(" + r.source + ")$").test(n));
  return hits.length === 1 ? hits[0][0] : null;
}
export const isNba = (country: unknown, name: unknown) => /\bnba\b/.test(norm(name)) && !/\b(g league|liga letnia|summer|przedsezon|preseason|2k|cyber|simulated|esport)\b/.test(norm(String(country ?? "") + " " + String(name ?? "")));
export function nbaMatch(raw: RawMatch, now: number, horizonMs = 7 * 86400e3): NbaMatch | null {
  const text = String(raw.start ?? "").trim();
  const start = raw.start instanceof Date ? raw.start.getTime() : /^\d{10,13}$/.test(text) ? Number(text) * (text.length === 10 ? 1000 : 1) : Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(text) ? text : text.replace(" ", "T") + "Z");
  const h = teamCode(raw.home), a = teamCode(raw.away);
  if (!isNba(raw.country, raw.tournament) || !raw.id || !h || !a || h === a || !(start > now && start <= now + horizonMs)) return null;
  return { id: String(raw.id), start: new Date(start).toISOString(), home: String(raw.home).trim(), away: String(raw.away).trim(), home_code: h, away_code: a };
}
