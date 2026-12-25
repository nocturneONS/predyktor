// Betclic.fr: ta sama usługa co w Polsce, inny kraj i francuskie nazwy.
import type { BetclicMatch } from "../betclic/normalization";
import type { FrenchBetclic } from "../betclic/football";
import { norm, type RawMarket } from "../shared/football";
import { base } from "./http";

const NAMES: Array<[RegExp, string]> = [
  [/^resultat du match( t(ps)? reg)?$/, "Wynik meczu"], [/^nombre total de buts( t(ps)? reg)?$/, "Liczba goli"], [/^(les 2 equipes marquent|but pour les 2 equipes)( t(ps)? reg)?$/, "Obie drużyny strzelą"],
  [/^vainqueur du match$/, "Zwycięzca meczu"], [/^nombre total de buts prolongations et penaltys inclus$/, "Liczba goli (z dogrywką)"],
  [/^ecart de points entre les equipes$/, "Handicap"], [/^nombre total de points$/, "Liczba punktów"], [/^1er qt nombre total de points$/, "1. kwarta liczba punktów"], [/^vainqueur du match nombre total de points$/, "Zwycięzca i liczba punktów"],
];
/** „X gagne de 5 ou +” to X −4,5, a „X ne perd pas ou perd de 4 ou -” to X +4,5. */
export function betclicLabel(s: string): string {
  const win = /^(.*?) gagne de (\d+) ou \+$/.exec(s), lose = /^(.*?) ne perd pas ou perd de (\d+) ou -$/.exec(s);
  if (win) return `${win[1]} (-${Number(win[2]) - 0.5})`; if (lose) return `${lose[1]} (+${Number(lose[2]) + 0.5})`;
  const t = s.replace(/ gagne & (?=[+-] de )/, " & ").replace(/(^|\s)\+ de (?=\d)/, "$1Powyżej ").replace(/(^|\s)- de (?=\d)/, "$1Poniżej ");
  return t === "Nul" || t === "Match nul" ? "X" : t === "Oui" ? "Tak" : t === "Non" ? "Nie" : t;
}
/** Nieznane rynki przechodzą z dopiskiem „fr:”: widać je w podglądzie, nie w kursach. */
export const betclicMarkets = (rows: RawMarket[]): RawMarket[] => rows.map((m) => {
  const n = norm(m.name), name = NAMES.find(([r]) => r.test(n))?.[1];
  return name ? { ...m, name, outcomes: m.outcomes.map((o) => ({ ...o, labels: o.labels.map((l) => betclicLabel(String(l ?? "").trim())) })) } : { ...m, name: "fr: " + m.name };
});
const LAND: Array<[RegExp, string]> = [[/^angl(eterre|\.)? /i, "Anglia "], [/^(ecosse|écosse|eco\.) /i, "Szkocja "], [/^(espagne|esp\.) /i, "Hiszpania "], [/^(allemagne|all\.) /i, "Niemcy "], [/^(italie|ita\.) /i, "Włochy "], [/^(belgique|bel\.) /i, "Belgia "], [/^(pays-bas|p-bas|holl\.) /i, "Holandia "], [/^(portugal|por\.) /i, "Portugalia "], [/^(turquie|tur\.) /i, "Turcja "], [/^(gr[eè]ce|gre\.) /i, "Grecja "]];
/** Betclic.fr pisze kraj skrótem przed ligą („Angl. Premier League”); francuskiej ligi nie podpisuje wcale. */
export function betclicLeague(m: Pick<BetclicMatch, "competitionId" | "competitionName">): string {
  const name = String(m.competitionName ?? "").trim(); if (String(m.competitionId) === "4" && /^ligue 1\b/i.test(name)) return "Francja Ligue 1";
  if (String(m.competitionId) === "32" && name === "Liga Betclic") return "Portugalia Liga Portugal"; if (name === "Belgique Division 1A") return "Belgia Jupiler Pro League";
  const hit = LAND.find(([r]) => r.test(name)); return hit ? hit[1] + name.replace(hit[0], "") : name;
}
export const betclicFr: FrenchBetclic = { base: base("betclic_fr"), league: betclicLeague, markets: betclicMarkets };
