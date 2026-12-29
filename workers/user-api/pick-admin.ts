// Trasy panelu admina dla silnika Market-First i ręcznego dodawania typów.
//   GET  /admin/picks?status=pending|approved|rejected|expired|all   kolejka propozycji
//   POST /admin/picks/:id/approve {access_tier, analysis_text?}       zatwierdź → opublikowany typ
//   POST /admin/picks/:id/reject  {note?}                             odrzuć; powód niewymagany (właściciel, 27.12.2026)
//   GET  /admin/picks/config, PUT /admin/picks/config {config}        progi bez zmian w kodzie
//   POST /admin/picks/run                                             uruchom silnik teraz
//   GET  /admin/picks/decisions                                       raport decyzji (ostatnia decyzja dla meczu)
//   GET  /admin/picks/report?days=                                    walidacja SHADOW (wewnętrzna: ROI, CLV, Brier)
//   GET  /admin/tips/event-markets?event_id=                          rynki i kursy meczu do „Dodaj typ”

import { normalizeConfig, DEFAULT_PICK_ENGINE_CONFIG, type PickDecision } from "../shared/pick-engine";
import { buildTipOdds, withTipStatistics } from "../shared/tip-odds";
import { loadPickConfig, runPickEngine, PICK_MARKET_KEY } from "./pick-runner";

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, any>[]>;
interface Bucket { get(key: string): Promise<{ text(): Promise<string> } | null> }
export interface PickAdminDeps {
  json: (body: unknown, status?: number) => Response;
  error: (status: number, code: string, message: string) => Response;
  readJson: () => Promise<Record<string, unknown> | null>;
  bucket: Bucket | undefined;
  userId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SHADOW_LABEL = "model niezwalidowany";

export function isPickAdminRoute(pathname: string): boolean {
  return pathname === "/admin/picks" || pathname === "/admin/picks/config" || pathname === "/admin/picks/run"
    || pathname === "/admin/picks/decisions" || pathname === "/admin/picks/report" || pathname === "/admin/tips/event-markets"
    || /^\/admin\/picks\/[0-9a-f-]{36}\/(approve|reject)$/i.test(pathname);
}

/** Snapshot publikacji typu z decyzji silnika (spełnia published_tip_snapshot_problem). */
export function snapshotFromDecision(d: PickDecision, players: { a: string; b: string }, proposalId: string, decisionId: number | null) {
  const c = d.chosen!;
  const sideA = d.sides.find((s) => s.side === "A"), sideB = d.sides.find((s) => s.side === "B");
  return {
    odds: c.best_odds,
    odds_source: c.best_provider,
    odds_observed_at: d.decided_at,
    canonical_market_id: PICK_MARKET_KEY,
    selection_label: d.selection_key === "player_a" ? players.a : players.b,
    model_probabilities: { a: sideA?.p_model ?? null, b: sideB?.p_model ?? null },
    market_probabilities: { a: sideA?.p_market ?? null, b: sideB?.p_market ?? null },
    ev: c.ev, ev_low: c.ev_low, deviation_pp: c.deviation_pp, books: d.market.books,
    min_odds_profitable: d.min_odds_profitable,
    engine: { source: "pick_engine", category: d.category, mode: d.mode, validated: false, label: SHADOW_LABEL,
      proposal_id: proposalId, decision_id: decisionId, config_version: d.config_version, reasons: d.reasons },
  };
}

export interface ReportRow { category: string; selection_key: string | null; entry_odds: number | null; closing_median: number | null;
  ev: number | null; winner_side: string | null; result_type: string | null; p_model_a: number | null; p_market_a: number | null; hybrid_a: Record<string, number> | null; segment: string | null }

/** Wewnętrzna walidacja trybu SHADOW (nie pokazywana użytkownikom). */
export function summariseShadow(rows: ReportRow[]) {
  const settled = rows.filter((r) => r.winner_side === "A" || r.winner_side === "B");
  const byCat: Record<string, { picks: number; settled: number; won: number; staked: number; profit: number; clv_sum: number; clv_n: number; ev_sum: number }> = {};
  for (const r of rows) {
    if (!r.selection_key) continue;
    const c = (byCat[r.category] ??= { picks: 0, settled: 0, won: 0, staked: 0, profit: 0, clv_sum: 0, clv_n: 0, ev_sum: 0 });
    c.picks++; c.ev_sum += r.ev ?? 0;
    if (r.entry_odds && r.closing_median) { c.clv_sum += r.entry_odds / r.closing_median - 1; c.clv_n++; }
    if (r.winner_side !== "A" && r.winner_side !== "B") continue;
    const won = (r.selection_key === "player_a") === (r.winner_side === "A");
    c.settled++; c.staked++; if (won) { c.won++; c.profit += (r.entry_odds ?? 1) - 1; } else c.profit -= 1;
  }
  const categories = Object.fromEntries(Object.entries(byCat).map(([k, c]) => [k, {
    picks: c.picks, settled: c.settled, hit_rate: c.settled ? c.won / c.settled : null,
    roi: c.staked ? c.profit / c.staked : null, avg_ev: c.picks ? c.ev_sum / c.picks : null, avg_clv: c.clv_n ? c.clv_sum / c.clv_n : null,
  }]));
  // Jakość prawdopodobieństw: rynek vs model vs hybryda (wszystkie mecze z wynikiem).
  const metric = (get: (r: ReportRow) => number | null) => {
    let brier = 0, ll = 0, n = 0;
    for (const r of settled) { const p = get(r); if (p === null || !(p > 0 && p < 1)) continue; const y = r.winner_side === "A" ? 1 : 0;
      brier += (p - y) ** 2; ll += -(y * Math.log(p) + (1 - y) * Math.log(1 - p)); n++; }
    return n ? { n, brier: brier / n, log_loss: ll / n } : { n: 0, brier: null, log_loss: null };
  };
  const weights = new Set(settled.flatMap((r) => Object.keys(r.hybrid_a ?? {})));
  const forecasts: Record<string, unknown> = { market: metric((r) => r.p_market_a), model: metric((r) => r.p_model_a) };
  for (const w of weights) forecasts[`hybrid_${w}`] = metric((r) => r.hybrid_a?.[w] ?? null);
  const bySegment: Record<string, unknown> = {};
  for (const seg of new Set(settled.map((r) => r.segment ?? "?"))) {
    const sub = settled.filter((r) => (r.segment ?? "?") === seg);
    const m = (get: (r: ReportRow) => number | null) => { let b = 0, n = 0; for (const r of sub) { const p = get(r); if (p === null) continue; b += (p - (r.winner_side === "A" ? 1 : 0)) ** 2; n++; } return n ? b / n : null; };
    bySegment[seg] = { n: sub.length, brier_market: m((r) => r.p_market_a), brier_model: m((r) => r.p_model_a) };
  }
  return { events: rows.length, settled: settled.length, categories, forecasts, by_segment: bySegment };
}

export async function handlePickAdmin(request: Request, url: URL, sql: Sql, d: PickAdminDeps): Promise<Response | null> {
  const p = url.pathname;

  if (p === "/admin/picks" && request.method === "GET") {
    const status = url.searchParams.get("status") ?? "pending";
    if (!["pending","approved","rejected","expired","all"].includes(status)) return d.error(400, "invalid_status", "Invalid proposal status");
    const rows = await sql`
      SELECT p.id::text, p.event_id::text, p.market_key, p.selection_key, p.category, p.status, p.latest_decision AS decision,
             p.min_odds_profitable::double precision AS min_odds_profitable, p.first_seen_at, p.last_seen_at, p.expired_reason,
             p.reviewed_at, p.review_note, p.tip_id::text, e.scheduled_at, e.tournament_name, e.competition_label, e.surface,
             pa.display_name AS player_a, pa.country_code AS player_a_country, pb.display_name AS player_b, pb.country_code AS player_b_country
      FROM app_private.pick_proposals p
      JOIN public.tennis_events e ON e.id = p.event_id
      JOIN public.tennis_players pa ON pa.id = e.player_a_id
      JOIN public.tennis_players pb ON pb.id = e.player_b_id
      WHERE ${status} = 'all' OR p.status = ${status}
      ORDER BY CASE p.category WHEN 'PREMIUM' THEN 0 ELSE 1 END, e.scheduled_at, p.last_seen_at DESC
      LIMIT 200
    `;
    const { config } = await loadPickConfig(sql);
    return d.json({ mode: config.mode, label: config.mode === "shadow" ? SHADOW_LABEL : null, proposals: rows });
  }

  const action = p.match(/^\/admin\/picks\/([0-9a-f-]{36})\/(approve|reject)$/i);
  if (action && request.method === "POST") {
    const id = action[1];
    const body = await d.readJson();
    if (!UUID.test(id)) return d.error(400, "invalid_proposal", "Invalid proposal id");
    if (action[2] === "reject") {
      if (!body || Object.keys(body).some((k) => k !== "note") || (body.note != null && (typeof body.note !== "string" || body.note.length > 500))) {
        return d.error(400, "invalid_rejection", "Note can have up to 500 characters");
      }
      const r = await sql`
        UPDATE app_private.pick_proposals SET status='rejected', reviewed_by=${d.userId}::uuid, reviewed_at=now(), review_note=${String(body.note ?? "").trim() || null}
        WHERE id=${id}::uuid AND status='pending' RETURNING id::text, status
      `;
      if (!r.length) return d.error(409, "proposal_not_pending", "Proposal is not pending");
      return d.json({ proposal: r[0] });
    }
    const allowed = ["access_tier", "analysis_text"];
    if (!body || Object.keys(body).some((k) => !allowed.includes(k)) || !["free","premium"].includes(String(body.access_tier))
      || (body.analysis_text !== undefined && body.analysis_text !== null && (typeof body.analysis_text !== "string" || body.analysis_text.length > 4000))) {
      return d.error(400, "invalid_approval", "Approval needs access_tier free or premium and optional analysis_text");
    }
    const rows = await sql`
      SELECT p.id::text, p.event_id::text, p.selection_key, p.category, p.latest_decision AS decision, p.latest_decision_id,
             p.min_odds_profitable::double precision AS min_odds, e.scheduled_at, pa.display_name AS player_a, pb.display_name AS player_b
      FROM app_private.pick_proposals p
      JOIN public.tennis_events e ON e.id = p.event_id
      JOIN public.tennis_players pa ON pa.id = e.player_a_id
      JOIN public.tennis_players pb ON pb.id = e.player_b_id
      WHERE p.id=${id}::uuid AND p.status='pending'
    `;
    const prop = rows[0];
    if (!prop) return d.error(409, "proposal_not_pending", "Proposal is not pending");
    if (Date.parse(String(prop.scheduled_at)) <= Date.now()) return d.error(409, "match_started", "The match has already started");
    const decision = prop.decision as PickDecision;
    if (!decision?.chosen?.best_odds || !decision.chosen.best_provider) return d.error(409, "proposal_without_odds", "Proposal has no current odds");
    if (prop.min_odds && decision.chosen.best_odds < prop.min_odds) return d.error(409, "odds_below_break_even", "Current odds are below the profitability threshold");
    const snapshot = await withTipStatistics(d.bucket as any, String(prop.event_id), snapshotFromDecision(decision, { a: prop.player_a, b: prop.player_b }, prop.id, prop.latest_decision_id ? Number(prop.latest_decision_id) : null));
    const metadata = { source: "pick_engine", category: decision.category, mode: decision.mode, validated: false, label: SHADOW_LABEL };
    let created: Record<string, any>[];
    try {
      created = await sql`
        WITH tip AS (
          INSERT INTO public.published_tips (event_id, source_model_family, source_prediction_ref, tip_type, market_key, selection_key,
            line_value, access_tier, publication_snapshot, analysis_text, analysis_metadata, idempotency_key, created_by, status, published_at)
          VALUES (${prop.event_id}::uuid, ${decision.model.family === "ml_v1" ? "ml_v1" : "ml_v2"}, ${decision.model.prediction_id},
            'value', ${PICK_MARKET_KEY}, ${prop.selection_key}, NULL, ${String(body.access_tier)}, ${JSON.stringify(snapshot)}::jsonb,
            ${typeof body.analysis_text === "string" && body.analysis_text.trim() ? body.analysis_text.trim() : null},
            ${JSON.stringify(metadata)}::jsonb, ${"pick:" + prop.id}, ${d.userId}::uuid, 'published', now())
          RETURNING id, status, access_tier, published_at
        ), audit AS (
          INSERT INTO public.published_tip_audit (tip_id, actor_user_id, action, after_state)
          SELECT id, ${d.userId}::uuid, 'published', jsonb_build_object('source','pick_engine','proposal_id',${prop.id}::text,'category',${decision.category}::text)
          FROM tip RETURNING tip_id
        ), prop AS (
          UPDATE app_private.pick_proposals SET status='approved', reviewed_by=${d.userId}::uuid, reviewed_at=now(), tip_id=(SELECT id FROM tip)
          WHERE id=${prop.id}::uuid AND status='pending' RETURNING id
        )
        SELECT tip.id::text AS tip_id, tip.status, tip.access_tier, tip.published_at, (SELECT count(*) FROM prop)::int AS proposal_updated
        FROM tip JOIN audit ON audit.tip_id = tip.id
      `;
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === "23505") return d.error(409, "proposal_already_published", "This proposal was already published");
      if (code === "23514") return d.error(422, "tip_snapshot_incomplete", "Publication snapshot is incomplete");
      throw error;
    }
    return d.json({ tip: created[0] }, 201);
  }

