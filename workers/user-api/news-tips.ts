// Typ pod artykułem (właściciel, 26.12.2026, 20:59): tylko Premium. News o drużynie → typ na jej mecz; news o zawodniku → typ na jego linię, a gdy go nie ma, na mecz jego drużyny.
// Nie zgadujemy, w której drużynie ktoś gra. Szukamy nazw z otwartych typów w tytule, wstępie i tagach newsa; gdy tam żadnej nie ma, jeszcze w pierwszym akapicie.
export interface TipRow { id: string; event_id: string | null; sport: string; home: string; away: string; market_key: string; selection_key: string; label: string | null }
export interface PostText { title: string; lead: string; body: string; tags: string[]; category: string | null; event_id: string | null }
export type Reason = "event" | "player" | "team";

const SPORTS_OF: Record<string, string[]> = { tennis: ["tennis"], football: ["football"], basketball: ["nba", "euroleague"], hockey: ["nhl"], f1: ["f1"], nfl: ["nfl"], esport: ["cs2"] };
export const sportsOf = (category: string | null): string[] => SPORTS_OF[category ?? ""] ?? [];
const fold = (v: string) => v.replace(/ł/g, "l").replace(/Ł/g, "L").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[’'`]/g, "");
/** Słowa z zachowaniem wielkich liter; „. ” i przecinki rozdzielają, żeby nie łączyć nazw z dwóch zdań. */
const tokens = (v: string) => fold(v).match(/[A-Za-z0-9]+|[.,;:!?()\n]/g) ?? [];
// Skróty i dopiski, których w newsie zwykle nie ma.
const NOISE = new Set(["fc", "afc", "cf", "sc", "ac", "as", "ssc", "club", "team", "esports", "gaming", "jr", "sr", "ii", "iii", "the", "de", "1", "04", "05", "09"]);
const SHORT: Record<string, string[]> = { "man utd": ["manchester united"], "man united": ["manchester united"], "man city": ["manchester city"], "psg": ["paris saint germain"], "paris sg": ["psg", "paris saint germain"], "paris saint germain": ["psg"], "spurs": ["tottenham"], "tottenham hotspur": ["tottenham"], "wolves": ["wolverhampton"], "wolverhampton wanderers": ["wolverhampton"],
  "nottm forest": ["nottingham forest"], "inter milan": ["inter mediolan", "inter milan"], "inter": ["inter mediolan", "inter milan"], "ac milan": ["milan"], "bayern munich": ["bayern"], "bayern munchen": ["bayern"], "real madrid": ["real madryt"], "atletico madrid": ["atletico madryt", "atletico"], "sporting cp": ["sporting"], "sporting lisbon": ["sporting"], "natus vincere": ["navi", "natus vincere"], "newcastle united": ["newcastle"], "west ham united": ["west ham"], "leeds united": ["leeds"], "brighton hove albion": ["brighton"] };
/** Polska odmiana: „Manchesteru”, „Barcelony”, „Świątek”, „Djokovicia”, „Lakersów”. Zgodny musi być początek, a końcówka krótka. */
export function sameWord(word: string, name: string): boolean {
  const w = word.toLowerCase(), n = name.toLowerCase(); if (w === n) return true;
  if (/^[a-z]{2}a$/.test(n)) return w.length <= 4 && w.startsWith(n.slice(0, 2)) && /^(i|y|e|o|ie|iu)$/.test(w.slice(2)); // Iga → Igi, Idze pomijamy
  if (n.length < 4) return n.length === 3 && w.startsWith(n) && w.length <= n.length + 2 && /^(u|a|em|ie|owi)$/.test(w.slice(3));
  const stem = n.replace(/[aeiouy]$/, ""); if (!w.startsWith(stem)) return false;
  const end = w.slice(stem.length); return end.length <= 4 && /^(|[aeiouy]|em|ie|om|ow|owi|owie|ami|ach|iem|ia|iu|ego|emu|ej|im|ka|ki|ke|sa|su|ze|rze|cie|si|sie|sem|sow|som)$/.test(end);
}
const variants = (name: string) => { const k = fold(name).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(), core = k.split(" ").filter((w) => !NOISE.has(w)).join(" ") || k; return [...new Set([core, ...(SHORT[k] ?? SHORT[core] ?? [])])].map((v) => v.split(" ")); };
const wordsAt = (t: string[], i: number, name: string[]) => name.every((n, k) => t[i + k] !== undefined && sameWord(t[i + k]!, n));
/** Nazwa własna w newsie zaczyna się wielką literą albo cyfrą. */
const proper = (w: string | undefined) => !!w && /^[A-Z0-9]/.test(w);

/** Czy tekst mówi o drużynie. W NBA i NHL wystarcza przydomek („Lakers”), w reszcie cała nazwa. */
export function mentionsTeam(text: string, name: string, sport: string): boolean {
  const t = tokens(text), list = variants(name);
  if (sport === "nba" || sport === "nhl" || sport === "nfl") { const w = list[0]!, nick = /^(blazers|jackets|wings|leafs|knights)$/.test(w[w.length - 1]!) ? w.slice(-2) : w.slice(-1); list.push(nick); }
  return list.some((v) => t.some((w, i) => proper(w) && wordsAt(t, i, v)));
}
/** Czy tekst mówi o zawodniku: nazwisko, a gdy stoi przed nim inne imię, to nie ta osoba (Mirra i Erika Andreeva). */
export function mentionsPerson(text: string, name: string): boolean {
  const parts = variants(name)[0]!, first = parts[0]!, last = parts.length > 1 ? parts.slice(1) : parts; if (last.join("").length < 3) return false;
  const t = tokens(text); let bare = false;
  for (let i = 0; i < t.length; i++) {
    if (!proper(t[i]) || !wordsAt(t, i, last)) continue;
    const prev = t[i - 1]; if (parts.length === 1) return true;
    if (prev && proper(prev) && (sameWord(prev, first) || (prev.length === 1 && prev.toLowerCase() === first[0]))) return true;
    const other = !!prev && proper(prev) && i >= 2 && !/^[.,;:!?()\n]$/.test(t[i - 2]!) || (!!prev && proper(prev) && i === 1);
    if (!other) bare = true;
  }
  return bare;
}
const playerOf = (t: TipRow) => (/_PLAYER_/.test(t.market_key) ? (t.label ?? "").replace(/\s+(powyżej|poniżej|over|under|double|triple)\b.*$/i, "").trim() || t.selection_key.split("|")[0]!.trim() : null);

/** Najwyżej 3 typy: ten sam mecz, linia zawodnika, mecz drużyny. */
export function matchTips(post: PostText, tips: TipRow[]): { id: string; reason: Reason }[] {
  const sports = sportsOf(post.category), about = [post.title, post.lead, ...post.tags].join(" . "), near = about + " . " + (post.body.split(/\n{2,}/).find((p) => p.trim() && !/^(#|!\[)/.test(p.trim())) ?? ""), out: { id: string; reason: Reason; rank: number }[] = [];
  for (const t of tips) {
    if (post.event_id && t.event_id === post.event_id) { out.push({ id: t.id, reason: "event", rank: 0 }); continue; }
    const sport = t.sport; if (!sports.includes(sport)) continue;
    const player = playerOf(t);
    if (player && mentionsPerson(about, player)) { out.push({ id: t.id, reason: "player", rank: 1 }); continue; }
    if (sport === "tennis") { if ([t.home, t.away].some((n) => mentionsPerson(about, n))) out.push({ id: t.id, reason: "player", rank: 1 }); continue; }
    // Linia innego zawodnika nie jest typem „na mecz drużyny”.
    if (player) continue;
    if ([t.home, t.away].some((n) => mentionsTeam(about, n, sport))) out.push({ id: t.id, reason: "team", rank: 2 });
    // Tytuł o samym zawodniku, a jego drużyna w pierwszym akapicie: tylko gdy to jedyne trafienie.
    else if ([t.home, t.away].some((n) => mentionsTeam(near, n, sport))) out.push({ id: t.id, reason: "team", rank: 3 });
  }
  const direct = out.some((x) => x.rank < 3), body = out.filter((x) => x.rank === 3);
  return out.filter((x) => (x.rank === 3 ? !direct && body.length === 1 : true)).sort((a, b) => a.rank - b.rank).slice(0, 3).map(({ id, reason }) => ({ id, reason }));
}
