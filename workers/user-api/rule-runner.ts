// Reguły spadków Wojtka po każdej partii kursów: liczy propozycje dla wszystkich dyscyplin i prowadzi poczekalnię (app_private.rule_proposals).
// Niczego nie publikuje. Trasy panelu:
//   GET  /admin/rules?status=pending|approved|rejected|expired|all
//   POST /admin/rules/run                                   policz teraz
//   POST /admin/rules/:id/approve {access_tier, analysis_text?}   zatwierdź i opublikuj
//   POST /admin/rules/:id/reject  {note?}                   odrzuć (ta sama propozycja już nie wróci)
import { HOME_COUNTRY } from "../shared/bookmakers";
import { evaluateOffer, evaluatePlayers, judged, MLS_DRAW, type NbaForm, type PlayerRow, type Proposal, type RuleOffer, type RuleSport } from "../shared/drop-rules";
import { isModelSport, mergeProposals, MODEL_RULE } from "../shared/model-rule";
import { withTipStatistics } from "../shared/tip-odds";
import { modelPicks, modelProposals, recordTrials } from "./model-runner";
import { loadOffers, saveSportTip, type Book, type Market, type Offer, type Selection } from "./sport-tips";
import { TIP_REASONS, tipEditorStats, type TipEditorBinding } from "./tip-editor";

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;
interface Bucket { get(key: string): Promise<{ text(): Promise<string> } | null> }
export const RULE_SPORTS: RuleSport[] = ["tennis", "football", "nba", "euroleague", "nhl", "cs2", "nfl", "f1"];
const num = (v: number) => String(v).replace(".", ",");

export type TennisRow = { event_id: string; start_at: string; league: string; player_a: string; player_b: string; player_a_id: string; provider: string; market: string; line: number | null; selection: string; value: string | null; subject: string | null; odds: number; open: number; checked_at?: string | null };
export type RowOffer = RuleOffer;
/** Rynki tenisowe z bazy w tym samym kształcie co oferty pozostałych dyscyplin. */
export function buildTennisOffers(rows: TennisRow[]): RuleOffer[] {
  const events = new Map<string, { row: TennisRow; markets: Map<string, Map<string, Selection>> }>();
  for (const r of rows) {
    const e = events.get(r.event_id) ?? { row: r, markets: new Map() }; events.set(r.event_id, e);
    let side: string | null = null, line: number | null = null, label = "", name = "";
    if (r.market === "TENNIS_MATCH_WINNER") { side = r.selection === "PARTICIPANT_A" ? "player_a" : r.selection === "PARTICIPANT_B" ? "player_b" : null; name = "Zwycięzca meczu"; label = (side === "player_a" ? r.player_a : r.player_b) + " wygra"; }
    else if (r.market === "TENNIS_MATCH_TOTAL_GAMES" && r.line !== null) { side = r.selection === "OVER" ? "over" : r.selection === "UNDER" ? "under" : null; line = r.line; name = "Liczba gemów"; label = `${side === "over" ? "Powyżej" : "Poniżej"} ${num(line)} gema`; }
    else if (r.market === "TENNIS_MATCH_SET_SCORE" && /^[0-3]-[0-3]$/.test(r.value ?? "")) { side = r.value!.replace("-", ":"); name = "Dokładny wynik w setach"; label = `Dokładny wynik ${side} (${r.player_a} – ${r.player_b})`; }
    else if (r.market === "TENNIS_MATCH_SET_HANDICAP" && r.subject && r.line !== null) { side = r.subject === r.player_a_id ? "player_a" : "player_b"; line = r.line; name = "Handicap setowy"; label = `${side === "player_a" ? r.player_a : r.player_b} ${line > 0 ? "+" : "−"}${num(Math.abs(line))} seta`; }
    if (!side || !(r.odds > 1)) continue;
    // Jedna linia = jeden rynek; przy handicapie obie strony tej samej linii mają przeciwny znak.
    const id = r.market + "|" + (r.market === "TENNIS_MATCH_SET_HANDICAP" ? (side === "player_a" ? line : -line!) : line ?? "");
    const m: Map<string, Selection> = e.markets.get(id) ?? new Map<string, Selection>(); e.markets.set(id, m);
    const s: Selection = m.get(side) ?? { selection_key: side, line, label, best: null, books: [] as Book[] }; m.set(side, s);
    if (s.books.some((b) => b.provider === r.provider)) continue;
    const open = r.open > 1 ? r.open : r.odds; s.books.push({ provider: r.provider, open, current: r.odds, change_pct: Number(((r.odds - open) / open * 100).toFixed(2)), history: [], ...(r.checked_at ? { checked_at: new Date(r.checked_at).toISOString() } : {}) });
    (m as any).title = name;
  }
  return [...events.values()].map(({ row, markets }) => ({ sport: "tennis" as const, event_id: row.event_id, match_key: row.event_id, league: row.league, home: row.player_a, away: row.player_b, home_key: "player_a", away_key: "player_b", start_at: new Date(row.start_at).toISOString(), refs: [],
    markets: [...markets].map(([id, m]): Market => {
      const [key, line] = id.split("|") as [string, string];
      const selections = [...m.values()].sort((a, b) => ["player_a", "over"].indexOf(b.selection_key) - ["player_a", "over"].indexOf(a.selection_key));
      for (const s of selections) { s.books.sort((a, b) => b.current - a.current); s.best = { provider: s.books[0]!.provider, odds: s.books[0]!.current }; }
      return { market_key: key, line: line === "" ? null : Number(line), name: (m as any).title, selections };
    }) }));
}