  if (p === "/admin/picks/config") {
    if (request.method === "GET") {
      const { config, updated_at } = await loadPickConfig(sql);
      return d.json({ config, defaults: DEFAULT_PICK_ENGINE_CONFIG, updated_at });
    }
    if (request.method === "PUT") {
      const body = await d.readJson();
      if (!body || Object.keys(body).some((k) => k !== "config") || !body.config || typeof body.config !== "object") {
        return d.error(400, "invalid_config", "Body must be {config: {...}}");
      }
      const current = await loadPickConfig(sql);
      const { config, errors } = normalizeConfig({ ...(body.config as Record<string, unknown>), version: current.config.version + 1 });
      if (errors.length) return d.error(400, "invalid_config", errors.join("; "));
      // Publikacja bez zatwierdzenia admina nie istnieje: tryb "live" to tylko zdjęcie etykiety SHADOW.
      await sql`UPDATE app_private.pick_engine_config SET config=${JSON.stringify(config)}::jsonb, updated_by=${d.userId}::uuid, updated_at=now() WHERE id=1`;
      return d.json({ config });
    }
  }

  if (p === "/admin/picks/run" && request.method === "POST") {
    if (!d.bucket) return d.error(503, "snapshots_not_configured", "Odds catalogue is not configured");
    const result = await runPickEngine(sql, d.bucket, "manual");
    return d.json(result, result.ok ? 200 : 500);
  }

