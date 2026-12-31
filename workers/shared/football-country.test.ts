import { describe, expect, it } from "vitest";
import { joinFootball, teamScore, type FootballMatch, type KnownMatch } from "./football-country";
const known = (provider: string, home: string, away: string, home_team: string, away_team: string, league = "I1", start_at = "2027-01-02T14:00:00.000Z"): KnownMatch => ({ provider, id: provider + home, league, start_at, home, away, home_team, away_team, p_home: 0.5, p_away: 0.3, p_over25: 0.5, p_under25: 0.5, p_btts_yes: 0.5, p_btts_no: 0.5 });
const match = (home: string, away: string, league = "I1", start_at = "2027-01-02T14:00:00.000Z", provider = "winamax_de"): FootballMatch => ({ provider, id: home, league, start_at, home, away, prices: [{ pick: "home", price: 2, open_price: 2.2, changed_at: null, checked_at: null }] });
describe("piłka poza Polską: ten sam mecz co w Polsce (31.12.2026)", () => {
  it("niemieckie nazwy klubów, numer i nazwy z polskiej listy, kursy własnej firmy", () => {
    const list = [known("sts", "Fiorentina", "Lazio Rzym", "Fiorentina", "Lazio"), known("superbet", "Fiorentina", "Lazio", "Fiorentina", "Lazio"), known("sts", "Inter", "Sassuolo", "Inter", "Sassuolo"), known("sts", "Juventus", "Torino", "Juventus", "Torino")];
    const out = joinFootball([match("AC Florenz", "SS Lazio"), match("Inter Mailand", "US Sassuolo Calcio"), match("Juventus Turin", "FC Turin")], list);
    expect(out.map((r) => [r.provider, r.id, r.home, r.away, r.prices![0]!.price])).toEqual([["winamax_de", "superbetFiorentina", "Fiorentina", "Lazio", 2], ["winamax_de", "stsInter", "Inter", "Sassuolo", 2], ["winamax_de", "stsJuventus", "Juventus", "Torino", 2]]);
  });
  it("wspólne słowo z nazwy klubu niczego nie dowodzi, a przy dwóch równych kandydatach nie zgadujemy", () => {
    expect([teamScore("Manchester United", "Newcastle United"), teamScore("Real Madrid", "Real Sociedad"), teamScore("FC Porto", "FC Sevilla")]).toEqual([0, 0, 0]);
    const list = [known("sts", "Manchester City", "Tottenham", "Man City", "Tottenham", "E0"), known("sts", "Brighton", "Manchester United", "Brighton", "Man United", "E0")];
    expect(joinFootball([match("Brighton & Hove Albion", "Manchester United", "E0"), match("Newcastle United", "Leeds United", "E0")], list).map((r) => r.home)).toEqual(["Brighton"]);
    expect(joinFootball([match("Lazio", "Roma")], [known("sts", "Lazio", "Roma", "Lazio", "Roma"), known("sts", "Lazio", "Roma", "Lazio", "Roma", "I1", "2027-01-02T16:00:00.000Z")]).length).toBeLessThanOrEqual(1);
  });
  it("inna liga albo inna pora to inny mecz", () => {
    const list = [known("sts", "Lazio", "Roma", "Lazio", "Roma")];
    expect(joinFootball([match("Lazio", "Roma", "E0"), match("Lazio", "Roma", "I1", "2027-01-03T14:00:00.000Z")], list)).toEqual([]);
  });
});