export const tennisOffers = async (sql: Sql): Promise<RuleOffer[]> => buildTennisOffers(await tennisQuotes(sql));
/** Polskie kursy tenisa z katalogu, po jednym wierszu na kurs. */
export async function tennisQuotes(sql: Sql): Promise<TennisRow[]> {
  return await sql`
    SELECT e.id::text AS event_id, e.scheduled_at AS start_at, COALESCE(e.tournament_name, e.competition_label, 'Tenis') AS league, pa.display_name AS player_a, pb.display_name AS player_b, e.player_a_id::text,
      ep.provider, m.canonical_market_id AS market, COALESCE(o.canonical_line, m.canonical_line)::float8 AS line, o.canonical_selection_id AS selection, o.canonical_selection_value AS value, o.canonical_subject_player_id::text AS subject,
      o.odds::float8 AS odds, COALESCE(f.first_update_odds, o.odds)::float8 AS open, o.updated_at AS checked_at
    FROM public.tennis_events e JOIN public.tennis_players pa ON pa.id = e.player_a_id JOIN public.tennis_players pb ON pb.id = e.player_b_id
      JOIN public.tennis_event_provider_ids ep ON ep.event_id = e.id JOIN public.tennis_event_markets m ON m.event_provider_id = ep.id JOIN public.tennis_event_outcomes o ON o.market_id = m.id
      LEFT JOIN public.tennis_event_odds_first_update f ON f.outcome_id = o.id
    WHERE e.scheduled_at > now() AND e.scheduled_at < now() + interval '14 days' AND e.status = 'scheduled' AND ep.last_seen_at > now() - interval '8 hours'
      AND m.approved_market_kind IS NOT NULL AND m.canonical_market_id IS NOT NULL AND o.approved_selection AND o.canonical_selection_id IS NOT NULL AND o.odds > 1` as TennisRow[];
}

async function nbaForm(sql: Sql): Promise<NbaForm> {
  const rows = await sql`SELECT key, name, team, last_game::text, stats - 'view' AS stats FROM public.nba_form WHERE updated_at > now() - interval '4 days'`;
  return { teams: new Map(rows.filter((r) => r.key.startsWith("team:")).map((r) => [r.key.slice(5), { games: Number(r.stats.games), for: Number(r.stats.for), against: Number(r.stats.against) }])),
    players: new Map(rows.filter((r) => r.key.startsWith("player:")).map((r) => [r.key.slice(7), { name: r.name, team: r.team, last_game: r.last_game, pts: (r.stats.pts ?? []).map(Number) }])) };
}

/** Propozycje jednej dyscypliny i mecze, które dało się ocenić. */
export async function evaluateSport(sql: Sql, sport: RuleSport, now = Date.now(), trials = false): Promise<{ matches: number; judged: string[]; proposals: Proposal[]; trials: number }> {
  const offers: RuleOffer[] = sport === "tennis" ? await tennisOffers(sql) : await loadOffers(sql, sport);
  const form = sport === "nba" ? await nbaForm(sql) : undefined;
  const proposals = offers.flatMap((o) => evaluateOffer(o, form));
  if (form?.players.size) {
    const lines = await sql`SELECT p.provider, p.provider_match_id AS id, p.open, p.current FROM public.nba_player_lines p JOIN public.nba_matches m USING (provider, provider_match_id) WHERE m.start_at > now() AND p.checked_at > now() - interval '8 hours' AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${HOME_COUNTRY} AND active)` as PlayerRow[];
    for (const o of offers) proposals.push(...evaluatePlayers(o, lines, form, now));
  }
  // Silniki predykcji (29.12.2026): próba na żywo zawsze, propozycje tylko z włączonych dyscyplin.
  let added = 0, all = proposals; const ready = new Set(offers.filter(judged).map((o) => o.match_key));
  if (isModelSport(sport)) {
    const r = await modelPicks(sql, sport, offers as Offer[]); if (trials) added = await recordTrials(sql, sport, r);
    all = mergeProposals(proposals, await modelProposals(sql, sport, r.picks)); for (const c of r.all) ready.add(c.offer.match_key);
  }
  return { matches: offers.length, judged: [...ready], proposals: all, trials: added };
}

