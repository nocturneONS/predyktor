// Owltips Etap 14: głosowanie przy typach i ranking głosujących (decyzje właściciela 19.12.2026).
// - jeden głos (up/down) na typ, zmiana i wycofanie do startu meczu (blokadę wymusza baza);
// - ranking: trafione / oddane, bez progu wejścia, okres 30 dni albo cały czas;
// - Users choice: co najmniej 5 kciuków w górę od osób z top 20 rankingu (30 dni);
// - Trending (24.12.2026): kciuki w górę minus kciuki w dół, od największej różnicy; wchodzą typy z różnicą powyżej 0.

export const USERS_CHOICE_TOP = 20;
export const USERS_CHOICE_MIN_UP = 5;

export type Vote = "up" | "down";

export function parseVote(body: unknown): Vote | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const keys = Object.keys(body as Record<string, unknown>);
  if (keys.length !== 1 || keys[0] !== "vote") return null;
  const vote = (body as Record<string, unknown>).vote;
  return vote === "up" || vote === "down" ? vote : null;
}

export function isVotingClosedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /voting_closed/.test(message);
}

export interface VoteRow {
  votes_up?: number | string | null;
  votes_down?: number | string | null;
  my_vote?: string | null;
  top_voters_up?: number | string | null;
  voting_open?: boolean | null;
}

export function tipVoteFields(row: VoteRow) {
  const up = Number(row.votes_up ?? 0) || 0;
  const down = Number(row.votes_down ?? 0) || 0;
  const topUp = Number(row.top_voters_up ?? 0) || 0;
  const myVote = row.my_vote === "up" || row.my_vote === "down" ? row.my_vote : null;
  return {
    votes_up: up,
    votes_down: down,
    my_vote: myVote,
    voting_open: row.voting_open === true,
    trending: up > down,
    users_choice: { active: topUp >= USERS_CHOICE_MIN_UP, top_voters_up: topUp, top: USERS_CHOICE_TOP, min_up: USERS_CHOICE_MIN_UP },
    // Zgodność z wersją klasyczną (dawne Like): like = kciuk w górę.
    like_count: up,
    liked_by_me: myVote === "up",
    top_voters_up: undefined,
  };
}

export interface RankingRow {
  auth_user_id: string;
  display_name: string;
  hits: number | string;
  votes: number | string;
  accuracy: number | string;
  avatar?: string | null;
}

export function buildVoteRanking(rows: RankingRow[], me: string | null) {
  return rows.map((row, index) => ({
    position: index + 1,
    display_name: String(row.display_name ?? ""),
    hits: Number(row.hits) || 0,
    votes: Number(row.votes) || 0,
    accuracy: Number(row.accuracy) || 0,
    is_me: me !== null && row.auth_user_id === me,
    avatar: row.avatar ?? null,
  }));
}

export type VoteMonth = { month: string; display_name: string; hits: number; votes: number; accuracy: number; is_me: boolean; avatar: string | null };
/** Dzieli wynik app_private.tip_vote_months na bieżący miesiąc (czas polski) i zwycięzców zakończonych miesięcy. Bez identyfikatorów kont. */
export function buildVoteMonths(rows: Array<RankingRow & { month: string }>, me: string | null, now: Date) {
  const current = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit" }).format(now).slice(0, 7);
  const list: VoteMonth[] = rows.map((r) => ({ month: String(r.month).slice(0, 7), display_name: String(r.display_name ?? ""), hits: Number(r.hits) || 0, votes: Number(r.votes) || 0,
    accuracy: Number(r.accuracy) || 0, is_me: me !== null && r.auth_user_id === me, avatar: r.avatar ?? null }));
  return { current: { month: current, top: list.filter((r) => r.month === current) }, winners: list.filter((r) => r.month < current) };
}