  if (p === "/admin/picks/decisions" && request.method === "GET") {
    const runs = await sql`SELECT id::text, source, started_at, finished_at, events_evaluated, counts, error, catalogue_published_at FROM app_private.pick_engine_runs ORDER BY started_at DESC LIMIT 10`;
    const rows = await sql`
      SELECT DISTINCT ON (d.event_id) d.id, d.event_id::text, d.category, d.selection_key, d.ev::double precision AS ev,
             d.deviation_pp::double precision AS deviation_pp, d.best_odds::double precision AS best_odds, d.best_provider, d.decided_at,
             d.decision->'reasons' AS reasons, d.decision->'checks' AS checks, d.decision->'sides' AS sides, d.decision->'market' AS market,
             d.decision->'model' AS model, e.scheduled_at, e.tournament_name, pa.display_name AS player_a, pb.display_name AS player_b
      FROM app_private.pick_engine_decisions d
      JOIN public.tennis_events e ON e.id = d.event_id
      JOIN public.tennis_players pa ON pa.id = e.player_a_id
      JOIN public.tennis_players pb ON pb.id = e.player_b_id
      WHERE e.scheduled_at > now() - interval '12 hours'
      ORDER BY d.event_id, d.decided_at DESC, d.id DESC
    `;
    rows.sort((a, b) => Date.parse(String(a.scheduled_at)) - Date.parse(String(b.scheduled_at)));
    return d.json({ runs, decisions: rows });
  }