export type RuleRunResult = { ok: boolean; matches: number; proposals: number; created: number; expired: number; lapsed: number; trials: number; settled: number; errors: string[]; by_rule: Record<string, number> };
export async function runDropRules(sql: Sql, now = new Date()): Promise<RuleRunResult> {
  const out: RuleRunResult = { ok: true, matches: 0, proposals: 0, created: 0, expired: 0, lapsed: 0, trials: 0, settled: 0, errors: [], by_rule: {} };
  for (const sport of RULE_SPORTS) {
    try {
      const r = await evaluateSport(sql, sport, now.getTime(), true); out.trials += r.trials; out.matches += r.matches; out.proposals += r.proposals.length;
      for (const p of r.proposals) for (const k of p.rules) out.by_rule[k] = (out.by_rule[k] ?? 0) + 1;
      const rows = r.proposals.map((p) => ({ bet_key: p.bet_key, sport, rules: p.rules, event_id: p.offer.event_id ?? null, match_key: p.offer.match_key, league: p.offer.league, home: p.offer.home, away: p.offer.away, start_at: p.offer.start_at,
        market_key: p.market_key, selection_key: p.selection.selection_key, line: p.selection.line, label: p.selection.label, odds: p.selection.best!.odds, odds_source: p.selection.best!.provider, evidence: p.evidence }));
      const at = now.toISOString(), keys = JSON.stringify(rows.map((x) => x.bet_key)), seen = JSON.stringify(r.judged);
      if (rows.length) {
        // Zatwierdzonych i odrzuconych nie ruszamy; wygasła wraca do decyzji, gdy warunki znów są spełnione.
        const saved = await sql`
          INSERT INTO app_private.rule_proposals AS p (bet_key, sport, rules, event_id, match_key, league, home, away, start_at, market_key, selection_key, line, label, odds, odds_source, evidence, first_seen_at, last_seen_at, first_odds)
          SELECT x.bet_key, x.sport, ARRAY(SELECT jsonb_array_elements_text(x.rules)), x.event_id, x.match_key, x.league, x.home, x.away, x.start_at, x.market_key, x.selection_key, x.line, x.label, x.odds, x.odds_source, x.evidence, ${at}::timestamptz, ${at}::timestamptz, x.odds
          FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x(bet_key text, sport text, rules jsonb, event_id uuid, match_key text, league text, home text, away text, start_at timestamptz, market_key text, selection_key text, line numeric, label text, odds numeric, odds_source text, evidence jsonb)
          ON CONFLICT (bet_key) DO UPDATE SET rules = excluded.rules, start_at = excluded.start_at, line = excluded.line, label = excluded.label, odds = excluded.odds, odds_source = excluded.odds_source, evidence = excluded.evidence, last_seen_at = excluded.last_seen_at, status = 'pending', expired_reason = NULL
          WHERE p.status IN ('pending','expired')
          RETURNING (xmax = 0) AS inserted`;
        out.created += saved.filter((x) => x.inserted === true).length;
      }
      const expired = await sql`
        UPDATE app_private.rule_proposals SET status = 'expired', last_seen_at = ${at}::timestamptz, expired_reason = CASE WHEN start_at <= ${at}::timestamptz THEN 'mecz się rozpoczął' ELSE 'warunki reguły przestały być spełnione' END
        WHERE sport = ${sport} AND status = 'pending' AND (start_at <= ${at}::timestamptz OR (match_key IN (SELECT jsonb_array_elements_text(${seen}::jsonb)) AND bet_key NOT IN (SELECT jsonb_array_elements_text(${keys}::jsonb)))) RETURNING id`;
      out.expired += expired.length;
      // Typ z reguły spadków jest na liście, dopóki spełnia warunki. Typ z samego modelu zostaje: zmiana kursu po publikacji go nie unieważnia. Bez odczytu kursów nic nie zmieniamy.
      const lapsed = await sql`
        UPDATE app_private.rule_proposals SET lapsed_at = CASE WHEN bet_key IN (SELECT jsonb_array_elements_text(${keys}::jsonb)) THEN NULL ELSE COALESCE(lapsed_at, ${at}::timestamptz) END
        WHERE sport = ${sport} AND status = 'approved' AND NOT rules <@ ARRAY[${MODEL_RULE}::text, ${MLS_DRAW.rule}::text] AND start_at > ${at}::timestamptz AND match_key IN (SELECT jsonb_array_elements_text(${seen}::jsonb))
          AND (lapsed_at IS NULL) <> (bet_key IN (SELECT jsonb_array_elements_text(${keys}::jsonb))) RETURNING lapsed_at`;
      out.lapsed += lapsed.filter((x) => x.lapsed_at).length;
    } catch (e) { out.ok = false; out.errors.push(sport + ": " + (e instanceof Error ? e.message : String(e)).slice(0, 200)); }
  }
  try { out.settled = Number((await sql`SELECT app_private.settle_model_trials() AS n`)[0]?.n ?? 0); } catch (e) { out.ok = false; out.errors.push("model_trials: " + (e instanceof Error ? e.message : String(e)).slice(0, 200)); }
  // Wynik każdej propozycji, także niezatwierdzonej: z niego widać, czy opinie Gemini są trafne.
  try { await sql`SELECT app_private.settle_rule_proposals() AS n`; } catch (e) { out.ok = false; out.errors.push("rule_proposals: " + (e instanceof Error ? e.message : String(e)).slice(0, 200)); }
  return out;
}

