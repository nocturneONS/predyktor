// Kciuki w Market Edge, Value Bets i Dropping odds (właściciel, 27.12.2026, 17:58). Nie liczą się do rankingu głosujących.
// Głosować można tylko na pozycję, która jest teraz na liście i do której konto ma dostęp; po starcie meczu głos zostaje bez zmian.
export type Section = "edge" | "late" | "drop";
export type OddsItem = { item: string; section: Section; event_start: string; snapshot: Record<string, unknown> };
type Row = Record<string, any>;
type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Row[]>;

export const sectionOf = (item: unknown): Section | null => {
  const m = typeof item === "string" && item.length <= 300 ? /^(edge|late|drop)\|./.exec(item) : null; return m ? m[1] as Section : null;
};
// Te same klucze układa strona (voteKey w src/platform-v3.js). Zmiana typu modelu albo linii to inny zakład, więc inny klucz.
export const edgeKey = (d: Row) => ["edge", d.sport, d.event_id, d.market, d.selection].join("|");
export const lateKey = (i: Row) => "late|" + i.id;
export const dropKey = (e: Row, d: Row) => ["drop", e.event_id, d.market?.canonical_market_id, d.market?.canonical_line, d.selection].join("|");

const cut = (row: Row, names: string[]) => Object.fromEntries(names.filter((n) => row[n] != null).map((n) => [n, row[n]]));
export function findItem(item: string, lists: { differences?: Row[]; late?: Row[]; drops?: Row[] }): OddsItem | null {
  const section = sectionOf(item);
  if (section === "edge") { const d = lists.differences?.find((x) => edgeKey(x) === item); return d ? { item, section, event_start: d.event_start, snapshot: cut(d, ["sport", "event_id", "home", "away", "competition", "market", "selection", "label", "line", "odds", "provider", "diff_pp"]) } : null; }
  if (section === "late") { const i = lists.late?.find((x) => lateKey(x) === item); return i ? { item, section, event_start: i.event_start, snapshot: cut(i, ["sport", "event_id", "home", "away", "competition", "market", "market_name", "label", "line", "odds", "provider", "gap_pct"]) } : null; }
  for (const e of lists.drops ?? []) for (const d of e.drops ?? []) if (dropKey(e, d) === item) {
    return { item, section: "drop", event_start: e.event_start, snapshot: { sport: e.sport, event_id: e.event_id, home: e.home_player, away: e.away_player, competition: e.tournament_name, market: d.market?.canonical_market_id, line: d.market?.canonical_line, selection: d.selection, ...(d.market?.label ? { label: d.market.label } : {}), odds: d.best_drop?.current_odds, was: d.best_drop?.opening_odds, provider: d.best_drop?.provider } };
  }
  return null;
}

/** Głosy na mecze, które się nie zaczęły: { klucz: [w górę, w dół, mój] }. Od 28.12.2026 (17:11) Market Edge jest dla każdego konta, więc jego głosy też. */
export async function readOddsVotes(sql: Sql, userId: string) {
  const rows = await sql`SELECT item, count(*) FILTER (WHERE vote = 'up')::int AS up, count(*) FILTER (WHERE vote = 'down')::int AS down,
      max(vote) FILTER (WHERE auth_user_id = ${userId}::uuid) AS my
    FROM app_private.odds_votes WHERE event_start > now() GROUP BY item LIMIT 5000`;
  return Object.fromEntries(rows.map((r) => [r.item, [Number(r.up) || 0, Number(r.down) || 0, r.my ?? null]]));
}
/** Moje głosy na mecze przed startem razem z danymi z chwili głosu, do sekcji „Twoje typy”: pozycja może już zejść z listy. */
export async function readMyOdds(sql: Sql, userId: string) {
  const rows = await sql`SELECT item, event_start, snapshot FROM app_private.odds_votes
    WHERE auth_user_id = ${userId}::uuid AND event_start > now() ORDER BY event_start, item LIMIT 200`;
  return rows.map((r) => ({ ...r.snapshot, id: r.item, start: r.event_start }));
}
export async function saveOddsVote(sql: Sql, userId: string, found: OddsItem | Pick<OddsItem, "item">, vote: "up" | "down" | null) {
  if (vote === null || !("section" in found)) await sql`DELETE FROM app_private.odds_votes WHERE item = ${found.item} AND auth_user_id = ${userId}::uuid AND event_start > now()`;
  else await sql`INSERT INTO app_private.odds_votes (item, auth_user_id, section, vote, event_start, snapshot)
    VALUES (${found.item}, ${userId}::uuid, ${found.section}, ${vote}, ${found.event_start}::timestamptz, ${JSON.stringify(found.snapshot)}::jsonb)
    ON CONFLICT (item, auth_user_id) DO UPDATE SET vote = EXCLUDED.vote, updated_at = now()`;
  const [n] = await sql`SELECT count(*) FILTER (WHERE vote = 'up')::int AS up, count(*) FILTER (WHERE vote = 'down')::int AS down FROM app_private.odds_votes WHERE item = ${found.item}`;
  return { item: found.item, my_vote: vote, votes_up: Number(n?.up ?? 0), votes_down: Number(n?.down ?? 0) };
}
/** Zakład, który jest już typem społeczności, a zszedł z listy kursów: głosować można dalej, do startu meczu. */
export async function findCommunityItem(sql: Sql, item: string): Promise<OddsItem | null> {
  const [r] = await sql`SELECT v.section, v.event_start, v.snapshot FROM app_private.odds_votes v WHERE v.item = ${item}
    AND EXISTS (SELECT 1 FROM public.published_tips p WHERE p.status = 'published' AND p.publication_snapshot->>'source' = 'community' AND p.publication_snapshot->>'vote_item' = v.item) LIMIT 1`;
  return r ? { item, section: r.section, event_start: new Date(r.event_start).toISOString(), snapshot: r.snapshot } : null;
}
