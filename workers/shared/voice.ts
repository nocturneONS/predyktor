// Głos redakcji (właściciel, 30.12.2026, 17:36): na stronie zawsze „przewidujemy”, „prognozujemy”, „nasza prognoza”. Nigdy „model przewiduje”.
// Trzy zabezpieczenia: AI dostaje fakty już w pierwszej osobie, ma to w zasadach, a gotowy tekst poprawia kod.
export const VOICE_RULE = "- Prognozy z FAKTÓW podajesz w imieniu redakcji, w 1. osobie liczby mnogiej: „przewidujemy”, „prognozujemy”, „według naszej prognozy”. Nigdy nie pisz „model”, „algorytm”, „system”, „silnik”, „AI” ani „sztuczna inteligencja”.";
const L = "(?<!\\p{L})", R = "(?!\\p{L})", OUR = "(?:(?:nasz\\p{L}*|statystyczn\\p{L}*|predykcyjn\\p{L}*)\\s+){0,2}", TAIL = "(?:\\s+(?:statystyczn\\p{L}*|predykcyjn\\p{L}*))?(?:\\s+(?:Owltips|OwlTips))?";
const VERBS: [string, string][] = [["przewiduje", "przewidujemy"], ["prognozuje", "prognozujemy"], ["szacuje", "szacujemy"], ["zakłada", "zakładamy"], ["ocenia", "oceniamy"], ["daje", "dajemy"], ["wskazuje", "wskazujemy"], ["widzi", "widzimy"], ["wycenia", "wyceniamy"], ["spodziewa się", "spodziewamy się"], ["wylicza", "wyliczamy"], ["uwzględnia", "uwzględniamy"], ["bierze", "bierzemy"], ["przyznaje", "przyznajemy"], ["określa", "określamy"], ["typuje", "typujemy"]];
const re = (s: string) => new RegExp(L + s + R, "giu"), M = OUR + "model" + TAIL;
const RULES: [RegExp, string][] = [
  [re("(?:według|wg|zgodnie z|na podstawie|zdaniem|w ocenie|z)\\s+" + OUR + "model(?:u|em)" + TAIL), "według naszej prognozy"],
  [re("(?:prognoz|predykcj)(?:a|ą|ę|y|i)\\s+" + OUR + "modelu" + TAIL), "nasza prognoza"],
  [re("(?:przewidywania|wyliczenia|szacunki)\\s+" + OUR + "modelu" + TAIL), "nasze prognozy"],
  [re(M + " nie zna"), "nie uwzględniamy"], [re(M + " zna"), "uwzględniamy"],
  ...VERBS.flatMap(([one, we]): [RegExp, string][] => [[re(M + "\\s+(nie\\s+)?" + one), "$1" + we], [re(one + "\\s+" + M), we]]),
];
/** Zwroty o modelu → pierwsza osoba. Wielka litera na początku zdania zostaje. */
export function ourVoice(text: string): string {
  let out = text; for (const [r, to] of RULES) out = out.replace(r, (hit: string, ...g: unknown[]) => { const s = to.replace("$1", typeof g[0] === "string" ? g[0].toLowerCase() : ""); return /^\p{Lu}/u.test(hit) ? s[0]!.toUpperCase() + s.slice(1) : s; });
  return out;
}
/** Uwaga z propozycji typu („Model przewiduje średnio 15,9. Nie zna kontuzji…”) jako fakt dla AI. */
export const ourFact = (note: string) => ourVoice(note).replace(/(^|[.!?]\s+)Nie zna(?!\p{L})/gu, "$1Nie uwzględniamy").replace(/, nie zna(?!\p{L})/gu, ", nie uwzględniamy").replace(/(?<!\p{L})nasz model(?!\p{L})/giu, "nasza prognoza");
export const namesModel = (text: string) => /(?<!\p{L})(?:model(?:u|em|owi|e|i|ami|ach|om|ów)?|algorytm\p{L}*|sztuczn\p{L}+ inteligencj\p{L}+|AI)(?!\p{L})/iu.test(text.replace(/(?<!\p{L})ai(?!\p{L})/gu, ""));

type Req = { task: string; system: string; user: string; max_tokens?: number; temperature?: number };
type Res = { ok: boolean; text?: string; error?: string };
/** Pisanie z kontrolą głosu: poprawka w kodzie, potem jedno ponowienie. Gdy i to nie pomoże, redaktor dostaje ostrzeżenie. */
export async function writeAsUs<T extends Res>(ai: { generate(r: Req): Promise<T> }, q: Req): Promise<{ res: T; text: string; warning: string | null }> {
  const clean = (t: string) => ourVoice(t.replace(/\*\*/g, "").trim()).slice(0, 4000), res = await ai.generate(q); if (!res.ok || !res.text) return { res, text: "", warning: null };
  let text = clean(res.text); if (!namesModel(text)) return { res, text, warning: null };
  const again = await ai.generate({ ...q, user: q.user + "\n\nPOPRZEDNIA WERSJA:\n" + text + "\n\nPrzepisz ją tak, żeby prognozy były w imieniu redakcji („przewidujemy”, „według naszej prognozy”), bez słów model, algorytm i AI. Fakty i liczby bez zmian." }).catch(() => null);
  if (again?.ok && again.text) { const t = clean(again.text); if (!namesModel(t)) return { res: again, text: t, warning: null }; }
  return { res, text, warning: "Tekst mówi o modelu. Zmień na „przewidujemy” albo „prognozujemy”." };
}
