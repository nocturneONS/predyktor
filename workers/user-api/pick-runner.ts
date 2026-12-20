// Uruchomienie silnika Market-First na aktualnym katalogu kursów (po każdej partii kursów albo
// ręcznie z panelu admina). Zapisuje ślad decyzji dla każdego meczu i aktualizuje kolejkę
// propozycji VALUE CONFIRMED / PREMIUM. Niczego nie publikuje: publikację zatwierdza admin.

import { evaluateEvent, normalizeConfig, PUBLISHABLE, type Category, type PickDecision, type PickEngineConfig, type Side } from "../shared/pick-engine";

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, any>[]>;
interface Bucket { get(key: string): Promise<{ text(): Promise<string> } | null> }

export const PICK_MARKET_KEY = "TENNIS_MATCH_WINNER";

export async function loadPickConfig(sql: Sql): Promise<{ config: PickEngineConfig; raw: unknown; updated_at: string | null }> {
  const rows = await sql`SELECT config, updated_at FROM app_private.pick_engine_config WHERE id=1`;
  const raw = rows[0]?.config ?? {};
  return { config: normalizeConfig(raw).config, raw, updated_at: rows[0]?.updated_at ?? null };
}

async function readCatalogue(bucket: Bucket): Promise<{ published_at: string | null; events: Array<Record<string, any>> }> {
  const m = await bucket.get("current/manifest.json");
  if (!m) return { published_at: null, events: [] };
  const manifest = JSON.parse(await m.text()) as { files?: { catalogue?: string }; published_at?: string };
  const key = manifest.files?.catalogue;
  if (!key || !key.startsWith("snapshots/") || key.includes("..")) return { published_at: manifest.published_at ?? null, events: [] };
  const o = await bucket.get(key);
  if (!o) return { published_at: manifest.published_at ?? null, events: [] };
  const c = JSON.parse(await o.text()) as { events?: Array<Record<string, any>> };
  return { published_at: manifest.published_at ?? null, events: Array.isArray(c.events) ? c.events : [] };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PickRunResult { ok: boolean; run_id?: string; evaluated: number; counts: Record<string, number>; proposals_new: number; proposals_expired: number; error?: string }

export async function runPickEngine(sql: Sql, bucket: Bucket, source: "batch" | "manual", now = new Date()): Promise<PickRunResult> {
  const { config } = await loadPickConfig(sql);
  const catalogue = await readCatalogue(bucket);
  const horizon = now.getTime() + config.max_hours_ahead * 3600e3;
  const upcoming = catalogue.events.filter((e) => {
    const t = Date.parse(String(e.event_start ?? ""));
    return UUID.test(String(e.event_id ?? "")) && Number.isFinite(t) && t > now.getTime() && t <= horizon;
  });
  const run = await sql`
    INSERT INTO app_private.pick_engine_runs (source, config, catalogue_published_at)
    VALUES (${source}, ${JSON.stringify(config)}::jsonb, ${catalogue.published_at}::timestamptz)
    RETURNING id::text
  `;
  const runId = String(run[0].id);
  try {
    const ids = upcoming.map((e) => String(e.event_id));
    const known = ids.length ? await sql`
      SELECT e.id::text AS id, (e.player_a_id IS NOT NULL AND e.player_b_id IS NOT NULL) AS players_ok
      FROM public.tennis_events e WHERE e.id = ANY(${ids}::uuid[])
    ` : [];
    const knownMap = new Map(known.map((r) => [String(r.id), r.players_ok === true]));
    const preds = ids.length ? await sql`
      SELECT DISTINCT ON (p.event_id) p.event_id::text, p.id::text AS prediction_id, p.model_family AS family, p.segment,
             p.probability_a::double precision AS probability_a, p.predicted_at, p.odds_are_verified_prematch, p.feature_snapshot
      FROM public.ml_v2_predictions p
      WHERE p.event_id = ANY(${ids}::uuid[]) AND p.model_family = ${config.model_family}
      ORDER BY p.event_id, p.predicted_at DESC, p.id DESC
    ` : [];
    const predMap = new Map(preds.map((r) => [String(r.event_id), r]));
    const prev = ids.length ? await sql`
      SELECT DISTINCT ON (event_id) event_id::text, category, selection_key
      FROM app_private.pick_engine_decisions WHERE event_id = ANY(${ids}::uuid[])
      ORDER BY event_id, decided_at DESC, id DESC
    ` : [];
    const prevMap = new Map(prev.map((r) => [String(r.event_id), { category: r.category as Category, side: (r.selection_key === "player_a" ? "A" : r.selection_key === "player_b" ? "B" : null) as Side | null }]));

    const decisions: PickDecision[] = [];
    for (const event of upcoming) {
      const id = String(event.event_id);
      if (!knownMap.has(id)) continue; // mecz spoza kanonicznej bazy nie ma prawa do typu
      const p = predMap.get(id);
      decisions.push(evaluateEvent(event, p ? {
        prediction_id: String(p.prediction_id), family: String(p.family), segment: p.segment ?? null,
        probability_a: Number(p.probability_a), predicted_at: p.predicted_at ? new Date(p.predicted_at).toISOString() : null,
        odds_are_verified_prematch: p.odds_are_verified_prematch, feature_snapshot: p.feature_snapshot,
      } : null, config, prevMap.get(id) ?? null, now, { identityIssue: knownMap.get(id) ? null : "brak zawodników w kanonicznej bazie" }));
    }
    const counts: Record<string, number> = {};
    for (const d of decisions) counts[d.category] = (counts[d.category] ?? 0) + 1;

    let inserted: Record<string, any>[] = [];
    if (decisions.length) {
      const rows = decisions.map((d) => ({
        event_id: d.event_id, category: d.category, selection_key: d.selection_key, prediction_ref: d.model.prediction_id,
        segment: d.segment, ev: d.chosen?.ev ?? null, ev_low: d.chosen?.ev_low ?? null, deviation_pp: d.chosen?.deviation_pp ?? null,
        best_odds: d.chosen?.best_odds ?? null, best_provider: d.chosen?.best_provider ?? null, decision: d,
      }));
      inserted = await sql`
        INSERT INTO app_private.pick_engine_decisions
          (run_id, event_id, category, selection_key, prediction_ref, segment, ev, ev_low, deviation_pp, best_odds, best_provider, decision, decided_at)
        SELECT ${runId}::uuid, x.event_id, x.category, x.selection_key, x.prediction_ref, x.segment, x.ev, x.ev_low, x.deviation_pp,
               x.best_odds, x.best_provider, x.decision, ${now.toISOString()}::timestamptz
        FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x(event_id uuid, category text, selection_key text, prediction_ref text,
          segment text, ev numeric, ev_low numeric, deviation_pp numeric, best_odds numeric, best_provider text, decision jsonb)
        RETURNING id, event_id::text, category, selection_key
      `;
    }
    const decisionId = new Map(inserted.map((r) => [String(r.event_id), Number(r.id)]));

    // Propozycje: nowe, odświeżone albo wznowione po wygaśnięciu. Decyzji admina (zatwierdzone,
    // odrzucone) nie nadpisujemy.
    const props = decisions.filter((d) => PUBLISHABLE.includes(d.category) && d.selection_key).map((d) => ({
      event_id: d.event_id, selection_key: d.selection_key, category: d.category, decision_id: decisionId.get(d.event_id) ?? null,
      decision: d, min_odds: d.min_odds_profitable,
    }));
    let proposalsNew = 0;
    if (props.length) {
      const r = await sql`
        INSERT INTO app_private.pick_proposals (event_id, market_key, selection_key, category, first_decision_id, latest_decision_id,
          latest_decision, min_odds_profitable, first_seen_at, last_seen_at)
        SELECT x.event_id, ${PICK_MARKET_KEY}, x.selection_key, x.category, x.decision_id, x.decision_id, x.decision, x.min_odds,
               ${now.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz
        FROM jsonb_to_recordset(${JSON.stringify(props)}::jsonb) AS x(event_id uuid, selection_key text, category text, decision_id bigint, decision jsonb, min_odds numeric)
        ON CONFLICT (event_id, market_key, selection_key) DO UPDATE
          SET category=EXCLUDED.category, latest_decision_id=EXCLUDED.latest_decision_id, latest_decision=EXCLUDED.latest_decision,
              min_odds_profitable=EXCLUDED.min_odds_profitable, last_seen_at=EXCLUDED.last_seen_at,
              status='pending', expired_reason=NULL
          WHERE app_private.pick_proposals.status IN ('pending','expired')
        RETURNING (xmax = 0) AS inserted
      `;
      proposalsNew = r.filter((x) => x.inserted === true).length;
    }
    // Wygaszanie oczekujących: mecz się zaczął, kurs spadł poniżej progu opłacalności albo propozycja
    // nie spełnia już warunków w tej partii kursów.
    const evaluated = decisions.map((d) => ({
      event_id: d.event_id, category: d.category, selection_key: d.selection_key,
      odds: d.sides.length ? Object.fromEntries(d.sides.map((s) => [s.side === "A" ? "player_a" : "player_b", s.best_odds])) : {},
      reasons: d.reasons.join("; ").slice(0, 400),
    }));
    const expired = await sql`
      WITH ev AS (
        SELECT * FROM jsonb_to_recordset(${JSON.stringify(evaluated)}::jsonb) AS x(event_id uuid, category text, selection_key text, odds jsonb, reasons text)
      ), target AS (
        SELECT p.id,
          CASE
            WHEN e.scheduled_at <= ${now.toISOString()}::timestamptz THEN 'mecz się rozpoczął'
            WHEN ev.event_id IS NOT NULL AND (ev.odds->>p.selection_key) IS NOT NULL
                 AND (ev.odds->>p.selection_key)::numeric < p.min_odds_profitable
              THEN 'kurs ' || (ev.odds->>p.selection_key) || ' spadł poniżej progu opłacalności ' || p.min_odds_profitable::text
            WHEN ev.event_id IS NOT NULL AND NOT (ev.category IN ('VALUE_CONFIRMED','PREMIUM') AND ev.selection_key = p.selection_key)
              THEN 'nie spełnia już warunków: ' || COALESCE(ev.category,'') || ' — ' || COALESCE(ev.reasons,'')
          END AS reason
        FROM app_private.pick_proposals p
        JOIN public.tennis_events e ON e.id = p.event_id
        LEFT JOIN ev ON ev.event_id = p.event_id
        WHERE p.status = 'pending'
      )
      UPDATE app_private.pick_proposals p SET status='expired', expired_reason=left(t.reason, 500), last_seen_at=${now.toISOString()}::timestamptz
      FROM target t WHERE t.id = p.id AND t.reason IS NOT NULL
      RETURNING p.id
    `;
    await sql`
      UPDATE app_private.pick_engine_runs SET finished_at=now(), events_evaluated=${decisions.length}, counts=${JSON.stringify(counts)}::jsonb
      WHERE id=${runId}::uuid
    `;
    return { ok: true, run_id: runId, evaluated: decisions.length, counts, proposals_new: proposalsNew, proposals_expired: expired.length };
  } catch (error) {
    const message = String((error as Error)?.message ?? error).slice(0, 500);
    await sql`UPDATE app_private.pick_engine_runs SET finished_at=now(), error=${message} WHERE id=${runId}::uuid`.catch(() => undefined);
    return { ok: false, run_id: runId, evaluated: 0, counts: {}, proposals_new: 0, proposals_expired: 0, error: message };
  }
}
