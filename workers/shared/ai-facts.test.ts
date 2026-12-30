import { describe, expect, it } from "vitest";
import stats from "./__fixtures__/ai-alexandrova-garland.json";
import { buildTipFacts, checkDraft, num, plural, tipPrompt, type TipContext } from "./ai-facts";

const ctx: TipContext = {
  market_key: "TENNIS_MATCH_WINNER", selection_key: "player_a", odds: 1.65, provider: "sts",
  players: { a: "Ekaterina Alexandrova", b: "Joanna Garland" },
  tournament: { tournament_name: "Open BLS de Limoges", tour: "WTA", category: "WTA_125", city: "Limoges", country: "France", surface: "Hard", indoor: true },
  scheduled_at: "2026-12-20T15:00:00+00:00", model: { a: 0.68, b: 0.32 }, books: 5, statistics: stats as any,
  news: [{ source: "Owltips", summary: "Alexandrova awansowała do półfinału w Limoges." }],
};

describe("buildTipFacts", () => {
  it("liczy formę i wybiera statystyki nawierzchni turnieju", () => {
    const { header, facts } = buildTipFacts(ctx);
    const all = header.concat(facts).join("\n");
    expect(header[0]).toBe("TYP: Ekaterina Alexandrova wygra mecz (kurs 1,65, STS).");
    expect(all).toContain("Open BLS de Limoges (Limoges, France), WTA 125, korty twarde w hali, 20.12.2026");
    expect(all).toContain("Ranking WTA: Ekaterina Alexandrova 32. (1641 pkt), Joanna Garland 137. (569 pkt).");
    expect(all).toContain("Ekaterina Alexandrova 6 wygranych i 4 porażki; Joanna Garland 5 wygranych i 5 porażek");
    expect(all).toContain("(korty twarde): Ekaterina Alexandrova 71,2% od 2020 i 76,5% w ostatnich 5 meczach; Joanna Garland 68,6% od 2020 i 69,8% w ostatnich 5 meczach");
    expect(all).toContain("H2H: brak meczów bezpośrednich w archiwum.");
    expect(all).toContain("archiwum Joanna Garland to tylko 9 meczów (korty twarde)");
    expect(all).toContain("Nasza prognoza: prawdopodobieństwo wygranej Ekaterina Alexandrova 68%, rywala 32%.");
    expect(all).not.toMatch(/EV|edge/i);
  });
  it("opisuje rynki gemów i setów", () => {
    expect(buildTipFacts({ ...ctx, market_key: "TENNIS_TOTAL_GAMES", selection_key: "over", line_value: 22.5 }).header[0]).toContain("Powyżej 22,5 gema w meczu");
  });
  it("formatuje liczby i odmienia po polsku", () => { expect(plural(1, "a", "b", "c")).toBe("a"); expect(plural(3, "a", "b", "c")).toBe("b"); expect(plural(12, "a", "b", "c")).toBe("c"); expect(plural(22, "a", "b", "c")).toBe("b"); expect(num(71.5)).toBe("71,5"); expect(num(34)).toBe("34"); expect(num(null)).toBeNull(); });
});

describe("breakpointy w faktach (27.12.2026)", () => {
  it("są z nawierzchni turnieju, z liczbami z 5 meczów; bez danych nie ma faktu", () => {
    expect(buildTipFacts(ctx).facts.join("\n")).not.toContain("breakpointów");
    const st = structuredClone(stats) as any;
    Object.assign(st.players.a.stats.by_surface.Hard, { bp_converted_pct_lifetime: 46.1, bp_converted_pct_last5: 41, bp_converted_last5: 16, bp_chances_last5: 39, bp_saved_pct_lifetime: 58.6, bp_saved_pct_last5: 64.7, bp_saved_last5: 22, bp_faced_last5: 34 });
    const all = buildTipFacts({ ...ctx, statistics: st }).facts.join("\n");
    expect(all).toContain("% wykorzystanych breakpointów (korty twarde): Ekaterina Alexandrova 46,1% od 2020 i 41% w ostatnich 5 meczach (16 z 39).");
    expect(all).toContain("% obronionych breakpointów (korty twarde): Ekaterina Alexandrova 58,6% od 2020 i 64,7% w ostatnich 5 meczach (22 z 34).");
  });
});
describe("checkDraft", () => {
  const { source } = tipPrompt(ctx);
  it("przepuszcza tekst z liczbami i nazwiskami z faktów", () => {
    const ok = "Ekaterina Alexandrova zajmuje 32. miejsce, a Joanna Garland 137. Na kortach twardych Alexandrova wygrywa 76,5% gemów serwisowych w ostatnich 5 meczach, a Garland 69,8%. Ryzykiem jest mała próbka meczów Garland.";
    expect(checkDraft(ok, source)).toEqual([]);
  });
  it("oznacza liczby, nazwy i słowa spoza danych", () => {
    const bad = "Ekaterina Alexandrova to pewniak, wygrała 7 z 11 meczów, a jej trener Conchita Martinez chwali formę.";
    const w = checkDraft(bad, source);
    expect(w.join(" | ")).toContain("Liczby spoza danych: 7, 11");
    expect(w.join(" | ")).toContain("Zakazane słowa: pewniak");
    expect(w.join(" | ")).toContain("Nazwy spoza danych: Conchita, Martinez");
  });
});

import { parseNewsDraft, nameCandidates, newsPrompt } from "./ai-facts";
describe("wpis z newsa", () => {
  it("czyta JSON z bloku ```json i pomija złe odpowiedzi", () => {
    const d = parseNewsDraft('```json\n{"title":"Berrettini wycofuje się","alt_titles":["a","b","c","d"],"lead":"L","body_markdown":"Treść","seo_title":"S","meta_description":"M","slug":"s","tags":["x"]}\n```');
    expect(d?.title).toBe("Berrettini wycofuje się");
    expect(d?.alt_titles).toHaveLength(3);
    expect(parseNewsDraft("nie wiem")).toBeNull();
  });
  it("nazwiska do sprawdzenia w bazie i lista zawodników w promptcie", () => {
    const src = [{ source: "Tennis Majors", title: "Berrettini withdraws from the 2027 Australian Open", description: "The Italian needs more rest" }];
    expect(nameCandidates(src)).toEqual(["Berrettini", "Open"].filter((w) => w !== "Open"));
    expect(newsPrompt(src, ["Matteo Berrettini"]).user).toContain("ZAWODNICY (pisownia z bazy Owltips): Matteo Berrettini");
  });
});
