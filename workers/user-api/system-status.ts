// Panel admina „Stan systemu” (23.12.2026): elementy, zależności, historia 7 dni i limity. Brak danych = szary, nigdy zielony.
import { HOME_COUNTRY } from "../shared/bookmakers";
import type { BatchEntry } from "../shared/batch-journal";
import type { GrafanaData } from "./grafana";
import { isRunSlot } from "../odds-orchestrator/safety";

export type State = "ok" | "warn" | "error" | "unknown";
export type Node = { id: string; row: "sources" | "storage" | "compute" | "users"; label: string; state: State; headline: string; effect: string | null; needs: string[]; affected_by: string[];
  last_at: string | null; next_at: string | null; seconds: number | null; error: string | null; technical: string | null; history: State[]; details: Array<[string, string]>; source: string; grafana: string | null };
export type Local = {
  database: { ok: boolean; ms: number; size_bytes: number | null; error: string | null };
  football: { predicted_at: string | null; upcoming: number; without_prediction: number; waiting: number; results_at: string | null } | null;
  tennis: { predicted_at: string | null; upcoming: number; waiting: number } | null;
  picks: { finished_at: string | null; error: string | null } | null;
  pipeline_at: string | null; differences: { generated_at: string | null; count: number } | null;
  news_pending: number | null; ai: { today: number; cap: number } | null;
};
const PROVIDERS: Array<[string, string]> = [["sts", "STS"], ["efortuna", "Fortuna"], ["lvbet", "LVBet"], ["superbet", "Superbet"], ["betfan", "BETFAN"], ["betclic", "Betclic"]];
const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3, BATCH_LIMIT = 40 * MIN;
const parts = (t: number) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(t).map((x) => [x.type, x.value])); return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute), text: `${p.hour}:${p.minute}` }; };
const iso = (t: number) => new Date(t).toISOString();
const hhmm = (t: string | number | null) => (t ? parts(new Date(t).getTime()).text : "—");

/** Ostatni i następny termin partii kursów (co 2 godziny, minuta 23). */
export function batchSlots(now: number): { last: number; next: number } {
  const base = Math.floor(now / HOUR) * HOUR + 23 * MIN; let last = base; while (last > now || !isRunSlot(parts(last).hour, 23)) last -= HOUR;
  let next = last + HOUR; while (!isRunSlot(parts(next).hour, 23)) next += HOUR; return { last, next };
}
/** Pipeline (wyniki i modele): 00:00 i 12:00 UTC. */
const pipelineSlots = (now: number) => { const last = Math.floor(now / (12 * HOUR)) * 12 * HOUR; return { last, next: last + 12 * HOUR }; };

export function plainError(raw: string | null): string | null {
  if (!raw) return null; const s = raw.toLowerCase();
  if (/1015|\b429\b|rate limit/.test(s)) return "Serwis ogranicza liczbę zapytań. Zwykle mija samo.";
  if (/\b(401|403)\b|unauthorized|forbidden/.test(s)) return "Odmowa dostępu: serwis zablokował zapytanie albo klucz jest nieważny.";
  if (/timeout|timed out|aborted/.test(s)) return "Brak odpowiedzi na czas.";
  if (/\b5\d\d\b/.test(s)) return "Awaria po stronie serwisu.";
  if (/incomplete/.test(s)) return "Serwis zwrócił niepełne dane, więc ich nie zapisano.";
  if (/connect|network|fetch failed/.test(s)) return "Nie udało się połączyć.";
  return "Nieoczekiwany błąd, szczegóły poniżej.";
}

