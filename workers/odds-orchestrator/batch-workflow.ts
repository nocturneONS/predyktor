import { MATCH_INTELLIGENCE_KEY } from "../shared/strategy-picks";
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { batchFailureMessage, failedProviderNames } from "./result-contract";
import { neon } from "@neondatabase/serverless";
import { buildLiveOddsSnapshot, buildOddsCatalogue } from "../public-api/index";
import { publishOddsSnapshot } from "./snapshot-publisher";
import { archiveKey, archiveOddsHistoryDay, isArchiveDay, previousUtcDay, pruneArchivedDay, pruneCandidateDays, type ArchiveResult, type PruneResult } from "./odds-archive";
import { moveDay, pruneLogs, retentionDays, type Dataset, type RetentionResult } from "./retention";
import { runObservabilityProbes, probeGauges, type ProbeResult } from "./observability-probes";
import { appendJournal, newsPart, picksPart, providerPart, telegramPart, type BatchEntry, type ProviderPart } from "../shared/batch-journal";
import { collectGermany, germanBooks } from "./germany";
import { readJson, writeJson } from "./workflow";
import { exportGauges, jobGauges, type JobReport, type TelemetryEnv } from "../shared/telemetry";

type ProviderName = "betfan" | "efortuna" | "lvbet" | "superbet" | "sts" | "betclic";

interface ProviderWorkflowInstance {
  id: string;
  status(): Promise<unknown>;
}

interface ProviderWorkflowBinding {
  create(options: { id: string; params: { source: string; provider: ProviderName } }): Promise<ProviderWorkflowInstance>;
  get(id: string): Promise<ProviderWorkflowInstance>;
}

interface Env extends TelemetryEnv {
  BETFAN_WORKFLOW: ProviderWorkflowBinding;
  EFORTUNA_WORKFLOW: ProviderWorkflowBinding;
  LVBET_WORKFLOW: ProviderWorkflowBinding;
  SUPERBET_WORKFLOW: ProviderWorkflowBinding;
  STS_WORKFLOW: ProviderWorkflowBinding;
  BETCLIC_WORKFLOW: ProviderWorkflowBinding;
  // Niemcy (30.12.2026): adresy firm; puste = wyłączone. Tokeny w sekretach <FIRMA>_DE_SYNC_TOKEN.
  GERMANY_WORKERS?: string;
  NEON_DATABASE_URL?: string;
  MATCH_INTELLIGENCE_URL?: string;
  PUBLIC_SNAPSHOTS: R2Bucket;
  // Alerty Telegram (RPC do predyktor-telegram-bot). Opcjonalne: brak wiązania = brak wysyłki.
  ALERTS?: { dispatch(): Promise<Record<string, unknown>>; dispatchAbroad(): Promise<Record<string, unknown>> };
  // Silnik typów Market-First (predyktor-user-api#PickEngineRpc): decyzje i propozycje dla admina, bez publikacji.
  PICKS?: { run(source?: "batch" | "manual"): Promise<Record<string, unknown>>; countries(): Promise<Record<string, unknown>> };
}

const BASE_PROVIDERS: ProviderName[] = ["sts", "efortuna", "lvbet", "superbet", "betfan"];
// Czekanie tylko odczytuje stan przebiegu bukmachera, więc można je bezpiecznie ponowić. 24.12.2026 chwilowy błąd Cloudflare („internal workflows error”)
// w tym kroku przerwał partie z 01:23 i 07:23, choć sam bukmacher skończył poprawnie.
export const WAIT = { timeout: "6 hours", retries: { limit: 10, delay: "10 seconds", backoff: "constant" } } as const;
const TERMINAL_STATUSES = new Set(["complete", "errored", "terminated", "failed", "cancelled"]);

function bindingFor(env: Env, provider: ProviderName): ProviderWorkflowBinding {
  const bindings: Record<ProviderName, ProviderWorkflowBinding> = {
    betfan: env.BETFAN_WORKFLOW,
    efortuna: env.EFORTUNA_WORKFLOW,
    lvbet: env.LVBET_WORKFLOW,
    superbet: env.SUPERBET_WORKFLOW,
    sts: env.STS_WORKFLOW,
    betclic: env.BETCLIC_WORKFLOW,
  };
  return bindings[provider];
}

