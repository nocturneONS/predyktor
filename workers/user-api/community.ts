// Typy społeczności (właściciel, 28.12.2026, 17:11): zakład z Market Edge, Value Bets albo Dropping odds trafia do Typów, gdy kciuki w górę minus w dół osiągną próg z panelu.
// Raz dodany zostaje, także gdy głosy później spadną: inaczej ze statystyk znikałyby przegrane. Kurs jest zamrożony z chwili wejścia. Głosy dalej zbiera ta sama pozycja (odds_votes).
import { withTipStatistics } from "../shared/tip-odds";
import type { RuleOffer } from "../shared/drop-rules";
import { tennisOffers } from "./rule-runner";
import { loadOffers, saveSportTip, type Offer, type Selection, type Sport } from "./sport-tips";
import { summariseTipHistory } from "./tip-history";

type Row = Record<string, any>;
type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Row[]>;
export const COMMUNITY = "community", MIN_VOTES = 10;

const MARKET: Record<string, string> = { FOOTBALL_WINNER: "FOOTBALL_1X2", goals: "FOOTBALL_TOTAL_GOALS", FOOTBALL_GOALS: "FOOTBALL_TOTAL_GOALS", btts: "FOOTBALL_BTTS",
  NBA_TOTAL: "NBA_TOTAL_POINTS", NFL_TOTAL: "NFL_TOTAL_POINTS", EUROLEAGUE_TOTAL: "EUROLEAGUE_TOTAL_POINTS", NHL_TOTAL: "NHL_TOTAL_GOALS", NHL_TOTAL60: "NHL_TOTAL_GOALS_60", NHL_REGULATION: "NHL_WINNER_60" };
/** Zakład z głosu w nazwach używanych przez typy (tak samo sprowadza je odds_vote_result w bazie). */
export function betOf(item: string, section: string, s: Row): { market: string; pick: string; line: number | null } {
  let pick = String(s.selection ?? ""); const sport = String(s.sport);
  // „late|nba:DEN|IND|2026-12-28:NBA_WINNER:home:” → „home”; w kluczu meczu może być dwukropek.
  if (section === "late") pick = item.slice(["late|" + sport, s.event_id, s.market].join(":").length + 1).replace(/:[^:]*$/, "");
  const market = s.market === "winner" ? (sport === "football" ? "FOOTBALL_1X2" : sport === "tennis" ? "TENNIS_MATCH_WINNER" : sport.toUpperCase() + "_WINNER") : MARKET[s.market] ?? String(s.market);
  if (sport !== "tennis") pick = pick.replace(/^(hcp_|btts_)|(25|60)$/g, "");
  return { market, pick, line: s.line == null ? (market === "FOOTBALL_TOTAL_GOALS" ? 2.5 : null) : Number(s.line) };
}
/** Mecz z głosu w bieżącej ofercie. */
export function offerOf<T extends Offer | RuleOffer>(offers: T[], section: string, s: Row): T | undefined {
  const ev = String(s.event_id ?? ""), sport = String(s.sport);
  if (sport === "tennis") return offers.find((o) => (o as RuleOffer).event_id === ev);
  if (section === "late" || sport === "cs2" || sport === "f1") return offers.find((o) => sport + ":" + o.match_key === ev);
  if (sport === "football") return offers.find((o) => o.refs.some((r) => r.id === ev) && o.home === s.home && o.away === s.away) ?? offers.find((o) => o.refs.some((r) => r.provider === "superbet" && r.id === ev));
  const [, provider, ...id] = ev.split(":"); return offers.find((o) => o.refs.some((r) => r.provider === provider && r.id === id.join(":")));
}

export async function communityMinVotes(sql: Sql): Promise<number> { const n = Number((await sql`SELECT min_votes FROM app_private.community_config`)[0]?.min_votes); return n >= 1 ? n : MIN_VOTES; }