function daily(journal: BatchEntry[], now: number, ok: (b: BatchEntry) => boolean | "warn" | null): State[] {
  return [6, 5, 4, 3, 2, 1, 0].map((k) => {
    const day = parts(now - k * DAY).day, r = journal.filter((b) => parts(Date.parse(b.finished_at)).day === day).map(ok).filter((v) => v !== null);
    return !r.length ? "unknown" : r.every((v) => v === true) ? "ok" : r.some(Boolean) ? "warn" : "error";
  });
}
const share = (v: number | null): State => (v === null ? "unknown" : v >= 0.99 ? "ok" : v >= 0.5 ? "warn" : "error");
const fill = (own: State[], other: State[] | undefined): State[] => own.map((s, i) => (s === "unknown" ? other?.[i] ?? s : s));

export function buildStatus(journal: BatchEntry[], local: Local, grafana: GrafanaData, now: number, footballProviders: string[], grafanaUrl: string | null) {
  const { last, next } = batchSlots(now), pipe = pipelineSlots(now), b = journal[journal.length - 1] ?? null;
  const late = !!b && Date.parse(b.finished_at) < last && now - last > BATCH_LIMIT, running = !!b && Date.parse(b.finished_at) < last && !late;
  const dash = grafanaUrl ? grafanaUrl.replace(/\/+$/, "") + "/d/predyktor-00-overview" : null;
  const nodes: Node[] = [];
  const add = (n: Partial<Node> & Pick<Node, "id" | "row" | "label" | "state" | "headline">) => nodes.push({ effect: null, needs: [], affected_by: [], last_at: null, next_at: null, seconds: null, error: null, technical: null, history: Array(7).fill("unknown"), details: [], source: "dziennik partii", grafana: null, ...n });
  const lateText = `Partia z ${hhmm(last)} nie zakończyła się na czas`;
  // Element liczony w partii: brak dziennika = szary, spóźniona partia = czerwony.
  const fromBatch = (state: State, headline: string): { state: State; headline: string } => !b ? { state: "unknown", headline: "Pierwszy zapis po najbliższej partii" } : late ? { state: "error", headline: lateText } : { state, headline };

  for (const [id, label] of PROVIDERS) {
    const p = b?.providers[id], f = p?.football, n = p?.nba, k = p?.nhl, c = p?.cs2, l = p?.nfl, eu = p?.euroleague, r1 = p?.f1, plays = footballProviders.includes(id);
    const base = !p ? fromBatch("error", "Nie ruszył w ostatniej partii") : !p.ok ? fromBatch("error", "Błąd w ostatniej partii") : f?.errors ? fromBatch("warn", "Piłka niepełna") : n?.errors ? fromBatch("warn", "NBA niepełna") : k?.errors ? fromBatch("warn", "NHL niepełna") : c?.errors ? fromBatch("warn", "CS2 niepełne") : l?.errors ? fromBatch("warn", "NFL niepełna") : eu?.errors ? fromBatch("warn", "Euroliga niepełna") : r1?.errors ? fromBatch("warn", "Formuła 1 niepełna") : fromBatch("ok", "Kursy pobrane");
    const technical = p?.error ?? f?.error ?? n?.error ?? k?.error ?? c?.error ?? l?.error ?? r1?.error ?? null;
    add({ id, row: "sources", label, ...base, last_at: b?.finished_at ?? null, next_at: iso(next), seconds: p?.seconds ?? null, error: base.state === "ok" ? null : plainError(technical), technical,
      effect: base.state === "error" ? "Nowe kursy nie trafiają na stronę. Widać ostatnie poprawne." : base.state === "warn" ? "Część kursów piłkarskich, NBA, Euroligi, NHL, CS2, NFL lub Formuły 1 tego bukmachera może być nieaktualna." : null,
      details: [["Tenis, mecze", p?.matches == null ? "—" : String(p.matches)], ["Piłka", !plays ? "wyłączona" : f ? `${f.discovered} meczów, ${f.prices} kursów, błędy: ${f.errors}` : "—"], ["NBA", n ? `${n.discovered} meczów, ${n.prices} kursów, błędy: ${n.errors}` : "—"], ["NHL", k ? `${k.discovered} meczów, ${k.prices} kursów, błędy: ${k.errors}` : "—"], ["CS2", c ? `${c.discovered} meczów, ${c.prices} kursów, błędy: ${c.errors}` : "—"], ["NFL", l ? `${l.discovered} meczów, ${l.prices} kursów, błędy: ${l.errors}` : "—"], ["Euroliga", eu ? `${eu.discovered} meczów, ${eu.prices} kursów, błędy: ${eu.errors}` : "—"], ["Formuła 1", r1 ? `${r1.discovered} wydarzeń, ${r1.prices} kursów, błędy: ${r1.errors}` : "—"]],
      history: fill(daily(journal, now, (x) => (!x.providers[id] ? null : x.providers[id].ok && (x.providers[id].football?.errors || x.providers[id].nba?.errors || x.providers[id].nhl?.errors || x.providers[id].cs2?.errors || x.providers[id].nfl?.errors || x.providers[id].euroleague?.errors || x.providers[id].f1?.errors) ? "warn" : x.providers[id].ok)), grafana.providers[id]?.map(share)), source: "dziennik partii i Grafana", grafana: dash });
  }
  const news = b?.news;
  add({ id: "news", row: "sources", label: "Newsy", ...(news ? fromBatch(news.ok ? "ok" : news.feeds ? "warn" : "error", news.ok ? "Źródła pobrane" : news.feeds ? "Część źródeł nie odpowiada" : "Żadne źródło nie odpowiada") : { state: "unknown" as State, headline: "Brak danych z ostatniej partii" }),
    last_at: news ? b!.finished_at : null, next_at: iso(next), error: news && !news.ok ? plainError(news.errors[0]) : null, technical: news?.errors.join(", ") || null, effect: news && !news.ok ? "Mniej nowych sugestii w kolejce." : null,
    details: [["Nowe w ostatniej partii", news ? String(news.added) : "—"], ["Czeka w kolejce", local.news_pending == null ? "—" : String(local.news_pending)]], history: daily(journal, now, (x) => (x.news ? x.news.ok : null)) });

  const waiting = (local.tennis?.waiting ?? 0) + (local.football?.waiting ?? 0), known = !!local.tennis && !!local.football;
  add({ id: "results", row: "sources", label: "Wyniki meczów", state: !known ? "unknown" : waiting ? "warn" : "ok", headline: !known ? "Brak danych" : waiting ? `Czeka na wynik: ${waiting}` : "Wszystkie rozliczone", last_at: local.football?.results_at ?? null, next_at: iso(pipe.next), needs: ["pipeline"],
    effect: waiting ? "Te mecze nie liczą się jeszcze do skuteczności." : null, details: known ? [["Tenis, ponad dobę po meczu", String(local.tennis!.waiting)], ["Piłka, ponad 3 dni po meczu", String(local.football!.waiting)]] : [], source: "baza danych" });

  const d = local.database;
  add({ id: "database", row: "storage", label: "Baza danych", state: !d.ok ? "error" : d.ms > 5000 ? "warn" : "ok", headline: !d.ok ? "Nie odpowiada" : `Odpowiada w ${(d.ms / 1000).toFixed(1).replace(".", ",")} s`, last_at: iso(now), error: plainError(d.error), technical: d.error,
    effect: d.ok ? null : "Panel, typy i zapis kursów nie działają.", details: [["Rozmiar", d.size_bytes == null ? "—" : `${Math.round(d.size_bytes / 1048576)} MB`]], history: daily(journal, now, (x) => (x.database ? x.database.ok : null)), source: "zapytanie na żywo", grafana: dash });
  const lastArchive = [...journal].reverse().find((x) => x.archive_ok !== null), archiveOk = lastArchive ? lastArchive.archive_ok! && lastArchive.retention_ok !== false : null;
  add({ id: "archive", row: "storage", label: "Archiwum", state: archiveOk === null ? "unknown" : archiveOk ? "ok" : "error", headline: archiveOk === null ? "Zapis przy najbliższej partii" : archiveOk ? "Dzień zapisany" : "Zapis się nie udał", last_at: lastArchive?.finished_at ?? null, next_at: iso(next), needs: ["database"],
    effect: archiveOk === false ? "Stare kursy zostają w bazie. Nic nie ginie." : null, history: daily(journal, now, (x) => x.archive_ok), grafana: dash });

  const pAt = local.pipeline_at ? Date.parse(local.pipeline_at) : null, missed = pAt !== null && pAt < pipe.last && now - pipe.last > 2 * HOUR;
  const pState: State = pAt === null ? "unknown" : missed ? (pAt < pipe.last - 12 * HOUR ? "error" : "warn") : "ok";
  add({ id: "pipeline", row: "compute", label: "Przebieg dzienny", state: pState, headline: pAt === null ? "Brak danych" : missed ? `Nie ruszył o ${hhmm(pipe.last)}` : "Wykonany", last_at: local.pipeline_at, next_at: iso(pipe.next), needs: ["database"],
    effect: missed ? "Prognozy i wyniki są z poprzedniego przebiegu." : null, history: [6, 5, 4, 3, 2, 1, 0].map((k) => { const day = parts(now - k * DAY).day, seen = journal.filter((x) => parts(Date.parse(x.finished_at)).day === day); return !seen.length ? "unknown" : seen.some((x) => x.pipeline_at && Date.parse(x.finished_at) - Date.parse(x.pipeline_at) < 15 * HOUR) ? "ok" : "error"; }), source: "prywatne pliki w R2", grafana: dash });
  const model = (id: string, label: string, m: { predicted_at: string | null; upcoming: number } | null, missing: number, details: Array<[string, string]>) => {
    const at = m?.predicted_at ? Date.parse(m.predicted_at) : null, old = !!m && m.upcoming > 0 && (at === null || (at < pipe.last && now - pipe.last > 2 * HOUR));
    const state: State = !m ? "unknown" : !m.upcoming ? "ok" : old ? (at === null || now - at > 26 * HOUR ? "error" : "warn") : missing ? "warn" : "ok";
    add({ id, row: "compute", label, state, headline: !m ? "Brak danych" : !m.upcoming ? "Brak nadchodzących meczów" : old ? "Prognozy są stare" : missing ? `Bez prognozy: ${missing}` : "Prognozy aktualne", last_at: m?.predicted_at ?? null, next_at: iso(pipe.next), needs: ["pipeline", "results"],
      effect: old || missing ? "Market Edge i typy pomijają mecze bez świeżej prognozy." : null, details, source: "baza danych",
      history: daily(journal, now, (x) => { const v = id === "football_model" ? x.models?.football_at : x.models?.tennis_at; return !x.models || !v ? null : Date.parse(x.finished_at) - Date.parse(v) < 26 * HOUR; }) });
  };
  model("tennis_model", "Model tenisowy", local.tennis, 0, local.tennis ? [["Nadchodzące mecze", String(local.tennis.upcoming)]] : []);
  model("football_model", "Model piłkarski", local.football, local.football?.without_prediction ?? 0, local.football ? [["Nadchodzące mecze", String(local.football.upcoming)], ["Bez prognozy", String(local.football.without_prediction)]] : []);
  const books = PROVIDERS.map(([id]) => id), pk = b?.picks;
  add({ id: "picks", row: "compute", label: "Silnik typów", ...(pk ? fromBatch(pk.ok ? "ok" : "error", pk.ok ? (pk.evaluated ? `Sprawdzone mecze: ${pk.evaluated}` : "Brak meczów do sprawdzenia") : "Błąd") : { state: local.picks?.error ? "error" as State : "unknown" as State, headline: local.picks?.error ? "Błąd" : "Brak danych z ostatniej partii" }), last_at: local.picks?.finished_at ?? null, next_at: iso(next), needs: ["tennis_model", ...books],
    error: plainError(pk?.error ?? local.picks?.error ?? null), technical: pk?.error ?? local.picks?.error ?? null, effect: pk && !pk.ok ? "Brak nowych propozycji typów." : null, details: pk ? [["Nowe propozycje", String(pk.proposals)]] : [], history: daily(journal, now, (x) => (x.picks ? x.picks.ok : null)) });
  const v = b?.value;
  add({ id: "value", row: "compute", label: "Market Edge", ...(v ? fromBatch(v.ok ? "ok" : "error", v.ok ? `Różnic: ${local.differences?.count ?? v.count}` : "Błąd") : { state: "unknown" as State, headline: "Brak danych z ostatniej partii" }), last_at: local.differences?.generated_at ?? null, next_at: iso(next), needs: ["tennis_model", "football_model", ...books],
    error: plainError(v?.error ?? null), technical: v?.error ?? null, effect: v && !v.ok ? "Zakładka pokazuje poprzednią listę, a po 12 godzinach będzie pusta." : null, history: daily(journal, now, (x) => (x.value ? x.value.ok : null)) });

  const noKey = grafana.state === "missing_key" ? "Brak klucza Grafany" : grafana.state === "unauthorized" ? "Klucz Grafany odrzucony" : "Grafana nie odpowiada";
  for (const [id, label, job, needs, effect] of [["site", "Strona", "owltips-strona", [], "Użytkownicy mogą nie wejść na stronę."], ["api", "Serwer platformy", "user-api", ["database"], "Typy, Value Bets i konta mogą nie działać."], ["login", "Logowanie", "supabase-auth", [], "Użytkownicy mogą się nie zalogować."]] as Array<[string, string, string, string[], string]>) {
    const s = grafana.sites[job], state = grafana.state === "ok" ? share(s?.now ?? null) : "unknown";
    add({ id, row: "users", label, state, needs, headline: grafana.state !== "ok" ? noKey : s?.now == null ? "Brak danych" : s.now >= 0.99 ? "Dostępne" : `Dostępne w ${Math.round(s.now * 100)}% prób`, effect: state === "warn" || state === "error" ? effect : null, last_at: s?.now != null ? iso(now) : null,
      details: s ? [["Ostatnie 24 godziny", s.days[6] == null ? "—" : (Math.floor(s.days[6]! * 1000) / 10).toString().replace(".", ",") + "%"]] : [], history: s ? s.days.map(share) : Array(7).fill("unknown"), source: "Grafana, test co 5 minut", grafana: dash });
  }
  const t = b?.telegram;
  add({ id: "telegram", row: "users", label: "Telegram", ...(t ? fromBatch(!t.ok || t.error ? (t.sent ? "warn" : "error") : "ok", t.ok && !t.error ? `Wysłane: ${t.sent}` : "Błąd wysyłki") : { state: "unknown" as State, headline: "Brak danych z ostatniej partii" }), last_at: t ? b!.finished_at : null, next_at: iso(next), needs: books, error: plainError(t?.error ?? null), technical: t?.error ?? null,
    effect: t && (!t.ok || t.error) ? "Część alertów nie dotarła." : null, details: t ? [["Subskrybenci", t.subscribers == null ? "—" : String(t.subscribers)], ["Błędy wysyłki", String(t.errors)]] : [], history: daily(journal, now, (x) => (x.telegram ? x.telegram.ok && !x.telegram.error : null)) });

  // Skutki w dół: zielony element zależny od zepsutego dostaje ostrzeżenie z nazwą przyczyny. Reguły są w kolejności przepływu.
  const by = new Map(nodes.map((n) => [n.id, n])), order = ["database", "archive", "pipeline", "results", "tennis_model", "football_model", "picks", "value", "api", "telegram"];
  for (const id of order) {
    const n = by.get(id)!; const roots = new Set<string>();
    for (const u of n.needs) { const up = by.get(u)!; if (up.affected_by.length && up.state !== "error") up.affected_by.forEach((x) => roots.add(x)); else if (up.state === "error") roots.add(up.label); }
    n.affected_by = [...roots];
    if (roots.size && n.state === "ok") { n.state = "warn"; n.headline = "Może mieć stare dane"; }
  }
  const limits = [
    ...(d.size_bytes == null ? [] : [{ label: "Miejsce w bazie", used: Math.round(d.size_bytes / 1048576), cap: 1024, unit: "MB" }]),
    ...(local.ai ? [{ label: "AI, dziś", used: Math.round(local.ai.today), cap: local.ai.cap, unit: "neuronów" }] : []),
  ].map((l) => { const pct = Math.round((100 * l.used) / l.cap); return { ...l, pct, state: (pct >= 95 ? "error" : pct >= 80 ? "warn" : "ok") as State }; });
  const count = (s: State) => nodes.filter((n) => n.state === s).length;
  return { generated_at: iso(now), batch: { last_slot: iso(last), next_slot: iso(next), running, late, finished_at: b?.finished_at ?? null, seconds: b ? Math.round((Date.parse(b.finished_at) - Date.parse(b.started_at)) / 1000) : null },
    summary: { ok: count("ok"), warn: count("warn"), error: count("error"), unknown: count("unknown") }, nodes, limits, grafana: { state: grafana.state, alerts: grafana.alerts, alert_rules: grafana.alert_rules, url: dash } };
}

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, any>[]>;
export async function readLocalDatabase(sql: Sql): Promise<Pick<Local, "database" | "football" | "tennis" | "picks">> {
  const started = Date.now(); const stamp = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  try {
    const [r] = await sql`SELECT pg_database_size(current_database())::float8 AS size,
      (SELECT max(predicted_at) FROM public.football_predictions) AS f_at, (SELECT max(fetched_at) FROM public.football_results) AS f_results,
      (SELECT count(*)::int FROM public.football_matches m WHERE m.start_at > now() AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${HOME_COUNTRY} AND active)) AS f_up,
      (SELECT count(*)::int FROM public.football_matches m WHERE m.start_at > now() AND m.first_seen < now() - interval '14 hours' AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${HOME_COUNTRY} AND active) AND NOT EXISTS (SELECT 1 FROM public.football_predictions p WHERE p.provider = m.provider AND p.provider_match_id = m.provider_match_id)) AS f_missing,
      (SELECT count(DISTINCT (p.home_team, p.away_team, m.start_at::date))::int FROM public.football_predictions p JOIN public.football_matches m USING (provider, provider_match_id) WHERE p.hg IS NULL AND m.start_at < now() - interval '3 days') AS f_wait,
      (SELECT max(predicted_at) FROM public.ml_v2_predictions) AS t_at, (SELECT count(*)::int FROM public.tennis_events WHERE scheduled_at > now() AND status = 'scheduled') AS t_up,
      (SELECT count(*)::int FROM public.tennis_events WHERE scheduled_at < now() - interval '1 day' AND status = 'scheduled') AS t_wait,
      (SELECT json_build_object('finished_at', finished_at, 'error', error) FROM app_private.pick_engine_runs ORDER BY started_at DESC LIMIT 1) AS run`;
    return { database: { ok: true, ms: Date.now() - started, size_bytes: Number(r.size) || null, error: null },
      football: { predicted_at: stamp(r.f_at), upcoming: r.f_up, without_prediction: r.f_missing, waiting: r.f_wait, results_at: stamp(r.f_results) },
      tennis: { predicted_at: stamp(r.t_at), upcoming: r.t_up, waiting: r.t_wait }, picks: r.run ? { finished_at: stamp(r.run.finished_at), error: r.run.error ?? null } : null };
  } catch (e) { return { database: { ok: false, ms: Date.now() - started, size_bytes: null, error: (e instanceof Error ? e.message : String(e)).slice(0, 300) }, football: null, tennis: null, picks: null }; }
}