  if (p === "/admin/picks/report" && request.method === "GET") {
    const days = Math.min(365, Math.max(1, Number(url.searchParams.get("days") ?? 30) || 30));
    // Wejście = pierwsza decyzja VALUE/PREMIUM przed meczem; zamknięcie = ostatnia decyzja przed startem.
    const rows = await sql`
      WITH ev AS (
        SELECT DISTINCT d.event_id FROM app_private.pick_engine_decisions d
        JOIN public.tennis_events e ON e.id = d.event_id
        WHERE e.scheduled_at >= now() - make_interval(days => ${days}::int) AND e.scheduled_at < now()
      ), entry AS (
        SELECT DISTINCT ON (d.event_id) d.event_id, d.category, d.selection_key, d.best_odds, d.ev, d.prediction_ref
        FROM app_private.pick_engine_decisions d JOIN public.tennis_events e ON e.id = d.event_id
        WHERE d.event_id IN (SELECT event_id FROM ev) AND d.category IN ('VALUE_CONFIRMED','PREMIUM') AND d.decided_at < e.scheduled_at
        ORDER BY d.event_id, d.decided_at, d.id
      ), last AS (
        SELECT DISTINCT ON (d.event_id) d.event_id, d.category, d.selection_key, d.prediction_ref, d.segment, d.decision
        FROM app_private.pick_engine_decisions d JOIN public.tennis_events e ON e.id = d.event_id
        WHERE d.event_id IN (SELECT event_id FROM ev) AND d.decided_at < e.scheduled_at
        ORDER BY d.event_id, d.decided_at DESC, d.id DESC
      )
      SELECT COALESCE(en.category, l.category) AS category, en.selection_key, en.best_odds::double precision AS entry_odds, en.ev::double precision AS ev,
             l.segment, (l.decision->'model'->>'p_a')::double precision AS p_model_a, (l.decision->'market'->>'p_a')::double precision AS p_market_a,
             (SELECT s->'hybrid' FROM jsonb_array_elements(l.decision->'sides') s WHERE s->>'side'='A' LIMIT 1) AS hybrid_a,
             (SELECT (s->>'market_median_odds')::double precision FROM jsonb_array_elements(l.decision->'sides') s
               WHERE s->>'side' = CASE en.selection_key WHEN 'player_a' THEN 'A' WHEN 'player_b' THEN 'B' END LIMIT 1) AS closing_median,
             st.winner_side, st.result_type
      FROM last l LEFT JOIN entry en ON en.event_id = l.event_id
      LEFT JOIN LATERAL (
        SELECT s.winner_side, s.result_type FROM public.ml_v2_prediction_settlements s
        JOIN public.ml_v2_predictions mp ON mp.id = s.prediction_id
        WHERE mp.event_id = l.event_id AND s.settlement_status = 'settled' ORDER BY s.settled_at DESC LIMIT 1
      ) st ON true
    `;
    return d.json({ days, internal_only: true, note: "Wewnętrzna walidacja trybu SHADOW — nie publikować użytkownikom.", ...summariseShadow(rows as ReportRow[]) });
  }