/** Pozycje z progiem, których jeszcze nie ma w typach → typy. Wywołanie po głosie i po każdej partii kursów; dwa naraz nie zrobią dubla (idempotency_key). */
export async function promoteCommunity(sql: Sql, bucket: unknown, item: string | null = null): Promise<{ ready: number; added: string[]; skipped: string[] }> {
  const rows = await sql`
    SELECT v.item, v.section, v.event_start, (array_agg(v.snapshot ORDER BY v.updated_at DESC))[1] AS snapshot,
      count(*) FILTER (WHERE v.vote = 'up')::int AS up, count(*) FILTER (WHERE v.vote = 'down')::int AS down
    FROM app_private.odds_votes v
    WHERE v.event_start > now() AND (${item}::text IS NULL OR v.item = ${item}::text)
      AND NOT EXISTS (SELECT 1 FROM public.published_tips p WHERE p.publication_snapshot->>'source' = 'community' AND p.publication_snapshot->>'vote_item' = v.item)
    GROUP BY v.item, v.section, v.event_start
    HAVING count(*) FILTER (WHERE v.vote = 'up') - count(*) FILTER (WHERE v.vote = 'down') >= (SELECT min_votes FROM app_private.community_config)
    ORDER BY v.event_start LIMIT 50`;
  const out = { ready: rows.length, added: [] as string[], skipped: [] as string[] }, offers = new Map<string, Array<Offer | RuleOffer>>();
  for (const r of rows) {
    const s = r.snapshot as Row, sport = String(s.sport), bet = betOf(r.item, r.section, s), skip = (why: string) => { out.skipped.push(why + ": " + r.item); };
    // Zakładów na zawodników NBA baza nie rozlicza sama, więc zostałyby bez wyniku na zawsze.
    if (/^NBA_PLAYER_/.test(bet.market)) { skip("player_market"); continue; }
    try {
      if (!offers.has(sport)) offers.set(sport, sport === "tennis" ? await tennisOffers(sql as any) : await loadOffers(sql as any, sport as Sport));
      const offer = offerOf(offers.get(sport)!, r.section, s), pick = offer?.markets.filter((m) => m.market_key === bet.market).flatMap((m) => m.selections).find((x) => x.selection_key === bet.pick && (x.line ?? null) === bet.line);
      if (!offer || !pick?.best) { skip("not_in_offer"); continue; } // wróci przy następnej partii, jeśli bukmacher znów to wystawi
      const tip = sport === "tennis" ? await saveTennis(sql, bucket, offer as RuleOffer, bet.market, pick, r.item)
        : await saveSportTip(sql as any, offer as Offer, bet.market, pick, { odds: pick.best.odds, source: pick.best.provider, tier: "free", publish: true, userId: null, origin: COMMUNITY, extra: { vote_item: r.item } });
      if (tip.duplicate) skip("duplicate"); else if (tip.tip) out.added.push(tip.tip.id);
    } catch (e) { skip((e instanceof Error ? e.message : String(e)).slice(0, 160)); }
  }
  return out;
}

async function saveTennis(sql: Sql, bucket: unknown, offer: RuleOffer, market: string, pick: Selection, item: string): Promise<{ tip: { id: string } | null; duplicate: boolean }> {
  const snapshot = await withTipStatistics(bucket as any, offer.event_id!, { odds: pick.best!.odds, odds_source: pick.best!.provider, odds_observed_at: new Date().toISOString(), canonical_market_id: market, selection_label: pick.label, source: COMMUNITY, vote_item: item, books: pick.books });
  const key = [COMMUNITY, "tennis", offer.event_id, market, pick.line ?? "", pick.selection_key].join(":").slice(0, 180);
  const made = await sql`
    WITH tip AS (
      INSERT INTO public.published_tips (event_id, source_model_family, tip_type, market_key, selection_key, line_value, access_tier, publication_snapshot, analysis_metadata, idempotency_key, status, published_at)
      VALUES (${offer.event_id}::uuid, 'manual', 'standard', ${market}, ${pick.selection_key}, ${pick.line}::numeric, 'free', ${JSON.stringify(snapshot)}::jsonb, '{}'::jsonb, ${key}, 'published', now())
      ON CONFLICT (idempotency_key) DO NOTHING RETURNING id, status
    ), audit AS (
      INSERT INTO public.published_tip_audit (tip_id, actor_user_id, action, after_state) SELECT id, NULL, 'published', jsonb_build_object('source', 'community') FROM tip RETURNING tip_id
    ) SELECT tip.id::text FROM tip JOIN audit ON audit.tip_id = tip.id`;
  return { tip: (made[0] as { id: string } | undefined) ?? null, duplicate: !made.length };
}

/** Skuteczność typów społeczności: te same zasady co u redakcji, osobne liczby. */
export async function communityStats(sql: Sql) {
  const [rows, min_votes] = await Promise.all([sql`SELECT result, status, publication_odds FROM public.community_tip_history`, communityMinVotes(sql)]);
  const { counts, hit_rate, profit_units } = summariseTipHistory(rows as any[]);
  return { min_votes, won: counts.won, lost: counts.lost, void: counts.void, hit_rate, profit_units };
}

/** Konto Free widzi zakład, najlepszy kurs i głosy. Statystyki, predykcja, analiza i kursy pozostałych bukmacherów są w Premium, więc nie wychodzą z serwera. */
export function withoutDetails(t: Row): Row {
  const s = t.publication_snapshot ?? {}, o = t.market_odds;
  return { ...t, analysis: null, model_prediction: null, statistics_available: false, locked: true,
    publication_snapshot: Object.fromEntries(["odds", "odds_source", "selection_label", "source", "vote_item"].filter((k) => s[k] !== undefined).map((k) => [k, s[k]])),
    market_odds: o?.best ? { market: o.market, line: o.line, best: o.best, books: [] } : null };
}

type Deps = { json(body: unknown, status?: number): Response; error(status: number, code: string, message: string): Response; readJson(): Promise<Record<string, unknown> | null>; userId: string; promote(): Promise<unknown> };
export const isCommunityRoute = (path: string) => path === "/admin/community";
export async function handleCommunity(request: Request, sql: Sql, d: Deps): Promise<Response> {
  if (request.method === "GET") return d.json(await communityStats(sql));
  if (request.method !== "PUT") return d.error(405, "method_not_allowed", "Method not allowed");
  const b = await d.readJson(), n = b?.min_votes;
  if (!b || Object.keys(b).some((k) => k !== "min_votes") || typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 1000) return d.error(400, "invalid_threshold", "Próg to liczba całkowita od 1 do 1000.");
  await sql`UPDATE app_private.community_config SET min_votes = ${n}, updated_at = now(), updated_by = ${d.userId}::uuid`;
  await d.promote(); return d.json(await communityStats(sql));
}
