// Betclic.fr: ta sama usługa co w Polsce, inny kraj i francuskie nazwy.
import type { BetclicMatch } from "../betclic/normalization";
import type { FrenchBetclic } from "../betclic/football";
import type { RawMarket } from "../shared/football";
import { base } from "./http";

/** Do czasu poznania francuskich nazw rynki przechodzą z dopiskiem „fr:”: widać je w podglądzie, nie w kursach. */
export const betclicMarkets = (rows: RawMarket[]): RawMarket[] => rows.map((m) => ({ ...m, name: "fr: " + m.name }));
export const betclicFr: FrenchBetclic = { base: base("betclic_fr"), league: (m: BetclicMatch) => String(m.competitionName ?? ""), markets: betclicMarkets };