  if (p === "/admin/tips/event-markets" && request.method === "GET") {
    const eventId = url.searchParams.get("event_id") ?? "";
    if (!UUID.test(eventId)) return d.error(400, "invalid_event", "A valid event_id is required");
    const ev = await sql`
      SELECT e.id::text, e.scheduled_at, e.tournament_name, pa.display_name AS player_a, pb.display_name AS player_b
      FROM public.tennis_events e JOIN public.tennis_players pa ON pa.id=e.player_a_id JOIN public.tennis_players pb ON pb.id=e.player_b_id
      WHERE e.id=${eventId}::uuid
    `;
    if (!ev.length) return d.error(404, "event_not_found", "Event not found");
    const markets: Array<Record<string, unknown>> = [];
    let catalogueEvent: Record<string, any> | undefined;
    if (d.bucket) {
      const m = await d.bucket.get("current/manifest.json");
      const key = m ? (JSON.parse(await m.text()) as { files?: { catalogue?: string } }).files?.catalogue : undefined;
      if (key && key.startsWith("snapshots/") && !key.includes("..")) {
        const o = await d.bucket.get(key);
        if (o) catalogueEvent = ((JSON.parse(await o.text()) as { events?: Array<Record<string, any>> }).events ?? []).find((e) => String(e.event_id) === eventId);
      }
    }
    if (catalogueEvent) {
      const seen = new Map<string, { id: string; line: number | null; name: string }>();
      for (const bm of Object.values(catalogueEvent.bookmakers ?? {}) as any[]) {
        for (const mk of bm?.markets ?? []) {
          const line = mk.canonical_line == null ? null : Number(mk.canonical_line);
          const k = `${mk.canonical_market_id}|${line ?? ""}`;
          if (mk.canonical_market_id && !seen.has(k)) seen.set(k, { id: String(mk.canonical_market_id), line, name: String(mk.label || mk.name || mk.canonical_market_id) });
        }
      }
      for (const m of seen.values()) {
        const selections = m.id === "TENNIS_MATCH_WINNER" ? ["player_a", "player_b"] : ["over", "under"];
        const sel = selections.map((s) => ({ selection_key: s, odds: buildTipOdds(catalogueEvent, m.id, s, m.line) })).filter((s) => s.odds);
        if (sel.length) markets.push({ market_key: m.id, line: m.line, name: m.name, selections: sel.map((s) => ({ selection_key: s.selection_key, best: s.odds!.best, books: s.odds!.books.map((b) => ({ provider: b.provider, current: b.current, open: b.open })) })) });
      }
    }
    const decision = await sql`
      SELECT category, selection_key, decision->'reasons' AS reasons, decided_at FROM app_private.pick_engine_decisions
      WHERE event_id=${eventId}::uuid ORDER BY decided_at DESC, id DESC LIMIT 1
    `;
    return d.json({ event: ev[0], markets, engine: decision[0] ?? null, catalogue_found: !!catalogueEvent });
  }

  return null;
}