function statusName(value: unknown): string {
  if (typeof value === "string") return value.toLowerCase();
  if (value && typeof value === "object" && "status" in value) {
    return String((value as { status: unknown }).status).toLowerCase();
  }
  return "unknown";
}

async function createOrReuse(
  binding: ProviderWorkflowBinding,
  id: string,
  source: string,
  provider: ProviderName,
): Promise<{ provider: ProviderName; instance_id: string; reused: boolean }> {
  try {
    const instance = await binding.create({ id, params: { source, provider } });
    return { provider, instance_id: instance.id, reused: false };
  } catch (createError) {
    try {
      const existing = await binding.get(id);
      return { provider, instance_id: existing.id, reused: true };
    } catch {
      throw createError;
    }
  }
}

export class OddsProviderBatchWorkflow extends WorkflowEntrypoint<Env, { source?: string; runKey: string; archiveDays?: string[] }> {
  // Telemetry never changes the batch outcome: errors are swallowed inside exportGauges.
  private async reportTelemetry(step: WorkflowStep, name: string, report: Omit<JobReport, "finishedAtMs">) {
    await step.do(name, { retries: { limit: 0, delay: "1 second" }, timeout: "30 seconds" }, async () =>
      exportGauges(this.env, "predyktor-odds-orchestrator", jobGauges({ ...report, finishedAtMs: Date.now() })),
    );
  }

  // Dziennik dla panelu „Stan systemu”. Błąd zapisu nie zmienia wyniku partii.
  private async journal(step: WorkflowStep, entry: Omit<BatchEntry, "finished_at">) {
    await step.do(entry.ok ? "journal" : "journal-failed", { retries: { limit: 0, delay: "1 second" }, timeout: "30 seconds" }, async () =>
      appendJournal(this.env.PUBLIC_SNAPSHOTS, { ...entry, finished_at: new Date().toISOString() }));
  }