export const isRuleRoute = (path: string) => path === "/admin/rules" || path === "/admin/rules/run" || /^\/admin\/rules\/[0-9a-f-]{36}\/(approve|reject)$/i.test(path);
type Deps = { json(body: unknown, status?: number): Response; error(status: number, code: string, message: string): Response; readJson(): Promise<Record<string, unknown> | null>; userId: string; bucket?: Bucket; news?: TipEditorBinding };

export async function handleRules(request: Request, url: URL, sql: Sql, d: Deps): Promise<Response | null> {
  if (url.pathname === "/admin/rules" && request.method === "GET") {
    const status = url.searchParams.get("status") ?? "pending";
    if (!["pending", "approved", "rejected", "expired", "all"].includes(status)) return d.error(400, "invalid_status", "Invalid proposal status");
    const rows = await sql`SELECT id::text, sport, rules, league, home, away, start_at, market_key, selection_key, line::float8 AS line, label, odds::float8 AS odds, odds_source, evidence, status, first_seen_at, last_seen_at, expired_reason, lapsed_at, reviewed_at, review_note, review_reason, tip_id::text, news, result, ai, ai_at -- opinia Gemini widoczna przed decyzją (właściciel, 30.12.2026, 17:19)
      FROM app_private.rule_proposals WHERE ${status} = 'all' OR status = ${status} ORDER BY (status = 'pending') DESC, CASE WHEN status = 'pending' THEN start_at END, last_seen_at DESC LIMIT 300`;
    return d.json({ proposals: rows, editor: await tipEditorStats(sql, d.news).catch(() => null) });
  }
  if (url.pathname === "/admin/rules/run" && request.method === "POST") { const r = await runDropRules(sql); return d.json(r, r.ok ? 200 : 500); }
  const action = /^\/admin\/rules\/([0-9a-f-]{36})\/(approve|reject)$/i.exec(url.pathname);
  if (!action || request.method !== "POST") return null;
  const id = action[1]!, b = await d.readJson();
  if (action[2]!.toLowerCase() === "reject") {
    if (!b || Object.keys(b).some((k) => k !== "note" && k !== "reason") || (b.reason != null && !(TIP_REASONS as readonly unknown[]).includes(b.reason)) || (b.note != null && (typeof b.note !== "string" || b.note.length > 500))) return d.error(400, "invalid_rejection", "Unknown reason or a note over 500 characters");
    const r = await sql`UPDATE app_private.rule_proposals SET status = 'rejected', reviewed_by = ${d.userId}::uuid, reviewed_at = now(), review_note = ${String(b.note ?? "").trim() || null}, review_reason = ${b.reason ?? null} WHERE id = ${id}::uuid AND status = 'pending' RETURNING id::text, status, ai`;
    // Odrzucenie to jedno kliknięcie (właściciel, 27.12.2026); powód dla Gemini można dodać zaraz potem.
    if (!r.length && b.reason) r.push(...await sql`UPDATE app_private.rule_proposals SET review_reason = ${b.reason} WHERE id = ${id}::uuid AND status = 'rejected' AND review_reason IS NULL AND reviewed_by = ${d.userId}::uuid RETURNING id::text, status, ai`);
    return r.length ? d.json({ proposal: r[0] }) : d.error(409, "proposal_not_pending", "Propozycja nie czeka już na decyzję.");
  }
  if (!b || Object.keys(b).some((k) => !["access_tier", "analysis_text"].includes(k)) || !["free", "premium"].includes(String(b.access_tier)) || (b.analysis_text != null && (typeof b.analysis_text !== "string" || b.analysis_text.length > 4000))) return d.error(400, "invalid_approval", "Approval needs access_tier free or premium and optional analysis_text");
  const row = (await sql`SELECT bet_key, sport, start_at FROM app_private.rule_proposals WHERE id = ${id}::uuid AND status = 'pending'`)[0];
  if (!row) return d.error(409, "proposal_not_pending", "Propozycja nie czeka już na decyzję.");
  if (Date.parse(row.start_at) <= Date.now()) return d.error(409, "match_started", "Mecz już się rozpoczął.");
  // Kursy bierzemy z bazy w chwili zatwierdzenia; gdy warunek przestał działać, typ nie powstaje.
  const p = (await evaluateSport(sql, row.sport)).proposals.find((x) => x.bet_key === row.bet_key);
  if (!p) return d.error(409, "conditions_not_met", "Warunki reguły nie są już spełnione przy aktualnych kursach.");
  const best = p.selection.best!, tier = String(b.access_tier), analysis = (b.analysis_text as string | null | undefined)?.trim() || null;
  let tip: { id: string; status: string } | null, duplicate = false;
  if (p.sport === "tennis") {
    const snapshot = await withTipStatistics(d.bucket as any, p.offer.event_id!, { odds: best.odds, odds_source: best.provider, odds_observed_at: new Date().toISOString(), canonical_market_id: p.market_key, selection_label: p.selection.label, source: "drop_rules", books: p.selection.books });
    const key = ("rule:" + p.bet_key).slice(0, 180);
    const made = await sql`
      WITH tip AS (
        INSERT INTO public.published_tips (event_id, source_model_family, tip_type, market_key, selection_key, line_value, access_tier, publication_snapshot, analysis_text, analysis_metadata, idempotency_key, created_by, status, published_at)
        VALUES (${p.offer.event_id}::uuid, 'manual', 'standard', ${p.market_key}, ${p.selection.selection_key}, ${p.selection.line}::numeric, ${tier}, ${JSON.stringify(snapshot)}::jsonb, ${analysis}, '{}'::jsonb, ${key}, ${d.userId}::uuid, 'published', now())
        ON CONFLICT (idempotency_key) DO NOTHING RETURNING id, status
      ), audit AS (
        INSERT INTO public.published_tip_audit (tip_id, actor_user_id, action, after_state)
        SELECT id, ${d.userId}::uuid, 'published', jsonb_build_object('source', 'drop_rules', 'proposal_id', ${id}::text) FROM tip RETURNING tip_id
      ) SELECT tip.id::text, tip.status FROM tip JOIN audit ON audit.tip_id = tip.id`;
    tip = made[0] ?? (await sql`SELECT id::text, status FROM public.published_tips WHERE idempotency_key = ${key} LIMIT 1`)[0] ?? null; duplicate = !made.length;
  } else ({ tip, duplicate } = await saveSportTip(sql, p.offer as Offer, p.market_key, p.selection, { odds: best.odds, source: best.provider, tier, publish: true, analysis, userId: d.userId, origin: "drop_rules" }));
  if (!tip) return d.error(500, "tip_not_saved", "Nie udało się zapisać typu.");
  const saved = await sql`UPDATE app_private.rule_proposals SET status = 'approved', reviewed_by = ${d.userId}::uuid, reviewed_at = now(), tip_id = ${tip.id}::uuid, lapsed_at = NULL WHERE id = ${id}::uuid AND status = 'pending' RETURNING ai`;
  return d.json({ tip, label: p.selection.label, odds: best.odds, duplicate, ai: saved[0]?.ai ?? null }, 201);
}
