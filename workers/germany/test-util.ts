// Tylko do testów.
import { readPrices, type RawMarket } from "../shared/football";
export const readFootballBook = (rows: RawMarket[], m: { home: string; away: string }) => Object.fromEntries(readPrices(rows, m).prices.map((p) => [p.pick, p.price]));
export const view = (p: Array<{ pick: string; line?: number | null; price: number }>) => Object.fromEntries(p.map((x) => [x.pick + (x.line == null ? "" : "|" + x.line), x.price]));
