// Betclic.fr: ta sama usługa co w Polsce, inny kraj i francuskie nazwy.
import type { BetclicMatch } from "../betclic/normalization";
import type { FrenchBetclic } from "../betclic/football";
import type { RawMarket } from "../shared/football";
import { base } from "./http";

/** Do czasu poznania francuskich nazw rynki przechodzą z dopiskiem „fr:”: widać je w podglądzie, nie w kursach. */
export const betclicMarkets = (rows: RawMarket[]): RawMarket[] => rows.map((m) => ({ ...m, name: "fr: " + m.name }));
const LAND: Array<[RegExp, string]> = [[/^angl(eterre|\.)? /i, "Anglia "], [/^(ecosse|écosse|eco\.) /i, "Szkocja "], [/^(espagne|esp\.) /i, "Hiszpania "], [/^(allemagne|all\.) /i, "Niemcy "], [/^(italie|ita\.) /i, "Włochy "], [/^(belgique|bel\.) /i, "Belgia "], [/^(pays-bas|p-bas|holl\.) /i, "Holandia "], [/^(portugal|por\.) /i, "Portugalia "], [/^(turquie|tur\.) /i, "Turcja "], [/^(gr[eè]ce|gre\.) /i, "Grecja "]];
/** Betclic.fr pisze kraj skrótem przed ligą („Angl. Premier League”); francuskiej ligi nie podpisuje wcale. */
export function betclicLeague(m: Pick<BetclicMatch, "competitionId" | "competitionName">): string {
  const name = String(m.competitionName ?? "").trim(); if (String(m.competitionId) === "4" && /^ligue 1\b/i.test(name)) return "Francja Ligue 1";
  const hit = LAND.find(([r]) => r.test(name)); return hit ? hit[1] + name.replace(hit[0], "") : name;
}
export const betclicFr: FrenchBetclic = { base: base("betclic_fr"), league: betclicLeague, markets: betclicMarkets };
