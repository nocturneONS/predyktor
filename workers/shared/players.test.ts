import { expect, it } from "vitest";
import { playerKey, playerLines } from "./players";
const m = (name: string, line: unknown, ...o: Array<[string | string[], number | null]>) => ({ name, line, outcomes: o.map(([l, odds]) => ({ labels: ([] as unknown[]).concat(l), odds })) });
it("ten sam zawodnik w każdym zapisie", () => {
  for (const n of ["Alexander-Walker, Nickeil", "Alexander-Walker Nickeil", "Nickeil Alexander-Walker"]) expect(playerKey(n)).toBe("alexander nickeil walker");
  expect(playerKey("Porter Jr., Michael")).toBe("michael porter"); expect(playerKey("Washington Wizards")).toBeNull(); expect(playerKey("Wembanyama")).toBeNull();
});
it("sześć formatów: punkty, zbiórki, asysty, trójki i sumy", () => {
  expect(playerLines([m("Robinson Duncan - liczba punktów (z dogrywką)", null, ["+13.5", 1.8], ["-13.5", 1.9]), m("Robinson Duncan - liczba punktów, zbiórek i asyst (z dogrywką)", null, ["+19.5", 1.8], ["-19.5", 1.9]), m("Robinson Duncan - punkty (z dogrywką)", null, ["5+", 1.05])]))
    .toEqual({ "duncan robinson|pts": [13.5, 1.8, 1.9], "duncan robinson|pra": [19.5, 1.8, 1.9] });
  expect(playerLines([m("Harden, James: liczba trafionych rzutów za trzy punkty (razem z dogrywką)", 2.5, ["Więcej niż 2.5", 1.86], ["Mniej niż 2.5", 1.81]), m("Harden, James liczba punktów (razem z dogrywką)", null, ["30+", 9])])).toEqual({ "harden james|3pt": [2.5, 1.86, 1.81] });
  expect(playerLines([m("John Collins (Detroit Pistons) Points", 14.5, [["Powyżej (14.5)", "over 14.5"], 1.98], [["Poniżej (14.5)", "under 14.5"], 1.75]), m("John Collins (Detroit Pistons) Points", 13.5, ["over 13.5", 1.85], ["under 13.5", 1.87]), m("John Collins (Detroit Pistons) Points and Assists", 16.5, ["over 16.5", 1.9], ["under 16.5", 1.8]), m("John Collins (Detroit Pistons) 1st Quarter Points", 3.5, ["over 3.5", 1.9], ["under 3.5", 1.8])]))
    .toEqual({ "collins john|pts": [13.5, 1.85, 1.87], "collins john|pa": [16.5, 1.9, 1.8] });
  expect(playerLines([m("Zawodnik - liczba zbiórek + asyst (z dogrywką)", "x-6.5", [["Thompson, Ausar - poniżej 6.5", "poniżej 6.5 zbiórek + asyst (z dogrywką)"], 1.9], [["Thompson, Ausar - powyżej 6.5", "powyżej 6.5 zbiórek"], 1.85]), m("Zawodnik - liczba oddanych rzutów za 3pkt (z dogrywką)", null, ["Corey Kispert - poniżej 6.5", 1.62], ["Corey Kispert - powyżej 6.5", 2.1])])).toEqual({ "ausar thompson|ra": [6.5, 1.85, 1.9] });
  expect(playerLines([m("Porter, Craig - suma punktów+zbiórek (z dogrywką)", 10.5, ["Poniżej 10.5", 1.87], ["Powyżej 10.5", 1.85])])).toEqual({ "craig porter|pr": [10.5, 1.85, 1.87] });
  expect(playerLines([m("Liczba przechwytów zawodnika", null, ["Ausar Thompson Powyżej 1,5", 1.82], ["Ausar Thompson Poniżej 1,5", 1.83], ["Dyson Daniels Powyżej 2,5", 2.08])])).toEqual({ "ausar thompson|stl": [1.5, 1.82, 1.83] });
});
it("double-double w każdym zapisie; drużyny, pary, pojedynki i połowy odpadają", () => {
  const dd = [m("Daniels Dyson - zdobędzie double double (z dogrywką)", null, ["26", 2.6]), m("Allen, Jarrett zanotuje double-double (z dogrywką)", null, [["1+", "1+"], 2.65]), m("Zawodnik zdobędzie double-double", null, [["Onyeka Okongwu", "onyeka okongwu"], 3.3]),
    m("Zawodnik - double double (z dogrywką)", null, [["Collins, John - Tak", "zdobędzie double double (z dogrywką)"], 4], [["Collins, John - Nie", "nie zdobędzie double double"], 1.2]), m("Zawodnik zdobędzie double-double (z dogrywką)", null, ["Mobley, Evan 1+", 2.75]), m("Zawodnik - Triple Double", null, ["Ausar Thompson", 19])];
  expect(playerLines(dd)).toEqual({ "daniels dyson|dd": [0.5, 2.6, null], "allen jarrett|dd": [0.5, 2.65, null], "okongwu onyeka|dd": [0.5, 3.3, null], "collins john|dd": [0.5, 4, 1.2], "evan mobley|dd": [0.5, 2.75, null], "ausar thompson|td": [0.5, 19, null] });
  const ou: Array<[string, number]> = [["Powyżej 27.5", 1.9], ["Poniżej 27.5", 1.8]];
  expect(playerLines([m("Washington Wizards - liczba punktów (z dogrywką)", 106.5, ...ou), m("Thompson Ausar + Jenkins Daniss - liczba punktów (z dogrywką)", null, ...ou), m("Zawodnicy H2H - liczba punktów (z dogrywką)", null, ["Okongwu, Onyeka > Jenkins, Daniss", 2]), m("liczba punktów (z dogrywką)", 27.5, ...ou), m("1.połowa: Young, Trae - liczba punktów", 27.5, ...ou), m("Atlanta Hawks - Liczba asyst (z dogrywką)", 27.5, ...ou), m("Trae Young zdobędzie 14+ punktów, AJ Dybantsa zdobędzie 14+ punktów", null, ["x", 1.7])])).toEqual({});
});