  async run(event: WorkflowEvent<{ source?: string; runKey: string; archiveDays?: string[] }>, step: WorkflowStep) {
    const startedAtMs = event.timestamp instanceof Date ? event.timestamp.getTime() : Date.now();
    const source = event.payload?.source ?? "manual";
    const runKey = String(event.payload?.runKey ?? event.instanceId);
    const completed: Array<{ provider: ProviderName; instance_id: string; status: string }> = [];
    // Czasy i liczby per bukmacher do dziennika; początek pierwszego = start partii, kolejnych = koniec poprzedniego.
    const parts: Record<string, ProviderPart> = {}; let mark = startedAtMs;
    const note = (r: unknown) => { const x = r as { provider: string; finished_ms?: number; part?: ProviderPart }; if (!x.part || !x.finished_ms) return; parts[x.provider] = { ...x.part, seconds: Math.max(0, Math.round((x.finished_ms - mark) / 1000)) }; mark = x.finished_ms; };
    const failedEntry = (error: string): Omit<BatchEntry, "finished_at"> => ({ run_key: runKey, source, started_at: new Date(startedAtMs).toISOString(), ok: false, error, providers: parts, catalogue_events: null, database: null, pipeline_at: null, archive_ok: null, retention_ok: null, telegram: null, news: null, picks: null, value: null, models: null });
    // Run providers sequentially. STS must finish seeding canonical player/event
    // rows before any other bookmaker is allowed to resolve or persist its fixtures.
    for (const provider of BASE_PROVIDERS) {
      const started = await step.do(`start-${provider}`, async () =>
        createOrReuse(
          bindingFor(this.env, provider),
          `odds-${provider}-${runKey}`,
          source,
          provider,
        ),
      );
      const result = await step.do(`wait-for-${provider}`, WAIT, async () => {
        while (true) {
          const instance = await bindingFor(this.env, provider).get(started.instance_id);
          const rawStatus = await instance.status();
          const status = statusName(rawStatus);
          if (TERMINAL_STATUSES.has(status)) {
            return { provider, instance_id: started.instance_id, status, finished_ms: Date.now(), part: providerPart(rawStatus, status === "complete", null) };
          }
          await new Promise((resolve) => setTimeout(resolve, 10_000));
        }
      });
      note(result);
      completed.push({ provider, instance_id: result.instance_id, status: result.status });
      if (provider === "sts" && result.status !== "complete") {
        await this.reportTelemetry(step, "telemetry-sts-seed-failed", {
          operation: "odds_batch", startedAtMs, success: false,
          providers: completed.map((item) => ({ provider: item.provider, success: item.status === "complete" })),
        });
        await this.journal(step, failedEntry("STS nie zakończył przebiegu, pozostali bukmacherzy zostali zatrzymani."));
        throw new Error("STS canonical seed failed; downstream bookmaker ingestion was stopped to prevent non-STS event/player creation");
      }
    }

    const betclic = await step.do("start-betclic-after-base-providers", async () =>
      createOrReuse(
        bindingFor(this.env, "betclic"),
        `odds-betclic-${runKey}`,
        source,
        "betclic",
      ),
    );
    const betclicRaw = await step.do("wait-for-betclic", WAIT, async () => {
      while (true) {
        const instance = await bindingFor(this.env, "betclic").get(betclic.instance_id);
        const rawStatus = await instance.status(), status = statusName(rawStatus);
        if (TERMINAL_STATUSES.has(status)) return { provider: "betclic" as const, instance_id: betclic.instance_id, status, finished_ms: Date.now(), part: providerPart(rawStatus, status === "complete", null) };
        await new Promise((resolve) => setTimeout(resolve, 10_000));
      }
    });

    note(betclicRaw);
    const betclicResult = { provider: "betclic" as const, instance_id: betclicRaw.instance_id, status: betclicRaw.status };
    const failedProviders = failedProviderNames([
      ...completed,
      betclicResult as { provider: ProviderName; instance_id: string; status: string },
    ]);
    const summary = {
      workflow: "predyktor-odds-provider-batch",
      instance_id: event.instanceId,
      source,
      run_key: runKey,
      base_providers: completed,
      betclic: betclicResult,
      betclic_started_after_all_base_providers_terminal: completed.length === BASE_PROVIDERS.length,
      failed_providers: failedProviders,
    };
    console.log(JSON.stringify({ event: "odds_provider_batch_completed", ...summary }));
    const failure = batchFailureMessage(failedProviders);
    const providerOutcomes = [...completed, betclicResult as { provider: ProviderName; status: string }]
      .map((item) => ({ provider: item.provider, success: item.status === "complete" }));
    // Never replace a known-good public snapshot with data from a partial provider cycle.
    if (failure) {
      await this.reportTelemetry(step, "telemetry-batch-failed", { operation: "odds_batch", startedAtMs, success: false, providers: providerOutcomes });
      await this.journal(step, failedEntry(failure));
      throw new Error(failure);
    }
    let telegram: unknown = null, picksResult: unknown = null;

    // Read the canonical catalogue from Neon after all provider workers finish; the same payload feeds every scheduled snapshot.
    // The public API is intentionally an R2-only reader and must never be used as
    // the source for a new snapshot, otherwise each cycle can republish stale data.
    const cataloguePayload = await step.do("load-canonical-odds-catalogue-from-neon", {
      timeout: "2 minutes",
      retries: { limit: 2, delay: "10 seconds", backoff: "exponential" },
    }, async () => {
      if (!this.env.NEON_DATABASE_URL) throw new Error("NEON_DATABASE_URL is not configured on the odds orchestrator");
      const sql = neon(this.env.NEON_DATABASE_URL);
      const rows = await sql`
        SELECT
          e.id::text AS event_id,
          e.scheduled_at AS event_start,
          pa.display_name AS home_player,
          pb.display_name AS away_player,
          e.tournament_name,
          e.competition_label,
          e.status AS event_status,
          -- Metadane (ok. 900 B) tylko w pierwszym wierszu meczu: katalog czyta je raz, a powtarzane w każdym
          -- kursie dawały ok. 60% transferu z Neon (limit planu Free: 5 GB na miesiąc).
          CASE WHEN row_number() OVER (PARTITION BY e.id ORDER BY ep.provider, m.id, o.id) = 1 THEN e.metadata END AS event_metadata,
          ep.provider,
          COALESCE(m.approved_market_kind, m.market_kind) AS market_kind,
          m.market_kind AS source_market_kind,
          m.market_name,
          m.market_type_name,
          m.market_type_id,
          m.specifiers,
          m.provider_market_id,
          m.canonical_market_id,
          m.canonical_line,
          o.provider_outcome_id,
          o.canonical_selection_id,
          o.canonical_selection_value,
          o.outcome_name,
          o.raw_payload->>'longName' AS outcome_long_name,
          o.odds,
          f.first_update_odds,
          o.previous_odds,
          o.display_status,
          o.updated_at,
          COALESCE(odds_history.history, '[]'::json) AS history
        FROM public.tennis_events e
        JOIN public.tennis_players pa ON pa.id = e.player_a_id
        JOIN public.tennis_players pb ON pb.id = e.player_b_id
        JOIN public.tennis_event_provider_ids ep ON ep.event_id = e.id
        JOIN public.tennis_event_markets m ON m.event_provider_id = ep.id
        JOIN public.tennis_event_outcomes o ON o.market_id = m.id
        LEFT JOIN public.tennis_event_odds_first_update f ON f.outcome_id = o.id
        LEFT JOIN LATERAL (
          SELECT json_agg(
            json_build_object('odds', h.odds, 'updated_at', h.observed_at)
            ORDER BY h.observed_at
          ) AS history
          FROM public.tennis_event_odds_history h
          WHERE h.outcome_id = o.id
        ) odds_history ON TRUE
        WHERE e.scheduled_at >= now() - interval '2 days'
          AND e.scheduled_at <= now() + interval '30 days'
          AND COALESCE(m.approved_market_kind, m.market_kind) IN ('match_winner', 'total_games', 'total_sets', 'correct_score')
        ORDER BY e.scheduled_at, ep.provider, m.id, o.id
      `;
      const events = buildOddsCatalogue(rows as Array<Record<string, any>>);
      return {
        cataloguePayload: { count: events.length, events },
        oddsPayload: buildLiveOddsSnapshot(events),
      };
    });

    const snapshot = await step.do("publish-public-snapshot", {
      timeout: "5 minutes",
      retries: { limit: 2, delay: "30 seconds", backoff: "exponential" },
    }, async () => publishOddsSnapshot({
      bucket: this.env.PUBLIC_SNAPSHOTS,
      matchIntelligenceUrl: this.env.MATCH_INTELLIGENCE_URL,
      matchIntelligenceKey: MATCH_INTELLIGENCE_KEY,
      cataloguePayload: cataloguePayload.cataloguePayload,
      oddsPayload: cataloguePayload.oddsPayload,
      runKey,
    }));
    const completedSummary = { ...summary, snapshot };
    console.log(JSON.stringify({ event: "odds_public_snapshot_published", ...snapshot }));
    // Silnik typów po świeżym katalogu. Błąd nigdy nie zatrzymuje przebiegu ani nie jest ponawiany.
    if (this.env.PICKS) {
      const picks = await step.do("pick-engine", { retries: { limit: 0, delay: "1 second" }, timeout: "2 minutes" }, async () => {
        try { return await this.env.PICKS!.run("batch") as any; }
        catch (error) { return { ok: false, error: String((error as Error)?.message ?? error).slice(0, 200) }; }
      });
      picksResult = picks;
      console.log(JSON.stringify({ event: "pick_engine_step", ...(picks as Record<string, unknown>) }));
    }
    // Alerty po nowej partii kursów i po silniku typów, bo to on przelicza spadki w piłce, sportach z USA i F1 (30.12.2026). Błąd wysyłki nigdy nie zatrzymuje przebiegu ani nie jest ponawiany.
    if (this.env.ALERTS) {
      const alerts = await step.do("dispatch-telegram-alerts", { retries: { limit: 0, delay: "1 second" }, timeout: "2 minutes" }, async () => {
        try { return await this.env.ALERTS!.dispatch() as any; }
        catch (error) { return { ok: false, error: String((error as Error)?.message ?? error).slice(0, 200) }; }
      });
      telegram = alerts;
      console.log(JSON.stringify({ event: "telegram_alerts_step", ...(alerts as Record<string, unknown>) }));
    }
    const probes = await step.do("observability-probes", { retries: { limit: 0, delay: "1 second" }, timeout: "30 seconds" }, async () =>
      runObservabilityProbes(
        this.env.NEON_DATABASE_URL ? (neon(this.env.NEON_DATABASE_URL) as any) : null,
        this.env.PUBLIC_SNAPSHOTS,
      ),
    ) as ProbeResult;
    // Daily odds-history archive in private R2 (Etap 7/5). Manual runs may pass archiveDays for a backfill;
    // scheduled runs archive the previous UTC day once (skipped when the file already exists).
    const requestedDays = Array.isArray(event.payload?.archiveDays) ? event.payload.archiveDays.filter(isArchiveDay).slice(0, 31) : [];
    const archiveDays = requestedDays.length ? requestedDays : source === "cron" ? [previousUtcDay(Date.now())] : [];
    const archiveResults: ArchiveResult[] = [];
    for (const day of archiveDays) {
      const result = await step.do(`archive-odds-history-${day}`, { retries: { limit: 1, delay: "10 seconds" }, timeout: "2 minutes" }, async () => {
        if (!requestedDays.length) {
          const existing = await this.env.PUBLIC_SNAPSHOTS.head(archiveKey(day));
          if (existing) return { day, key: archiveKey(day), ok: true, skipped: true, uploadedAtMs: existing.uploaded.getTime() } as ArchiveResult & { skipped: boolean; uploadedAtMs: number };
        }
        if (!this.env.NEON_DATABASE_URL) return { day, key: archiveKey(day), ok: false, error: "missing_database_url" } as ArchiveResult;
        return archiveOddsHistoryDay(neon(this.env.NEON_DATABASE_URL) as any, this.env.PUBLIC_SNAPSHOTS, day);
      });
      archiveResults.push(result as ArchiveResult);
    }
    // Retention (Etap 7, owner consent 18.12.2026): once a day, after a fresh scheduled archive write,
    // prune intermediate odds changes for archived days older than 30 days via the guarded DB function.
    const freshScheduledArchive = !requestedDays.length && archiveResults.some((r) => r.ok && !(r as { skipped?: boolean }).skipped);
    const pruneResults: PruneResult[] = [];
    const databaseUrl = this.env.NEON_DATABASE_URL;
    if (freshScheduledArchive && databaseUrl) {
      for (const day of pruneCandidateDays(Date.now())) {
        const result = await step.do(`prune-odds-history-${day}`, { retries: { limit: 0, delay: "1 second" }, timeout: "2 minutes" }, async () =>
          pruneArchivedDay(neon(databaseUrl) as any, this.env.PUBLIC_SNAPSHOTS, day),
        );
        pruneResults.push(result as PruneResult);
      }
    }
    // Raz na dobę, razem z archiwum: nieużywane rynki (14 dni) i historia kursów piłkarskich (90 dni) do R2, stare logi do kosza.
    const retention: RetentionResult[] = [];
    if (freshScheduledArchive && databaseUrl) {
      const once = { retries: { limit: 0, delay: "1 second" as const }, timeout: "2 minutes" as const };
      for (const dataset of ["unused_markets", "football_history"] as Dataset[]) {
        const days = await step.do(`retention-days-${dataset}`, once, async () => retentionDays(neon(databaseUrl) as any, dataset));
        for (const day of days) {
          retention.push(await step.do(`retention-${dataset}-${day}`, once, async () => moveDay(neon(databaseUrl) as any, this.env.PUBLIC_SNAPSHOTS, dataset, day)) as RetentionResult);
        }
      }
      retention.push(await step.do("retention-logs", once, async () => pruneLogs(neon(databaseUrl) as any)) as RetentionResult);
      console.log(JSON.stringify({ event: "retention_completed", retention }));
    }
    const pruneGauges = pruneResults.length
      ? [
          { name: "predyktor_job_success", value: [...pruneResults, ...retention].every((r) => r.ok) ? 1 : 0, labels: { operation: "odds_retention" } },
          { name: "predyktor_job_records_processed", value: [...pruneResults, ...retention].reduce((sum, r) => sum + (r.deleted ?? 0), 0), labels: { operation: "odds_retention" } },
        ]
      : [];
    const archiveGauges = archiveResults.length
      ? [
          { name: "predyktor_job_success", value: archiveResults.every((r) => r.ok) ? 1 : 0, labels: { operation: "odds_archive" } },
          ...archiveResults.filter((r) => r.ok).slice(-1).map(() => ({
            name: "predyktor_job_last_success_timestamp_seconds", unit: "s", value: Date.now() / 1000, labels: { operation: "odds_archive" },
          })),
        ]
      : [];
    await this.reportTelemetry(step, "telemetry-batch-completed", {
      operation: "odds_batch",
      startedAtMs,
      success: true,
      recordsProcessed: cataloguePayload.cataloguePayload.count,
      providers: providerOutcomes,
      datasets: [{ dataset: "odds_snapshot", updatedAtMs: Date.now() }],
      extra: [...probeGauges(probes), ...archiveGauges, ...pruneGauges],
    });
    const pipelineMs = Math.max(0, ...Object.values(probes.dashboardUploadedAtMs));
    await this.journal(step, { run_key: runKey, source, started_at: new Date(startedAtMs).toISOString(), ok: true, error: null, providers: parts, catalogue_events: cataloguePayload.cataloguePayload.count,
      database: { ok: probes.neonOk, ms: probes.neonLatencyMs ?? null }, pipeline_at: pipelineMs ? new Date(pipelineMs).toISOString() : null,
      archive_ok: archiveResults.length ? archiveResults.every((r) => r.ok) : null, retention_ok: pruneResults.length || retention.length ? [...pruneResults, ...retention].every((r) => r.ok) : null,
      telegram: telegramPart(telegram), news: newsPart((telegram as { news?: unknown } | null)?.news), ...picksPart(picksResult) });
    // Niemcy po zakończonej i zapisanej polskiej części. Błąd nie zmienia wyniku partii.
    const german = germanBooks(this.env.GERMANY_WORKERS, this.env as unknown as Record<string, unknown>);
    if (german.length) try {
      const began = Date.now(), books = await collectGermany(step, german, (token) => ({ read: (url) => readJson(url, 120_000, token), write: writeJson }));
      await step.do("journal-germany", { retries: { limit: 0, delay: "1 second" }, timeout: "30 seconds" }, async () => {
        try { await this.env.PUBLIC_SNAPSHOTS.put("system/germany-batch.json", JSON.stringify({ run_key: runKey, finished_at: new Date().toISOString(), seconds: Math.round((Date.now() - began) / 1000), books })); } catch (e) { console.error(JSON.stringify({ event: "germany_journal_failed", message: String(e).slice(0, 200) })); }
      });
    } catch (e) { console.error(JSON.stringify({ event: "germany_batch_failed", message: String(e).slice(0, 200) })); }
    // Spadki, Value Bets i Market Edge innych krajów z kursów tej partii, a potem alerty dla odbiorców spoza Polski (31.12.2026).
    const once = { retries: { limit: 0, delay: "1 second" as const }, timeout: "4 minutes" as const }, quiet = async (event: string, job: () => Promise<unknown>) => {
      try { return JSON.stringify(await job() ?? null).slice(0, 4000); } catch (e) { console.error(JSON.stringify({ event, message: String(e).slice(0, 200) })); return null; } };
    if (this.env.PICKS) await step.do("comparisons-abroad", once, () => quiet("abroad_comparisons_failed", () => this.env.PICKS!.countries()));
    if (this.env.ALERTS) await step.do("telegram-abroad", once, () => quiet("telegram_abroad_failed", () => this.env.ALERTS!.dispatchAbroad()));
    return completedSummary;
  }
}
