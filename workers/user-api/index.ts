import { ABROAD, HOME_COUNTRY, type Country, type Scope } from "../shared/bookmakers";
import { homeBookRows, loadTennisBooks, readTennisDrops, refreshTennisDrops, tennisRows } from "../shared/tennis-country";
import { matchTips, type TipRow } from "./news-tips";
import { AVATAR_MAX_BYTES, AVATAR_PATH, avatarOf, removeAvatar, saveAvatar } from "./avatars";
import { neon } from "@neondatabase/serverless";
import { handleAiAdmin, isAiAdminRoute, type AiBinding } from "./ai-admin";
import { handleSocial, isSocialRoute } from "./social";
import { handleBillingAdmin, isBillingAdminRoute } from "./billing-admin";
import { billingMode, handleBilling, isBillingRoute, type BillingWatchBinding } from "./billing";
import { isGenericPlayerPlaceholder, normalizePlayerIdentityName } from "../shared/player-identity";
import { publishOddsSnapshot } from "../odds-orchestrator/snapshot-publisher";
import { buildLiveOddsSnapshot, buildOddsCatalogue } from "../public-api/index";
import { resolveTipEntitlements, type TipEntitlements } from "./tip-entitlements";
import { recordSport, recordTime, recordView, reportFilters, reportRange, siteReport } from "./site-stats";
import { accountStats, activityStats } from "./account-stats";
import { limitDroppingOdds, readDroppingOddsFromSnapshots } from "../shared/dropping-odds";
import { findCommunityItem, findItem, readMyOdds, readOddsVotes, saveOddsVote, sectionOf } from "./odds-votes";
import { MODEL_VALUE_STATUS, limitMarketValue, readMarketValueFromSnapshots } from "../shared/market-value";
import { limitMarketMoves, readMarketMovesFromSnapshots } from "../shared/market-move";
import { buildTipOdds, readCatalogueEvents, readRecentMinutes, tipStatisticsFromEvent, withTipStatistics, withWeekMinutes } from "../shared/tip-odds";
import { NEWS_TILES } from "../news/posts";
import { saveUpcoming } from "./news-upcoming";
import { tipOfTheDay, voteStats, type VoteRow, type TipOfDayRow, parseHistoryRange, summariseTipHistory, tipStatistics } from "./tip-history";
import { handlePickAdmin, isPickAdminRoute } from "./pick-admin";
import { runPickEngine } from "./pick-runner";
import { WorkerEntrypoint } from "cloudflare:workers";
import { readJournal } from "../shared/batch-journal";
import { readGrafana } from "./grafana";
import { buildStatus, readLocalDatabase } from "./system-status";
import { readDifferences, refreshDifferences } from "../shared/value-differences";
import { readFootballDrops, refreshFootballDrops } from "../shared/football-drops";
import { readUsDrops, refreshUsDrops } from "../shared/us-drops";
import { buildF1Drops } from "../shared/f1-offers";
import { USERS_CHOICE_TOP, buildVoteRanking, isVotingClosedError, parseVote, tipVoteFields, type Vote } from "./tip-votes";
import { MATCH_INTELLIGENCE_KEY, STRATEGY_PICKS_FREE_LIMIT, limitStrategyPicks, readStrategyPicks } from "../shared/strategy-picks";
import { ARCHIVE_IDENTITY_PROVIDER_SCOPES } from "./archive-identity";
import { footballSummary, type FootballRow } from "./football-admin";
import { tennisModelSummary, type TennisModelRow } from "./tennis-model-admin";
import { addedPredictions, addedStats, modelPrediction, tipStats } from "./tip-stats";
import { frozenOdds, handleSportTips, isSportTipRoute, loadOffers, readLiveTipOdds, refreshLiveTipOdds } from "./sport-tips";
import { buildTennisOffers, handleRules, isRuleRoute, runDropRules, tennisQuotes } from "./rule-runner";
import { runTipEditor, type TipEditorBinding } from "./tip-editor";
import { handleModels, isModelRoute, modelDifferences } from "./model-runner";
import { runLate } from "./late-runner";
import { COMMUNITY, MIN_VOTES, communityRule, communityStats, handleCommunity, isCommunityRoute, promoteCommunity, withoutDetails } from "./community";
import { readLate } from "../shared/late-odds";
import { localizeNews, localizePost, localizeTips, postTranslation, refreshTranslations, touchesTranslations, type TranslateBinding } from "./translations";
import { clvPct, settle, summarize, type MatchResult, type TrackRow } from "../shared/value-tracking";
import { assertStagingDatabaseEndpoint, assertStagingDatabaseIdentity, getExpectedStagingBranchId, type StagingDatabaseIdentity } from "./staging-isolation";
import { type GateEnv, isStaff, OPEN_WHEN_CLOSED, siteClosed, validPass } from "./site-gate";
import { contact } from "./contact";
import { alertRegion, bookRegion, dropsWithAverage, dropsWithoutBooks, edgeWithoutBooks, forRegion, mineWithoutBooks, onlyBooks, referenceOdds, textWithoutBooks, tipAbroad, tipWithoutBooks } from "../shared/region";
import { confirm as confirmWaitlist, flush as flushWaitlist, join as joinWaitlist, leave as leaveWaitlist, report as waitlistReport, type WaitlistEnv } from "./waitlist";

interface Env extends GateEnv, WaitlistEnv {
  TURNSTILE_SECRET?: string;
  NEON_DATABASE_URL?: string;
  NEON_ADMIN_DATABASE_URL?: string;
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  ALLOWED_ORIGINS?: string;
  STAGING_DATABASE_ISOLATED?: string;
  DEPLOYMENT_ENV?: string;
  STAGING_NEON_EXPECTED_BRANCH_ID?: string;
  STAGING_NEON_EXPECTED_ENDPOINT_ID?: string;
  MATCH_INTELLIGENCE_URL?: string;
  PUBLIC_SNAPSHOTS?: R2Bucket;
  ENABLE_VALUE_TIPS?: string;
  ALERTS?: AlertsBinding;
  NEWS?: NewsBinding;
  SITE_STATS?: D1Database;
  AI_WRITER?: AiBinding & TranslateBinding;
  CHAT_ADMIN?: ChatAdminBinding;
  GRAFANA_URL?: string;
  // Klucz tylko do odczytu, dodaje właściciel w Cloudflare.
  GRAFANA_READ_TOKEN?: string;
  FOOTBALL_PROVIDERS?: string;
  // Płatności (Etap 10): "true" = dla wszystkich, "admin" = tylko dla admina, inaczej trasy /billing nie istnieją. Klucz publiczny konta z portfela „kasa”, nigdy prywatny.
  BILLING_ENABLED?: string;
  BILLING_DEPOSIT_XPUB?: string;
  BILLING_MONITOR?: BillingWatchBinding;
}

// RPC do predyktor-chat (entrypoint ChatAdminRpc): usuwanie wiadomości użytkownika przy usunięciu konta.
interface ChatAdminBinding {
  setRole?(input: { uid: string; mod: boolean; vip: boolean; badge: "mod" | "vip" | null; nick: string }): Promise<{ ok: boolean }>;
  purgeUser(uid: string): Promise<{ ok: boolean; removed?: number }>;
  notify?(event: Record<string, unknown>): Promise<{ ok: boolean; sent?: number }>;
  setAvatar?(uid: string, avatar: string | null): Promise<{ ok: boolean }>;
}

// RPC do predyktor-telegram-bot (entrypoint AlertsRpc).
interface AlertsBinding {
  setRegion?(userId: string, region: string | null, linking?: boolean): Promise<{ ok: boolean }>;
  setZone?(userId: string, zone: string, linking?: boolean): Promise<{ ok: boolean }>;
  createLinkCode(authUserId: string, plan: string, isOwner: boolean): Promise<{ ok: boolean; url?: string; expires_at?: string; error?: string }>;
  getStatus(authUserId: string): Promise<Record<string, unknown>>;
  updatePrefs(authUserId: string, prefs: unknown, plan: string, isOwner: boolean, active?: boolean): Promise<Record<string, unknown>>;
  unlink(authUserId: string): Promise<{ ok: boolean }>;
  sendTest(authUserId: string): Promise<{ ok: boolean; error?: string }>;
  forgetUser?(authUserId: string, locale?: string | null): Promise<{ ok: boolean }>;
  sendTips?(): Promise<Record<string, unknown>>;
  valueTrackRows?(sinceMs: number, limit: number): Promise<{ ok: boolean; rows: TrackRow[] }>;
}

// RPC do predyktor-news (entrypoint NewsRpc).
interface NewsBinding extends TipEditorBinding {
  collect(): Promise<Record<string, unknown>>;
  listQueue(status: string, limit: number, sport?: string | null): Promise<Record<string, unknown>>;
  review(id: string, input: Record<string, unknown>, reviewer: string): Promise<{ ok: boolean; error?: string; item?: Record<string, unknown> | null; published?: boolean }>;
  published(limit: number, eventId: string | null): Promise<Record<string, unknown>>;
  itemsByIds(ids: string[]): Promise<{ ok: boolean; items: any[] }>;
  listPosts(status: string, limit: number): Promise<Record<string, unknown>>;
  getPost(id: string): Promise<Record<string, any>>;
  savePost(id: string | null, input: Record<string, unknown>, actor: string): Promise<Record<string, any>>;
  setCover(id: string, key: string): Promise<Record<string, any>>;
  publishPost(id: string, publishAt: string | null): Promise<Record<string, any>>;
  unpublishPost(id: string): Promise<Record<string, any>>;
  archivePost(id: string, on: boolean): Promise<Record<string, any>>;
  publicPosts?(limit?: number): Promise<Record<string, any>[]>;
  publicPost(slug: string): Promise<Record<string, any>>;
  feed(limit: number, before: string | null, skip: string[]): Promise<Record<string, any>>;
  listPage(category: string | null, topic: string | null, page: number): Promise<Record<string, any>>;
  homePage(page: number): Promise<{ items: any[]; boxes: Record<string, any[]>; page: number; pages: number }>;
  around?(post: Record<string, any>): Promise<{ latest: any[]; related: any[] }>;
  postLanguages?(id: string): Promise<string[]>;
  countRead(slug: string): Promise<{ ok: boolean }>;
  slugs(): Promise<Record<string, any>>;
}

interface AuthUser {
  id: string;
  email?: string;
  user_metadata?: { full_name?: string; name?: string };
  app_metadata?: { provider?: string };
}

type UserRole = "user" | "premium" | "admin";
type UserStatus = "active" | "suspended" | "deleted";

interface UserProfile {
  auth_user_id: string;
  email: string;
  display_name: string | null;
  role: UserRole;
  status: UserStatus;
}

const MAX_BODY_BYTES = 48 * 1024;
const stagingIdentityChecks = new Map<string, Promise<void>>();

async function verifyStagingDatabaseConnection(databaseUrl: string, expectedEndpointId: string, purpose: string): Promise<void> {
  const cached = stagingIdentityChecks.get(databaseUrl);
  if (cached) return cached;
  const check = (async () => {
    assertStagingDatabaseEndpoint(databaseUrl, expectedEndpointId);
    const sql = neon(databaseUrl);
    const rows = await sql`
      SELECT session_user AS session_user, current_user AS current_user,
             sr.rolsuper AS session_is_superuser,
             sr.rolbypassrls AS session_bypassrls,
             cr.rolsuper AS current_is_superuser,
             cr.rolbypassrls AS current_bypassrls,
             pg_has_role(session_user, 'neon_superuser', 'MEMBER') AS session_is_neon_superuser,
             pg_has_role(current_user, 'neon_superuser', 'MEMBER') AS current_is_neon_superuser
      FROM pg_roles AS sr
      JOIN pg_roles AS cr ON cr.rolname = current_user
      WHERE sr.rolname = session_user
    ` as StagingDatabaseIdentity[];
    assertStagingDatabaseIdentity(rows[0], purpose);
  })();
  stagingIdentityChecks.set(databaseUrl, check);
  try { await check; } catch (error) { stagingIdentityChecks.delete(databaseUrl); throw error; }
}

const DEFAULT_ORIGINS = ["https://nocturneons.github.io"];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function allowedOrigins(env: Env): Set<string> {
  const configured = (env.ALLOWED_ORIGINS ?? DEFAULT_ORIGINS.join(","))
    .split(",").map((value) => value.trim()).filter(Boolean);
  return new Set(configured);
}

function corsHeaders(request: Request, env: Env): Headers {
  const headers = new Headers({
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers": "Authorization, Content-Type",
    "access-control-max-age": "86400",
    "vary": "Origin",
  });
  const origin = request.headers.get("Origin");
  if (origin && allowedOrigins(env).has(origin)) headers.set("access-control-allow-origin", origin);
  return headers;
}

/** Nazwy i loga bukmacherów, „Porównaj kursy” i Value Bets widzi na razie tylko admin (właściciel, 31.12.2026, 17:38). Żeby oddać je Premium, wystarczy dopisać plan tam, gdzie trafia SEES_BOOKS. */
const SEES_BOOKS = new WeakSet<Request>();
const ADMINS = new WeakSet<Request>();
/** Kraj oferty. Admin nie ma ograniczeń: spoza krajów z bukmacherami widzi ofertę z Polski (właściciel, 31.12.2026, 18:06). */
const regionOf = (request: Request): Country | null => bookRegion(request) ?? (ADMINS.has(request) ? HOME_COUNTRY : null);
/** Kraj, którego firmy wolno pokazać z nazwy; null: żadnej. */
const booksFor = (request: Request): Country | null => (SEES_BOOKS.has(request) ? regionOf(request) : null);

function json(request: Request, env: Env, body: unknown, status = 200): Response {
  const headers = corsHeaders(request, env);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "private, no-store, max-age=0");
  headers.set("pragma", "no-cache");
  // Bukmacherów widzi tylko admin i tylko tych z kraju, w którym jest (właściciel, 30.12 i 31.12.2026). Panel admina i redakcji to narzędzie zespołu, więc bez zmian.
  return new Response(JSON.stringify(new URL(request.url).pathname.startsWith("/admin/") ? body : forRegion(body, booksFor(request))), { status, headers });
}

function errorResponse(request: Request, env: Env, status: number, code: string, message: string): Response {
  return json(request, env, { error: code, message }, status);
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > MAX_BODY_BYTES) return null;
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

const NEWS_COVER_PATH = /^\/news\/cover\/[a-z0-9-]{3,90}-[0-9]{10,14}\.webp$/;
// Publiczne odpowiedzi z bazy trzymamy 10 minut w R2: ruch gości nie budzi Neon przy każdym wejściu. Gdy baza zawiedzie, zostaje ostatnia wersja.
async function cachedJson<T>(env: Env, key: string, load: () => Promise<T>, ttl = 10 * 60e3): Promise<T> {
  const old = await env.PUBLIC_SNAPSHOTS?.get(key).then(async (o) => o ? JSON.parse(await o.text()) as { at: number; body: T } : null).catch(() => null) ?? null;
  if (old && Date.now() - old.at < ttl) return old.body;
  try { const body = await load(); await (env.PUBLIC_SNAPSHOTS as any)?.put?.(key, JSON.stringify({ at: Date.now(), body }), { httpMetadata: { contentType: "application/json" } }); return body; }
  catch (e) { if (old) { console.warn("cached_json_stale", key, String(e)); return old.body; } throw e; }
}
const recentReads = new Map<string, number>();
function firstRead(ip: string, slug: string, now = Date.now()): boolean {
  if (recentReads.size > 5000) recentReads.clear();
  const key = ip + "|" + slug, seen = recentReads.get(key); if (seen && now - seen < 6 * 3600e3) return false;
  recentReads.set(key, now); return true;
}
const POST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 23.12.2026: dowolna strefa IANA albo "auto" (strefa urządzenia, wybiera ją przeglądarka).
function validTimeZone(value: unknown): boolean {
  if (value === "auto" || value === "UTC") return true;
  if (typeof value !== "string" || value.length > 60 || !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){1,2}$/.test(value)) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
}
// 28.12.2026, 17:11 (decyzja właściciela): w Premium zostają typy redakcji (/tips oddaje je tylko Premium, tak samo /history) i szczegóły typów; Market Edge i typy społeczności ma każde konto.
// Dropping odds od 27.12.2026, 13:51 dla każdego konta. Konto Free: newsy, strategie, Value Bets, Dropping odds, rankingi i tabele, Społeczność, czat. Gość: newsy, strategie i Premium.
// Odmawia serwer, więc podmiana kodu strony niczego nie odsłania. Market Edge to pole differences w /value.
const PREMIUM_ROUTE = /^\/(?:market-moves|strategy-picks|news\/tips|tips\/.+)$/i;
// 25.12.2026, 22:12 (decyzja właściciela): Moderator i Redaktor mają Premium z samej roli, bez nadawania planu.
async function staffRoles(sql: any, userId: string): Promise<{ mod: boolean; editor: boolean }> {
  const rows = await sql`SELECT 'mod' AS staff_role FROM app_private.chat_moderators WHERE auth_user_id = ${userId}::uuid UNION ALL SELECT 'editor' FROM app_private.editors WHERE auth_user_id = ${userId}::uuid` as { staff_role: string }[];
  return { mod: rows.some((r) => r.staff_role === "mod"), editor: rows.some((r) => r.staff_role === "editor") };
}
async function entitlementOf(sql: any, userId: string, role: UserProfile["role"], known?: { mod: boolean; editor: boolean }): Promise<TipEntitlements & { until: string | null; byRole: boolean }> {
  const rows = await sql`SELECT plan, valid_until FROM app_private.user_entitlements WHERE auth_user_id = ${userId}::uuid LIMIT 1` as Record<string, unknown>[];
  const input = { role, plan: (rows[0]?.plan ?? null) as "free" | "premium" | null, validUntil: rows[0]?.valid_until ? new Date(rows[0].valid_until as string).toISOString() : null };
  const own = resolveTipEntitlements(input); if (own.isPremium) return { ...own, until: role !== "admin" && input.plan === "premium" ? input.validUntil : null, byRole: role === "admin" };
  const staff = known ?? await staffRoles(sql, userId);
  const given = resolveTipEntitlements({ ...input, staff: staff.mod || staff.editor });
  return { ...given, until: null, byRole: given.isPremium };
}
const hasPremium = async (sql: any, userId: string, role: UserProfile["role"]) => (await entitlementOf(sql, userId, role)).isPremium;
// Redaktor obsługuje panel „Redakcja”: typy, prasa i social media. Reszta /admin/* zostaje tylko dla admina.
const EDITOR_ROUTE = /^\/admin\/(?:(?:ai|news|picks|rules|social|tips)(?:\/.*)?|tennis-model|value-tracking)$/;
// 24.12.2026: kafelki pokazują flagę ligi; w tenisie to kraj turnieju z kalendarza. Brak odpowiedzi bazy nie blokuje listy.
const TENNIS_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function withTournaments<T extends Record<string, any>>(sql: any, list: T[]): Promise<T[]> {
  const ids = [...new Set(list.filter((e) => (e.sport ?? "tennis") === "tennis" && TENNIS_ID.test(String(e.event_id))).map((e) => String(e.event_id)))];
  if (!ids.length) return list;
  try {
    const rows = await sql`SELECT x.id::text, to_jsonb(tt) AS tournament FROM unnest(${ids}::uuid[]) AS x(id) CROSS JOIN LATERAL app_private.event_tournament(x.id) tt` as { id: string; tournament: unknown }[];
    const found = new Map(rows.map((r) => [r.id, r.tournament]));
    return list.map((e) => found.has(String(e.event_id)) ? { ...e, tournament: found.get(String(e.event_id)) } : e);
  } catch (error) { console.error("PREDYKTOR tournament countries failed", error); return list; }
}

async function authenticate(request: Request, env: Env): Promise<AuthUser | null> {
  const authorization = request.headers.get("Authorization") ?? "";
  if (!/^Bearer\s+\S+$/i.test(authorization)) return null;
  if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) throw new Error("auth_not_configured");

  const response = await fetch(new URL("/auth/v1/user", env.SUPABASE_URL), {
    method: "GET",
    headers: {
      apikey: env.SUPABASE_PUBLISHABLE_KEY,
      authorization,
      accept: "application/json",
    },
  });
  if (!response.ok) return null;
  const user = await response.json() as AuthUser;
  if (!user?.id || !UUID_PATTERN.test(user.id)) return null;
  return user;
}

async function loadProfile(user: AuthUser, env: Env): Promise<UserProfile> {
  if (!env.NEON_DATABASE_URL) throw new Error("database_not_configured");
  const sql = neon(env.NEON_DATABASE_URL);
  // Pseudonim z rejestracji e-mailem. Z Google, Discorda, X i Telegrama go nie bierzemy: to często imię i nazwisko,
  // a pseudonim jest publiczny i nie można go zmienić. Takie konto wybiera pseudonim samo przy pierwszym wejściu.
  const viaEmail = (user.app_metadata?.provider ?? "email") === "email";
  const given = viaEmail ? String(user.user_metadata?.full_name ?? user.user_metadata?.name ?? "").trim() : "";
  const displayName = NICKNAME_PATTERN.test(given) ? given : null;
  const profiles = await sql`
    SELECT * FROM app_private.sync_user_profile(
      ${user.id}::uuid, ${user.email ?? ""}, ${displayName}
    )
  ` as UserProfile[];
  const profile = profiles[0];
  if (!profile) throw new Error("profile_sync_failed");
  await sql`
    INSERT INTO app_private.user_settings (auth_user_id)
    VALUES (${user.id}::uuid)
    ON CONFLICT (auth_user_id) DO NOTHING
  `;
  return profile;
}

function validString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}


function isRole(value: unknown): value is UserRole {
  return value === "user" || value === "premium" || value === "admin";
}

function isStatus(value: unknown): value is UserStatus {
  return value === "active" || value === "suspended" || value === "deleted";
}

/** Spadki dla kraju: Polska z katalogu, inny kraj ze swoich plików, a kraj bez bukmacherów z firm ze wszystkich krajów (gdy ich pliku brak, z polskich). */
async function dropsFor(bucket: R2Bucket, country: Country | null): Promise<{ ok: true; generated_at: string | null; events: Record<string, any>[] } | { ok: false; error: string }> {
  const tennisSport = (e: Record<string, any>) => ({ ...e, sport: "tennis" }), rest = async (scope: Scope) => [...await readFootballDrops(bucket, undefined, scope).catch(() => []), ...await readUsDrops(bucket, undefined, scope).catch(() => [])];
  if (country !== HOME_COUNTRY) { const scope = country ?? "all", tennis = await readTennisDrops(bucket, scope); if (country || tennis.generated_at) return { ok: true, generated_at: tennis.generated_at, events: [...tennis.events.map(tennisSport), ...await rest(scope)] }; }
  const tennis = await readDroppingOddsFromSnapshots(bucket); return tennis.ok ? { ok: true, generated_at: tennis.generated_at, events: [...tennis.events.map(tennisSport), ...await rest(HOME_COUNTRY)] } : tennis;
}
/** Market Edge dla kraju; kraj bez bukmacherów: ze wszystkich firm, a gdy tego pliku jeszcze nie ma, z polskich. */
async function edgesFor(bucket: R2Bucket, country: Country | null) { const d = await readDifferences(bucket, undefined, country ?? "all"); return country || d.generated_at ? d : readDifferences(bucket, undefined, HOME_COUNTRY); }
/** „Moje typy” w kraju z własnymi firmami: kurs zapamiętany u firmy z innego kraju znika razem z nazwą. */
const mineAbroad = (m: Record<string, any>, country: Country) => (onlyBooks({ provider: m.provider }, country).provider ? m : mineWithoutBooks([m])[0] ?? { id: m.id, start: m.start, sport: m.sport, home: m.home, away: m.away, competition: m.competition, market: m.market, market_name: m.market_name, label: m.label, line: m.line });
/** Powiadomienie na otwartych stronach. Jest dodatkiem: błąd nigdy nie psuje zapisu typu, głosu ani partii. */
async function notifySite(env: Env, event: Record<string, unknown>) {
  try { await env.CHAT_ADMIN?.notify?.(event); } catch (error) { console.warn("site_notify_failed", String(error)); }
}

// RPC dla orkiestratora kursów: silnik Market-First po każdej opublikowanej partii kursów.
// Działa na roli panelu admina (tabele silnika są tylko dla niej). Niczego nie publikuje.
/** Nowe typy społeczności; strona dostaje sygnał tylko wtedy, gdy coś doszło, a bot pisze do tych, którzy je włączyli (właściciel, 31.12.2026, 21:23). */
async function addCommunity(env: Env, item: string | null = null) {
  if (!env.NEON_ADMIN_DATABASE_URL) return { ready: 0, added: [], skipped: [] };
  const r = await promoteCommunity(neon(env.NEON_ADMIN_DATABASE_URL) as any, env.PUBLIC_SNAPSHOTS, item);
  if (r.ready) console.log(JSON.stringify({ event: "community_tips", ...r }));
  if (r.added.length) await newTips(env);
  return r;
}
/** Po głosie: próg typu społeczności i powiadomienia z progiem głosów na TAK. Zbyt mało głosów nie budzi bota; resztę i tak sprawdza każda partia kursów. */
async function votesChanged(env: Env, votes: { votes_up: number; votes_down: number }, item: string | null = null) {
  try {
    if (item && (await addCommunity(env, item)).added.length) return;
    if (votes.votes_up && votes.votes_up + votes.votes_down >= MIN_VOTES) await env.ALERTS?.sendTips?.();
  } catch (e) { console.error(JSON.stringify({ event: "community_tips_failed", message: e instanceof Error ? e.message : String(e) })); }
}
/** Nowy typ: sygnał dla otwartych stron i wiadomość z bota. Błąd bota nie psuje publikacji. */
async function newTips(env: Env) {
  await notifySite(env, { type: "tips" });
  try { await env.ALERTS?.sendTips?.(); } catch (error) { console.error(JSON.stringify({ event: "telegram_tips_failed", message: String(error).slice(0, 160) })); }
}

export class PickEngineRpc extends WorkerEntrypoint<Env> {
  async run(source: "batch" | "manual" = "batch") {
    if (!this.env.NEON_ADMIN_DATABASE_URL || !this.env.PUBLIC_SNAPSHOTS) return { ok: false, error: "not_configured" };
    const sql = neon(this.env.NEON_ADMIN_DATABASE_URL) as any;
    const result = await runPickEngine(sql, this.env.PUBLIC_SNAPSHOTS, source === "manual" ? "manual" : "batch");
    // Market Edge (do 24.12.2026 Value Bets): rozbieżności model–bukmacher. Błąd tutaj nie psuje silnika typów.
    let differences: Record<string, unknown>;
    try { differences = await refreshDifferences(sql, this.env.PUBLIC_SNAPSHOTS, new Date(), undefined, await modelDifferences(sql)); console.log(JSON.stringify({ event: "value_differences", ...differences })); }
    catch (e) { differences = { error: e instanceof Error ? e.message : String(e) }; console.error(JSON.stringify({ event: "value_differences_failed", ...differences })); }
    // Dropping odds: spadki w piłce. Osobno, żeby błąd nie zabrał Value Bets.
    try { console.log(JSON.stringify({ event: "football_drops", ...await refreshFootballDrops(sql, this.env.PUBLIC_SNAPSHOTS) })); }
    catch (e) { console.error(JSON.stringify({ event: "football_drops_failed", message: e instanceof Error ? e.message : String(e) })); }
    try { console.log(JSON.stringify({ event: "us_drops", ...await refreshUsDrops(sql, this.env.PUBLIC_SNAPSHOTS, new Date(), undefined, await loadOffers(sql, "f1", true).then((o) => buildF1Drops(o, Date.now()) as any[], (e) => { console.error(JSON.stringify({ event: "f1_drops_failed", message: e instanceof Error ? e.message : String(e) })); return []; })) })); }
    catch (e) { console.error(JSON.stringify({ event: "us_drops_failed", message: e instanceof Error ? e.message : String(e) })); }
    // Value Bets: bukmacherzy spóźnieni względem reszty.
    try { console.log(JSON.stringify({ event: "late_odds", ...await runLate(sql, this.env.PUBLIC_SNAPSHOTS) })); }
    catch (e) { console.error(JSON.stringify({ event: "late_odds_failed", message: e instanceof Error ? e.message : String(e) })); }
    // Reguły spadków: propozycje do poczekalni w panelu (nic się samo nie publikuje).
    try { console.log(JSON.stringify({ event: "drop_rules", ...await runDropRules(sql) })); }
    catch (e) { console.error(JSON.stringify({ event: "drop_rules_failed", message: e instanceof Error ? e.message : String(e) })); }
    // Newsy o meczach i opinia GPT przy propozycjach. Decyduje admin.
    try { console.log(JSON.stringify({ event: "tip_editor", ...await runTipEditor(sql, this.env.NEWS) })); }
    catch (e) { console.error(JSON.stringify({ event: "tip_editor_failed", message: e instanceof Error ? e.message : String(e) })); }
    // Mecze z najbliższych dwóch dni dla sieci informatorów.
    try { console.log(JSON.stringify({ event: "news_upcoming", matches: await saveUpcoming(sql, this.env.PUBLIC_SNAPSHOTS) })); }
    catch (e) { console.error(JSON.stringify({ event: "news_upcoming_failed", message: e instanceof Error ? e.message : String(e) })); }
    // Typy społeczności: pozycje z progiem kciuków, których nie dało się dodać w chwili głosu.
    try { await addCommunity(this.env); } catch (e) { console.error(JSON.stringify({ event: "community_tips_failed", message: e instanceof Error ? e.message : String(e) })); }
    // Bieżące kursy typów.
    try { console.log(JSON.stringify({ event: "live_tip_odds", tips: await refreshLiveTipOdds(sql, this.env.PUBLIC_SNAPSHOTS) })); }
    catch (e) { console.error(JSON.stringify({ event: "live_tip_odds_failed", message: e instanceof Error ? e.message : String(e) })); }
    // Od 28.12.2026, 10:39 strona pokazuje tylko zmiany obserwowanych kursów i liczy je sama; dostaje sam sygnał o nowych kursach.
    await notifySite(this.env, { type: "odds" });
    await translateNew(this.env);
    return { ...result, differences };
  }
  /** Porównania dla bukmacherów innych krajów: po ich części partii (31.12.2026). Typy, reguły i propozycje zostają polskie. „all”: średnie spadki i najwyższe kursy dla krajów bez bukmacherów. */
  async countries() {
    const b = this.env.PUBLIC_SNAPSHOTS, out: Record<string, Record<string, unknown>> = {}; if (!this.env.NEON_ADMIN_DATABASE_URL || !b) return { ok: false, error: "not_configured" };
    const sql = neon(this.env.NEON_ADMIN_DATABASE_URL) as any, now = new Date();
    const drops = (scope: Scope, home: () => Promise<any[]>): Record<string, () => Promise<unknown>> => ({ football_drops: () => refreshFootballDrops(sql, b, now, scope), tennis_drops: async () => refreshTennisDrops(sql, b, scope, now, await home()),
      us_drops: async () => refreshUsDrops(sql, b, now, scope, buildF1Drops(await loadOffers(sql, "f1", true, scope === "all" ? HOME_COUNTRY : scope), now.getTime()) as any[]) });
    const run = async (name: string, jobs: Record<string, () => Promise<unknown>>) => { const mine: Record<string, unknown> = {}; out[name] = mine; for (const [k, job] of Object.entries(jobs)) try { mine[k] = await job(); } catch (e) { mine[k] = { error: (e instanceof Error ? e.message : String(e)).slice(0, 300) }; } };
    for (const country of ABROAD) await run(country, { edge: async () => refreshDifferences(sql, b, now, country, await modelDifferences(sql, country)), ...drops(country, async () => []), late: () => runLate(sql, b, now, country),
      tips: async () => refreshLiveTipOdds(sql, b, now, country, buildTennisOffers(tennisRows(await loadTennisBooks(sql, country)))) });
    await run("all", { edge: async () => refreshDifferences(sql, b, now, "all", await modelDifferences(sql, "all")), ...drops("all", async () => homeBookRows(await tennisQuotes(sql))) });
    console.log(JSON.stringify({ event: "country_comparisons", ...out }));
    await notifySite(this.env, { type: "odds" });
    return { ok: true, ...out };
  }
}

// RPC dla czatu live (predyktor-chat): weryfikacja sesji Supabase i uprawnień VIP.
// Zwraca tylko pseudonim, rolę i flagę VIP — nigdy e-mail.
// Krótka pamięć sesji czatu (22.12.2026): ten sam token nie odpytuje Supabase przy każdym wejściu do pokoju.
// Trzymamy tylko id użytkownika, do 2 min i nie dłużej niż ważność tokenu (exp z JWT).
const chatTokenCache = new Map<string, { id: string; until: number }>();
function jwtExp(token: string): number | null {
  try { const p = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))); return typeof p.exp === "number" ? p.exp * 1000 : null; } catch { return null; }
}
async function tokenKey(token: string) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  return Array.from(d.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

// RPC dla bota Telegram: kraj z ustawień każdego konta i które z podanych kont mają teraz Premium (plan z datą końca, admin, Moderator, Redaktor). Zawieszone konta odpadają.
export class AccessRpc extends WorkerEntrypoint<Env> {
  async premiumUsers(ids: string[]): Promise<{ ok: boolean; ids: string[]; locales?: Record<string, string>; zones?: Record<string, string> }> {
    const list = [...new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === "string" && UUID_PATTERN.test(id)))];
    if (!list.length) return { ok: true, ids: [] };
    try {
      const sql = neon(this.env.NEON_DATABASE_URL!);
      const rows = await sql`
        SELECT p.auth_user_id::text AS id, p.role, e.plan, e.valid_until, (m.auth_user_id IS NOT NULL OR ed.auth_user_id IS NOT NULL) AS staff, us.locale, us.timezone
        FROM app_private.user_profiles p
        LEFT JOIN app_private.user_entitlements e ON e.auth_user_id = p.auth_user_id
        LEFT JOIN app_private.user_settings us ON us.auth_user_id = p.auth_user_id
        LEFT JOIN app_private.chat_moderators m ON m.auth_user_id = p.auth_user_id
        LEFT JOIN app_private.editors ed ON ed.auth_user_id = p.auth_user_id
        WHERE p.auth_user_id = ANY(${list}::uuid[]) AND p.status = 'active'`;
      return { ok: true, locales: Object.fromEntries(rows.filter((r) => r.locale).map((r) => [String(r.id), String(r.locale)])), zones: Object.fromEntries(rows.filter((r) => r.timezone).map((r) => [String(r.id), String(r.timezone)])), ids: rows.filter((r) => resolveTipEntitlements({ role: r.role, plan: r.plan ?? null, staff: Boolean(r.staff),
        validUntil: r.valid_until ? new Date(r.valid_until as string).toISOString() : null }).isPremium).map((r) => String(r.id)) };
    } catch (error) { console.error("PREDYKTOR premium users failed", error); return { ok: false, ids: [] }; }
  }
  /** Typy dla bota, przed startem meczu: świeże (12 godzin) dla progu 0% i te z wystarczającą liczbą głosów dla progów wyższych. Kto co dostaje, decyduje bot po sprawdzeniu Premium.
   *  13 dni, bo bot pamięta wysłane 14 dni; dłużej ten sam typ mógłby przyjść drugi raz. */
  async newTips(): Promise<{ ok: boolean; tips: Array<Record<string, unknown>> }> {
    try {
      const sql = neon(this.env.NEON_DATABASE_URL!);
      const rows = await sql`
        SELECT p.id::text, (p.publication_snapshot->>'source') IS NOT DISTINCT FROM 'community' AS community, COALESCE(p.publication_snapshot->>'community_side','up') AS side, v.up, v.down, p.published_at > now() - interval '12 hours' AS fresh, v.up + v.down >= c.min_votes AS enough, jsonb_build_object('odds', p.publication_snapshot->'odds', 'books', p.publication_snapshot->'books') AS priced, p.publication_snapshot->>'selection_label' AS label, p.selection_key, p.market_key, p.line_value::float8 AS line,
          COALESCE(e.tournament_name,sm.league) AS tournament_name,
          COALESCE(e.scheduled_at,sm.start_at) AS event_start, COALESCE(pa.display_name,sm.home) AS home_player, COALESCE(pb.display_name,sm.away) AS away_player
        FROM public.published_tips p LEFT JOIN public.tennis_events e ON e.id=p.event_id LEFT JOIN public.tennis_players pa ON pa.id=e.player_a_id LEFT JOIN public.tennis_players pb ON pb.id=e.player_b_id LEFT JOIN public.sport_matches sm ON sm.id=p.match_id
          CROSS JOIN app_private.community_config c
          CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE x.vote='up')::int AS up, count(*) FILTER (WHERE x.vote='down')::int AS down FROM (
            SELECT r.reaction AS vote FROM app_private.published_tip_reactions r WHERE r.tip_id=p.id AND p.publication_snapshot->>'vote_item' IS NULL
            UNION ALL SELECT o.vote FROM app_private.odds_votes o WHERE o.item=p.publication_snapshot->>'vote_item') x) v
        WHERE p.status='published' AND p.tip_type <> 'strategic_value' AND p.published_at > now() - interval '13 days' AND (p.published_at > now() - interval '12 hours' OR v.up + v.down >= c.min_votes) AND COALESCE(e.scheduled_at,sm.start_at) > now()
          AND NOT EXISTS (SELECT 1 FROM app_private.rule_proposals rp WHERE rp.tip_id=p.id AND rp.lapsed_at IS NOT NULL)
        ORDER BY p.published_at DESC LIMIT 200` as Array<Record<string, any>>;
      // Ten sam najwyższy kurs co na stronie, ale z chwili publikacji. Nazwy bukmacherów do bota nie idą.
      return { ok: true, tips: rows.map(({ priced, ...t }) => ({ ...t, odds: referenceOdds(frozenOdds(priced ?? {}, String(t.market_key), t.line)) })) };
    } catch (error) { console.error("PREDYKTOR new tips failed", error); return { ok: false, tips: [] }; }
  }
}

export class ChatAuthRpc extends WorkerEntrypoint<Env> {
  async profile(token: string): Promise<{ ok: boolean; id?: string; nickname?: string | null; role?: string; vip?: boolean; mod?: boolean; avatar?: string | null; banned_until?: string | null; error?: string }> {
    if (typeof token !== "string" || !/^[A-Za-z0-9._-]{20,4096}$/.test(token)) return { ok: false, error: "invalid_token" };
    try {
      const key = await tokenKey(token), now = Date.now();
      let id = chatTokenCache.get(key)?.until! > now ? chatTokenCache.get(key)!.id : null;
      if (!id) {
        const user = await authenticate(new Request("https://chat.internal/", { headers: { Authorization: "Bearer " + token } }), this.env);
        if (!user) return { ok: false, error: "unauthorized" };
        id = user.id;
        const exp = jwtExp(token) ?? now + 60_000;
        if (chatTokenCache.size > 500) chatTokenCache.clear();
        chatTokenCache.set(key, { id, until: Math.min(now + 120_000, exp) });
        // Konto bez profilu (pierwsze logowanie) — utworzenie jak w User API.
        const sql0 = neon(this.env.NEON_DATABASE_URL!);
        const exists = await sql0`SELECT 1 FROM app_private.user_profiles WHERE auth_user_id = ${id}::uuid`;
        if (!exists.length) await loadProfile(user, this.env);
      }
      // Jedno zapytanie zamiast pięciu: profil, plan, ban i rola Moderator.
      const sql = neon(this.env.NEON_DATABASE_URL!);
      const rows = await sql`
        SELECT p.display_name, p.role, p.status, e.plan, e.valid_until, b.banned_until, (m.auth_user_id IS NOT NULL) AS mod, (ed.auth_user_id IS NOT NULL) AS editor, a.file AS avatar
        FROM app_private.user_profiles p
        LEFT JOIN app_private.editors ed ON ed.auth_user_id = p.auth_user_id
        LEFT JOIN app_private.user_entitlements e ON e.auth_user_id = p.auth_user_id
        LEFT JOIN app_private.chat_bans b ON b.auth_user_id = p.auth_user_id AND b.banned_until > now()
        LEFT JOIN app_private.chat_moderators m ON m.auth_user_id = p.auth_user_id
        LEFT JOIN app_private.user_avatars a ON a.auth_user_id = p.auth_user_id
        WHERE p.auth_user_id = ${id}::uuid LIMIT 1`;
      const r = rows[0];
      if (!r) return { ok: false, error: "auth_failed" };
      if (r.status !== "active") return { ok: false, error: "account_unavailable" };
      if (siteClosed(this.env) && r.role !== "admin" && !r.editor) return { ok: false, error: "not_open" };
      const vip = resolveTipEntitlements({ role: r.role, plan: r.plan ?? null, staff: Boolean(r.mod || r.editor),
        validUntil: r.valid_until ? new Date(r.valid_until as string).toISOString() : null }).isPremium;
      return { ok: true, id, nickname: r.display_name ?? null, role: r.role, vip, mod: Boolean(r.mod), avatar: r.avatar ?? null,
        banned_until: r.banned_until ? new Date(r.banned_until as string).toISOString() : null };
    } catch (error) {
      console.error("PREDYKTOR chat auth failed", error);
      return { ok: false, error: "auth_failed" };
    }
  }

  /**
   * Ban na pisanie na czacie. Wywołuje wyłącznie worker czatu (service binding), który sam
   * sprawdził uprawnienia; tu sprawdzamy je drugi raz w bazie. Banuje admin albo Moderator;
   * admina zbanować nie można, a Moderator nie banuje innego Moderatora.
   */
  async ban(input: { targetId: string; adminId: string; hours: number; channel?: string; text?: string }): Promise<{ ok: boolean; banned_until?: string; error?: string }> {
    const uuid = /^[0-9a-f-]{36}$/i;
    const hours = Math.trunc(Number(input?.hours));
    if (!uuid.test(String(input?.targetId)) || !uuid.test(String(input?.adminId))) return { ok: false, error: "invalid_user" };
    if (!Number.isFinite(hours) || hours < 1 || hours > 8760) return { ok: false, error: "invalid_hours" };
    try {
      const sql = neon(this.env.NEON_DATABASE_URL!);
      const roles = await sql`SELECT p.auth_user_id::text AS id, p.role, (m.auth_user_id IS NOT NULL) AS mod
        FROM app_private.user_profiles p LEFT JOIN app_private.chat_moderators m ON m.auth_user_id = p.auth_user_id
        WHERE p.auth_user_id IN (${input.targetId}::uuid, ${input.adminId}::uuid)`;
      const actor = roles.find((r: any) => r.id === input.adminId), target = roles.find((r: any) => r.id === input.targetId);
      const actorAdmin = actor?.role === "admin";
      if (!actorAdmin && !actor?.mod) return { ok: false, error: "admin_only" };
      if (!target) return { ok: false, error: "invalid_user" };
      if (target.role === "admin") return { ok: false, error: "cannot_ban_admin" };
      if (!actorAdmin && target.mod) return { ok: false, error: "cannot_ban_mod" };
      const rows = await sql`
        INSERT INTO app_private.chat_bans (auth_user_id, banned_until, banned_by, hours)
        VALUES (${input.targetId}::uuid, now() + make_interval(hours => ${hours}), ${input.adminId}::uuid, ${hours})
        ON CONFLICT (auth_user_id) DO UPDATE SET banned_until = EXCLUDED.banned_until, banned_by = EXCLUDED.banned_by,
          hours = EXCLUDED.hours, created_at = now()
        RETURNING banned_until`;
      await sql`INSERT INTO app_private.chat_ban_log (auth_user_id, banned_until, banned_by, hours, channel, message_text)
        VALUES (${input.targetId}::uuid, ${rows[0].banned_until}, ${input.adminId}::uuid, ${hours},
          ${String(input.channel ?? "").slice(0, 16) || null}, ${String(input.text ?? "").slice(0, 200) || null})`;
      return { ok: true, banned_until: new Date(rows[0].banned_until as string).toISOString() };
    } catch (error) {
      console.error("PREDYKTOR chat ban failed", error);
      return { ok: false, error: "ban_failed" };
    }
  }

  /** Usunięcie cudzego awatara z czatu: admin albo Moderator, na tych samych zasadach co ban. */
  async removeAvatar(input: { targetId: string; adminId: string }): Promise<{ ok: boolean; error?: string }> {
    const uuid = /^[0-9a-f-]{36}$/i;
    if (!uuid.test(String(input?.targetId)) || !uuid.test(String(input?.adminId)) || !this.env.PUBLIC_SNAPSHOTS) return { ok: false, error: "invalid_user" };
    try {
      const sql = neon(this.env.NEON_DATABASE_URL!) as any;
      const roles = await sql`SELECT p.auth_user_id::text AS id, p.role, (m.auth_user_id IS NOT NULL) AS mod
        FROM app_private.user_profiles p LEFT JOIN app_private.chat_moderators m ON m.auth_user_id = p.auth_user_id
        WHERE p.auth_user_id IN (${input.targetId}::uuid, ${input.adminId}::uuid)`;
      const actor = roles.find((r: any) => r.id === input.adminId), target = roles.find((r: any) => r.id === input.targetId), admin = actor?.role === "admin";
      if (!admin && !actor?.mod) return { ok: false, error: "admin_only" };
      if (!target) return { ok: false, error: "invalid_user" };
      if (!admin && (target.role === "admin" || target.mod)) return { ok: false, error: "admin_only" };
      // Czat rozsyła zmianę sam (stąd wywołanie), dlatego bez powiadomienia zwrotnego.
      await removeAvatar(sql, this.env.PUBLIC_SNAPSHOTS as any, undefined, input.targetId);
      console.log(JSON.stringify({ event: "avatar_removed_by_moderation", target: input.targetId, actor: input.adminId }));
      return { ok: true };
    } catch (error) {
      console.error("PREDYKTOR avatar removal failed", error);
      return { ok: false, error: "avatar_failed" };
    }
  }

  /** Rola Moderator: nadaje i odbiera tylko admin (sprawdzane w bazie). Zwraca nową plakietkę osoby na czacie. */
  async setModerator(input: { targetId: string; adminId: string; on: boolean }): Promise<{ ok: boolean; mod?: boolean; vip?: boolean; badge?: "admin" | "mod" | "vip" | null; error?: string }> {
    const uuid = /^[0-9a-f-]{36}$/i;
    if (!uuid.test(String(input?.targetId)) || !uuid.test(String(input?.adminId)) || typeof input?.on !== "boolean") return { ok: false, error: "invalid_user" };
    try {
      const sql = neon(this.env.NEON_DATABASE_URL!);
      const roles = await sql`SELECT p.auth_user_id::text AS id, p.role, e.plan, e.valid_until, (ed.auth_user_id IS NOT NULL) AS editor FROM app_private.user_profiles p
        LEFT JOIN app_private.editors ed ON ed.auth_user_id = p.auth_user_id
        LEFT JOIN app_private.user_entitlements e ON e.auth_user_id = p.auth_user_id
        WHERE p.auth_user_id IN (${input.targetId}::uuid, ${input.adminId}::uuid)`;
      const admin = roles.find((r: any) => r.id === input.adminId), target = roles.find((r: any) => r.id === input.targetId);
      if (admin?.role !== "admin") return { ok: false, error: "admin_only" };
      if (!target) return { ok: false, error: "invalid_user" };
      if (target.role === "admin") return { ok: false, error: "cannot_mod_admin" };
      if (input.on) await sql`INSERT INTO app_private.chat_moderators (auth_user_id, granted_by) VALUES (${input.targetId}::uuid, ${input.adminId}::uuid) ON CONFLICT (auth_user_id) DO NOTHING`;
      else await sql`DELETE FROM app_private.chat_moderators WHERE auth_user_id = ${input.targetId}::uuid`;
      await sql`INSERT INTO app_private.chat_moderator_log (auth_user_id, action, actor_id) VALUES (${input.targetId}::uuid, ${input.on ? "grant" : "revoke"}, ${input.adminId}::uuid)`;
      const vip = resolveTipEntitlements({ role: target.role, plan: target.plan ?? null, staff: input.on || Boolean(target.editor),
        validUntil: target.valid_until ? new Date(target.valid_until as string).toISOString() : null }).isPremium;
      return { ok: true, mod: input.on, vip, badge: input.on ? "mod" : vip ? "vip" : null };
    } catch (error) {
      console.error("PREDYKTOR chat moderator change failed", error);
      return { ok: false, error: "mod_failed" };
    }
  }
}

// Pseudonim (21.12.2026, 20:25): 3–24 znaki, tylko litery A–Z/a–z i cyfry; ustawiany raz, bez zmiany.
export const NICKNAME_PATTERN = /^[A-Za-z0-9]{3,24}$/;

async function translateNew(env: Env): Promise<void> {
  try { console.log(JSON.stringify({ event: "translations", ...await refreshTranslations(env.AI_WRITER, env.NEWS, env.NEON_ADMIN_DATABASE_URL ? neon(env.NEON_ADMIN_DATABASE_URL) as any : null) })); }
  catch (e) { console.error(JSON.stringify({ event: "translations_failed", message: e instanceof Error ? e.message : String(e) })); }
}

export default {
  async fetch(request: Request, env: Env, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
    const response = await handle(request, env, ctx);
    if (response.ok && ctx && touchesTranslations(request.method, new URL(request.url).pathname)) ctx.waitUntil(translateNew(env));
    if (response.ok && ctx && /^\/(?:admin\/)?waitlist$/.test(new URL(request.url).pathname)) ctx.waitUntil(flushWaitlist(env).catch((e) => console.error("waitlist_flush_failed", String(e))));
    return response;
  },
};

async function handle(request: Request, env: Env, context?: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const origins = allowedOrigins(env);

    if (request.method === "OPTIONS") {
      if (origin && !origins.has(origin)) return errorResponse(request, env, 403, "origin_not_allowed", "Origin not allowed");
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }
    if (request.method === "GET" && url.pathname === "/health") {
      return json(request, env, { service: "predyktor-user-api", status: "ok" });
    }
    // Test dostępności z Grafany (co ok. 2,5 min przez całą dobę) sprawdza samo API. Z zapytaniem do Neon baza nigdy
    // by nie zasypiała i zużyłaby miesięczny limit planu Free. Stan bazy bada sonda po każdej partii kursów.
    if (request.method === "GET" && url.pathname === "/history/stats" && request.headers.get("user-agent")?.startsWith("synthetic-monitoring-agent/")) {
      return json(request, env, { service: "predyktor-user-api", status: "ok", probe: true });
    }
    if (origin && !origins.has(origin)) return errorResponse(request, env, 403, "origin_not_allowed", "Origin not allowed");
    if (request.method === "POST" && url.pathname === "/contact") {
      if (!origin) return errorResponse(request, env, 403, "origin_not_allowed", "Origin not allowed");
      try { const out = await contact(env, request.headers.get("cf-connecting-ip") ?? "", await readJson(request)); return json(request, env, out.body, out.status); }
      catch (e) { console.error("contact_failed", String(e)); return errorResponse(request, env, 503, "service_unavailable", "Service unavailable"); }
    }
    // Lista oczekujących (26.12.2026): tylko z naszej strony i tylko do otwarcia; wypisać można się zawsze.
    if (request.method === "POST" && /^\/waitlist(?:\/(?:confirm|leave))?$/.test(url.pathname)) {
      if (!origin) return errorResponse(request, env, 403, "origin_not_allowed", "Origin not allowed");
      try {
        const input = await readJson(request), action = url.pathname.slice(10);
        if (action !== "leave" && !siteClosed(env)) return errorResponse(request, env, 410, "already_open", "Owltips is open");
        const out = action === "confirm" ? await confirmWaitlist(env, input?.token) : action === "leave" ? await leaveWaitlist(env, input?.token) : await joinWaitlist(env, request.headers.get("cf-connecting-ip") ?? "", input);
        return json(request, env, out.body, out.status);
      } catch (e) { console.error("waitlist_failed", String(e)); return errorResponse(request, env, 503, "service_unavailable", "Service unavailable"); }
    }
    const isAdminRoute = url.pathname.startsWith("/admin/");
    if (!["/me", "/settings", "/dashboard", "/tips", "/dropping-odds", "/value", "/odds-votes", "/market-moves", "/alerts/telegram", "/alerts/telegram/link", "/alerts/telegram/test", "/strategy-picks", "/history", "/history/stats", "/news", "/news/post", "/news/feed", "/news/list", "/news/home", "/news/tips", "/news/read", "/news/slugs", "/stats/view", "/stats/time", "/stats/sport", "/community/ranking", "/tip-statistics", "/standings", "/nickname-available", "/referrals", "/referrals/claim"].includes(url.pathname) && !NEWS_COVER_PATH.test(url.pathname) && url.pathname !== "/me/avatar" && !(billingMode(env) !== "off" && isBillingRoute(url.pathname)) && !AVATAR_PATH.test(url.pathname) && !new RegExp("^/tips/[0-9a-f-]{36}/(reaction|vote)$", "i").test(url.pathname) && !isAdminRoute) {
      return errorResponse(request, env, 404, "not_found", "Not found");
    }
    try {
      const expectedBranchId = getExpectedStagingBranchId(env);
      if (expectedBranchId) {
        if (!env.NEON_DATABASE_URL) throw new Error("staging_user_database_missing");
        const expectedEndpointId = env.STAGING_NEON_EXPECTED_ENDPOINT_ID;
        if (!expectedEndpointId || !/^ep-[a-z0-9-]+$/.test(expectedEndpointId)) throw new Error("staging_expected_endpoint_missing_or_invalid");
        await verifyStagingDatabaseConnection(env.NEON_DATABASE_URL, expectedEndpointId, "user_api");
        if (isAdminRoute) {
          if (!env.NEON_ADMIN_DATABASE_URL) throw new Error("staging_admin_database_missing");
          await verifyStagingDatabaseConnection(env.NEON_ADMIN_DATABASE_URL, expectedEndpointId, "admin_api");
        }
      }
    } catch {
      return errorResponse(request, env, 503, "staging_database_identity_unverified", "Database environment or connection identity could not be verified");
    }
    // Do otwarcia platformy (licznik na owltips.app) wszystko poza wyjątkami tylko dla admina i redaktora.
    if (siteClosed(env) && !OPEN_WHEN_CLOSED.test(url.pathname)) {
      let staff = request.method === "GET" && url.pathname.startsWith("/news") && await validPass(request.headers.get("x-owl-gate"), env.GATE_SECRET);
      if (!staff) try { const user = await authenticate(request, env); staff = !!user && await isStaff(neon(env.NEON_DATABASE_URL!), user.id); }
      catch (e) { console.error("site_gate_failed", String(e)); return errorResponse(request, env, 503, "service_unavailable", "Service unavailable"); }
      if (!staff) return errorResponse(request, env, 403, "not_open", "Owltips is not open yet");
    }
    const isAdminUsersRoute = url.pathname === "/admin/users" || /^\/admin\/users\/[0-9a-f-]{36}$/.test(url.pathname);

    // Rejestracja: sprawdzenie, czy pseudonim jest wolny (tylko tak/nie; bez danych kont).
    if (url.pathname === "/nickname-available" && request.method === "GET") {
      const name = String(url.searchParams.get("name") ?? "").trim();
      if (!NICKNAME_PATTERN.test(name)) return json(request, env, { available: false, reason: "invalid" });
      const rows = await neon(env.NEON_DATABASE_URL!)`SELECT app_private.nickname_available(${name}) AS available`;
      const response = json(request, env, { available: Boolean(rows[0]?.available) });
      response.headers.set("cache-control", "no-store");
      return response;
    }

    // 22.12.2026: platforma znów widoczna bez logowania (decyzja właściciela) — historia, newsy i ranking publiczne.

    // Owltips OT-13: the history of settled and withdrawn tips is public (no
    // sign-in), complete (both access tiers, losses included) and read only
    // through the published_tip_history view.
    // Wpis blogowy po adresie (22.12.2026) i jego zdjęcie wyróżniające (tylko własne zdjęcia admina, R2).
    if (url.pathname === "/news/post" && request.method === "GET") {
      if (!env.NEWS) return errorResponse(request, env, 503, "news_not_configured", "News are unavailable");
      const slug = String(url.searchParams.get("slug") ?? "");
      if (!/^[a-z0-9-]{3,90}$/.test(slug)) return errorResponse(request, env, 400, "invalid_slug", "Invalid slug");
      const r = await env.NEWS.publicPost(slug);
      if (!r.ok) return errorResponse(request, env, 404, "not_found", "Post not found");
      // Pod artykułem: najnowsze i podobne. Ich brak nigdy nie zabiera samego artykułu.
      const [post, near, langs] = await Promise.all([localizePost(env.AI_WRITER, url, r.post),
        Promise.resolve(env.NEWS.around?.(r.post)).catch((e: unknown) => { console.warn("news_around_failed", String(e)); return null; }), Promise.resolve(env.NEWS.postLanguages?.(String(r.post.id))).catch(() => null)]);
      const { items } = await localizeNews(env.AI_WRITER, url, { items: [...(near?.latest ?? []), ...(near?.related ?? [])] }), cut = near?.latest.length ?? 0;
      const response = json(request, env, { post, latest: items.slice(0, cut), related: items.slice(cut), langs: langs ?? ["pl"] });
      response.headers.set("cache-control", "public, max-age=60");
      return response;
    }
    if (NEWS_COVER_PATH.test(url.pathname) && request.method === "GET") {
      const obj = await env.PUBLIC_SNAPSHOTS?.get("news/covers/" + url.pathname.split("/").pop());
      if (!obj) return new Response("not found", { status: 404 });
      return new Response(obj.body, { headers: { "content-type": "image/webp", "cache-control": "public, max-age=31536000, immutable", "access-control-allow-origin": "*" } });
    }

    // Awatar: losowa nazwa pliku, znana tylko tam, gdzie widać pseudonim (czat, ranking).
    const avatarFile = request.method === "GET" ? AVATAR_PATH.exec(url.pathname)?.[1] : null;
    if (avatarFile) {
      const obj = await env.PUBLIC_SNAPSHOTS?.get("avatars/" + avatarFile);
      if (!obj) return new Response("not found", { status: 404, headers: { "cache-control": "no-store" } });
      return new Response(obj.body, { headers: { "content-type": avatarFile.endsWith(".webp") ? "image/webp" : "image/jpeg", "x-content-type-options": "nosniff", "cache-control": "public, max-age=604800, immutable", "access-control-allow-origin": "*" } });
    }

    // Informacje prasowe: publiczna lista opublikowanych wpisów (streszczenie admina + link do źródła).
    // Strona główna newsów (25.12.2026): slider, najczęściej czytane, reszta porcjami.
    if (url.pathname === "/news/feed" && request.method === "GET") {
      if (!env.NEWS) return errorResponse(request, env, 503, "news_not_configured", "News are unavailable");
      const before = url.searchParams.get("before"), skip = String(url.searchParams.get("skip") ?? "").split(",").filter((v) => /^[0-9a-z-]{1,64}$/i.test(v)).slice(0, 20);
      if (before && !/^[0-9]{1,15}_[0-9a-z-]{1,64}$/i.test(before)) return errorResponse(request, env, 400, "invalid_cursor", "Invalid cursor");
      const { topics, trending, latest, next } = await env.NEWS.feed(Number(url.searchParams.get("limit") ?? 8), before, skip);
      // Tłumaczenia jednym zapytaniem dla wszystkich sekcji.
      const names = Object.keys(topics), parts: any[][] = [...names.map((k) => topics[k]), trending, latest], { items } = await localizeNews(env.AI_WRITER, url, { items: parts.flat() });
      const out = parts.map((p) => items.splice(0, p.length)), rest = out.pop(), popular = out.pop();
      const response = json(request, env, { topics: Object.fromEntries(names.map((k, i) => [k, out[i]])), trending: popular, latest: rest, next });
      response.headers.set("cache-control", "private, max-age=60");
      return response;
    }
    // Statystyki strony (25.12.2026): bez cookies i bez logowania. Błąd nigdy nie psuje strony, dlatego odpowiedź jest zawsze taka sama.
    if ((url.pathname === "/stats/view" || url.pathname === "/stats/time" || url.pathname === "/stats/sport") && request.method === "POST") {
      if (!origin) return errorResponse(request, env, 403, "origin_not_allowed", "Origin not allowed");
      let view: number | null = null; const input = await readJson(request);
      if (env.SITE_STATS && input) try { if (url.pathname === "/stats/view") view = await recordView(env.SITE_STATS, request, input); else if (url.pathname === "/stats/sport") await recordSport(env.SITE_STATS, input); else await recordTime(env.SITE_STATS, input); } catch (e) { console.warn("site_stats_failed", String(e)); }
      return json(request, env, { view });
    }
    // Strony kategorii i działów (26.12.2026): owltips.app/<język>/news/tennis.
    if (url.pathname === "/news/list" && request.method === "GET") {
      if (!env.NEWS) return errorResponse(request, env, 503, "news_not_configured", "News are unavailable");
      const response = json(request, env, await localizeNews(env.AI_WRITER, url, await env.NEWS.listPage(url.searchParams.get("category"), url.searchParams.get("topic"), Number(url.searchParams.get("page") ?? 1))));
      response.headers.set("cache-control", "public, max-age=60");
      return response;
    }
    // Strona Wiadomości: 3 najnowsze i kafelki działów i dyscyplin (29.12.2026, 9:15).
    if (url.pathname === "/news/home" && request.method === "GET") {
      if (!env.NEWS) return errorResponse(request, env, 503, "news_not_configured", "News are unavailable");
      const { items: top, boxes, page, pages } = await env.NEWS.homePage(Number(url.searchParams.get("page") ?? 1)), names = Object.keys(boxes), parts = [top, ...names.map((k) => boxes[k]!)];
      const { items } = await localizeNews(env.AI_WRITER, url, { items: parts.flat() }); let at = 0; const cut = parts.map((p) => items.slice(at, at += p.length));
      const response = json(request, env, { items: cut[0], boxes: Object.fromEntries(names.map((k, i) => [k, cut[i + 1]])), page, pages });
      response.headers.set("cache-control", "public, max-age=60");
      return response;
    }
    if (url.pathname === "/news/slugs" && request.method === "GET") {
      if (!env.NEWS) return errorResponse(request, env, 503, "news_not_configured", "News are unavailable");
      const response = json(request, env, { posts: (await env.NEWS.slugs()).posts });
      response.headers.set("cache-control", "public, max-age=600");
      return response;
    }
    // Odczyt wpisu: bez logowania. Adres czytelnika służy tylko do pominięcia powtórek w pamięci Workera, nigdzie go nie zapisujemy.
    if (url.pathname === "/news/read" && request.method === "POST") {
      const slug = String((await readJson(request))?.slug ?? "");
      if (!/^[a-z0-9-]{3,90}$/.test(slug)) return errorResponse(request, env, 400, "invalid_slug", "Invalid slug");
      if (env.NEWS && firstRead(request.headers.get("cf-connecting-ip") ?? "", slug)) try { await env.NEWS.countRead(slug); } catch (e) { console.warn("news_read_failed", String(e)); }
      return json(request, env, { ok: true });
    }

    if (url.pathname === "/news" && request.method === "GET") {
      if (!env.NEWS) return errorResponse(request, env, 503, "news_not_configured", "News are unavailable");
      const eventId = url.searchParams.get("event_id");
      const result = await env.NEWS.published(Number(url.searchParams.get("limit") ?? 30),
        eventId && /^[0-9a-f-]{36}$/i.test(eventId) ? eventId : null);
      const response = json(request, env, await localizeNews(env.AI_WRITER, url, result));
      response.headers.set("cache-control", "private, max-age=60");
      return response;
    }

    // Rankingi (24.12.2026): gotowy plik z R2, liczony raz dziennie w standings/build.py (main). Od 25.12.2026, 22:25 znów bez logowania.
    if (url.pathname === "/standings" && request.method === "GET") {
      const id = url.searchParams.get("id") ?? "";
      if (!/^[a-z0-9-]{2,30}$/.test(id)) return errorResponse(request, env, 400, "invalid_standings_id", "Invalid standings id");
      const file = await env.PUBLIC_SNAPSHOTS?.get("standings/" + id + ".json");
      if (!file) return errorResponse(request, env, 404, "standings_not_found", "Standings not found");
      const response = json(request, env, JSON.parse(await file.text()));
      response.headers.set("cache-control", "public, max-age=600");
      return response;
    }

    // Statystyki naszych typów (25.12.2026, 22:25): publiczne, tylko zbiorcze liczby z rozliczonych typów.
    if (url.pathname === "/tip-statistics" && request.method === "GET") {
      const body = await cachedJson(env, "cache/tip-statistics-2.json", async () => tipStatistics(await neon(env.NEON_DATABASE_URL!)`
        SELECT sport, market, result, status, publication_odds, COALESCE(scheduled_at, published_at) AS at FROM public.published_tip_history` as any[]));
      const response = json(request, env, body);
      response.headers.set("cache-control", "public, max-age=300");
      return response;
    }

    // Społeczność: ranking trafności głosujących. Bez e-maili i identyfikatorów kont. Od 25.12.2026, 22:25 widać go bez logowania (czat nadal wymaga konta).
    if (url.pathname === "/community/ranking" && request.method === "GET") {
      const period = url.searchParams.get("period") === "all" ? "all" : "30d";
      const me = request.headers.get("Authorization") ? (await authenticate(request, env).catch(() => null))?.id ?? null : null;
      const load = async () => ({ period, ranking: buildVoteRanking(await neon(env.NEON_DATABASE_URL!)`
        SELECT r.auth_user_id::text, r.display_name, r.hits, r.votes, r.accuracy, a.file AS avatar
        FROM app_private.tip_vote_ranking(${period === "all" ? null : 30}::int, 100) WITH ORDINALITY r
        LEFT JOIN app_private.user_avatars a ON a.auth_user_id = r.auth_user_id ORDER BY r.ordinality` as any[], me) });
      const response = json(request, env, me ? await load() : await cachedJson(env, "cache/vote-ranking-" + period + ".json", load));
      response.headers.set("cache-control", "private, no-store");
      return response;
    }

    if ((url.pathname === "/history" || url.pathname === "/history/stats") && request.method === "GET") {
      // Lista typów tylko dla Premium; same zbiorcze liczby (/history/stats) zostają publiczne (test dostępności w Grafanie).
      if (url.pathname === "/history") {
        const reader = await authenticate(request, env).catch(() => null);
        if (!reader) return errorResponse(request, env, 401, "unauthorized", "Valid sign-in required");
        const readerProfile = await loadProfile(reader, env);
        if (readerProfile.status !== "active") return errorResponse(request, env, 403, "account_unavailable", "Account is not active");
        if (!(await hasPremium(neon(env.NEON_DATABASE_URL!), reader.id, readerProfile.role))) return errorResponse(request, env, 403, "premium_only", "Available in the Premium plan");
      }
      const range = parseHistoryRange(url);
      if (!range) return errorResponse(request, env, 400, "invalid_history_range", "Invalid date range");
      const historySql = neon(env.NEON_DATABASE_URL!);
      if (url.pathname === "/history") {
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 50) || 50));
        const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0) || 0);
        const rows = await historySql`
          SELECT id::text, tip_type, access_tier, status, published_at, event_id::text, scheduled_at,
                 tournament_name, competition_label, surface, player_a, player_b, market, selection_key,
                 selection_label, line_value, publication_odds, odds_source, analysis_text, author, version,
                 result, void_reason, settlement_revision, settled_at, withdrawal_reason, withdrawn_at, sport, match_id::text,
                 (SELECT count(*)::int FROM app_private.published_tip_reactions r WHERE r.tip_id=published_tip_history.id AND r.reaction='up') AS votes_up,
                 (SELECT count(*)::int FROM app_private.published_tip_reactions r WHERE r.tip_id=published_tip_history.id AND r.reaction='down') AS votes_down,
                 (SELECT to_jsonb(tt) FROM app_private.event_tournament(published_tip_history.event_id) tt) AS tournament
          FROM public.published_tip_history
          WHERE published_at >= ${range.from}::timestamptz AND published_at < ${range.to}::timestamptz
          ORDER BY published_at DESC, id LIMIT ${limit} OFFSET ${offset}
        `;
        const response = json(request, env, { from: range.from, to: range.to, limit, offset, tips: booksFor(request) === HOME_COUNTRY ? rows : rows.map((t) => ({ ...t, analysis_text: textWithoutBooks(t.analysis_text) })) });
        response.headers.set("cache-control", "private, max-age=60");
        return response;
      }
      const rows = await historySql`
        SELECT result, status, publication_odds FROM public.published_tip_history
        WHERE published_at >= ${range.from}::timestamptz AND published_at < ${range.to}::timestamptz
      `;
      const response = json(request, env, { from: range.from, to: range.to, ...summariseTipHistory(rows as any[]) });
      response.headers.set("cache-control", "private, max-age=60");
      return response;
    }

    let failureStage = "authenticate";
    try {
      const user = await authenticate(request, env);
      if (!user && billingMode(env) === "admin" && isBillingRoute(url.pathname)) return errorResponse(request, env, 404, "not_found", "Not found"); // gość nie wie o próbie
      if (!user) return errorResponse(request, env, 401, "unauthorized", "Valid sign-in required");
      failureStage = "load_profile";
      const profile = await loadProfile(user, env);
      if (profile.role === "admin") { ADMINS.add(request); SEES_BOOKS.add(request); }
      failureStage = "route";
      if (profile.status !== "active") return errorResponse(request, env, 403, "account_unavailable", "Account is not active");
      if (isAdminRoute && profile.role !== "admin" && !(EDITOR_ROUTE.test(url.pathname) && (await staffRoles(neon(env.NEON_DATABASE_URL!), user.id)).editor)) {
        return errorResponse(request, env, 403, "admin_required", "Administrator access required");
      }
      if (isAdminRoute && !env.NEON_ADMIN_DATABASE_URL) {
        return errorResponse(request, env, 503, "admin_database_not_configured", "Administrator database connection is not configured");
      }
      const sql = neon(isAdminRoute ? env.NEON_ADMIN_DATABASE_URL! : env.NEON_DATABASE_URL!);
      if (PREMIUM_ROUTE.test(url.pathname) && !(await hasPremium(sql, user.id, profile.role))) {
        return errorResponse(request, env, 403, "premium_only", "Available in the Premium plan");
      }

      if (isAdminRoute && isBillingAdminRoute(url.pathname)) {
        return await handleBillingAdmin(request, url, sql as any, {
          json: (body, status = 200) => json(request, env, body, status),
          error: (status, code, message) => errorResponse(request, env, status, code, message),
          readJson: () => readJson(request), userId: user.id, enabled: billingMode(env) !== "off", mode: billingMode(env), xpub: env.BILLING_DEPOSIT_XPUB,
        });
      }

      // Zamówienia Premium w stablecoinach (Etap 10).
      if (isBillingRoute(url.pathname)) {
        return await handleBilling(request, url, sql as any, {
          json: (body, status = 200) => json(request, env, body, status),
          error: (status, code, message) => errorResponse(request, env, status, code, message),
          readJson: () => readJson(request),
          // Próba na produkcji: dla wszystkich poza adminem płatności po prostu nie istnieją.
          userId: user.id, enabled: billingMode(env) === "all" || (billingMode(env) === "admin" && profile.role === "admin"), xpub: env.BILLING_DEPOSIT_XPUB, monitor: env.BILLING_MONITOR,
        });
      }

      // Silnik AI (22.12.2026): szkice analiz typów, ustawienia modelu.
      if (isAdminRoute && isAiAdminRoute(url.pathname)) {
        const handled = await handleAiAdmin(request, url, sql as any, {
          json: (body, status = 200) => json(request, env, body, status),
          error: (status, code, message) => errorResponse(request, env, status, code, message),
          readJson: () => readJson(request),
          bucket: env.PUBLIC_SNAPSHOTS,
          ai: env.AI_WRITER,
          news: env.NEWS,
        });
        if (handled) return handled;
      }

      // Social media: kolejka postów na X (publikacja ręczna).
      if (isAdminRoute && isSocialRoute(url.pathname)) {
        const handled = await handleSocial(request, url, sql as any, {
          json: (body, status = 200) => json(request, env, body, status),
          error: (status, code, message) => errorResponse(request, env, status, code, message),
          readJson: () => readJson(request),
          bucket: env.PUBLIC_SNAPSHOTS,
          ai: env.AI_WRITER,
          news: async () => {
            const posts = await env.NEWS?.publicPosts?.(20) ?? [], en = new Map((await env.AI_WRITER?.translations?.("post", posts.map((p) => String(p.id)), "us") ?? []).map((t) => [t.ref, t.fields]));
            return posts.map((p) => ({ id: String(p.id), slug: String(p.slug), category: p.category ?? null, at: String(p.publish_at ?? p.published_at), en: en.get(String(p.id)) ?? null }));
          },
          drops: async () => {
            const tennis = await readDroppingOddsFromSnapshots(env.PUBLIC_SNAPSHOTS!);
            if (!tennis.ok) throw new Error(tennis.error);
            return [...tennis.events.map((e) => ({ ...e, sport: "tennis" })), ...await readFootballDrops(env.PUBLIC_SNAPSHOTS!), ...await readUsDrops(env.PUBLIC_SNAPSHOTS!)];
          },
        });
        if (handled) return handled;
      }

      // Typy z piłki, NBA, NHL i CS2.
      if (isAdminRoute && isSportTipRoute(url.pathname)) {
        const handled = await handleSportTips(request, url, sql as any, {
          json: (body, status = 200) => json(request, env, body, status),
          error: (status, code, message) => errorResponse(request, env, status, code, message),
          readJson: () => readJson(request),
          userId: user.id,
        });
        if (handled) { if (handled.status === 201) await newTips(env); return handled; }
      }

      // Typy społeczności: próg kciuków i skuteczność.
      if (isAdminRoute && isCommunityRoute(url.pathname)) {
        return await handleCommunity(request, sql as any, { json: (body, status = 200) => json(request, env, body, status), error: (status, code, message) => errorResponse(request, env, status, code, message),
          readJson: () => readJson(request), userId: user.id, promote: () => addCommunity(env) });
      }

      // Silniki predykcji: egzaminy, próba na żywo i włącznik propozycji.
      if (isAdminRoute && isModelRoute(url.pathname)) {
        const handled = await handleModels(request, url, sql as any, { json: (body, status = 200) => json(request, env, body, status), error: (status, code, message) => errorResponse(request, env, status, code, message), readJson: () => readJson(request), userId: user.id });
        if (handled) return handled;
      }
      // Reguły spadków: poczekalnia w panelu (zatwierdź albo odrzuć).
      if (isAdminRoute && isRuleRoute(url.pathname)) {
        const handled = await handleRules(request, url, sql as any, {
          json: (body, status = 200) => json(request, env, body, status),
          error: (status, code, message) => errorResponse(request, env, status, code, message),
          readJson: () => readJson(request),
          bucket: env.PUBLIC_SNAPSHOTS,
          userId: user.id,
          news: env.NEWS,
        });
        // „Policz teraz” odświeża też Value Bets z tych samych kursów.
        if (handled && url.pathname === "/admin/rules/run" && env.PUBLIC_SNAPSHOTS) try { await runLate(sql as any, env.PUBLIC_SNAPSHOTS as any); } catch (e) { console.error(JSON.stringify({ event: "late_odds_failed", message: e instanceof Error ? e.message : String(e) })); }
        if (handled && url.pathname === "/admin/rules/run") try { await runTipEditor(sql as any, env.NEWS); } catch (e) { console.error(JSON.stringify({ event: "tip_editor_failed", message: e instanceof Error ? e.message : String(e) })); }
        if (handled) { if (handled.status === 201) await newTips(env); return handled; }
      }

      // Silnik typów Market-First i ręczne dodawanie typów (panel admina).
      if (isAdminRoute && isPickAdminRoute(url.pathname)) {
        const handled = await handlePickAdmin(request, url, sql as any, {
          json: (body, status = 200) => json(request, env, body, status),
          error: (status, code, message) => errorResponse(request, env, status, code, message),
          readJson: () => readJson(request),
          bucket: env.PUBLIC_SNAPSHOTS,
          userId: user.id,
        });
        if (handled) { if (handled.status === 201) await newTips(env); return handled; }
      }

      if (url.pathname === "/dropping-odds" && request.method === "GET") {
        const entitlement = await entitlementOf(sql, user.id, profile.role);
        if (!env.PUBLIC_SNAPSHOTS) {
          return errorResponse(request, env, 503, "snapshot_storage_not_configured", "Dropping Odds data is unavailable");
        }
        const country = regionOf(request), snapshot = await dropsFor(env.PUBLIC_SNAPSHOTS, country);
        if (!snapshot.ok) return errorResponse(request, env, 503, snapshot.error, "Dropping Odds data is unavailable");
        const top = (e: Record<string, any>) => Number(e.drops[0]?.best_drop?.drop_pct ?? 0);
        const listed = [...snapshot.events].sort((a, b) => top(b) - top(a)), compare = booksFor(request) !== null, all = compare ? dropsWithAverage(listed) : dropsWithoutBooks(listed);
        const limit = entitlement.dailyLimits.dropping_odds;
        const events = await withTournaments(sql, limitDroppingOdds(all as Record<string, any>[], limit));
        const response = json(request, env, { generated_at: snapshot.generated_at, plan: entitlement.plan, limit,
          region: regionOf(request), compare, total_count: all.length, count: events.length, events });
        response.headers.set("cache-control", "private, no-store");
        response.headers.set("vary", "Authorization, Origin");
        return response;
      }

      // Alerty Telegram (@owltipsbot) ma każde konto (właściciel, 28.12.2026). Spadki kursów i typy redakcji wysyła bot tylko do Premium; plan sprawdza przy każdej wysyłce.
      if (url.pathname.startsWith("/alerts/telegram")) {
        if (!env.ALERTS) return errorResponse(request, env, 503, "alerts_not_configured", "Telegram alerts are unavailable");
        const isOwner = profile.role === "admin";
        const { plan, isPremium } = await entitlementOf(sql, user.id, profile.role);
        let body: unknown;
        if (url.pathname === "/alerts/telegram" && request.method === "GET") body = { ...await env.ALERTS.getStatus(user.id), premium: isPremium, min_votes: (await communityRule(sql as any)).min_votes,
          region: alertRegion((await sql`SELECT locale FROM app_private.user_settings WHERE auth_user_id = ${user.id}::uuid`)[0]?.locale, regionOf(request)) };
        else if (url.pathname === "/alerts/telegram/link" && request.method === "POST") {
          const result = await env.ALERTS.createLinkCode(user.id, plan, isOwner);
          if (!result.ok) return errorResponse(request, env, 503, result.error ?? "alerts_link_failed", "Telegram bot is not ready");
          await env.ALERTS.setRegion?.(user.id, regionOf(request), true); const tz = url.searchParams.get("tz"); if (tz && tz !== "auto" && validTimeZone(tz)) await env.ALERTS.setZone?.(user.id, tz, true).catch((e) => console.error("alerts_zone_failed", String(e)));
          body = result;
        } else if (url.pathname === "/alerts/telegram" && request.method === "PATCH") {
          const input = await readJson(request);
          if (!input) return errorResponse(request, env, 400, "invalid_json", "Invalid JSON body");
          body = await env.ALERTS.updatePrefs(user.id, input.prefs ?? {}, plan, isOwner,
            typeof input.active === "boolean" ? input.active : undefined);
        } else if (url.pathname === "/alerts/telegram" && request.method === "DELETE") body = await env.ALERTS.unlink(user.id);
        else if (url.pathname === "/alerts/telegram/test" && request.method === "POST") {
          const result = await env.ALERTS.sendTest(user.id);
          if (!result.ok) return errorResponse(request, env, 409, result.error ?? "alerts_test_failed", "Telegram is not linked");
          body = result;
        } else return errorResponse(request, env, 405, "method_not_allowed", "Method not allowed");
        const response = json(request, env, body);
        response.headers.set("cache-control", "private, no-store");
        return response;
      }

      // Ruch rynku (szacunek z kursów). Zakres jak Dropping Odds: Free 3, Premium pełna lista.
      if (url.pathname === "/market-moves" && request.method === "GET") {
        const entitlement = await entitlementOf(sql, user.id, profile.role);
        if (booksFor(request) !== HOME_COUNTRY) { const response = json(request, env, { generated_at: null, region: regionOf(request), plan: entitlement.plan, limit: entitlement.dailyLimits.dropping_odds, method: "odds_estimate", total_count: 0, count: 0, events: [] }); response.headers.set("cache-control", "private, no-store"); return response; }
        if (!env.PUBLIC_SNAPSHOTS) {
          return errorResponse(request, env, 503, "snapshot_storage_not_configured", "Market move data is unavailable");
        }
        const snapshot = await readMarketMovesFromSnapshots(env.PUBLIC_SNAPSHOTS);
        if (!snapshot.ok) return errorResponse(request, env, 503, snapshot.error, "Market move data is unavailable");
        const limit = entitlement.dailyLimits.dropping_odds;
        const events = limitMarketMoves(snapshot.events, limit);
        const response = json(request, env, { generated_at: snapshot.generated_at, plan: entitlement.plan, limit, method: "odds_estimate",
          total_count: snapshot.events.length, count: events.length, events });
        response.headers.set("cache-control", "private, no-store");
        response.headers.set("vary", "Authorization, Origin");
        return response;
      }

      // Valuebety rynkowe (pełna lista = Premium) + status sekcji modelowej.
      if (url.pathname === "/value" && request.method === "GET") {
        const entitlement = await entitlementOf(sql, user.id, profile.role);
        if (!env.PUBLIC_SNAPSHOTS) {
          return errorResponse(request, env, 503, "snapshot_storage_not_configured", "Value data is unavailable");
        }
        const snapshot = await readMarketValueFromSnapshots(env.PUBLIC_SNAPSHOTS);
        if (!snapshot.ok) return errorResponse(request, env, 503, snapshot.error, "Value data is unavailable");
        // Kraj z własnymi bukmacherami ma osobne listy; kraj bez nich różnicę i najwyższy kurs ze wszystkich firm, bez nazw. Value Bets i porównanie firm na razie tylko dla admina (właściciel, 31.12.2026, 17:38).
        const country = regionOf(request), differences = await edgesFor(env.PUBLIC_SNAPSHOTS, country);
        const limit = entitlement.dailyLimits.value, compare = booksFor(request) !== null, home = country === HOME_COUNTRY, late = compare ? await readLate(env.PUBLIC_SNAPSHOTS, undefined, country!) : { generated_at: null, items: [] };
        const bets = await withTournaments(sql, limitMarketValue(late.items as Record<string, any>[], limit));
        // Domyślny filtr strony to „tylko spóźniony bukmacher”, dlatego te sygnały idą pierwsze.
        const events = await withTournaments(sql, limitMarketValue((home && compare ? snapshot.events : []) as unknown as Record<string, any>[], limit));
        // Market Edge od 28.12.2026 (17:11) dla każdego konta.
        const items = await withTournaments(sql, limitMarketValue((compare ? differences.items : differences.items.map(edgeWithoutBooks)) as Record<string, any>[], limit));
        const response = json(request, env, { generated_at: home || !country ? snapshot.generated_at : differences.generated_at, plan: entitlement.plan, limit, region: country, compare,
          market: { total_count: home && compare ? snapshot.events.length : 0, count: events.length, events }, model: MODEL_VALUE_STATUS,
          differences: { ...differences, total_count: differences.items.length, items },
          // Value Bets (24.12.2026): spóźnieni bukmacherzy; differences to sekcja Market Edge.
          late: { generated_at: late.generated_at, total_count: late.items.length, items: bets } });
        response.headers.set("cache-control", "private, no-store");
        response.headers.set("vary", "Authorization, Origin");
        return response;
      }

      // Kciuki przy kursach (27.12.2026): GET lista, PUT { item, vote: "up"|"down"|null }.
      if (url.pathname === "/odds-votes" && (request.method === "GET" || request.method === "PUT")) {
        if (request.method === "GET") {
          const response = json(request, env, await Promise.all([readOddsVotes(sql as any, user.id), readMyOdds(sql as any, user.id)]).then(([votes, mine]) => ({ votes, mine: booksFor(request) === HOME_COUNTRY ? mine : booksFor(request) ? onlyBooks(mine.map((m) => mineAbroad(m, regionOf(request)!)), regionOf(request)!) : mineWithoutBooks(mine) })));
          response.headers.set("cache-control", "private, no-store"); return response;
        }
        const input = await readJson(request) as Record<string, unknown> | null, section = sectionOf(input?.item), vote = input?.vote;
        if (!section || !(vote === null || vote === "up" || vote === "down")) return errorResponse(request, env, 400, "invalid_vote", "Vote must be up, down or null");
        // Cofnięcie głosu działa też wtedy, gdy pozycja zeszła już z listy („Twoje typy”, 28.12.2026).
        if (vote === null) { const off = await saveOddsVote(sql as any, user.id, { item: input!.item as string }, null); context?.waitUntil(votesChanged(env, off, off.item)); return json(request, env, off); }
        const bucket = env.PUBLIC_SNAPSHOTS; if (!bucket) return errorResponse(request, env, 503, "snapshot_storage_not_configured", "Odds are unavailable");
        const lists: Parameters<typeof findItem>[1] = {};
        if (section === "late" && !booksFor(request)) { /* Value Bets widzi tylko admin: zostaje głos na typ społeczności */ }
        else if (section === "edge") lists.differences = (await edgesFor(bucket, regionOf(request))).items as Record<string, any>[];
        else if (section === "late") lists.late = (await readLate(bucket, undefined, regionOf(request) ?? HOME_COUNTRY)).items as Record<string, any>[];
        else { const found = await dropsFor(bucket, regionOf(request)); lists.drops = found.ok ? found.events : []; }
        const found = findItem(input!.item as string, lists) ?? await findCommunityItem(sql as any, input!.item as string);
        if (!found) return errorResponse(request, env, 404, "item_not_found", "This bet is no longer listed");
        if (!(Date.parse(found.event_start) > Date.now())) return errorResponse(request, env, 409, "voting_closed", "Voting closes when the match starts");
        const saved = await saveOddsVote(sql as any, user.id, found, vote as "up" | "down");
        // Próg sprawdza baza; tu tylko dajemy znać, że głosy się zmieniły. Głosujący nie czeka na dodanie typu.
        context?.waitUntil(votesChanged(env, saved, found.item));
        return json(request, env, saved);
      }

      // OT-01: Zeus strategy picks come from the private bucket, never from a
      // public file. Free sees the earliest STRATEGY_PICKS_FREE_LIMIT, Premium all.
      if (url.pathname === "/strategy-picks" && request.method === "GET") {
        const entitlement = await entitlementOf(sql, user.id, profile.role);
        if (!env.PUBLIC_SNAPSHOTS) {
          return errorResponse(request, env, 503, "snapshot_storage_not_configured", "Strategy picks are unavailable");
        }
        const result = await readStrategyPicks(env.PUBLIC_SNAPSHOTS);
        if (!result.ok) return errorResponse(request, env, 503, result.error, "Strategy picks are unavailable");
        const limit = entitlement.isPremium ? null : STRATEGY_PICKS_FREE_LIMIT;
        const picks = limitStrategyPicks(result.picks, limit);
        const response = json(request, env, {
          generated_at: result.generated_at, plan: entitlement.plan, limit,
          total_count: result.picks.length, count: picks.length,
          allocations: Object.fromEntries(picks.map((pick) => [pick.id, pick.allocation])),
        });
        response.headers.set("cache-control", "private, no-store");
        response.headers.set("vary", "Authorization, Origin");
        return response;
      }

      // Typy do artykułu: same numery i powód; kartę rysuje strona z listy /tips, którą Premium i tak ma.
      if (url.pathname === "/news/tips" && request.method === "GET") {
        const slug = String(url.searchParams.get("slug") ?? "");
        if (!env.NEWS || !/^[a-z0-9-]{3,90}$/.test(slug)) return errorResponse(request, env, 400, "invalid_slug", "Invalid slug");
        const found = await env.NEWS.publicPost(slug); if (!found.ok) return errorResponse(request, env, 404, "not_found", "Post not found");
        const rows = await sql`SELECT p.id::text, p.event_id::text, COALESCE(sm.sport,'tennis') AS sport, COALESCE(pa.display_name,sm.home,'') AS home, COALESCE(pb.display_name,sm.away,'') AS away,
            p.market_key, p.selection_key, p.publication_snapshot->>'selection_label' AS label
          FROM public.published_tips p LEFT JOIN public.tennis_events e ON e.id=p.event_id LEFT JOIN public.tennis_players pa ON pa.id=e.player_a_id LEFT JOIN public.tennis_players pb ON pb.id=e.player_b_id LEFT JOIN public.sport_matches sm ON sm.id=p.match_id
          WHERE p.status='published' AND p.tip_type <> 'strategic_value' AND p.publication_snapshot->>'source' IS DISTINCT FROM 'community' AND COALESCE(e.scheduled_at,sm.start_at) > now() ORDER BY COALESCE(e.scheduled_at,sm.start_at), p.id LIMIT 200` as TipRow[];
        const p = found.post, response = json(request, env, { tips: matchTips({ title: p.title, lead: p.lead ?? "", body: p.body_md ?? "", tags: p.tags ?? [], category: p.category ?? null, event_id: p.event_id ?? null }, rows) });
        response.headers.set("cache-control", "private, no-store");
        return response;
      }

      // Dashboard (właściciel, 28.12.2026, 09:32): typ dnia i kalendarz wyników w strefie czasowej czytelnika. Konto Free dostaje tylko zbiorcze liczby, bez typu dnia.
      if (url.pathname === "/dashboard" && request.method === "GET") {
        const tz = url.searchParams.get("tz") ?? "Europe/Warsaw"; if (tz === "auto" || !validTimeZone(tz)) return errorResponse(request, env, 400, "invalid_time_zone", "Invalid time zone");
        if (url.searchParams.has("tz") && env.ALERTS?.setZone) context?.waitUntil(env.ALERTS.setZone(user.id, tz).catch((e) => console.error("alerts_zone_failed", String(e))));
        // Kalendarz miesiąca (28.12.2026, 18:01): dzień → [trafione, nietrafione, zwroty], osobno redakcja i społeczność. Same liczby, więc dla każdego konta.
        const wanted = url.searchParams.get("month"); if (wanted !== null && !/^20\d\d-(0[1-9]|1[0-2])$/.test(wanted)) return errorResponse(request, env, 400, "invalid_month", "Month must be YYYY-MM");
        const calendar = async () => {
          const rows = await sql`
            SELECT side, to_char(at, 'YYYY-MM-DD') AS day, count(*) FILTER (WHERE result='won')::int AS won, count(*) FILTER (WHERE result='lost')::int AS lost, count(*) FILTER (WHERE result='void')::int AS void
            FROM (SELECT 'ours' AS side, scheduled_at AT TIME ZONE ${tz}::text AS at, result, status FROM public.published_tip_history
              UNION ALL SELECT 'theirs', scheduled_at AT TIME ZONE ${tz}::text, result, status FROM public.community_tip_history) t
            WHERE status='settled' AND result IN ('won','lost','void') AND to_char(at, 'YYYY-MM') = COALESCE(${wanted}::text, to_char(now() AT TIME ZONE ${tz}::text, 'YYYY-MM'))
            GROUP BY 1, 2 ORDER BY 2, 1` as Record<string, any>[];
          const of = (side: string) => Object.fromEntries(rows.filter((x) => x.side === side).map((x) => [x.day, [Number(x.won), Number(x.lost), Number(x.void)]]));
          return { ours: of("ours"), theirs: of("theirs") };
        };
        if (wanted !== null) { const response = json(request, env, { calendar: { key: wanted, ...await calendar() } }); response.headers.set("cache-control", "private, no-store"); return response; }
        const { isPremium } = await entitlementOf(sql, user.id, profile.role);
        const [today, days, months, mine] = await Promise.all([
          isPremium ? sql`
            SELECT p.id::text, COALESCE(e.scheduled_at,sm.start_at) AS scheduled_at, (COALESCE(e.scheduled_at,sm.start_at) AT TIME ZONE ${tz}::text)::date = (now() AT TIME ZONE ${tz}::text)::date AS today,
                   count(r.*) FILTER (WHERE r.reaction='up')::int AS up, count(r.*) FILTER (WHERE r.reaction='down')::int AS down,
                   (SELECT h.result FROM public.published_tip_history h WHERE h.id=p.id) AS result
            FROM public.published_tips p
            LEFT JOIN public.tennis_events e ON e.id=p.event_id
            LEFT JOIN public.sport_matches sm ON sm.id=p.match_id
            LEFT JOIN app_private.published_tip_reactions r ON r.tip_id=p.id
            WHERE p.status IN ('published','settled') AND p.tip_type <> 'strategic_value' AND p.publication_snapshot->>'source' IS DISTINCT FROM 'community'
              AND (COALESCE(e.scheduled_at,sm.start_at) AT TIME ZONE ${tz}::text)::date BETWEEN (now() AT TIME ZONE ${tz}::text)::date AND (now() AT TIME ZONE ${tz}::text)::date + 14
              AND NOT (p.status='published' AND p.publication_snapshot->>'source'='drop_rules'
                AND EXISTS (SELECT 1 FROM app_private.rule_proposals rp WHERE rp.tip_id=p.id AND rp.lapsed_at IS NOT NULL))
            GROUP BY p.id, e.scheduled_at, sm.start_at` : [],
          calendar(),
          sql`SELECT DISTINCT to_char(scheduled_at AT TIME ZONE ${tz}::text, 'YYYY-MM') AS key FROM public.published_tip_history WHERE scheduled_at <= now()
              UNION SELECT to_char(scheduled_at AT TIME ZONE ${tz}::text, 'YYYY-MM') FROM public.community_tip_history WHERE scheduled_at <= now()
              UNION SELECT to_char(now() AT TIME ZONE ${tz}::text, 'YYYY-MM') ORDER BY 1 DESC LIMIT 60`,
          // Moje statystyki (28.12.2026, 12:05): wszystkie kciuki tej osoby, także z Market Edge, Value Bets i Dropping odds. Same liczby, więc także dla konta Free.
          sql`SELECT sport, vote, start_at, result FROM app_private.vote_results_sport(${user.id}::uuid)`,
        ]) as [(TipOfDayRow & { today: boolean })[], Awaited<ReturnType<typeof calendar>>, { key: string }[], VoteRow[]];
        // Bez typu na dziś: najlepiej oceniany z najbliższych, żeby kafelek nie był pusty, gdy w Typach coś jest (12:05).
        const pick = tipOfTheDay(today.filter((t) => t.today)) ?? tipOfTheDay(today.filter((t) => !t.today));
        const response = json(request, env, { premium: isPremium, tip: pick && { id: pick.id, score: pick.up - pick.down, up: pick.up, down: pick.down, result: pick.result },
          mine: voteStats(mine, tz),
          months: months.map((m) => m.key), calendar: { key: months[0]?.key ?? null, ...days } });
        response.headers.set("cache-control", "private, no-store");
        return response;
      }

      if (url.pathname === "/tips" && request.method === "GET") {
        const entitlement = await entitlementOf(sql, user.id, profile.role);
        const requestedType = url.searchParams.get("type");
        if (requestedType && !["standard","value","strategic_value","dropping_odds"].includes(requestedType)) {
          return errorResponse(request, env, 400, "invalid_tip_type", "Invalid tip category");
        }
        const requestedLimit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 30) || 30));
        const rows = await sql`
          WITH top_voters AS (
            SELECT auth_user_id FROM app_private.tip_vote_ranking(30, ${USERS_CHOICE_TOP})
          ), visible AS (
            SELECT p.*, p.publication_snapshot->>'vote_item' AS vote_item FROM public.published_tips p
            WHERE p.status IN ('published','settled') AND p.tip_type <> 'strategic_value'
              AND (${requestedType ?? null}::text IS NULL OR p.tip_type=${requestedType ?? null})
              -- Typy redakcji są w Premium, typy społeczności widzi każde konto (właściciel, 28.12.2026, 17:11).
              AND (${entitlement.isPremium} OR p.publication_snapshot->>'source'='community')
              -- Typ z reguły jest na liście, dopóki spełnia warunki; po meczu i tak trafia rozliczony do Historii.
              AND NOT (p.status='published' AND p.publication_snapshot->>'source'='drop_rules'
                AND EXISTS (SELECT 1 FROM app_private.rule_proposals rp WHERE rp.tip_id=p.id AND rp.lapsed_at IS NOT NULL))
          )
          SELECT p.id::text,p.event_id::text,p.match_id::text,
                 (SELECT u.display_name FROM app_private.user_profiles u WHERE u.auth_user_id=p.created_by) AS author,p.source_model_family,p.source_prediction_ref,
                 p.tip_type,p.market_key,p.selection_key,p.line_value,p.status,p.access_tier,
                 p.publication_snapshot,p.analysis_text,p.published_at,p.created_at,
                 COALESCE(sm.sport,'tennis') AS sport,COALESCE(e.scheduled_at,sm.start_at) AS scheduled_at,
                 COALESCE(e.tournament_name,sm.league) AS tournament_name,e.competition_label,e.surface,
                 sm.home_key,sm.away_key,COALESCE(pa.display_name,sm.home) AS player_a,pa.country_code AS player_a_country,
                 COALESCE(pb.display_name,sm.away) AS player_b,pb.country_code AS player_b_country,
                 -- Typ społeczności ma głosy swojej pozycji z Market Edge, Value Bets albo Dropping odds.
                 CASE WHEN p.vote_item IS NULL THEN (SELECT count(*)::int FROM app_private.published_tip_reactions r WHERE r.tip_id=p.id AND r.reaction='up')
                   ELSE (SELECT count(*)::int FROM app_private.odds_votes o WHERE o.item=p.vote_item AND o.vote='up') END AS votes_up,
                 CASE WHEN p.vote_item IS NULL THEN (SELECT count(*)::int FROM app_private.published_tip_reactions r WHERE r.tip_id=p.id AND r.reaction='down')
                   ELSE (SELECT count(*)::int FROM app_private.odds_votes o WHERE o.item=p.vote_item AND o.vote='down') END AS votes_down,
                 CASE WHEN p.vote_item IS NULL THEN (SELECT r.reaction FROM app_private.published_tip_reactions r
                   WHERE r.tip_id=p.id AND r.auth_user_id=${user.id}::uuid)
                   ELSE (SELECT o.vote FROM app_private.odds_votes o WHERE o.item=p.vote_item AND o.auth_user_id=${user.id}::uuid) END AS my_vote,
                 (SELECT count(*)::int FROM app_private.published_tip_reactions r
                   JOIN top_voters t ON t.auth_user_id=r.auth_user_id
                   WHERE r.tip_id=p.id AND r.reaction='up') AS top_voters_up,
                 (COALESCE(e.scheduled_at,sm.start_at) > now()) AS voting_open,
                 -- Predykcja modelu dla meczu typu (także typów dodanych ręcznie): najnowsza ML v2, inaczej ML v1.
                 (SELECT json_build_object('family',mp.model_family,'version',mp.model_version,'a',mp.probability_a,'b',mp.probability_b,'predicted_at',mp.predicted_at)
                    FROM public.ml_v2_predictions mp WHERE mp.event_id=p.event_id
                    ORDER BY (mp.model_family='ml_v2') DESC, mp.predicted_at DESC LIMIT 1) AS model_prediction,
                 (SELECT to_jsonb(tt) FROM app_private.event_tournament(p.event_id) tt) AS tournament
          FROM visible p
          LEFT JOIN public.tennis_events e ON e.id=p.event_id
          LEFT JOIN public.tennis_players pa ON pa.id=e.player_a_id
          LEFT JOIN public.tennis_players pb ON pb.id=e.player_b_id
          LEFT JOIN public.sport_matches sm ON sm.id=p.match_id
          ORDER BY p.published_at DESC,p.id LIMIT ${requestedLimit}
        `;
        // UI v3: kursy wszystkich bukmacherów dla rynku i selekcji typu (z katalogu R2).
        let catalogue = new Map<string, Record<string, any>>();
        if (rows.length && env.PUBLIC_SNAPSHOTS) {
          try { catalogue = await readCatalogueEvents(env.PUBLIC_SNAPSHOTS); } catch (error) { console.error("PREDYKTOR tip odds catalogue failed", error); }
        }
        const country = regionOf(request), local = country && country !== HOME_COUNTRY && env.PUBLIC_SNAPSHOTS ? await readLiveTipOdds(env.PUBLIC_SNAPSHOTS, undefined, country).catch(() => ({} as Record<string, any>)) : null;
        const live = rows.some((r: any) => r.match_id) && env.PUBLIC_SNAPSHOTS ? await readLiveTipOdds(env.PUBLIC_SNAPSHOTS).catch(() => ({} as Record<string, any>)) : {} as Record<string, any>;
        const adminSql = () => env.NEON_ADMIN_DATABASE_URL ? neon(env.NEON_ADMIN_DATABASE_URL) as any : null, missed = (error: unknown) => { console.error("added_tip_data_failed", String(error)); return {} as Record<string, Record<string, any>>; };
        const [added, foreseen] = env.PUBLIC_SNAPSHOTS ? await Promise.all([addedStats(env.PUBLIC_SNAPSHOTS as any, rows, adminSql).catch(missed), addedPredictions(env.PUBLIC_SNAPSHOTS as any, rows, adminSql).catch(missed)]) : [{}, {}] as Record<string, Record<string, any>>[];
        const tips = rows.map((row: Record<string, any>) => {
          const snapshot = row.publication_snapshot && typeof row.publication_snapshot === "object"
            ? { ...row.publication_snapshot } : {};
          if (added![row.id]) snapshot.statistics ??= added![row.id];
          if (foreseen![row.id]) snapshot.model_event ??= foreseen![row.id];
          // Starsze typy bez zamrożonych statystyk: dane meczu z bieżącego katalogu (pipeline).
          if (!snapshot.statistics) {
            const live = tipStatisticsFromEvent(catalogue.get(String(row.event_id)));
            if (live) snapshot.statistics = live;
          }
          if (!entitlement.canViewStatistics) delete snapshot.statistics;
          delete snapshot.ai_analysis;
          // OT-14: the author's analysis belongs to the tip and is shown with it;
          // AI analysis stays hidden until validated.
          const { analysis_text: analysisText, home_key: _home, away_key: _away, ...rest } = row;
          return { ...rest, community: snapshot.source === COMMUNITY, publication_snapshot: snapshot, analysis: analysisText ?? null,
            statistics_available: entitlement.canViewStatistics,
            market_odds: row.match_id ? live[row.id] ?? frozenOdds(snapshot, row.market_key, row.line_value)
              : buildTipOdds(catalogue.get(String(row.event_id)), row.market_key, row.selection_key, row.line_value)
                ?? (Array.isArray(snapshot.books) && snapshot.books.length ? frozenOdds(snapshot, row.market_key, row.line_value) : null),
            ...tipVoteFields(row) };
        });
        // Najwyższy kurs liczymy przed ukryciem szczegółów, bo konto Free nie dostaje listy kursów.
        const abroad = (t: any) => tipAbroad(t, t.status === "published" ? local?.[t.id] : null, country!);
        // Bez nazwy firmy (każdy poza adminem) zostaje najwyższy kurs: od firm z tego kraju, a gdy ich nie ma, ze wszystkich firm w bazie.
        const everywhere = env.PUBLIC_SNAPSHOTS && country !== HOME_COUNTRY ? await Promise.all(ABROAD.map((c) => readLiveTipOdds(env.PUBLIC_SNAPSHOTS!, undefined, c).catch(() => ({} as Record<string, any>)))) : [];
        const top = (t: any) => { const own = country === HOME_COUNTRY ? t.market_odds : local?.[t.id]; return (own ? referenceOdds(own) : null) ?? referenceOdds(t.market_odds, ...(t.status === "published" ? everywhere.map((e) => e[t.id]) : [])); };
        const plain = !booksFor(request), priced = plain || country !== HOME_COUNTRY ? tips.map((t) => ({ ...t, reference_odds: top(t) })) : tips;
        const shown = entitlement.isPremium ? priced : priced.map(withoutDetails);
        const [listed, community] = await Promise.all([localizeTips(env.AI_WRITER, url, shown as any), communityStats(sql as any)]);
        const recent = env.PUBLIC_SNAPSHOTS && listed.some((t: any) => t.publication_snapshot?.statistics?.players) ? await readRecentMinutes(env.PUBLIC_SNAPSHOTS as any).catch((error) => { console.error("recent_minutes_failed", String(error)); return null; }) : null;
        return json(request, env, { tips: listed.map((t: any) => withWeekMinutes(t, recent)).map((t: any) => plain ? tipWithoutBooks(t, country === HOME_COUNTRY) : country === HOME_COUNTRY ? t : abroad(t)), community, entitlements: {
          plan: entitlement.plan, statistics: entitlement.canViewStatistics,
          daily_limits: entitlement.dailyLimits,
        }});
      }

      // Etap 14: PUT /tips/:id/vote {"vote":"up"|"down"}, DELETE /tips/:id/vote.
      // Dawne /reaction (Like) = kciuk w górę — zgodność z wersją klasyczną.
      const tipVote = url.pathname.match(/^\/tips\/([0-9a-f-]{36})\/(reaction|vote)$/i);
      const legacyReaction = tipVote?.[2].toLowerCase() === "reaction";
      if (tipVote && (legacyReaction ? ["POST","DELETE"] : ["PUT","DELETE"]).includes(request.method)) {
        const tipId = tipVote[1];
        let vote: Vote | null = null;
        if (request.method !== "DELETE") {
          vote = legacyReaction ? "up" : parseVote(await readJson(request));
          if (!vote) return errorResponse(request, env, 400, "invalid_vote", "Vote must be up or down");
        }
        const eligible = await sql`
          SELECT p.id FROM public.published_tips p
          WHERE p.id=${tipId}::uuid AND p.status IN ('published','settled') AND p.tip_type <> 'strategic_value'
            AND p.publication_snapshot->>'source' IS DISTINCT FROM 'community'
          LIMIT 1
        `;
        if (!eligible.length) return errorResponse(request, env, 404, "tip_not_found", "Tip is not available");
        try {
          if (vote === null) {
            await sql`
              DELETE FROM app_private.published_tip_reactions
              WHERE tip_id=${tipId}::uuid AND auth_user_id=${user.id}::uuid
            `;
          } else {
            await sql`
              INSERT INTO app_private.published_tip_reactions (tip_id,auth_user_id,reaction)
              VALUES (${tipId}::uuid,${user.id}::uuid,${vote})
              ON CONFLICT (tip_id,auth_user_id) DO UPDATE SET reaction=EXCLUDED.reaction
              WHERE app_private.published_tip_reactions.reaction IS DISTINCT FROM EXCLUDED.reaction
            `;
          }
        } catch (error) {
          if (isVotingClosedError(error)) return errorResponse(request, env, 409, "voting_closed", "Voting closes when the match starts");
          throw error;
        }
        const counts = await sql`
          SELECT count(*) FILTER (WHERE reaction='up')::int AS votes_up,
                 count(*) FILTER (WHERE reaction='down')::int AS votes_down
          FROM app_private.published_tip_reactions WHERE tip_id=${tipId}::uuid
        `;
        const up = Number(counts[0]?.votes_up ?? 0), down = Number(counts[0]?.votes_down ?? 0);
        context?.waitUntil(votesChanged(env, { votes_up: up, votes_down: down }));
        return json(request, env, { tip_id: tipId, my_vote: vote, votes_up: up, votes_down: down,
          liked: vote === "up", like_count: up });
      }

      if (url.pathname === "/admin/tips/predictions" && request.method === "GET") {
        const eventId = url.searchParams.get("event_id") ?? "";
        const family = url.searchParams.get("family") ?? "";
        if (!UUID_PATTERN.test(eventId) || !["ml_v1","ml_v2"].includes(family)) {
          return errorResponse(request, env, 400, "invalid_prediction_query", "A valid event_id and ML family are required");
        }
        const rows = family === "ml_v1" ? await sql`
          SELECT p.id::text AS source_prediction_ref,'ml_v1'::text AS source_model_family,
                 p.player_a,p.player_b,p.tourney_name,p.surface,p.kickoff_utc AS scheduled_at,
                 p.odds_a::double precision AS odds_a,p.odds_b::double precision AS odds_b,
                 p.model_probability_a,p.model_probability_b,p.market_probability_a,p.market_probability_b,
                 p.edge_a,p.edge_b,p.market_favorite_side,p.model_favorite_side,
                 p.market_analysis,p.features,p.status,p.winner_name,p.winner_side,p.score_raw
          FROM public.predictions p
          JOIN public.prediction_event_locks l ON l.prediction_id=p.id
          WHERE l.canonical_event_id=${eventId}::uuid
          ORDER BY p.id DESC LIMIT 20
        ` : await sql`
          SELECT p.id::text AS source_prediction_ref,p.model_family AS source_model_family,
                 p.model_version,p.segment,p.predicted_at,p.scheduled_at,
                 pa.display_name AS player_a,pb.display_name AS player_b,
                 e.tournament_name,e.competition_label,e.surface,
                 p.odds_a::double precision AS odds_a,p.odds_b::double precision AS odds_b,
                 p.probability_a AS model_probability_a,p.probability_b AS model_probability_b,
                 p.odds_snapshot,p.feature_snapshot,p.odds_provider,p.odds_market_id,
                 p.odds_observed_at,p.odds_are_verified_prematch,
                 s.settlement_status,s.result_type,s.winner_side,s.score_raw
          FROM public.ml_v2_predictions p
          JOIN public.tennis_events e ON e.id=p.event_id
          JOIN public.tennis_players pa ON pa.id=e.player_a_id
          JOIN public.tennis_players pb ON pb.id=e.player_b_id
          LEFT JOIN public.ml_v2_prediction_settlements s ON s.prediction_id=p.id
          WHERE p.event_id=${eventId}::uuid AND p.model_family=${family}
          ORDER BY p.predicted_at DESC,p.id DESC LIMIT 20
        `;
        return json(request, env, { predictions: rows });
      }

      if (url.pathname === "/admin/tips/events" && request.method === "GET") {
        const query = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
        if (query.length > 0 && query.length < 2) {
          return errorResponse(request, env, 400, "query_too_short", "Search query must contain at least 2 characters");
        }
        const pattern = query ? "%" + query + "%" : null;
        const rows = await sql`
          SELECT e.id::text AS event_id,e.scheduled_at,e.tournament_name,e.competition_label,e.surface,
                 pa.display_name AS player_a,pa.country_code AS player_a_country,
                 pb.display_name AS player_b,pb.country_code AS player_b_country
          FROM public.tennis_events e
          JOIN public.tennis_players pa ON pa.id=e.player_a_id
          JOIN public.tennis_players pb ON pb.id=e.player_b_id
          WHERE e.scheduled_at > now()  -- 23.12.2026: tylko mecze, które się jeszcze nie zaczęły
            AND e.scheduled_at < now() + interval '90 days'
            AND (
              ${pattern}::text IS NULL
              OR pa.display_name ILIKE ${pattern}
              OR pb.display_name ILIKE ${pattern}
              OR COALESCE(e.tournament_name,e.competition_label,'') ILIKE ${pattern}
            )
          ORDER BY e.scheduled_at ASC,e.id
          LIMIT 100
        `;
        return json(request, env, { events: rows });
      }

      if (url.pathname === "/admin/tips" && request.method === "GET") {
        const status = url.searchParams.get("status");
        if (status && !["draft","published","settled","void","withdrawn","all"].includes(status)) {
          return errorResponse(request, env, 400, "invalid_tip_status", "Invalid tip status");
        }
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 100) || 100));
        const rows = await sql`
          SELECT p.id::text,p.event_id::text,p.match_id::text,p.source_model_family,p.source_prediction_ref,
                 p.tip_type,p.market_key,p.selection_key,p.line_value,p.status,p.access_tier,
                 p.publication_snapshot,p.analysis_text,p.analysis_metadata,p.published_at,p.created_at,p.updated_at,
                 COALESCE(sm.sport,'tennis') AS sport,COALESCE(e.scheduled_at,sm.start_at) AS scheduled_at,
                 COALESCE(e.tournament_name,sm.league) AS tournament_name,e.competition_label,e.surface,
                 COALESCE(pa.display_name,sm.home) AS player_a,COALESCE(pb.display_name,sm.away) AS player_b,
                 latest.result AS settlement_result,latest.revision AS settlement_revision,
                 latest.official_result AS settlement_official_result,latest.source AS settlement_source,
                 latest.settled_at
          FROM public.published_tips p
          LEFT JOIN public.tennis_events e ON e.id=p.event_id
          LEFT JOIN public.tennis_players pa ON pa.id=e.player_a_id
          LEFT JOIN public.tennis_players pb ON pb.id=e.player_b_id
          LEFT JOIN public.sport_matches sm ON sm.id=p.match_id
          LEFT JOIN LATERAL (
            SELECT s.result,s.revision,s.official_result,s.source,s.settled_at
            FROM public.published_tip_settlements s
            WHERE s.tip_id=p.id ORDER BY s.revision DESC LIMIT 1
          ) latest ON true
          WHERE ${status ?? "all"}::text='all' OR p.status=${status ?? "all"}
          ORDER BY p.created_at DESC,p.id DESC LIMIT ${limit}
        `;
        return json(request, env, { tips: rows });
      }

      if (url.pathname === "/admin/tips" && request.method === "POST") {
        const body = await readJson(request);
        // Owltips: Strategic Value is not offered and Value tips wait for an
        // approved methodology (docs/owltips/02). ENABLE_VALUE_TIPS lifts the
        // Value block once the owner approves it.
        if (body?.tip_type === "strategic_value"
          || (body?.tip_type === "value" && env.ENABLE_VALUE_TIPS !== "true")) {
          return errorResponse(request, env, 422, "tip_type_not_offered", "This tip category is not offered yet");
        }
        const allowed = ["event_id","source_model_family","source_prediction_ref","tip_type",
          "market_key","selection_key","line_value","access_tier","publication_snapshot",
          "analysis_text","analysis_metadata","idempotency_key"];
        if (!body || Object.keys(body).some((key) => !allowed.includes(key))
          || typeof body.event_id !== "string" || !UUID_PATTERN.test(body.event_id)
          || !["ml_v1","ml_v2","manual","external"].includes(String(body.source_model_family))
          || (["ml_v1","ml_v2"].includes(String(body.source_model_family)) && !validString(body.source_prediction_ref,180))
          || !["standard","value","strategic_value","dropping_odds"].includes(String(body.tip_type))
          || !validString(body.market_key,100) || !validString(body.selection_key,160)
          || !["free","premium"].includes(String(body.access_tier))
          || !validString(body.idempotency_key,180)
          || (body.source_prediction_ref !== undefined && body.source_prediction_ref !== null
              && !validString(body.source_prediction_ref,180))
          || (body.line_value !== undefined && body.line_value !== null
              && (typeof body.line_value !== "number" || !Number.isFinite(body.line_value)))
          || (body.publication_snapshot !== undefined
              && (!body.publication_snapshot || typeof body.publication_snapshot !== "object" || Array.isArray(body.publication_snapshot)))
          || (body.analysis_metadata !== undefined
              && (!body.analysis_metadata || typeof body.analysis_metadata !== "object" || Array.isArray(body.analysis_metadata)))
          || (body.analysis_text !== undefined && body.analysis_text !== null && typeof body.analysis_text !== "string")) {
          return errorResponse(request, env, 400, "invalid_tip", "Invalid published tip payload");
        }
        // 23.12.2026: nie publikujemy typów na mecze, które już się zaczęły (lub których nie ma w bazie).
        const eventRows = await sql`SELECT (scheduled_at > now()) AS upcoming FROM public.tennis_events WHERE id = ${body.event_id}::uuid` as Array<{ upcoming: boolean }>;
        if (!eventRows.length) return errorResponse(request, env, 404, "event_not_found", "The match does not exist");
        if (!eventRows[0].upcoming) return errorResponse(request, env, 409, "match_started", "The match has already started");
        if (body.source_model_family === "ml_v1" || body.source_model_family === "ml_v2") {
          // Compare as text to support bigint (ML v1) and UUID (ML v2) identifiers.
          const sourceRows = body.source_model_family === "ml_v1"
            ? await sql`SELECT id::text FROM public.predictions WHERE id::text = ${body.source_prediction_ref} LIMIT 1`
            : await sql`SELECT id::text FROM public.ml_v2_predictions WHERE id::text = ${body.source_prediction_ref} LIMIT 1`;
          if (!sourceRows.length) {
            return errorResponse(request, env, 400, "source_prediction_not_found",
              "The referenced model prediction does not exist");
          }
        }

        // H2H i statystyki zamrażane przy publikacji — tak samo dla typów ręcznych i z silnika.
        const publicationSnapshot = await withTipStatistics(env.PUBLIC_SNAPSHOTS, body.event_id,
          { ...((body.publication_snapshot as Record<string, any>) ?? {}) });
        const rows = await sql`
          WITH inserted AS (
            INSERT INTO public.published_tips (
              event_id,source_model_family,source_prediction_ref,tip_type,market_key,selection_key,
              line_value,access_tier,publication_snapshot,analysis_text,analysis_metadata,
              idempotency_key,created_by
            )
            VALUES (
              ${body.event_id}::uuid,${String(body.source_model_family)},${body.source_prediction_ref ?? null},
              ${String(body.tip_type)},${body.market_key},${body.selection_key},
              ${body.line_value ?? null},${String(body.access_tier)},
              ${JSON.stringify(publicationSnapshot)}::jsonb,
              ${typeof body.analysis_text === "string" ? body.analysis_text.slice(0,4000) : null},
              ${JSON.stringify(body.analysis_metadata ?? {})}::jsonb,
              ${body.idempotency_key},${user.id}::uuid
            )
            ON CONFLICT (idempotency_key) DO NOTHING
            RETURNING id::text,status,tip_type,created_at
          ), audited AS (
            INSERT INTO public.published_tip_audit(tip_id,actor_user_id,action,after_state)
            SELECT id::uuid,${user.id}::uuid,'created',
              jsonb_build_object('status','draft','tip_type',tip_type)
            FROM inserted RETURNING tip_id
          )
          SELECT inserted.* FROM inserted JOIN audited ON audited.tip_id=inserted.id::uuid
        `;
        if (!rows.length) {
          const existing = await sql`
            SELECT id::text,status,tip_type,created_at FROM public.published_tips
            WHERE idempotency_key=${body.idempotency_key} LIMIT 1
          `;
          return json(request, env, { tip: existing[0] ?? null, duplicate: true }, 200);
        }
        return json(request, env, { tip: rows[0], duplicate: false }, 201);
      }

      // Szkic typu: poprawka analizy przed publikacją (25.12.2026). Opublikowany typ zmienia tylko /correction, z dziennikiem.
      const editDraft = url.pathname.match(/^\/admin\/tips\/([0-9a-f-]{36})$/i);
      if (editDraft && request.method === "PATCH") {
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => key !== "analysis_text") || typeof body.analysis_text !== "string" || body.analysis_text.length > 4000) return errorResponse(request, env, 400, "invalid_tip", "Body must be {analysis_text}");
        const rows = await sql`UPDATE public.published_tips SET analysis_text=${body.analysis_text.trim() || null},updated_at=now() WHERE id=${editDraft[1]}::uuid AND status='draft' RETURNING id::text,status`;
        return rows.length ? json(request, env, { tip: rows[0] }) : errorResponse(request, env, 409, "tip_not_draft", "Only a draft can be edited");
      }

      const publishTip = url.pathname.match(/^\/admin\/tips\/([0-9a-f-]{36})\/publish$/i);
      if (publishTip && request.method === "POST") {
        const tipId = publishTip[1];
        let rows: Record<string, any>[];
        try {
          rows = await sql`
            WITH updated AS (
              UPDATE public.published_tips
              SET status='published',published_at=COALESCE(published_at,now()),updated_at=now()
              WHERE id=${tipId}::uuid AND status='draft' AND tip_type <> 'strategic_value'
                AND (tip_type <> 'value' OR ${env.ENABLE_VALUE_TIPS === "true"})
              RETURNING id::text,status,published_at,tip_type,access_tier
            ), audited AS (
              INSERT INTO public.published_tip_audit(tip_id,actor_user_id,action,after_state)
              SELECT id::uuid,${user.id}::uuid,'published',to_jsonb(updated)
              FROM updated RETURNING tip_id
            )
            SELECT updated.* FROM updated JOIN audited ON audited.tip_id=updated.id::uuid
          `;
        } catch (error) {
          // OT-11: the database refuses a tip without odds, odds source,
          // canonical market or selection label in its publication snapshot.
          if ((error as { code?: string })?.code === "23514") {
            return errorResponse(request, env, 422, "tip_snapshot_incomplete",
              "Publication snapshot needs odds (> 1), odds_source, canonical_market_id and selection_label");
          }
          throw error;
        }
        if (!rows.length) return errorResponse(request, env, 409, "tip_not_publishable", "Tip does not exist or is not a draft");
        await newTips(env);
        return json(request, env, { tip: rows[0] });
      }

      // Stage 4: a published tip is immutable; it can be withdrawn (before
      // settlement) or corrected through an audited, versioned revision.
      const withdrawTip = url.pathname.match(/^\/admin\/tips\/([0-9a-f-]{36})\/withdraw$/i);
      if (withdrawTip && request.method === "POST") {
        const tipId = withdrawTip[1];
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => key !== "reason") || !validString(body.reason, 500)) {
          return errorResponse(request, env, 400, "invalid_tip_withdrawal", "A withdrawal needs a reason");
        }
        const rows = await sql`
          WITH updated AS (
            UPDATE public.published_tips
            SET status='withdrawn',updated_at=now()
            WHERE id=${tipId}::uuid AND status IN ('draft','published')
            RETURNING id::text,status,tip_type
          ), audited AS (
            INSERT INTO public.published_tip_audit(tip_id,actor_user_id,action,after_state,reason)
            SELECT id::uuid,${user.id}::uuid,'withdrawn',jsonb_build_object('status',status),${body.reason}
            FROM updated RETURNING tip_id
          )
          SELECT updated.* FROM updated JOIN audited ON audited.tip_id=updated.id::uuid
        `;
        if (!rows.length) return errorResponse(request, env, 409, "tip_not_withdrawable", "Tip does not exist, is already settled or withdrawn");
        return json(request, env, { tip: rows[0] });
      }

      const correctTip = url.pathname.match(/^\/admin\/tips\/([0-9a-f-]{36})\/correction$/i);
      if (correctTip && request.method === "POST") {
        const tipId = correctTip[1];
        const body = await readJson(request);
        const correctable = ["market_key","selection_key","line_value","publication_snapshot","analysis_text","analysis_metadata"];
        const changes = body?.changes as Record<string, unknown> | undefined;
        if (!body || Object.keys(body).some((key) => !["changes","reason"].includes(key))
          || !validString(body.reason, 500)
          || !changes || typeof changes !== "object" || Array.isArray(changes) || !Object.keys(changes).length
          || Object.keys(changes).some((key) => !correctable.includes(key))
          || (changes.market_key !== undefined && !validString(changes.market_key, 100))
          || (changes.selection_key !== undefined && !validString(changes.selection_key, 160))
          || (changes.line_value !== undefined && changes.line_value !== null
              && (typeof changes.line_value !== "number" || !Number.isFinite(changes.line_value)))
          || (changes.publication_snapshot !== undefined
              && (!changes.publication_snapshot || typeof changes.publication_snapshot !== "object" || Array.isArray(changes.publication_snapshot)))
          || (changes.analysis_metadata !== undefined
              && (!changes.analysis_metadata || typeof changes.analysis_metadata !== "object" || Array.isArray(changes.analysis_metadata)))
          || (changes.analysis_text !== undefined && changes.analysis_text !== null
              && (typeof changes.analysis_text !== "string" || changes.analysis_text.length > 4000))) {
          return errorResponse(request, env, 400, "invalid_tip_correction", "Invalid correction payload");
        }
        try {
          const rows = await sql`
            SELECT tip_id::text, revision, changed_fields
            FROM app_private.correct_published_tip(${tipId}::uuid, ${JSON.stringify(changes)}::jsonb, ${body.reason}, ${user.id}::uuid)
          `;
          return json(request, env, { correction: rows[0] }, 201);
        } catch (error) {
          const code = (error as { code?: string })?.code;
          if (code === "P0002") return errorResponse(request, env, 404, "tip_not_found", "Tip not found");
          if (code === "23514" || code === "22023") {
            return errorResponse(request, env, 409, "tip_not_correctable", "Tip is not published or the correction changes nothing");
          }
          throw error;
        }
      }

      const tipHistory = url.pathname.match(/^\/admin\/tips\/([0-9a-f-]{36})\/history$/i);
      if (tipHistory && request.method === "GET") {
        const tipId = tipHistory[1];
        const [revisions, audit, settlements] = await Promise.all([
          sql`SELECT revision,changed_fields,before_state,after_state,reason,actor_user_id::text,created_at
              FROM public.published_tip_revisions WHERE tip_id=${tipId}::uuid ORDER BY revision`,
          sql`SELECT action,before_state,after_state,reason,actor_user_id::text,created_at
              FROM public.published_tip_audit WHERE tip_id=${tipId}::uuid ORDER BY created_at,id`,
          sql`SELECT revision,result,void_reason,official_result,source,reason,settled_at
              FROM public.published_tip_settlements WHERE tip_id=${tipId}::uuid ORDER BY revision`,
        ]);
        return json(request, env, { tip_id: tipId, revisions, audit, settlements });
      }

      const settleTip = url.pathname.match(/^\/admin\/tips\/([0-9a-f-]{36})\/settlement$/i);
      if (settleTip && request.method === "POST") {
        const tipId = settleTip[1];
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => !["result","source","reason","official_result","void_reason"].includes(key))
          || !["won","lost","void","unresolved"].includes(String(body.result))
          || (body.result === "void") !== ["retirement","cancelled","walkover","other"].includes(String(body.void_reason))
          || !validString(body.source,80)
          || (body.reason !== undefined && body.reason !== null && typeof body.reason !== "string")
          || (body.official_result !== undefined
              && (!body.official_result || typeof body.official_result !== "object" || Array.isArray(body.official_result)))) {
          return errorResponse(request, env, 400, "invalid_tip_settlement", "Invalid tip settlement payload");
        }
        const rows = await sql`
          WITH target AS MATERIALIZED (
            SELECT id FROM public.published_tips
            WHERE id=${tipId}::uuid AND status IN ('published','settled')
            FOR UPDATE
          ), inserted AS (
            INSERT INTO public.published_tip_settlements
              (tip_id,revision,result,official_result,source,reason,void_reason)
            SELECT target.id,
              COALESCE((SELECT max(revision) FROM public.published_tip_settlements s WHERE s.tip_id=target.id),0)+1,
              ${String(body.result)},${JSON.stringify(body.official_result ?? {})}::jsonb,
              ${body.source},${typeof body.reason === "string" ? body.reason.slice(0,500) : null},
              ${body.result === "void" ? String(body.void_reason) : null}
            FROM target
            RETURNING id::text,tip_id::text,revision,result,settled_at
          ), updated AS (
            UPDATE public.published_tips p
            SET status=CASE WHEN ${String(body.result)}='unresolved' THEN p.status ELSE 'settled' END,
                updated_at=now()
            FROM inserted i
            WHERE p.id=i.tip_id::uuid
            RETURNING p.id::text,p.status
          ), audited AS (
            INSERT INTO public.published_tip_audit(tip_id,actor_user_id,action,after_state,reason)
            SELECT ${tipId}::uuid,${user.id}::uuid,'settled',
              jsonb_build_object('settlement_id',i.id,'revision',i.revision,'result',i.result,'status',u.status),
              ${typeof body.reason === "string" ? body.reason.slice(0,500) : null}
            FROM inserted i JOIN updated u ON u.id=i.tip_id
            RETURNING tip_id
          )
          SELECT i.id,i.tip_id,i.revision,i.result,i.settled_at,u.status
          FROM inserted i JOIN updated u ON u.id=i.tip_id
          JOIN audited a ON a.tip_id=i.tip_id
        `;
        if (!rows.length) return errorResponse(request, env, 409, "tip_not_settleable", "Tip does not exist or is not published");
        return json(request, env, { settlement: rows[0] }, 201);
      }

      if (url.pathname === "/admin/snapshot/publish" && request.method === "POST") {
        if (!env.PUBLIC_SNAPSHOTS) {
          return errorResponse(request, env, 503, "snapshot_publish_not_configured", "Public snapshot storage is not configured");
        }
        const runKey = `admin-${Date.now()}`;
        // Build the catalogue from Neon directly. This source is intentionally independent of the public R2 reader. The public API only reads the
        // previously published R2 snapshot, so using it as the publisher's source
        // would republish stale data and could never refresh opening odds.
        const catalogueRows = await sql`
          SELECT
            e.id::text AS event_id,
            e.scheduled_at AS event_start,
            pa.display_name AS home_player,
            pb.display_name AS away_player,
            e.tournament_name,
            e.competition_label,
            e.status AS event_status,
            e.metadata AS event_metadata,
            ep.provider,
            COALESCE(m.approved_market_kind, m.market_kind) AS market_kind,
            m.market_kind AS source_market_kind,
            m.market_name,
            m.market_type_name,
            m.market_type_id,
            m.specifiers,
            m.provider_market_id,
            o.provider_outcome_id,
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
            AND m.approved_market_kind IN ('match_winner', 'total_games', 'total_sets', 'correct_score')
          ORDER BY e.scheduled_at, ep.provider, m.id, o.id
        `;
        const catalogueEvents = buildOddsCatalogue(catalogueRows as Array<Record<string, any>>);
        const snapshot = await publishOddsSnapshot({
          bucket: env.PUBLIC_SNAPSHOTS,
          matchIntelligenceUrl: env.MATCH_INTELLIGENCE_URL,
          matchIntelligenceKey: MATCH_INTELLIGENCE_KEY,
          cataloguePayload: { count: catalogueEvents.length, events: catalogueEvents },
          oddsPayload: buildLiveOddsSnapshot(catalogueEvents),
          runKey,
        });
        return json(request, env, { published: true, snapshot });
      }

      // Śledzenie skuteczności Value Bets (22.12.2026): sygnały z D1 bota, wyniki meczów z Neon. Tylko admin.
      if (url.pathname === "/admin/system-status" && request.method === "GET") {
        const bucket = env.PUBLIC_SNAPSHOTS, soft = <T>(p: Promise<T> | undefined): Promise<T | null> => (p ?? Promise.resolve(null)).catch(() => null) as Promise<T | null>;
        const [journal, database, grafana, pipeline, differences, queue, ai] = await Promise.all([
          soft(bucket && readJournal(bucket)), readLocalDatabase(sql as any), readGrafana(env), soft(bucket?.head("dashboard/latest/predictions.json")), soft(bucket && readDifferences(bucket)),
          soft(env.NEWS?.listQueue("pending", 200)), soft((env.AI_WRITER as any)?.usage(1) as Promise<{ today: number; cap: number }> | undefined),
        ]);
        return json(request, env, buildStatus(journal ?? [], { ...database, pipeline_at: pipeline?.uploaded ? pipeline.uploaded.toISOString() : null,
          differences: differences ? { generated_at: differences.generated_at, count: differences.items.length } : null, news_pending: Array.isArray((queue as any)?.items) ? (queue as any).items.length : null, ai: ai ? { today: ai.today, cap: ai.cap } : null },
          grafana, Date.now(), (env.FOOTBALL_PROVIDERS ?? "").split(",").filter(Boolean), env.GRAFANA_URL ?? null));
      }
      if (url.pathname === "/admin/value-differences/refresh" && request.method === "POST") {
        if (!env.PUBLIC_SNAPSHOTS) return errorResponse(request, env, 503, "snapshot_storage_not_configured", "Value data is unavailable");
        return json(request, env, await refreshDifferences(sql as any, env.PUBLIC_SNAPSHOTS, new Date(), undefined, await modelDifferences(sql as any)));
      }
      // Piłka (tryb próbny): prognozy modelu, sygnały kursowe i skuteczność z ostatnich 90 dni.
      if (url.pathname === "/admin/football" && request.method === "GET") {
        const rows = await sql`
          SELECT m.provider_match_id AS id, m.provider, m.league, m.start_at, m.home, m.away, p.home_team, p.away_team, p.model, p.predicted_at,
            p.p_home, p.p_away, p.p_over25, p.p_under25, p.p_btts_yes, p.p_btts_no, p.hg, p.ag,
            (SELECT json_object_agg(o.pick, json_build_object('price', o.price::float8, 'open', o.open_price::float8, 'active', o.active)) FROM public.football_odds o
              WHERE o.provider = m.provider AND o.provider_match_id = m.provider_match_id) AS odds,
            (SELECT json_agg(json_build_object('type', s.type, 'pick', s.pick, 'price', s.price::float8, 'detail', s.detail, 'first_seen', s.first_seen)) FROM public.football_signals s
              WHERE s.provider = p.provider AND s.provider_match_id = p.provider_match_id AND s.model = p.model) AS signals
          FROM public.football_predictions p JOIN public.football_matches m USING (provider, provider_match_id)
          WHERE m.start_at > now() - interval '90 days' AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${HOME_COUNTRY} AND active) ORDER BY m.start_at`;
        return json(request, env, footballSummary(rows as unknown as FootballRow[], Date.now()));
      }
      // Prosty model tenisa (tryb próbny): obok obecnych modeli i kursów, ostatnie 90 dni. Zawodnik A jak w predictions.
      if (url.pathname === "/admin/tennis-model" && request.method === "GET") {
        const [table] = await sql`SELECT to_regclass('public.tennis_simple_predictions') IS NOT NULL AS ready`;
        if (!table?.ready) return json(request, env, { ready: false });
        const rows = await sql`
          SELECT p.id::text AS id, p.tour, p.tourney_name AS tournament, t.scheduled_at AS start_at, p.player_a, p.player_b, s.surface, s.predicted_at,
            s.p_a::float8 AS simple, p.model_probability_a::float8 AS v1, p.market_probability_a::float8 AS open,
            (SELECT (CASE WHEN v.player_a_id = a.player_id THEN v.probability_a ELSE v.probability_b END)::float8 FROM public.ml_v2_predictions v
              WHERE v.event_id = p.provider_match_id::uuid AND v.model_family = 'ml_v2' AND a.player_id IN (v.player_a_id, v.player_b_id)) AS v2,
            (SELECT json_agg(json_build_object('provider', q.provider, 'a', q.a, 'b', q.b)) FROM (
              SELECT e.provider, max(o.odds::float8) FILTER (WHERE o.canonical_subject_player_id = a.player_id) AS a,
                max(o.odds::float8) FILTER (WHERE o.canonical_subject_player_id <> a.player_id) AS b
              FROM public.tennis_event_provider_ids e JOIN public.tennis_event_markets m ON m.event_provider_id = e.id AND m.approved_market_kind = 'match_winner'
              JOIN public.tennis_event_outcomes o ON o.market_id = m.id AND COALESCE(o.display_status, '') <> 'suspended' AND o.updated_at <= t.scheduled_at -- bez kursów z trwającego meczu
              WHERE e.event_id = p.provider_match_id::uuid GROUP BY e.provider, m.id) q WHERE q.a > 1 AND q.b > 1) AS quotes,
            p.status, p.result_type, p.winner_side::text AS winner_side
          FROM public.tennis_simple_predictions s JOIN public.predictions p ON p.id = s.prediction_id JOIN public.tennis_events t ON t.id = p.provider_match_id::uuid
          LEFT JOIN LATERAL (SELECT o.canonical_subject_player_id AS player_id FROM public.tennis_event_outcomes o WHERE o.id = (p.source_payload->>'outcome_id_a')::bigint) a ON true
          WHERE t.scheduled_at > now() - interval '90 days' ORDER BY t.scheduled_at`;
        return json(request, env, { ready: true, ...tennisModelSummary(rows as unknown as TennisModelRow[], Date.now()) });
      }
      if (url.pathname === "/admin/value-tracking" && request.method === "GET") {
        if (!env.ALERTS?.valueTrackRows) return errorResponse(request, env, 503, "tracking_not_configured", "Value tracking is unavailable");
        const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 30, 1), 365);
        const { rows } = await env.ALERTS.valueTrackRows(Date.now() - days * 86400e3, 2000);
        const ids = [...new Set(rows.map((r) => r.event_id).filter((id) => UUID_PATTERN.test(id)))];
        const results = ids.length ? await sql`SELECT id::text AS id, status, metadata->'result' AS result FROM public.tennis_events WHERE id = ANY(${ids}::uuid[])` as Array<{ id: string; status: string; result: MatchResult | null }> : [];
        const byId = new Map(results.map((r) => [r.id, r.status === "cancelled" ? { result_type: "cancelled" } : r.result]));
        const now = Date.now();
        const items = rows.map((r) => ({ ...r, outcome: r.event_start > now ? null : settle(r, byId.get(r.event_id)), clv_pct: clvPct(r) }));
        const group = (pick: (r: typeof items[number]) => string) => {
          const m = new Map<string, typeof items>();
          for (const r of items) { const k = pick(r); m.set(k, [...(m.get(k) ?? []), r]); }
          return [...m.entries()].map(([key, list]) => ({ key, ...summarize(list) })).sort((a, b) => b.signals - a.signals);
        };
        return json(request, env, {
          days, total: summarize(items),
          by_type: group((r) => r.signal_type), by_market: group((r) => r.market), by_provider: group((r) => r.provider),
          items: items.slice(0, 300),
        });
      }

      // Informacje prasowe — kolejka admina: pobranie kanałów, przegląd, publikacja z własnym streszczeniem.
      // Program poleceń — widok admina i cofnięcie (nadużycie / zwrot zakupu).
      if (url.pathname === "/admin/referrals" && request.method === "GET") {
        const rows = await sql`
          SELECT r.referred_id::text AS referred_id, pd.display_name AS referred, pr.display_name AS referrer, r.status, r.created_at, r.qualified_at,
                 r.purchase_ref, r.revoked_at, r.revoke_reason, g.ends_at AS reward_ends_at
          FROM app_private.referrals r
          JOIN app_private.user_profiles pd ON pd.auth_user_id = r.referred_id
          JOIN app_private.user_profiles pr ON pr.auth_user_id = r.referrer_id
          LEFT JOIN app_private.entitlement_grants g ON g.id = r.reward_grant_id
          ORDER BY r.created_at DESC LIMIT 500`;
        return json(request, env, { items: rows });
      }
      const refRevoke = url.pathname.match(/^\/admin\/referrals\/([0-9a-f-]{36})\/revoke$/i);
      if (refRevoke && request.method === "POST") {
        const body = await readJson(request);
        const reason = typeof body?.reason === "string" ? body.reason.trim().slice(0, 500) : "";
        if (!reason) return errorResponse(request, env, 400, "reason_required", "Podaj powód");
        const r = await sql`SELECT * FROM app_private.admin_revoke_referral(${refRevoke[1]}::uuid, ${reason}, ${user.id}::uuid)`;
        return json(request, env, { ok: true, ...r[0] });
      }

      // Wpisy blogowe (22.12.2026): szkic → (zaplanowany) → opublikowany; zdjęcie wyróżniające jako WebP do R2.
      if (url.pathname === "/admin/news/posts" || url.pathname.startsWith("/admin/news/posts/")) {
        if (!env.NEWS) return errorResponse(request, env, 503, "news_not_configured", "News are unavailable");
        const parts = url.pathname.split("/").slice(4); // [id?, action?]
        const id = parts[0] ?? null, action = parts[1] ?? null;
        if (id !== null && !POST_ID.test(id)) return errorResponse(request, env, 404, "not_found", "Not found");
        const fail = (r: Record<string, any>) => errorResponse(request, env, r.error === "not_found" ? 404 : r.error === "slug_taken" ? 409 : 400, r.error ?? "invalid", r.missing ? "Brakuje: " + r.missing.join(", ") : "Invalid post");
        if (!id && request.method === "GET") return json(request, env, await env.NEWS.listPosts(url.searchParams.get("status") ?? "all", 100));
        if (!id && request.method === "POST") { const b = await readJson(request); if (!b) return errorResponse(request, env, 400, "invalid_json", "Invalid JSON body"); const r = await env.NEWS.savePost(null, b, user.id); return r.ok ? json(request, env, r, 201) : fail(r); }
        if (id && !action && request.method === "GET") { const r = await env.NEWS.getPost(id); return r.ok ? json(request, env, r) : fail(r); }
        if (id && !action && request.method === "PUT") { const b = await readJson(request); if (!b) return errorResponse(request, env, 400, "invalid_json", "Invalid JSON body"); const r = await env.NEWS.savePost(id, b, user.id); return r.ok ? json(request, env, r) : fail(r); }
        if (id && (action === "cover" || action === "image") && request.method === "POST") {
          const type = request.headers.get("content-type") ?? "";
          const bytes = new Uint8Array(await request.arrayBuffer());
          // Tylko WebP (kadrowany w przeglądarce do 1200×630), maks. 1,5 MB; sprawdzamy nagłówek pliku RIFF/WEBP.
          const isWebp = bytes.length > 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
          if (!type.startsWith("image/webp") || !isWebp || bytes.length > 1_500_000) return errorResponse(request, env, 400, "invalid_image", "Cover must be a WebP image up to 1.5 MB");
          const cur = await env.NEWS.getPost(id); if (!cur.ok) return fail(cur);
          const key = "news/covers/" + (action === "image" ? "w-" : "") + cur.post.slug.slice(0, 78) + "-" + Date.now() + ".webp";
          await env.PUBLIC_SNAPSHOTS!.put(key, bytes, { httpMetadata: { contentType: "image/webp", cacheControl: "public, max-age=31536000, immutable" } });
          // Zdjęcie w tekście: sama nazwa pliku, w treści jako ![opis](nazwa.webp).
          if (action === "image") return json(request, env, { ok: true, name: key.slice(12) });
          const r = await env.NEWS.setCover(id, key); return r.ok ? json(request, env, r) : fail(r);
        }
        if (id && action === "publish" && request.method === "POST") {
          const b = (await readJson(request)) ?? {};
          const r = await env.NEWS.publishPost(id, typeof b.publish_at === "string" && b.publish_at ? b.publish_at : null);
          if (!r.ok) return fail(r);
          return json(request, env, r);
        }
        if (id && action === "translation" && (request.method === "GET" || request.method === "PUT")) {
          const cur = await env.NEWS.getPost(id); if (!cur.ok) return fail(cur);
          const t = await postTranslation(env.AI_WRITER, request.method, url.searchParams.get("lang"), cur.post, request.method === "PUT" ? await readJson(request) : null);
          return json(request, env, t.body, t.status);
        }
        if (id && (action === "archive" || action === "restore") && request.method === "POST") { const r = await env.NEWS.archivePost(id, action === "archive"); return r.ok ? json(request, env, r) : fail(r); }
        if (id && action === "unpublish" && request.method === "POST") { const r = await env.NEWS.unpublishPost(id); return r.ok ? json(request, env, r) : fail(r); }
        return errorResponse(request, env, 405, "method_not_allowed", "Method not allowed");
      }

      if (url.pathname === "/admin/news" || url.pathname === "/admin/news/collect" || /^\/admin\/news\/[0-9a-f]{24}\/review$/.test(url.pathname)) {
        if (!env.NEWS) return errorResponse(request, env, 503, "news_not_configured", "News are unavailable");
        if (url.pathname === "/admin/news" && request.method === "GET") {
          return json(request, env, await env.NEWS.listQueue(url.searchParams.get("status") ?? "pending", Number(url.searchParams.get("limit") ?? 50), url.searchParams.get("sport")));
        }
        if (url.pathname === "/admin/news/collect" && request.method === "POST") {
          return json(request, env, await env.NEWS.collect());
        }
        if (url.pathname.endsWith("/review") && request.method === "POST") {
          const input = await readJson(request);
          if (!input) return errorResponse(request, env, 400, "invalid_json", "Invalid JSON body");
          const id = url.pathname.split("/")[3];
          const result = await env.NEWS.review(id, input, user.id);
          if (!result.ok) return errorResponse(request, env, result.error === "not_found" ? 404 : 400, result.error ?? "news_review_failed", "News review failed");
          return json(request, env, result);
        }
        return errorResponse(request, env, 405, "method_not_allowed", "Method not allowed");
      }

      if (url.pathname === "/admin/overview" && request.method === "GET") {
        const rows = await sql`
          WITH event_pairs AS (
            SELECT LEAST(player_a_id::text, player_b_id::text) AS p1,
                   GREATEST(player_a_id::text, player_b_id::text) AS p2,
                   (scheduled_at AT TIME ZONE 'Europe/Warsaw')::date AS local_date,
                   COUNT(*) AS n
            FROM tennis_events
            WHERE scheduled_at >= now() - interval '14 days'
              AND scheduled_at < now() + interval '14 days'
            GROUP BY 1,2,3
          ), duplicate_groups AS (
            SELECT COUNT(*) AS n FROM event_pairs WHERE n > 1
          ), cross_day_pairs AS (
            SELECT COUNT(*) AS n FROM (
              SELECT p1,p2 FROM event_pairs GROUP BY 1,2 HAVING COUNT(DISTINCT local_date) > 1
            ) q
          ), prediction_stats AS (
            SELECT COUNT(*) FILTER (WHERE status = 'settled') AS settled,
                   COUNT(*) FILTER (WHERE status IN ('pending', 'unresolved')) AS unsettled,
                   COUNT(*) FILTER (WHERE model_correct IS TRUE) AS model_correct,
                   COUNT(*) FILTER (WHERE model_correct IS FALSE) AS model_wrong
            FROM predictions
          )
          SELECT
            (SELECT COUNT(*) FROM tennis_player_identity_review r
              WHERE r.status='pending'
                AND COALESCE(NULLIF(r.source_context->'fixture'->>'scheduled_at','')::timestamptz,r.created_at)
                    >= now()-interval '1 day'
                AND COALESCE(NULLIF(r.source_context->'fixture'->>'scheduled_at','')::timestamptz,r.created_at)
                    < now()+interval '3 days')::int AS pending_identity_reviews,
            (SELECT COUNT(*) FROM tennis_player_identity_review r
              WHERE r.status='pending'
                AND COALESCE(NULLIF(r.source_context->'fixture'->>'scheduled_at','')::timestamptz,r.created_at)
                    < now()-interval '1 day')::int AS historical_identity_reviews,
            (SELECT COUNT(*) FROM admin_event_match_reviews r
              WHERE r.status='pending'
                AND COALESCE(NULLIF(r.observed_fixture->>'scheduled_at','')::timestamptz,r.created_at)
                    >= now()-interval '1 day'
                AND COALESCE(NULLIF(r.observed_fixture->>'scheduled_at','')::timestamptz,r.created_at)
                    < now()+interval '3 days')::int AS pending_event_match_reviews,
            (SELECT COUNT(*) FROM admin_event_match_reviews r
              WHERE r.status='pending'
                AND COALESCE(NULLIF(r.observed_fixture->>'scheduled_at','')::timestamptz,r.created_at)
                    < now()-interval '1 day')::int AS historical_event_match_reviews,
            (SELECT COUNT(*) FROM betfan_alias_review WHERE status = 'pending')::int AS pending_betfan_aliases,
            (SELECT n FROM duplicate_groups)::int AS same_day_duplicate_groups,
            (SELECT n FROM cross_day_pairs)::int AS cross_day_candidate_pairs,
            (SELECT settled FROM prediction_stats)::int AS settled_predictions,
            (SELECT unsettled FROM prediction_stats)::int AS unsettled_predictions,
            (SELECT model_correct FROM prediction_stats)::int AS model_correct,
            (SELECT model_wrong FROM prediction_stats)::int AS model_wrong,
            (SELECT COUNT(*) FROM prediction_archive_identity_reviews r
              JOIN tennis_events e ON e.id=r.event_id
              WHERE r.status='pending'
                AND e.scheduled_at >= now()-interval '1 day'
                AND e.scheduled_at < now()+interval '3 days')::int AS pending_archive_identity_reviews,
            (SELECT COUNT(*) FROM prediction_archive_identity_reviews r
              JOIN tennis_events e ON e.id=r.event_id
              WHERE r.status='pending'
                AND e.scheduled_at < now()-interval '1 day')::int AS historical_archive_identity_reviews
        `;
        return json(request, env, { overview: rows[0] });
      }

      if (url.pathname === "/admin/model-monitoring" && request.method === "GET") {
        const requestedSegment = String(url.searchParams.get("segment") ?? "ALL").toUpperCase();
        if (!["ALL", "ATP", "CHALLENGER", "WTA"].includes(requestedSegment)) {
          return errorResponse(request, env, 400, "invalid_monitoring_segment", "Segment must be ALL, ATP, CHALLENGER or WTA");
        }
        const readiness = await sql`
          SELECT to_regclass('public.ml_v2_predictions') IS NOT NULL AS predictions_ready,
                 to_regclass('public.v_ml_v2_daily_comparison') IS NOT NULL AS daily_view_ready
        `;
        if (!readiness[0]?.predictions_ready || !readiness[0]?.daily_view_ready) {
          return json(request, env, {
            ready: false,
            status: "monitoring_schema_not_applied",
            daily: [],
            summary: [],
            message: "Monitoring schema is not installed yet. No production data was changed.",
          });
        }
        const daily = requestedSegment === "ALL"
          ? await sql`
              SELECT match_date::text, segment, model_family, match_count,
                     log_loss, brier_score, accuracy_50pct
              FROM public.v_ml_v2_daily_comparison
              WHERE match_date >= (now() AT TIME ZONE 'Europe/Warsaw')::date - 90
              ORDER BY match_date, segment, model_family
            `
          : await sql`
              SELECT match_date::text, segment, model_family, match_count,
                     log_loss, brier_score, accuracy_50pct
              FROM public.v_ml_v2_daily_comparison
              WHERE segment = ${requestedSegment}
                AND match_date >= (now() AT TIME ZONE 'Europe/Warsaw')::date - 90
              ORDER BY match_date, model_family
            `;
        const summary = ["ml_v1", "ml_v2"].map((family) => {
          const values = daily.filter((row: any) => row.model_family === family);
          const matches = values.reduce((sum: number, row: any) => sum + Number(row.match_count || 0), 0);
          const weighted = (key: string) => matches
            ? values.reduce((sum: number, row: any) => sum + Number(row[key] || 0) * Number(row.match_count || 0), 0) / matches
            : null;
          return {
            model_family: family,
            paired_matches: matches,
            log_loss: weighted("log_loss"),
            brier_score: weighted("brier_score"),
            accuracy_50pct: weighted("accuracy_50pct"),
          };
        });
        return json(request, env, {
          ready: true,
          status: daily.length ? "available" : "waiting_for_settlements",
          segment: requestedSegment,
          daily,
          summary,
          comparison_policy: "Only events with both ML v1 and ML v2 predictions made within 12 hours of each other and the same confirmed regular-match result are included.",
        });
      }

      if (url.pathname === "/admin/strategy-picks" && request.method === "GET") {
        const picks = await sql`
          SELECT sp.id,sp.prediction_id,sp.pick_type,sp.selection_side,sp.selection,
                 sp.odds::double precision AS odds,sp.bookmaker,sp.price_observed_at,sp.created_at,
                 sp.player_a,sp.player_b,sp.tour,sp.tourney_name,sp.kickoff_utc,
                 sp.decision_reason,sp.underdog_drop_count,sp.available_bookmakers
          FROM public.zeus_strategy_picks sp
          -- Widok admina: ostatnie 30 dni (decyzja właściciela 20.12.2026). Nic nie jest usuwane z bazy.
          WHERE COALESCE(sp.kickoff_utc, sp.created_at) >= now() - interval '30 days'
          ORDER BY sp.kickoff_utc DESC NULLS LAST,sp.created_at DESC,sp.pick_type
          LIMIT 1000
        `;
        return json(request, env, { picks });
      }

      if (url.pathname === "/admin/players/search" && request.method === "GET") {
        const query = (url.searchParams.get("q") ?? "").trim().slice(0,80);
        const archiveOnly = url.searchParams.get("archive_only") === "1";
        if (query.length < 2) return json(request, env, { players: [] });
        const pattern = `%${query.replace(/[\\%_]/g, "")}%`;
        const rows = await sql`
          SELECT ranked.id::text,ranked.display_name,ranked.country_code,ranked.is_verified,
                 public.tennis_player_has_archive_identity(ranked.id) AS has_archive_identity
          FROM (
            SELECT p.id,p.display_name,p.country_code,p.is_verified,
              (SELECT string_agg(DISTINCT token,' ' ORDER BY token)
               FROM unnest(regexp_split_to_array(p.normalized_name,' ')) token
               WHERE length(token)>=2) AS token_key,
              row_number() OVER (
                PARTITION BY (SELECT string_agg(DISTINCT token,' ' ORDER BY token)
                              FROM unnest(regexp_split_to_array(p.normalized_name,' ')) token
                              WHERE length(token)>=2)
                ORDER BY p.is_verified DESC,p.display_name
              ) AS duplicate_rank
            FROM tennis_players p
            WHERE p.merged_into_player_id IS NULL
              AND (${!archiveOnly} OR public.tennis_player_has_archive_identity(p.id))
              AND (
                p.display_name ILIKE ${pattern}
                OR EXISTS (SELECT 1 FROM tennis_player_aliases a WHERE a.player_id=p.id AND a.normalized_alias ILIKE ${pattern})
                OR EXISTS (SELECT 1 FROM tennis_player_provider_ids x WHERE x.player_id=p.id AND x.provider_name ILIKE ${pattern})
              )
          ) ranked
          WHERE ranked.duplicate_rank=1
          ORDER BY ranked.is_verified DESC,ranked.display_name LIMIT 30
        `;
        return json(request, env, { players: rows });
      }

      if (url.pathname === "/admin/identity-review" && request.method === "GET") {
        const status = url.searchParams.get("status") ?? "pending";
        if (!["pending", "resolved", "rejected"].includes(status)) {
          return errorResponse(request, env, 400, "invalid_status", "Invalid review status");
        }
        const rows = await sql`
          SELECT r.id, r.observed_name, r.normalized_name, r.provider,
                 r.provider_player_id, r.candidate_player_ids,
                 jsonb_build_object('reason',r.source_context->>'reason','resolution_note',r.source_context->>'resolution_note',
                   'known_opponent_name',r.source_context->>'known_opponent_name',
                   'candidate_canonical_opponent',r.source_context->>'candidate_canonical_opponent',
                   'provider_event_id',r.source_context->>'provider_event_id',
                   'fixture',r.source_context->'fixture') AS source_context,
                 r.status, r.created_at, r.updated_at,
                 COALESCE((
                   SELECT jsonb_agg(jsonb_build_object(
                     'id', ranked.id::text, 'display_name', ranked.display_name,
                     'country_code', ranked.country_code, 'is_verified', ranked.is_verified,
                     'match_type', ranked.match_type, 'match_score', ranked.match_score
                   ) ORDER BY ranked.match_score DESC, ranked.is_verified DESC, ranked.display_name)
                   FROM (
                     SELECT grouped.*
                     FROM (
                       SELECT candidates.*,
                         row_number() OVER (
                           PARTITION BY candidates.token_key
                           ORDER BY candidates.is_verified DESC, candidates.match_score DESC, candidates.display_name
                         ) AS duplicate_rank
                       FROM (
                         SELECT DISTINCT ON (raw.id)
                           raw.id,raw.display_name,raw.country_code,raw.is_verified,raw.match_type,raw.match_score,
                           (SELECT string_agg(DISTINCT token,' ' ORDER BY token)
                            FROM unnest(regexp_split_to_array(raw.normalized_name,' ')) token
                            WHERE length(token)>=2) AS token_key
                         FROM (
                           SELECT p.id,p.display_name,p.normalized_name,p.country_code,p.is_verified,
                                  'provider-id'::text AS match_type,150::int AS match_score
                           FROM tennis_player_provider_ids x
                           JOIN tennis_players p ON p.id=x.player_id AND p.merged_into_player_id IS NULL
                             AND public.tennis_player_has_archive_identity(p.id)
                           WHERE x.provider=r.provider AND x.provider_player_id=r.provider_player_id
                             AND r.provider_player_id IS NOT NULL
                           UNION ALL
                           SELECT p.id,p.display_name,p.normalized_name,p.country_code,p.is_verified,
                                  'stored'::text AS match_type,100::int AS match_score
                           FROM tennis_players p
                           WHERE p.merged_into_player_id IS NULL
                             AND public.tennis_player_has_archive_identity(p.id)
                             AND p.id::text IN (SELECT jsonb_array_elements_text(r.candidate_player_ids))
                           UNION ALL
                           SELECT p.id,p.display_name,p.normalized_name,p.country_code,p.is_verified,
                             CASE
                               WHEN r.normalized_name=p.normalized_name THEN 'exact'
                               WHEN matched.alias_hits=1 THEN 'confirmed-alias'
                               ELSE 'given-name+surname'
                             END::text AS match_type,
                             (80 + matched.given_hits*15 + CASE WHEN r.normalized_name=p.normalized_name THEN 16 WHEN matched.alias_hits=1 THEN 8 ELSE 0 END + CASE WHEN p.is_verified THEN 5 ELSE 0 END)::int AS match_score
                           FROM tennis_players p
                           CROSS JOIN LATERAL (
                             SELECT public.tennis_player_surname_key(r.normalized_name) AS observed_surname,
                                    public.tennis_player_surname_key(p.normalized_name) AS player_surname
                           ) surnames
                           CROSS JOIN LATERAL (
                             SELECT
                               (SELECT t.token
                                FROM unnest(regexp_split_to_array(r.normalized_name,' ')) WITH ORDINALITY t(token,position)
                                WHERE length(t.token)>=3 AND t.token<>surnames.observed_surname
                                ORDER BY t.position LIMIT 1) AS observed_given,
                               (SELECT t.token
                                FROM unnest(regexp_split_to_array(p.normalized_name,' ')) WITH ORDINALITY t(token,position)
                                WHERE length(t.token)>=3 AND t.token<>surnames.player_surname
                                ORDER BY t.position LIMIT 1) AS player_given
                           ) given_names
                           CROSS JOIN LATERAL (
                             SELECT
                               CASE WHEN surnames.observed_surname=surnames.player_surname THEN 1 ELSE 0 END AS name_hits,
                               CASE WHEN given_names.observed_given IS NOT NULL
                                          AND given_names.observed_given=given_names.player_given THEN 1 ELSE 0 END AS given_hits,
                               CASE WHEN EXISTS (
                                 SELECT 1 FROM tennis_player_aliases a
                                 WHERE a.player_id=p.id AND a.status='confirmed' AND a.alias_type='display_name'
                                   AND public.tennis_player_surname_key(a.normalized_alias)=surnames.observed_surname
                                   AND (SELECT t.token
                                        FROM unnest(regexp_split_to_array(a.normalized_alias,' ')) WITH ORDINALITY t(token,position)
                                        WHERE length(t.token)>=3
                                          AND t.token<>public.tennis_player_surname_key(a.normalized_alias)
                                        ORDER BY t.position LIMIT 1)=given_names.observed_given
                               ) THEN 1 ELSE 0 END AS alias_hits
                           ) matched
                           WHERE p.merged_into_player_id IS NULL
                             AND public.tennis_player_has_archive_identity(p.id)
                             AND matched.given_hits=1
                             AND (matched.name_hits=1 OR matched.alias_hits=1)
                         ) raw
                         ORDER BY raw.id,raw.match_score DESC,raw.is_verified DESC
                       ) candidates
                     ) grouped
                     WHERE grouped.duplicate_rank=1
                     ORDER BY grouped.match_score DESC,grouped.is_verified DESC,grouped.display_name
                     LIMIT 8
                   ) ranked
                 ), '[]'::jsonb) AS candidates
          FROM tennis_player_identity_review r
          WHERE r.status = ${status}
          ORDER BY r.created_at DESC LIMIT 200
        `;
        return json(request, env, { reviews: rows });
      }


      if (url.pathname === "/admin/ranking-review" && request.method === "GET") {
        const status = url.searchParams.get("status") ?? "pending";
        if (!["pending", "resolved", "rejected"].includes(status)) {
          return errorResponse(request, env, 400, "invalid_status", "Invalid ranking review status");
        }
        const rows = await sql`
          SELECT r.id, r.tour, r.ranking_date, r.ranking_position, r.observed_name,
                 r.country_code, r.points, r.status, r.resolution_note,
                 r.resolved_player_id::text, r.raw_entry,
                 COALESCE(jsonb_agg(jsonb_build_object(
                   'id', p.id::text, 'display_name', p.display_name,
                   'country_code', p.country_code, 'is_verified', p.is_verified
                 )) FILTER (WHERE p.id IS NOT NULL), '[]'::jsonb) AS candidates
          FROM tennis_ranking_identity_review r
          LEFT JOIN LATERAL jsonb_array_elements_text(r.candidate_player_ids) candidate(player_id) ON true
          LEFT JOIN tennis_players p ON p.id=candidate.player_id::uuid
          WHERE r.status=${status}
          GROUP BY r.id
          ORDER BY r.ranking_date DESC, r.tour, r.ranking_position
          LIMIT 300
        `;
        return json(request, env, { reviews: rows });
      }

      const rankingDecision = url.pathname.match(/^\/admin\/ranking-review\/(\d+)\/decision$/);
      if (rankingDecision && request.method === "POST") {
        const reviewId = Number(rankingDecision[1]);
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => !["action","player_id","note"].includes(key))
          || !["approve","reject"].includes(String(body.action))
          || (body.action === "approve" && !UUID_PATTERN.test(String(body.player_id ?? "")))
          || (body.note !== undefined && typeof body.note !== "string")) {
          return errorResponse(request, env, 400, "invalid_ranking_decision", "Invalid ranking review decision");
        }
        if (body.action === "reject") {
          const result = await sql`
            WITH changed AS (
              UPDATE tennis_ranking_identity_review
              SET status='rejected', resolved_by=${user.id}::uuid,
                  resolution_note=${typeof body.note === "string" ? body.note.slice(0,500) : null},
                  updated_at=now()
              WHERE id=${reviewId} AND status='pending'
              RETURNING id
            ), audited AS (
              INSERT INTO admin_action_audit (actor_user_id,action,entity_type,entity_id,after_state,note)
              SELECT ${user.id}::uuid,'reject','tennis_ranking_identity_review',${String(reviewId)},
                     '{"status":"rejected"}'::jsonb,${typeof body.note === "string" ? body.note.slice(0,500) : null}::text
              FROM changed RETURNING 1 AS id
            )
            SELECT changed.id FROM changed CROSS JOIN audited
          `;
          if (!result.length) return errorResponse(request, env, 409, "ranking_review_not_pending", "Ranking review is no longer pending");
          return json(request, env, { id: reviewId, status: "rejected" });
        }
        const result = await sql`
          WITH review AS MATERIALIZED (
            SELECT * FROM tennis_ranking_identity_review
            WHERE id=${reviewId} AND status='pending' FOR UPDATE
          ), target AS MATERIALIZED (
            SELECT r.*, p.id AS player_id
            FROM review r
            JOIN tennis_players p ON p.id=${String(body.player_id)}::uuid
            WHERE r.candidate_player_ids @> to_jsonb(ARRAY[p.id::text])
          ), alias_write AS (
            INSERT INTO tennis_player_aliases
              (player_id,alias,normalized_alias,provider,alias_type,confidence,status,is_verified)
            SELECT player_id,observed_name,
              lower(regexp_replace(observed_name,'[^[:alnum:]]+',' ','g')),
              lower(tour) || '_ranking','display_name',1,'confirmed',true
            FROM target
            ON CONFLICT (player_id,provider,normalized_alias,alias_type)
            DO UPDATE SET alias=EXCLUDED.alias,status='confirmed',is_verified=true,confidence=1
            RETURNING id
          ), player_write AS (
            UPDATE tennis_players p
            SET active_ranking=t.ranking_position,
                previous_ranking=COALESCE((t.raw_entry->>'previous_ranking')::integer,p.previous_ranking),
                ranking_tour=t.tour,
                country_code=COALESCE(t.country_code,p.country_code),
                updated_at=now()
            FROM target t
            WHERE p.id=t.player_id
            RETURNING p.id
          ), review_write AS (
            UPDATE tennis_ranking_identity_review r
            SET status='resolved',resolved_player_id=t.player_id,
                resolved_by=${user.id}::uuid,
                resolution_note=${typeof body.note === "string" ? body.note.slice(0,500) : null},
                updated_at=now()
            FROM target t, alias_write a, player_write p
            WHERE r.id=t.id AND p.id=t.player_id
            RETURNING r.id,r.resolved_player_id
          ), audited AS (
            INSERT INTO admin_action_audit (actor_user_id,action,entity_type,entity_id,after_state,note)
            SELECT ${user.id}::uuid,'approve','tennis_ranking_identity_review',${String(reviewId)},
                   jsonb_build_object('player_id',resolved_player_id),${typeof body.note === "string" ? body.note.slice(0,500) : null}
            FROM review_write RETURNING 1 AS id
          )
          SELECT review_write.id,review_write.resolved_player_id::text AS player_id
          FROM review_write CROSS JOIN audited
        `;
        if (!result.length) return errorResponse(request, env, 409, "ranking_identity_conflict", "Selected player is not among the stored candidates or review is no longer pending");
        return json(request, env, { id: reviewId, status: "resolved", player_id: result[0].player_id });
      }

      const manualResultSearch = url.pathname.match(/^\/admin\/event-results-review\/([0-9a-f-]{36})\/search$/i);
      if (manualResultSearch && request.method === "GET") {
        const eventId = manualResultSearch[1];
        const query = String(url.searchParams.get("q") || "").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
        if (query.length < 2) return errorResponse(request, env, 400, "query_too_short", "Enter at least two characters to search official results");
        const eventRows = await sql`
          SELECT e.id::text AS event_id,
                 (e.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date::text AS match_date,
                 pa.display_name AS player_a,pb.display_name AS player_b,
                 e.tournament_name,e.competition_label
          FROM tennis_events e
          JOIN tennis_players pa ON pa.id=e.player_a_id
          JOIN tennis_players pb ON pb.id=e.player_b_id
          WHERE e.id=${eventId}::uuid
            AND COALESCE(e.metadata->'result'->>'source_match_id','')=''
            AND COALESCE(e.metadata->'result_review'->>'status','pending') IN ('pending','deferred')
          LIMIT 1
        `;
        if (!eventRows.length) return errorResponse(request, env, 404, "event_not_reviewable", "Event is no longer available for manual result review");
        const event = eventRows[0];
        const response = await fetch("https://results.tennisdata.com/en", {
          headers: { "accept": "text/html", "user-agent": "PREDYKTOR result-review/1.0" },
          cf: { cacheTtl: 0 }
        });
        if (!response.ok) return errorResponse(request, env, 502, "official_source_unavailable", "Tennis Data Innovations results are temporarily unavailable");
        const html = await response.text();
        const [year,month,day] = event.match_date.split("-");
        const sourceDate = day + "/" + month + "/" + year;
        const tokens = query.split(/\s+/).filter(Boolean);
        const results = [];
        const anchorPattern = /<a\b[^>]*href=["'](\/en\/results\/([0-9a-f-]{36}))["'][^>]*>/gi;
        for (const match of html.matchAll(anchorPattern)) {
          const anchorEnd = html.indexOf("</a>", match.index);
          if (anchorEnd < 0) continue;
          const label = html.slice(match.index + match[0].length, anchorEnd).replace(/<[^>]*>/g," ").replace(/&nbsp;/gi," ").replace(/&amp;/gi,"&").replace(/&#x27;|&#39;/gi,"'").replace(/&quot;/gi,'"').replace(/\s+/g," ").trim();
          const normalized = label.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
          if (!label.includes(sourceDate) || !tokens.every(token => normalized.includes(token))) continue;
          results.push({ source_match_id: match[2], source_url: "https://results.tennisdata.com" + match[1], source_label: label, match_date: event.match_date, source: "TDI" });
          if (results.length >= 50) break;
        }
        return json(request, env, { event_id: eventId, date: event.match_date, query, results });
      }

      if (url.pathname === "/admin/event-results-review" && request.method === "GET") {
        const status = url.searchParams.get("status") ?? "unresolved";
        if (!["pending", "resolved", "rejected", "deferred", "unresolved", "all"].includes(status)) {
          return errorResponse(request, env, 400, "invalid_status", "Invalid result review status");
        }
        const requestedDate = url.searchParams.get("date");
        const matchDate = requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)
          ? requestedDate
          : null;
        if (requestedDate && !matchDate) {
          return errorResponse(request, env, 400, "invalid_date", "Date must use YYYY-MM-DD");
        }
        const rows = await sql`
          SELECT e.id::text AS event_id,
                 e.scheduled_at,
                 e.tournament_name,
                 e.competition_label,
                 e.status AS event_status,
                 e.metadata->'result_review' AS review,
                 e.metadata->'result' AS result,
                 (e.metadata->'result' IS NOT NULL) AS has_result,
                 pa.display_name AS player_a,
                 pb.display_name AS player_b,
                 CASE
                   WHEN upper(COALESCE(e.tournament_name,'') || ' ' || COALESCE(e.competition_label,'')) LIKE '%WTA%' THEN 'WTA'
                   WHEN upper(COALESCE(e.tournament_name,'') || ' ' || COALESCE(e.competition_label,'')) LIKE '%CHALLENGER%' THEN 'CHALLENGER'
                   ELSE 'ATP'
                 END AS tour
          FROM tennis_events e
          JOIN tennis_players pa ON pa.id=e.player_a_id
          JOIN tennis_players pb ON pb.id=e.player_b_id
          WHERE (
                  ${matchDate}::date IS NULL
                  OR (e.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date = ${matchDate}::date
                )
            AND (
              ${status}='all'
              OR (
                ${status}='unresolved'
                AND e.metadata->'result' IS NULL
              )
              OR (
                ${status}='resolved'
                AND (
                  e.metadata->'result' IS NOT NULL
                  OR e.metadata->'result_review'->>'status'='resolved'
                )
              )
              OR (
                ${status} IN ('pending','deferred','rejected')
                AND COALESCE(e.metadata->'result'->>'source_match_id','')=''
                AND COALESCE(e.metadata->'result_review'->>'status','pending')=${status}
              )
            )
          ORDER BY e.scheduled_at,e.id
          LIMIT 500
        `;
        const summaryRows = await sql`
          SELECT
            COUNT(*)::int AS total_events,
            COUNT(*) FILTER (
              WHERE metadata->'result' IS NULL
            )::int AS without_result,
            COUNT(*) FILTER (
              WHERE COALESCE(metadata->'result'->>'source_match_id','')=''
                AND COALESCE(metadata->'result_review'->>'status','pending')='pending'
            )::int AS pending,
            COUNT(*) FILTER (
              WHERE COALESCE(metadata->'result'->>'source_match_id','')=''
                AND metadata->'result_review'->>'status'='deferred'
            )::int AS deferred,
            COUNT(*) FILTER (
              WHERE COALESCE(metadata->'result'->>'source_match_id','')=''
                AND metadata->'result_review'->>'status'='rejected'
            )::int AS rejected,
            COUNT(*) FILTER (
              WHERE metadata->'result' IS NOT NULL
                OR metadata->'result_review'->>'status'='resolved'
            )::int AS resolved
          FROM tennis_events
        `;
        return json(request, env, { date: matchDate, reviews: rows, summary: summaryRows[0] ?? {
          total_events: 0, without_result: 0, pending: 0, deferred: 0, rejected: 0, resolved: 0
        } });
      }

      const resultDecision = url.pathname.match(/^\/admin\/event-results-review\/([0-9a-f-]{36})\/decision$/i);
      if (resultDecision && request.method === "POST") {
        const eventId = resultDecision[1];
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => !["action", "source_match_id", "note", "aliases", "manual_result"].includes(key))) {
          return errorResponse(request, env, 400, "invalid_result_decision", "Invalid result review decision");
        }
        const action = String(body.action ?? "");
        if (!["approve", "reject", "defer"].includes(action)) {
          return errorResponse(request, env, 400, "invalid_result_decision", "Action must be approve, reject or defer");
        }
        const note = typeof body.note === "string" ? body.note.slice(0, 500) : null;
        const aliases = Array.isArray(body.aliases) ? body.aliases : [];
        if (aliases.length > 6) return errorResponse(request, env, 400, "too_many_aliases", "At most six provider aliases can be saved per result");
        const normalizedAliases = aliases.map((item) => {
          const aliasValue = typeof item?.alias_value === "string" ? item.alias_value.trim().slice(0,160) : "";
          const canonicalValue = typeof item?.canonical_value === "string" ? item.canonical_value.trim().slice(0,160) : "";
          const aliasType = String(item?.alias_type ?? "");
          const aliasNormalized = aliasValue.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
          return { alias_value: aliasValue, canonical_value: canonicalValue, alias_type: aliasType, alias_normalized: aliasNormalized };
        });
        if (normalizedAliases.some((item) => !item.alias_value || !item.canonical_value || !item.alias_normalized || !["player","tournament","city"].includes(item.alias_type))) {
          return errorResponse(request, env, 400, "invalid_alias", "Provider aliases require a value, canonical value and valid type");
        }
        if (action === "approve" && body.manual_result) {
          const manual = body.manual_result as Record<string, unknown>;
          const sourceId = typeof manual.source_match_id === "string" ? manual.source_match_id : "";
          const sourceUrl = typeof manual.source_url === "string" ? manual.source_url : "";
          const sourceLabel = typeof manual.source_label === "string" ? manual.source_label : "";
          const matchDate = typeof manual.match_date === "string" ? manual.match_date : "";
          const winnerSide = String(manual.winner_side || "");
          const resultType = String(manual.result_type || "regular");
          const scoreRaw = typeof manual.score_raw === "string" ? manual.score_raw.trim().slice(0,80) : "";
          if (!/^[0-9a-f-]{36}$/i.test(sourceId) ||
              sourceUrl !== "https://results.tennisdata.com/en/results/" + sourceId ||
              !/^\d{4}-\d{2}-\d{2}$/.test(matchDate) ||
              !["A","B"].includes(winnerSide) ||
              !["regular","walkover","retirement"].includes(resultType) ||
              (resultType === "regular" && !/^\d{1,2}-\d{1,2}(?:\s+\d{1,2}-\d{1,2}){1,4}$/.test(scoreRaw))) {
            return errorResponse(request, env, 400, "invalid_manual_result", "Manual result requires a valid official TDI record, exact date, winner and score");
          }
          const eventRows = await sql`
            SELECT e.id::text AS event_id,
                   (e.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date::text AS match_date,
                   pa.display_name AS player_a,pb.display_name AS player_b
            FROM tennis_events e
            JOIN tennis_players pa ON pa.id=e.player_a_id
            JOIN tennis_players pb ON pb.id=e.player_b_id
            WHERE e.id=${eventId}::uuid
              AND COALESCE(e.metadata->'result'->>'source_match_id','')=''
              AND COALESCE(e.metadata->'result_review'->>'status','pending') IN ('pending','deferred')
            LIMIT 1
          `;
          if (!eventRows.length || eventRows[0].match_date !== matchDate) {
            return errorResponse(request, env, 409, "manual_result_date_conflict", "Selected official result date does not match the PREDYKTOR event date");
          }
          const officialResponse = await fetch("https://results.tennisdata.com/en", {
            headers: { "accept": "text/html", "user-agent": "PREDYKTOR result-review/1.0" },
            cf: { cacheTtl: 0 }
          });
          if (!officialResponse.ok) return errorResponse(request, env, 502, "official_source_unavailable", "Could not re-verify the selected official result");
          const officialHtml = await officialResponse.text();
          const hrefNeedle = "/en/results/" + sourceId;
          const hrefIndex = officialHtml.indexOf(hrefNeedle);
          const anchorStart = hrefIndex >= 0 ? officialHtml.lastIndexOf("<a", hrefIndex) : -1;
          const anchorEnd = hrefIndex >= 0 ? officialHtml.indexOf("</a>", hrefIndex) : -1;
          const officialAnchor = anchorStart >= 0 && anchorEnd > hrefIndex
            ? officialHtml.slice(anchorStart, anchorEnd + 4) : "";
          const officialLabel = officialAnchor.replace(/<[^>]*>/g," ").replace(/&nbsp;/gi," ").replace(/&amp;/gi,"&").replace(/\s+/g," ").trim();
          const normalizedLabel = officialLabel.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
          const [year,month,day] = matchDate.split("-");
          const sourcePlayerMatch = (name: string) => name.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().split(/[^a-z0-9]+/).filter(token => token.length >= 3).some(token => normalizedLabel.includes(token));
          if (!officialAnchor || !normalizedLabel.includes(day + "/" + month + "/" + year) ||
              !sourcePlayerMatch(eventRows[0].player_a) || !sourcePlayerMatch(eventRows[0].player_b)) {
            return errorResponse(request, env, 409, "manual_source_record_not_found", "Selected official TDI record does not match both event players and the exact event date");
          }
          const sets = [...scoreRaw.matchAll(/(\d{1,2})-(\d{1,2})/g)].map(match => [Number(match[1]),Number(match[2])]);
          const resultPayload = {
            source: "TDI", source_match_id: sourceId, source_url: sourceUrl,
            source_status: "final", match_date: matchDate,
            tournament: String(manual.tournament || sourceLabel).slice(0,160),
            player_a: eventRows[0].player_a, player_b: eventRows[0].player_b,
            source_player_a: String(manual.source_player_a || "").slice(0,160) || null,
            source_player_b: String(manual.source_player_b || "").slice(0,160) || null,
            winner_side: winnerSide,
            winner_name: winnerSide === "A" ? eventRows[0].player_a : eventRows[0].player_b,
            score_raw: scoreRaw || null,
            set_score_a: sets.map(set => set[0]), set_score_b: sets.map(set => set[1]),
            result_type: resultType, manual_review: true, source_label: officialLabel.slice(0,500),
            reviewed_at: new Date().toISOString()
          };
          const updated = await sql`
            WITH written AS (
              UPDATE tennis_events
              SET status='finished',
                  metadata=jsonb_set(
                    jsonb_set(COALESCE(metadata,'{}'::jsonb),'{result}',${JSON.stringify(resultPayload)}::jsonb,true),
                    '{result_review}',
                    COALESCE(metadata->'result_review','{}'::jsonb) ||
                      jsonb_build_object('status','resolved','decision_source_match_id',${sourceId},
                        'reviewed_at',now(),'reviewed_by',${user.id}::text,'decision_note',${note},'manual',true),
                    true
                  ),
                  updated_at=now()
              WHERE id=${eventId}::uuid
                AND COALESCE(metadata->'result'->>'source_match_id','')=''
                AND metadata->'result_review'->>'status' IN ('pending','deferred')
              RETURNING id,metadata->'result' AS result
            ), alias_write AS (
              INSERT INTO provider_result_aliases
                (provider,alias_type,alias_value,alias_normalized,canonical_value,created_by,metadata)
              SELECT 'TDI',a.alias_type,a.alias_value,a.alias_normalized,a.canonical_value,
                     ${user.id}::uuid,jsonb_build_object('event_id',written.id::text,'source_match_id',${sourceId})
              FROM written
              CROSS JOIN LATERAL jsonb_to_recordset(${JSON.stringify(normalizedAliases)}::jsonb)
                AS a(alias_type text,alias_value text,alias_normalized text,canonical_value text)
              ON CONFLICT(provider,alias_type,alias_normalized) DO UPDATE
                SET updated_at=now()
                WHERE provider_result_aliases.canonical_value=EXCLUDED.canonical_value
              RETURNING id
            ), audited AS (
              INSERT INTO admin_action_audit(actor_user_id,action,entity_type,entity_id,after_state,note)
              SELECT ${user.id}::uuid,'approve','tennis_event_result',id::text,
                     jsonb_build_object('result',result,'manual',true,'aliases_saved',(SELECT count(*) FROM alias_write)),${note}
              FROM written RETURNING 1 AS id
            )
            SELECT written.id::text AS event_id,written.result,
                   (SELECT count(*) FROM alias_write)::int AS aliases_saved
            FROM written CROSS JOIN audited
          `;
          if (!updated.length) return errorResponse(request, env, 409, "result_candidate_conflict", "Event already has a result or is no longer pending");
          return json(request, env, { event_id: updated[0].event_id, status: "resolved", result: updated[0].result, aliases_saved: updated[0].aliases_saved });
        }
        if (action === "approve") {
          if (typeof body.source_match_id !== "string" || body.source_match_id.length > 120) {
            return errorResponse(request, env, 400, "missing_result_candidate", "Select an official result candidate");
          }
          const updated = await sql`
            WITH chosen AS MATERIALIZED (
              SELECT e.id,candidate.value AS result
              FROM tennis_events e
              CROSS JOIN LATERAL jsonb_array_elements(
                CASE WHEN jsonb_typeof(e.metadata->'result_review'->'candidates')='array'
                  THEN e.metadata->'result_review'->'candidates' ELSE '[]'::jsonb END
              ) AS candidate(value)
              WHERE e.id=${eventId}::uuid
                AND COALESCE(e.metadata->'result'->>'source_match_id','')=''
                AND COALESCE(e.metadata->'result_review'->>'status','pending') IN ('pending','deferred')
                AND candidate.value->>'source_match_id'=${body.source_match_id}
                AND candidate.value->>'source_status'='final'
                AND candidate.value->>'winner_side' IN ('A','B')
                AND candidate.value->>'result_type' IN ('regular','walkover','retirement')
                AND candidate.value->>'match_date' IS NOT NULL
            ), written AS (
              UPDATE tennis_events e
              SET status='finished',
                  metadata=jsonb_set(
                    jsonb_set(COALESCE(e.metadata,'{}'::jsonb),'{result}',chosen.result,true),
                    '{result_review}',
                    COALESCE(e.metadata->'result_review','{}'::jsonb) ||
                      jsonb_build_object('status','resolved','decision_source_match_id',${body.source_match_id},
                        'reviewed_at',now(),'reviewed_by',${user.id}::text,'decision_note',${note}),
                    true
                  ),
                  updated_at=now()
              FROM chosen
              WHERE e.id=chosen.id
              RETURNING e.id,e.metadata->'result' AS result
            ), alias_write AS (
              INSERT INTO provider_result_aliases
                (provider,alias_type,alias_value,alias_normalized,canonical_value,created_by,metadata)
              SELECT chosen.result->>'source', a.alias_type, a.alias_value, a.alias_normalized,
                     a.canonical_value, ${user.id}::uuid,
                     jsonb_build_object('event_id',chosen.id::text,'source_match_id',${body.source_match_id})
              FROM written
              CROSS JOIN chosen
              CROSS JOIN LATERAL jsonb_to_recordset(${JSON.stringify(normalizedAliases)}::jsonb)
                AS a(alias_type text,alias_value text,alias_normalized text,canonical_value text)
              WHERE chosen.result->>'source' IN ('TDI','ATP','WTA')
              ON CONFLICT(provider,alias_type,alias_normalized) DO UPDATE
                SET updated_at=now()
                WHERE provider_result_aliases.canonical_value=EXCLUDED.canonical_value
              RETURNING id
            ), audited AS (
              INSERT INTO admin_action_audit(actor_user_id,action,entity_type,entity_id,after_state,note)
              SELECT ${user.id}::uuid,'approve','tennis_event_result',id::text,
                     jsonb_build_object('result',result,'aliases_saved',(SELECT count(*) FROM alias_write)),${note}
              FROM written
              RETURNING 1 AS id
            )
            SELECT written.id::text AS event_id,written.result,
                   (SELECT count(*) FROM alias_write)::int AS aliases_saved
            FROM written CROSS JOIN audited
          `;
          if (!updated.length) return errorResponse(request, env, 409, "result_candidate_conflict", "Candidate is no longer available or the event already has a result");
          return json(request, env, { event_id: updated[0].event_id, status: "resolved", result: updated[0].result, aliases_saved: updated[0].aliases_saved });
        }
        const nextStatus = action === "reject" ? "rejected" : "deferred";
        const updated = await sql`
          WITH written AS (
            UPDATE tennis_events
            SET metadata=jsonb_set(
                  COALESCE(metadata,'{}'::jsonb),'{result_review}',
                  COALESCE(metadata->'result_review','{}'::jsonb) ||
                    jsonb_build_object('status',${nextStatus},'reviewed_at',now(),
                      'reviewed_by',${user.id}::text,'decision_note',${note}),
                  true
                ),
                updated_at=now()
            WHERE id=${eventId}::uuid
              AND COALESCE(metadata->'result'->>'source_match_id','')=''
              AND metadata->'result_review'->>'status' IN ('pending','deferred')
            RETURNING id,metadata->'result_review' AS review
          ), audited AS (
            INSERT INTO admin_action_audit(actor_user_id,action,entity_type,entity_id,after_state,note)
            SELECT ${user.id}::uuid,${action},'tennis_event_result',id::text,review,${note}
            FROM written RETURNING 1 AS id
          )
          SELECT written.id::text AS event_id FROM written CROSS JOIN audited
        `;
        if (!updated.length) return errorResponse(request, env, 409, "result_review_conflict", "Review is no longer pending or the event already has a result");
        return json(request, env, { event_id: updated[0].event_id, status: nextStatus });
      }

      if (url.pathname === "/admin/event-match-review" && request.method === "GET") {
        const status = url.searchParams.get("status") ?? "pending";
        if (!["pending", "approved", "rejected", "deferred"].includes(status)) {
          return errorResponse(request, env, 400, "invalid_status", "Invalid event match review status");
        }
        const rows = await sql`
          SELECT r.id,r.provider,r.provider_event_id,r.observed_fixture,r.candidate_event_ids,
                 r.status,r.decision_event_id::text,r.decision_note,r.reviewed_at,r.created_at,r.updated_at,
                 COALESCE((
                   SELECT jsonb_agg(jsonb_build_object(
                     'id',e.id::text,
                     'player_a_id',e.player_a_id::text,
                     'player_b_id',e.player_b_id::text,
                     'player_a',pa.display_name,
                     'player_b',pb.display_name,
                     'tournament_name',e.tournament_name,
                     'competition_label',e.competition_label,
                     'scheduled_at',e.scheduled_at,
                     'time_delta_minutes',CASE WHEN NULLIF(r.observed_fixture->>'scheduled_at','') IS NULL THEN NULL
                       ELSE round(abs(extract(epoch FROM (e.scheduled_at-NULLIF(r.observed_fixture->>'scheduled_at','')::timestamptz)))/60)::int END,
                     'player_a_archive',public.tennis_player_has_archive_identity(e.player_a_id),
                     'player_b_archive',public.tennis_player_has_archive_identity(e.player_b_id)
                   ) ORDER BY
                     abs(extract(epoch FROM (e.scheduled_at-NULLIF(r.observed_fixture->>'scheduled_at','')::timestamptz))) NULLS LAST,
                     e.scheduled_at,e.id)
                   FROM jsonb_array_elements_text(r.candidate_event_ids) candidate(id)
                   JOIN tennis_events e ON e.id=candidate.id::uuid
                   JOIN tennis_players pa ON pa.id=e.player_a_id
                   JOIN tennis_players pb ON pb.id=e.player_b_id
                 ),'[]'::jsonb) AS candidate_events
          FROM admin_event_match_reviews r
          WHERE r.status=${status}
          ORDER BY CASE WHEN r.status='pending' THEN 0 ELSE 1 END,r.created_at DESC
          LIMIT 200
        `;
        return json(request, env, { reviews: rows });
      }

      if (url.pathname === "/admin/archive-identity-review" && request.method === "GET") {
        const status = url.searchParams.get("status") ?? "pending";
        if (!["pending","approved","rejected","deferred"].includes(status)) {
          return errorResponse(request, env, 400, "invalid_status", "Invalid archive identity review status");
        }
        const rows = await sql`
          SELECT r.id, r.event_id::text, r.player_id::text, r.tour, r.observed_name,
                 r.candidate_archive_ids, r.source_context, r.status,
                 r.selected_archive_player_id, r.created_at, r.reviewed_at,
                 p.display_name AS canonical_player_name, p.country_code,
                 e.tournament_name, e.scheduled_at,
                 CASE WHEN e.player_a_id=r.player_id THEN e.player_b_id::text ELSE e.player_a_id::text END AS opponent_player_id,
                 COALESCE(op.display_name, '') AS opponent_name,
                 COALESCE(r.source_context->>'opponent_name','') AS observed_opponent_name,
                 COALESCE(jsonb_agg(DISTINCT jsonb_build_object(
                   'alias',a.alias,'provider',a.provider,'normalized_alias',a.normalized_alias
                 )) FILTER (WHERE a.id IS NOT NULL),'[]'::jsonb) AS canonical_aliases,
                 COALESCE(jsonb_agg(DISTINCT jsonb_build_object(
                   'provider',pid.provider,'provider_player_id',pid.provider_player_id,
                   'provider_name',pid.provider_name
                 )) FILTER (WHERE pid.id IS NOT NULL),'[]'::jsonb) AS existing_provider_ids
          FROM prediction_archive_identity_reviews r
          JOIN tennis_players p ON p.id=r.player_id
          JOIN tennis_events e ON e.id=r.event_id
          LEFT JOIN tennis_players op ON op.id=CASE
            WHEN e.player_a_id=r.player_id THEN e.player_b_id ELSE e.player_a_id END
          LEFT JOIN tennis_player_aliases a ON a.player_id=p.id AND a.status='confirmed'
          LEFT JOIN tennis_player_provider_ids pid ON pid.player_id=p.id
          WHERE r.status=${status}
          GROUP BY r.id,p.id,e.id,op.id
          ORDER BY r.created_at DESC LIMIT 300
        `;
        return json(request, env, { reviews: rows });
      }

      const archiveCandidate = url.pathname.match(/^\/admin\/archive-identity-review\/(\d+)\/candidate$/);
      if (archiveCandidate && request.method === "POST") {
        const reviewId = Number(archiveCandidate[1]);
        const body = await readJson(request);
        const allowedSources = ["ATP","Challanger","WTA","Qualify"];
        if (!body || Object.keys(body).some((key) => !["archive_player_id","archive_name","source","season","source_file","occurrences"].includes(key))
          || !validString(body.archive_player_id, 80)
          || !validString(body.archive_name, 160)
          || !allowedSources.includes(String(body.source))
          || !/^20\d{2}$/.test(String(body.season || ""))
          || !validString(body.source_file, 240)
          || (body.occurrences !== undefined && (typeof body.occurrences !== "number" || !Number.isInteger(body.occurrences) || body.occurrences < 1))) {
          return errorResponse(request, env, 400, "invalid_archive_candidate", "Invalid archive search candidate");
        }
        const updated = await sql`
          UPDATE prediction_archive_identity_reviews r
          SET candidate_archive_ids = CASE
                WHEN EXISTS (
                  SELECT 1 FROM jsonb_array_elements(r.candidate_archive_ids) c
                  WHERE c->>'archive_player_id'=${String(body.archive_player_id)}
                ) THEN r.candidate_archive_ids
                ELSE r.candidate_archive_ids || jsonb_build_array(jsonb_build_object(
                  'archive_player_id',${String(body.archive_player_id)}::text,
                  'archive_names',jsonb_build_array(${String(body.archive_name)}::text),
                  'source',${String(body.source)}::text,
                  'season',${String(body.season)}::text,
                  'source_file',${String(body.source_file)}::text,
                  'occurrences',${Number(body.occurrences || 1)}::integer,
                  'manual_search',true
                ))
              END,
              updated_at=now()
          WHERE r.id=${reviewId} AND r.status='pending'
            AND (
            (r.tour='WTA' AND ${String(body.source)}='WTA')
            OR (r.tour IN ('ATP','CHALLENGER') AND ${String(body.source)} IN ('ATP','Challanger','Qualify'))
            OR (
              r.tour='CHALLENGER'
              AND ${String(body.source)}='WTA'
              AND (
                COALESCE(r.source_context->>'tournament','') ILIKE '%WTA%'
                OR EXISTS (
                  SELECT 1 FROM tennis_events e
                  WHERE e.id=r.event_id
                    AND (
                      e.competition_label='WTA'
                      OR e.tournament_name ILIKE '%WTA%'
                    )
                )
              )
            )
          )
          RETURNING r.id,r.candidate_archive_ids
        `;
        if (!updated.length) return errorResponse(request, env, 409, "review_not_pending_or_tour_mismatch", "Review is no longer pending or archive tour does not match");
        await sql`
          INSERT INTO admin_action_audit (actor_user_id,action,entity_type,entity_id,after_state,note)
          VALUES (${user.id}::uuid,'add_archive_candidate','prediction_archive_identity_review',${String(reviewId)},
            jsonb_build_object('archive_player_id',${String(body.archive_player_id)}::text,'source',${String(body.source)}::text,'season',${String(body.season)}::text),
            'Manual archive search candidate')
        `;
        return json(request, env, { review: updated[0] });
      }

      const archiveMerge = url.pathname.match(/^\/admin\/archive-identity-review\/(\d+)\/merge-duplicate$/);
      if (archiveMerge && request.method === "POST") {
        const reviewId = Number(archiveMerge[1]);
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => key !== "archive_player_id")
          || !validString(body.archive_player_id, 80)) {
          return errorResponse(request, env, 400, "invalid_archive_merge", "Invalid archive identity merge request");
        }
        try {
          const selectedArchiveId = String(body.archive_player_id);
          const review = await sql`
            SELECT id,player_id::text,candidate_archive_ids
            FROM prediction_archive_identity_reviews
            WHERE id=${reviewId} AND status='pending'
          `;
          if (!review.length) return errorResponse(request, env, 409, "archive_merge_not_allowed", "Review is no longer pending");
          const isCandidate = Array.isArray(review[0].candidate_archive_ids)
            && review[0].candidate_archive_ids.some((candidate: { archive_player_id?: string }) => candidate?.archive_player_id === selectedArchiveId);
          if (!isCandidate) return errorResponse(request, env, 409, "archive_merge_not_allowed", "This archive ID is not a saved candidate");

          const [legacyArchiveProvider, atpArchiveProvider, wtaArchiveProvider] = ARCHIVE_IDENTITY_PROVIDER_SCOPES;
          const archiveOwners = await sql`
            SELECT DISTINCT i.player_id::text AS player_id
            FROM tennis_player_provider_ids i
            JOIN tennis_players p ON p.id=i.player_id AND p.merged_into_player_id IS NULL
            WHERE i.provider IN (${legacyArchiveProvider},${atpArchiveProvider},${wtaArchiveProvider})
              AND i.provider_player_id=${selectedArchiveId}
            ORDER BY 1  -- SELECT DISTINCT: ORDER BY must use the selected expression (42P10)
          `;
          if (!archiveOwners.length) return errorResponse(request, env, 409, "archive_id_not_assigned", "Selected archive ID is not assigned to an active canonical player");
          if (archiveOwners.length > 1) return errorResponse(request, env, 409, "archive_id_ambiguous_across_tours", "Archive ID maps to multiple canonical players; manual review is required");

          // If the merge already succeeded earlier, the review's player now equals
          // the archive owner. Treat this as completion, not as a second merge.
          let survivorId = String(archiveOwners[0].player_id);
          if (String(review[0].player_id) !== survivorId) {
            const merged = await sql`
              SELECT public.admin_merge_player_into_archive_owner(
                ${String(review[0].player_id)}::uuid,${selectedArchiveId},${user.id}::uuid
              )::text AS survivor_id
            `;
            survivorId = String(merged[0]?.survivor_id || "");
            if (!survivorId) throw new Error("archive_merge_did_not_return_survivor");
          }

          const resolved = await sql`
            UPDATE prediction_archive_identity_reviews
            SET status='approved',
                selected_archive_player_id=${selectedArchiveId},
                reviewed_by=${user.id}::uuid,
                reviewed_at=now(),
                updated_at=now()
            WHERE id=${reviewId} AND status='pending'
            RETURNING id,status,player_id::text
          `;
          if (!resolved.length) return errorResponse(request, env, 409, "archive_review_already_resolved", "Profile merge completed, but this review was already resolved");
          await sql`
            INSERT INTO admin_action_audit (actor_user_id,action,entity_type,entity_id,after_state,note)
            VALUES (${user.id}::uuid,'merge_abbreviated_player_profile',
              'prediction_archive_identity_review',${String(reviewId)},
              jsonb_build_object('survivor_player_id',${survivorId}::text,
                'archive_player_id',${selectedArchiveId}::text),
              'Admin-approved archive identity merge; review closed')
          `;
          return json(request, env, { id: reviewId, survivor_player_id: survivorId, status: "approved" });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (/archive_id_not_assigned|archive_id_ambiguous_across_tours|profiles_already_same|duplicate_profile_missing|duplicate_name_not_abbreviated|surname_does_not_match|initial_does_not_match|provider_id_conflict|player_facts_conflict|duplicate_event_review_collision|archive_review_collision/i.test(message)) {
            return errorResponse(request, env, 409, "archive_merge_conflict", message);
          }
          throw error;
        }
      }

      const archiveDecision = url.pathname.match(/^\/admin\/archive-identity-review\/(\d+)\/decision$/);
      if (archiveDecision && request.method === "POST") {
        const reviewId = Number(archiveDecision[1]);
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => !["action","archive_player_id","note"].includes(key))
          || !["approve","reject","defer"].includes(String(body.action))
          || (body.note !== undefined && typeof body.note !== "string")
          || (body.action === "approve" && !validString(body.archive_player_id, 80))) {
          return errorResponse(request, env, 400, "invalid_archive_identity_decision", "Invalid archive identity decision");
        }
        if (body.action !== "approve") {
          const status = body.action === "reject" ? "rejected" : "deferred";
          const updated = await sql`
            WITH changed AS (
              UPDATE prediction_archive_identity_reviews
              SET status=${status}, reviewed_by=${user.id}::uuid, reviewed_at=now(), updated_at=now()
              WHERE id=${reviewId} AND status='pending'
              RETURNING id,status
            ), audited AS (
              INSERT INTO admin_action_audit (actor_user_id,action,entity_type,entity_id,after_state,note)
              SELECT ${user.id}::uuid,${String(body.action)},'prediction_archive_identity_review',${String(reviewId)},
                jsonb_build_object('status',${status}::text),${typeof body.note === "string" ? body.note.slice(0,500) : null}
              FROM changed
              RETURNING 1 AS id
            )
            SELECT changed.id,changed.status FROM changed CROSS JOIN audited
          `;
          if (!updated.length) return errorResponse(request, env, 409, "review_not_pending", "Review is no longer pending");
          return json(request, env, { review: updated[0] });
        }
        const selected = String(body.archive_player_id);
        const result = await sql`
          WITH review AS MATERIALIZED (
            SELECT * FROM prediction_archive_identity_reviews
            WHERE id=${reviewId} AND status='pending' FOR UPDATE
          ), candidate AS MATERIALIZED (
            SELECT r.player_id,r.observed_name,r.tour
            FROM review r
            WHERE EXISTS (
              SELECT 1 FROM jsonb_array_elements(r.candidate_archive_ids) c
              WHERE c->>'archive_player_id'=${selected}
            )
          ), collision AS MATERIALIZED (
            SELECT 1 FROM tennis_player_provider_ids
            WHERE provider='predyktor_archive' AND provider_player_id=${selected}
              AND player_id<>(SELECT player_id FROM candidate)
          ), inserted AS (
            INSERT INTO tennis_player_provider_ids
              (player_id,provider,provider_player_id,provider_name,metadata)
            SELECT player_id,'predyktor_archive',${selected},observed_name,
              jsonb_build_object('source','admin_prediction_archive_review','review_id',${reviewId}::integer,'tour',tour::text)
            FROM candidate WHERE NOT EXISTS (SELECT 1 FROM collision)
            ON CONFLICT (provider,provider_player_id) DO UPDATE
              SET last_seen_at=now()
              WHERE tennis_player_provider_ids.player_id=EXCLUDED.player_id
            RETURNING player_id
          ), updated AS (
            UPDATE prediction_archive_identity_reviews r
            SET status='approved',selected_archive_player_id=${selected},
                reviewed_by=${user.id}::uuid,reviewed_at=now(),updated_at=now()
            FROM candidate c,inserted i
            WHERE r.id=${reviewId} AND r.player_id=c.player_id AND i.player_id=c.player_id
            RETURNING r.id,r.status,r.player_id::text
          ), audited AS (
            INSERT INTO admin_action_audit (actor_user_id,action,entity_type,entity_id,after_state,note)
            SELECT ${user.id}::uuid,'approve','prediction_archive_identity_review',${String(reviewId)},
              jsonb_build_object('archive_player_id',${selected}::text,'player_id',updated.player_id::text),
              ${typeof body.note === "string" ? body.note.slice(0,500) : null}::text
            FROM updated
            RETURNING 1 AS id
          )
          SELECT updated.* FROM updated CROSS JOIN audited
        `;
        if (!result.length) return errorResponse(request, env, 409, "archive_identity_conflict", "Wybrane ID nie jest kandydatem albo należy już do innego profilu. Jeśli ID jest przypisane do właściwego zawodnika, użyj „Scal z profilem posiadającym ID”, a nie zwykłego zatwierdzenia.");
        return json(request, env, { review: result[0], archive_player_id: selected });
      }

      if (url.pathname === "/admin/events/review" && request.method === "GET") {
        const rows = await sql`
          WITH recent AS (
            SELECT e.id,e.player_a_id,e.player_b_id,e.scheduled_at,e.tournament_name,
                   e.competition_label,e.status,e.created_at,
                   pa.display_name AS player_a,pb.display_name AS player_b,
                   LEAST(e.player_a_id::text,e.player_b_id::text) AS p1,
                   GREATEST(e.player_a_id::text,e.player_b_id::text) AS p2
            FROM tennis_events e
            JOIN tennis_players pa ON pa.id=e.player_a_id
            JOIN tennis_players pb ON pb.id=e.player_b_id
            WHERE e.status='scheduled'
              AND e.scheduled_at >= now()-interval '14 days'
              AND e.scheduled_at < now()+interval '14 days'
          ), pairs AS (
            SELECT a.*,b.id AS other_id,b.scheduled_at AS other_scheduled_at,
                   b.tournament_name AS other_tournament_name,
                   b.competition_label AS other_competition_label,
                   b.created_at AS other_created_at,
                   abs(extract(epoch FROM (a.scheduled_at-b.scheduled_at)))::int AS time_delta_seconds,
                   b.player_a AS other_player_a,b.player_b AS other_player_b
            FROM recent a JOIN recent b
              ON a.p1=b.p1 AND a.p2=b.p2 AND a.id::text < b.id::text
             AND (a.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date
                 = (b.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date
             AND abs(extract(epoch FROM (a.scheduled_at-b.scheduled_at))) <= 35*60
             AND coalesce(a.tournament_name,'') <> ''
             AND (
               lower(regexp_replace(a.tournament_name,'[^a-z0-9]+','','g'))
                 LIKE '%' || lower(regexp_replace(b.tournament_name,'[^a-z0-9]+','','g')) || '%'
               OR lower(regexp_replace(b.tournament_name,'[^a-z0-9]+','','g'))
                 LIKE '%' || lower(regexp_replace(a.tournament_name,'[^a-z0-9]+','','g')) || '%'
             )
             AND (
               EXISTS (SELECT 1 FROM tennis_event_provider_ids m WHERE m.event_id=a.id)
               OR EXISTS (SELECT 1 FROM tennis_event_provider_ids m WHERE m.event_id=b.id)
             )
             AND NOT EXISTS (
               SELECT 1 FROM tennis_event_provider_ids dm
               JOIN tennis_event_provider_ids sm ON sm.event_id=a.id AND sm.provider=dm.provider
               WHERE dm.event_id=b.id
             )
          )
          SELECT p.id::text AS event_a_id,p.other_id::text AS event_b_id,
                 p.player_a,p.player_b,p.scheduled_at AS scheduled_a,
                 p.other_scheduled_at AS scheduled_b,p.tournament_name,
                 p.competition_label,p.time_delta_seconds,
                 (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                    'provider',m.provider,'provider_event_id',m.provider_event_id,
                    'mapping_method',m.mapping_method,'confidence',m.confidence,
                    'is_verified',m.is_verified) ORDER BY m.provider),'[]'::jsonb)
                  FROM tennis_event_provider_ids m WHERE m.event_id=p.id) AS providers_a,
                 (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                    'provider',m.provider,'provider_event_id',m.provider_event_id,
                    'mapping_method',m.mapping_method,'confidence',m.confidence,
                    'is_verified',m.is_verified) ORDER BY m.provider),'[]'::jsonb)
                  FROM tennis_event_provider_ids m WHERE m.event_id=p.other_id) AS providers_b,
                 CASE WHEN p.created_at<=p.other_created_at THEN p.id::text ELSE p.other_id::text END AS suggested_survivor_id
          FROM pairs p
          ORDER BY p.scheduled_at DESC,p.player_a,p.player_b LIMIT 300
        `;
        return json(request, env, { events: rows, note: "Manual merge candidates only. Each merge is revalidated and audited in the database." });
      }

      const eventMerge = url.pathname.match(/^\/admin\/events\/([0-9a-f-]{36})\/merge$/i);
      if (eventMerge && request.method === "POST") {
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => !["survivor_event_id","duplicate_event_id"].includes(key))
          || !UUID_PATTERN.test(String(body.survivor_event_id ?? ""))
          || !UUID_PATTERN.test(String(body.duplicate_event_id ?? ""))
          || String(body.survivor_event_id) === String(body.duplicate_event_id)) {
          return errorResponse(request, env, 400, "invalid_event_merge", "Invalid event merge request");
        }
        if (String(body.survivor_event_id) !== eventMerge[1]) {
          return errorResponse(request, env, 400, "event_merge_path_mismatch", "Survivor event ID must match the request path");
        }
        const merged = await sql`
          SELECT * FROM public.admin_merge_tennis_events(
            ${String(body.survivor_event_id)}::uuid,
            ${String(body.duplicate_event_id)}::uuid,
            ${user.id}::uuid
          )
        `;
        if (!merged.length) return errorResponse(request, env, 409, "event_merge_rejected", "The events failed the safety checks");
        return json(request, env, { merge: merged[0] });
      }

      const eventMatchDecision = url.pathname.match(/^\/admin\/event-match-review\/(\d+)\/decision$/);
      if (eventMatchDecision && request.method === "POST") {
        const reviewId = Number(eventMatchDecision[1]);
        const body = await readJson(request);
        if (!Number.isSafeInteger(reviewId) || reviewId <= 0 || !body
          || Object.keys(body).some((key) => !["action","player_a_id","player_b_id","note"].includes(key))
          || !["approve","no_candidate","reject","defer"].includes(String(body.action))
          || (body.note !== undefined && typeof body.note !== "string")
          || (body.action === "approve" && (!UUID_PATTERN.test(String(body.player_a_id ?? ""))
            || !UUID_PATTERN.test(String(body.player_b_id ?? ""))
            || String(body.player_a_id) === String(body.player_b_id)))) {
          return errorResponse(request, env, 400, "invalid_event_match_decision", "Invalid event match review decision");
        }

        const reviewRows = await sql`
          SELECT id,provider,provider_event_id,observed_fixture,status
          FROM admin_event_match_reviews
          WHERE id=${reviewId}
          LIMIT 1
        `;
        const review = reviewRows[0];
        if (!review) return errorResponse(request, env, 404, "event_match_review_not_found", "Event match review not found");
        if (!["pending","deferred"].includes(String(review.status))) {
          return errorResponse(request, env, 409, "event_match_review_not_pending", "This event match review has already been decided");
        }
        const fixture = review.observed_fixture && typeof review.observed_fixture === "object"
          ? review.observed_fixture as Record<string, unknown> : {};
        const nameA = typeof fixture.participant_a_name === "string" ? fixture.participant_a_name.trim() : "";
        const nameB = typeof fixture.participant_b_name === "string" ? fixture.participant_b_name.trim() : "";
        const normalizedA = normalizePlayerIdentityName(nameA);
        const normalizedB = normalizePlayerIdentityName(nameB);
        if (!nameA || !nameB || !normalizedA || !normalizedB || normalizedA === normalizedB) {
          return errorResponse(request, env, 409, "event_match_review_missing_names", "The review does not contain two distinct participant names");
        }
        if (isGenericPlayerPlaceholder(nameA) || isGenericPlayerPlaceholder(nameB)) {
          return errorResponse(request, env, 409, "generic_bookmaker_placeholder", "A generic bookmaker label such as Typ A or Player B cannot be approved as a player identity");
        }
        const note = typeof body.note === "string" ? body.note.trim().slice(0,500) : null;

        if (body.action === "approve") {
          try {
            const resolved = await sql`
              SELECT * FROM public.admin_resolve_event_match_review(
                ${reviewId}::bigint,
                ${String(body.player_a_id)}::uuid,
                ${String(body.player_b_id)}::uuid,
                ${normalizedA},
                ${normalizedB},
                ${profile.auth_user_id}::uuid,
                ${note}
              )
            `;
            if (!resolved.length) return errorResponse(request, env, 409, "event_match_review_conflict", "The selected players do not resolve to one unique canonical event");
            return json(request, env, { id: reviewId, status: "approved", event_id: resolved[0].event_id });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (/canonical_event_pair_not_unique|provider_event_id_already_mapped|event_already_has_another_fixture|player_alias_collision|canonical_player_not_active|canonical_player_not_archive_backed|event_match_review_not_pending|generic_bookmaker_placeholder/i.test(message)) {
              return errorResponse(request, env, 409, "event_match_review_conflict", "The selected players conflict with an existing identity or do not resolve to one unique canonical event");
            }
            throw error;
          }
        }

        if (body.action === "no_candidate") {
          try {
            const result = await sql`
              SELECT * FROM public.admin_update_event_match_review(
                ${reviewId}::bigint,'no_candidate',${normalizedA},${normalizedB},
                ${profile.auth_user_id}::uuid,${note}
              )
            `;
            if (!result.length) return errorResponse(request, env, 409, "event_match_review_not_pending", "This event match review has already been decided");
            return json(request, env, {
              id: reviewId,
              status: "deferred",
              player_reviews_created: Number(result[0].player_reviews_created || 0),
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (/event_match_review_not_pending|event_match_review_missing_distinct_participant_names|generic_bookmaker_placeholder/i.test(message)) {
              return errorResponse(request, env, 409, "event_match_review_conflict", "This review cannot be sent to player identity review");
            }
            throw error;
          }
        }

        const action = body.action === "reject" ? "reject" : "defer";
        try {
          const result = await sql`
            SELECT * FROM public.admin_update_event_match_review(
              ${reviewId}::bigint,${action},NULL,NULL,${profile.auth_user_id}::uuid,${note}
            )
          `;
          if (!result.length) return errorResponse(request, env, 409, "event_match_review_not_pending", "This event match review has already been decided");
          return json(request, env, { id: reviewId, status: result[0].status });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (/event_match_review_not_pending/i.test(message)) {
            return errorResponse(request, env, 409, "event_match_review_not_pending", "This event match review has already been decided");
          }
          throw error;
        }
      }

      const identityDecision = url.pathname.match(/^\/admin\/identity-review\/(\d+)\/decision$/);
      if (identityDecision && request.method === "POST") {
        const reviewId = Number(identityDecision[1]);
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => !["action","player_id","note","manual"].includes(key))
          || !["approve","reject"].includes(String(body.action))
          || (body.action === "approve" && !UUID_PATTERN.test(String(body.player_id ?? "")))
          || (body.note !== undefined && typeof body.note !== "string")
          || (body.manual !== undefined && typeof body.manual !== "boolean")) {
          return errorResponse(request, env, 400, "invalid_identity_decision", "Invalid identity review decision");
        }
        if (body.action === "reject") {
          const rejected = await sql`
            WITH changed AS (
              UPDATE tennis_player_identity_review
              SET status='rejected', updated_at=now()
              WHERE id=${reviewId} AND status='pending'
              RETURNING id
            ), audited AS (
              INSERT INTO admin_action_audit (actor_user_id,action,entity_type,entity_id,after_state,note)
              SELECT ${user.id}::uuid,'reject','player_identity_review',${String(reviewId)},
                '{"status":"rejected"}'::jsonb,${typeof body.note === "string" ? body.note.slice(0,500) : null}
              FROM changed
              RETURNING 1 AS id
            )
            SELECT changed.id FROM changed CROSS JOIN audited
          `;
          if (!rejected.length) return errorResponse(request, env, 409, "review_not_pending", "Review is no longer pending");
          return json(request, env, { id: reviewId, status: "rejected" });
        }
        // Rola panelu może dopisywać do admin_action_audit, ale nie czyta tej tabeli, więc RETURNING id kończyło się błędem 42501 (właściciel, 31.12.2026, 22:14). Stąd RETURNING 1.
        const result = await sql`
          WITH review AS MATERIALIZED (
            SELECT * FROM tennis_player_identity_review
            WHERE id=${reviewId} AND status='pending' FOR UPDATE
          ), target AS MATERIALIZED (
            SELECT p.id, r.observed_name, r.normalized_name, r.provider,
                   r.provider_player_id, r.id AS review_id
            FROM review r JOIN tennis_players p ON p.id=${String(body.player_id)}::uuid
            WHERE public.tennis_player_has_archive_identity(p.id)
              AND (
                r.candidate_player_ids @> to_jsonb(ARRAY[p.id::text])
                OR EXISTS (
                  SELECT 1 FROM tennis_player_provider_ids x
                  WHERE x.provider=r.provider AND x.provider_player_id=r.provider_player_id
                    AND x.player_id=p.id AND r.provider_player_id IS NOT NULL
                )
                OR ${body.manual === true}
              )
          ), collision AS (
            SELECT 1 FROM target t JOIN tennis_player_provider_ids x
              ON x.provider=t.provider AND x.provider_player_id=t.provider_player_id
            WHERE t.provider_player_id IS NOT NULL AND x.player_id<>t.id
          ), alias_write AS (
            INSERT INTO tennis_player_aliases
              (player_id,alias,normalized_alias,provider,alias_type,confidence,status,is_verified)
            SELECT id,observed_name,normalized_name,provider,'display_name',1,'confirmed',true
            FROM target WHERE NOT EXISTS (SELECT 1 FROM collision)
            ON CONFLICT (player_id,provider,normalized_alias,alias_type)
            DO UPDATE SET alias=EXCLUDED.alias,status='confirmed',is_verified=true,confidence=1
            RETURNING id
          ), provider_write AS (
            INSERT INTO tennis_player_provider_ids
              (player_id,provider,provider_player_id,provider_name,metadata)
            SELECT id,provider,provider_player_id,observed_name,
                   jsonb_build_object('source','admin_identity_review','review_id',review_id)
            FROM target
            WHERE provider_player_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM collision)
            ON CONFLICT (provider,provider_player_id)
            DO UPDATE SET provider_name=EXCLUDED.provider_name,
                          metadata=tennis_player_provider_ids.metadata || EXCLUDED.metadata,
                          last_seen_at=now()
            WHERE tennis_player_provider_ids.player_id=EXCLUDED.player_id
            RETURNING id
          ), review_write AS (
            UPDATE tennis_player_identity_review r
            SET status='resolved',updated_at=now()
            FROM target t,alias_write a
            WHERE r.id=t.review_id
              AND (t.provider_player_id IS NULL OR EXISTS (SELECT 1 FROM provider_write)
                   OR EXISTS (SELECT 1 FROM tennis_player_provider_ids x
                     WHERE x.provider=t.provider AND x.provider_player_id=t.provider_player_id AND x.player_id=t.id))
            RETURNING r.id
          ), audited AS (
            INSERT INTO admin_action_audit (actor_user_id,action,entity_type,entity_id,after_state,note)
            SELECT ${user.id}::uuid,'approve','player_identity_review',${String(reviewId)},
              jsonb_build_object('player_id',${String(body.player_id)}::uuid,'manual_override',${body.manual === true}::boolean),
              ${typeof body.note === "string" ? body.note.slice(0,500) : null}
            FROM review_write
            RETURNING 1 AS id
          )
          SELECT review_write.id FROM review_write CROSS JOIN audited
        `;
        if (!result.length) return errorResponse(request, env, 409, "identity_conflict", "The selected player is not an allowed candidate or the provider ID is already assigned elsewhere");
        return json(request, env, { id: reviewId, status: "resolved", player_id: String(body.player_id) });
      }

      const identityCreate = url.pathname.match(/^\/admin\/identity-review\/(\d+)\/create-player$/);
      if (identityCreate && request.method === "POST") {
        return errorResponse(
          request, env, 409, "player_creation_from_bookmaker_disabled",
          "Canonical player profiles cannot be created from bookmaker names. Select an existing historical player or wait for the canonical STS/CSV registry to include the player.",
        );
      }

      if (url.pathname === "/admin/users") {
        if (profile.role !== "admin") return errorResponse(request, env, 403, "admin_required", "Administrator access required");
        if (request.method !== "GET") return errorResponse(request, env, 405, "method_not_allowed", "Method not allowed");
        const q = String(url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 100);
        const only = String(url.searchParams.get("only") ?? ""), sort = String(url.searchParams.get("sort") ?? "staff");
        if (!["", "premium", "free", "staff", "new", "suspended"].includes(only) || !["staff", "new", "old", "name", "expires"].includes(sort)) return errorResponse(request, env, 400, "invalid_user_filter", "Unknown filter");
        const rows = await sql`
          SELECT p.auth_user_id::text, p.email, p.display_name, p.role, p.status, p.created_at, p.updated_at, e.plan, e.valid_until,
                 (m.auth_user_id IS NOT NULL) AS moderator, (ed.auth_user_id IS NOT NULL) AS editor, count(*) OVER ()::int AS total
          FROM app_private.user_profiles p
          LEFT JOIN app_private.user_entitlements e ON e.auth_user_id = p.auth_user_id
          LEFT JOIN app_private.chat_moderators m ON m.auth_user_id = p.auth_user_id
          LEFT JOIN app_private.editors ed ON ed.auth_user_id = p.auth_user_id
          WHERE (${q} = '' OR strpos(lower(p.email), ${q}) > 0 OR strpos(lower(COALESCE(p.display_name, '')), ${q}) > 0)
            AND CASE ${only} WHEN 'premium' THEN p.role <> 'admin' AND m.auth_user_id IS NULL AND ed.auth_user_id IS NULL AND e.plan = 'premium' AND (e.valid_until IS NULL OR e.valid_until > now())
              WHEN 'free' THEN p.role <> 'admin' AND m.auth_user_id IS NULL AND ed.auth_user_id IS NULL AND NOT COALESCE(e.plan = 'premium' AND (e.valid_until IS NULL OR e.valid_until > now()), false)
              WHEN 'staff' THEN p.role = 'admin' OR m.auth_user_id IS NOT NULL OR ed.auth_user_id IS NOT NULL
              WHEN 'new' THEN p.created_at > now() - interval '7 days' WHEN 'suspended' THEN p.status = 'suspended' ELSE true END
          ORDER BY CASE WHEN ${sort} = 'staff' THEN (p.role = 'admin' OR m.auth_user_id IS NOT NULL OR ed.auth_user_id IS NOT NULL) END DESC NULLS LAST,
            CASE WHEN ${sort} = 'name' THEN lower(COALESCE(p.display_name, p.email)) END, CASE WHEN ${sort} = 'old' THEN p.created_at END, CASE WHEN ${sort} = 'expires' THEN e.valid_until END NULLS LAST, p.created_at DESC
          LIMIT 250
        `;
        return json(request, env, { total: rows[0]?.total ?? 0, users: rows.map(({ total: _total, ...u }: Record<string, any>) => ({ ...u, plan_active: resolveTipEntitlements({ role: u.role, plan: u.plan ?? null, validUntil: u.valid_until ? new Date(u.valid_until).toISOString() : null }).isPremium })) });
      }

      // Role zespołu (25.12.2026): PATCH /admin/users/:id/staff {role: "editor" | "moderator", on}. Można mieć obie. Każda zmiana zostaje w dzienniku.
      const userStaff = url.pathname.match(/^\/admin\/users\/([0-9a-f-]{36})\/staff$/i);
      if (userStaff) {
        if (profile.role !== "admin") return errorResponse(request, env, 403, "admin_required", "Administrator access required");
        if (request.method !== "PATCH") return errorResponse(request, env, 405, "method_not_allowed", "Method not allowed");
        const body = await readJson(request), targetId = userStaff[1]!, on = body?.on === true;
        if (!body || !UUID_PATTERN.test(targetId) || typeof body.on !== "boolean" || !["editor", "moderator"].includes(String(body.role))) return errorResponse(request, env, 400, "invalid_staff_role", "role must be editor or moderator, on must be a boolean");
        const target = (await sql`SELECT role, display_name FROM app_private.user_profiles WHERE auth_user_id = ${targetId}::uuid`)[0];
        if (!target) return errorResponse(request, env, 404, "user_not_found", "User not found");
        if (target.role === "admin") return errorResponse(request, env, 409, "already_admin", "Administrators already have every role");
        // Zmiana roli i wpis w dzienniku to jedno zapytanie; powtórzona zmiana niczego nie dopisuje.
        if (body.role === "editor") {
          if (on) await sql`WITH c AS (INSERT INTO app_private.editors (auth_user_id, granted_by) VALUES (${targetId}::uuid, ${user.id}::uuid) ON CONFLICT (auth_user_id) DO NOTHING RETURNING auth_user_id)
            INSERT INTO app_private.editor_log (auth_user_id, action, actor_id) SELECT auth_user_id, 'grant', ${user.id}::uuid FROM c`;
          else await sql`WITH c AS (DELETE FROM app_private.editors WHERE auth_user_id = ${targetId}::uuid RETURNING auth_user_id)
            INSERT INTO app_private.editor_log (auth_user_id, action, actor_id) SELECT auth_user_id, 'revoke', ${user.id}::uuid FROM c`;
        } else if (on) await sql`WITH c AS (INSERT INTO app_private.chat_moderators (auth_user_id, granted_by) VALUES (${targetId}::uuid, ${user.id}::uuid) ON CONFLICT (auth_user_id) DO NOTHING RETURNING auth_user_id)
            INSERT INTO app_private.chat_moderator_log (auth_user_id, action, actor_id) SELECT auth_user_id, 'grant', ${user.id}::uuid FROM c`;
        else await sql`WITH c AS (DELETE FROM app_private.chat_moderators WHERE auth_user_id = ${targetId}::uuid RETURNING auth_user_id)
            INSERT INTO app_private.chat_moderator_log (auth_user_id, action, actor_id) SELECT auth_user_id, 'revoke', ${user.id}::uuid FROM c`;
        const staff = await staffRoles(sql, targetId), vip = (await entitlementOf(sql, targetId, target.role, staff)).isPremium;
        // Otwarte okna czatu dowiadują się od razu; błąd czatu nie cofa zmiany.
        try { await env.CHAT_ADMIN?.setRole?.({ uid: targetId, mod: staff.mod, vip, badge: staff.mod ? "mod" : vip ? "vip" : null, nick: target.display_name ?? "" }); } catch (e) { console.warn("chat_role_relay_failed", String(e)); }
        return json(request, env, { user: { auth_user_id: targetId, moderator: staff.mod, editor: staff.editor, premium: vip } });
      }

      // Statystyki strony (25.12.2026), tylko admin.
      if (url.pathname === "/admin/waitlist" && request.method === "GET") {
        if (!env.WAITLIST) return errorResponse(request, env, 503, "waitlist_not_configured", "Waitlist is unavailable");
        return json(request, env, await waitlistReport(env, url.searchParams.get("people") === "1"));
      }
      if (url.pathname === "/admin/site-stats" && request.method === "GET") {
        if (!env.SITE_STATS) return errorResponse(request, env, 503, "site_stats_not_configured", "Site statistics are unavailable");
        const range = reportRange(url.searchParams); if (!range) return errorResponse(request, env, 400, "invalid_range", "Zły zakres dat (najwyżej 366 dni, bez przyszłości)");
        const d = await siteReport(env.SITE_STATS, range, reportFilters(url.searchParams));
        // Tytuły zamiast adresów. Usunięty albo wycofany materiał zostaje pod adresem.
        await Promise.all(d.content.posts.map(async (p: Record<string, any>) => { const slug = String(p.k).split("/").pop()!; try { const f = await env.NEWS?.publicPost(slug); if (f?.ok) p.title = f.post.title; } catch { /* zostaje adres */ } }));
        const ids = d.content.tips.map((t: Record<string, any>) => String(t.k).split("/").pop()!).filter((id: string) => UUID_PATTERN.test(id));
        if (ids.length) { const found = new Map((await sql`SELECT p.id::text, COALESCE(pa.display_name, sm.home) AS a, COALESCE(pb.display_name, sm.away) AS b, COALESCE(e.scheduled_at, sm.start_at) AS at FROM public.published_tips p
            LEFT JOIN public.tennis_events e ON e.id = p.event_id LEFT JOIN public.tennis_players pa ON pa.id = e.player_a_id LEFT JOIN public.tennis_players pb ON pb.id = e.player_b_id LEFT JOIN public.sport_matches sm ON sm.id = p.match_id
            WHERE p.id = ANY(${ids}::uuid[])`).map((t: Record<string, any>) => [t.id, t])); for (const t of d.content.tips) { const f = found.get(String(t.k).split("/").pop()) as Record<string, any> | undefined; if (f?.a) { t.title = f.a + " – " + f.b; t.at = f.at; } } }
        return json(request, env, d);
      }

      if ((url.pathname === "/admin/account-stats" || url.pathname === "/admin/activity-stats") && request.method === "GET") {
        const range = reportRange(url.searchParams); if (!range) return errorResponse(request, env, 400, "invalid_range", "Zły zakres dat (najwyżej 366 dni, bez przyszłości)");
        const reader = neon(env.NEON_DATABASE_URL!) as any;
        return json(request, env, { ...range, ...(url.pathname === "/admin/account-stats" ? await accountStats(sql as any, reader, range) : await activityStats(reader, range)) });
      }

      // Owltips OT-15: plans live in app_private.user_entitlements, derived from
      // audited grants. Admins change them only through the grant functions.
      const userEntitlement = url.pathname.match(/^\/admin\/users\/([0-9a-f-]{36})\/entitlement$/i);
      if (userEntitlement) {
        if (profile.role !== "admin") return errorResponse(request, env, 403, "admin_required", "Administrator access required");
        const targetId = userEntitlement[1];
        if (request.method === "GET") {
          const [current, grants, audit] = await Promise.all([
            sql`SELECT plan, valid_until, source, updated_at FROM app_private.user_entitlements
                WHERE auth_user_id=${targetId}::uuid LIMIT 1`,
            sql`SELECT id, source, source_ref, starts_at, ends_at, reason, created_by::text, created_at,
                       revoked_at, revoked_by::text, revoke_reason
                FROM app_private.entitlement_grants WHERE auth_user_id=${targetId}::uuid ORDER BY created_at DESC, id DESC`,
            sql`SELECT action, grant_id, before_state, after_state, reason, actor_user_id::text, created_at
                FROM app_private.entitlement_audit WHERE auth_user_id=${targetId}::uuid
                  AND action <> 'recomputed' ORDER BY created_at DESC, id DESC LIMIT 100`,
          ]);
          return json(request, env, {
            entitlement: current[0] ?? { plan: "free", valid_until: null, source: null }, grants, audit,
          });
        }
        if (request.method !== "PATCH") return errorResponse(request, env, 405, "method_not_allowed", "Method not allowed");
        const body = await readJson(request);
        const validUntil = body?.valid_until;
        if (!body || Object.keys(body).some((key) => !["plan","valid_until","reason"].includes(key))
          || !["free","premium"].includes(String(body.plan))
          || !validString(body.reason, 500)
          || (validUntil !== undefined && validUntil !== null
              && (typeof validUntil !== "string" || !Number.isFinite(Date.parse(validUntil))))
          || (body.plan === "free" && validUntil !== undefined && validUntil !== null)) {
          return errorResponse(request, env, 400, "invalid_entitlement",
            "plan must be free or premium, a reason is required, valid_until only for premium");
        }
        try {
          const rows = body.plan === "premium"
            ? await sql`SELECT plan, valid_until, grant_id FROM app_private.admin_set_premium(
                ${targetId}::uuid, ${validUntil ?? null}::timestamptz, ${body.reason}, ${user.id}::uuid)`
            : await sql`SELECT plan, valid_until, revoked FROM app_private.admin_revoke_premium(
                ${targetId}::uuid, ${body.reason}, ${user.id}::uuid)`;
          return json(request, env, { entitlement: rows[0] });
        } catch (error) {
          const code = (error as { code?: string })?.code;
          if (code === "P0002") return errorResponse(request, env, 404, "user_not_found", "User not found");
          if (code === "22023") return errorResponse(request, env, 400, "invalid_entitlement", "End date must be in the future");
          throw error;
        }
      }

      if (url.pathname.startsWith("/admin/users/")) {
        if (profile.role !== "admin") return errorResponse(request, env, 403, "admin_required", "Administrator access required");
        if (request.method !== "PATCH") return errorResponse(request, env, 405, "method_not_allowed", "Method not allowed");
        const targetId = url.pathname.slice("/admin/users/".length);
        if (!UUID_PATTERN.test(targetId)) return errorResponse(request, env, 400, "invalid_user_id", "Invalid user identifier");
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => !["role", "status"].includes(key))
          || (body.role === undefined && body.status === undefined)
          || (body.role !== undefined && !isRole(body.role))
          || (body.status !== undefined && !isStatus(body.status))) {
          return errorResponse(request, env, 400, "invalid_user_update", "Only valid role and status changes are allowed");
        }
        if (targetId.toLowerCase() === user.id.toLowerCase()
          && ((body.role !== undefined && body.role !== "admin") || (body.status !== undefined && body.status !== "active"))) {
          return errorResponse(request, env, 409, "self_lockout_prevented", "You cannot remove your own administrator access or suspend your own account");
        }
        const rows = await sql`
          UPDATE app_private.user_profiles
          SET role = COALESCE(${body.role ?? null}, role),
              status = COALESCE(${body.status ?? null}, status),
              updated_at = now()
          WHERE auth_user_id = ${targetId}::uuid
          RETURNING auth_user_id::text, email, display_name, role, status, created_at, updated_at
        `;
        if (!rows.length) return errorResponse(request, env, 404, "user_not_found", "User not found");
        // Keep the legacy "premium" role in step with the entitlement row, which
        // is what access decisions read. Paid/promotional rows are not touched.
        if (body.role === "premium") {
          await sql`SELECT 1 FROM app_private.admin_set_premium(${targetId}::uuid, NULL,
            'role set to premium in the admin panel', ${user.id}::uuid)`;
        } else if (body.role === "user") {
          await sql`SELECT 1 FROM app_private.admin_revoke_premium(${targetId}::uuid,
            'role set to user in the admin panel', ${user.id}::uuid)`;
        }
        return json(request, env, { user: rows[0] });
      }

      if (url.pathname === "/me" && request.method === "GET") {
        const settings = await sql`
          SELECT locale, timezone, email_notifications, odds_format, theme, show_votes, news_tiles
          FROM app_private.user_settings
          WHERE auth_user_id = ${user.id}::uuid
          LIMIT 1
        `;
        // plan "premium" = VIP (nazwa w interfejsie od 21.12.2026).
        // Alerty na Telegramie nie mają adresu IP, więc bot pamięta, czy ostatnie wejście na stronę było z kraju z naszymi bukmacherami.
        if (env.ALERTS?.setRegion) context?.waitUntil(env.ALERTS.setRegion(user.id, regionOf(request)).catch((e) => console.error("alerts_region_failed", String(e))));
        const staff = await staffRoles(sql, user.id), { plan, until, byRole } = await entitlementOf(sql, user.id, profile.role, staff);
        return json(request, env, { user: { id: user.id, email: profile.email }, profile: { ...profile, plan, vip: plan === "premium", premium_until: until, premium_by_role: byRole, chat_mod: staff.mod || profile.role === "admin", editor: staff.editor || profile.role === "admin", avatar: await avatarOf(sql as any, user.id) }, settings: settings[0] ?? null });
      }

      // Awatar: PUT z plikiem zapisuje (i zastępuje poprzedni), DELETE usuwa.
      if (url.pathname === "/me/avatar") {
        if (!env.PUBLIC_SNAPSHOTS) return errorResponse(request, env, 503, "avatars_not_configured", "Avatars are unavailable");
        if (request.method === "DELETE") { await removeAvatar(sql as any, env.PUBLIC_SNAPSHOTS as any, env.CHAT_ADMIN, user.id); return json(request, env, { avatar: null }); }
        if (request.method !== "PUT") return errorResponse(request, env, 405, "method_not_allowed", "Method not allowed");
        if (Number(request.headers.get("content-length") ?? 0) > AVATAR_MAX_BYTES) return errorResponse(request, env, 413, "invalid_image", "Avatar is too large");
        const r = await saveAvatar(sql as any, env.PUBLIC_SNAPSHOTS as any, env.CHAT_ADMIN, user.id, new Uint8Array(await request.arrayBuffer()));
        if (r.error) return errorResponse(request, env, r.error === "too_fast" ? 429 : 400, r.error, r.error === "too_fast" ? "Wait a moment before changing the avatar again" : "Avatar must be a square WebP or JPEG up to 150×150 px");
        return json(request, env, { avatar: r.avatar });
      }

      // 22.12.2026: usunięcie konta (RODO art. 17). Potwierdzenie: pseudonim (albo e-mail, gdy pseudonimu brak).
      // Kolejność: dane w Neon → powiązania Telegram i wiadomości czatu → konto logowania w Supabase (ostatnie,
      // żeby przy błędzie dało się ponowić z tym samym tokenem; funkcja w Neon jest powtarzalna).
      if (url.pathname === "/me" && request.method === "DELETE") {
        const body = await readJson(request);
        const expected = String(profile.display_name || profile.email || "").trim().toLowerCase();
        const given = typeof body?.confirm === "string" ? body.confirm.trim().toLowerCase() : "";
        if (!expected || given !== expected) return errorResponse(request, env, 400, "confirm_mismatch", "Type your nickname to confirm");
        const avatar = await avatarOf(sql as any, user.id).catch(() => null), locale = (await sql`SELECT locale FROM app_private.user_settings WHERE auth_user_id = ${user.id}::uuid`.catch(() => []))[0]?.locale ?? null;
        const rows = await sql`SELECT deleted, reason FROM app_private.delete_own_account(${user.id}::uuid)` as { deleted: boolean; reason: string }[];
        if (!rows[0]?.deleted) return errorResponse(request, env, 403, rows[0]?.reason || "delete_refused", "This account cannot be deleted here");
        for (const [key, value] of chatTokenCache) if (value.id === user.id) chatTokenCache.delete(key);
        if (avatar) try { await env.PUBLIC_SNAPSHOTS?.delete("avatars/" + avatar); } catch (error) { console.warn("account_delete_avatar_failed", String(error)); }
        // Ranking dla gości leży w pamięci podręcznej: po usunięciu konta pseudonim nie może w niej zostać.
        for (const period of ["all", "30d"]) try { await env.PUBLIC_SNAPSHOTS?.delete("cache/vote-ranking-" + period + ".json"); } catch (error) { console.warn("account_delete_ranking_failed", String(error)); }
        try { await env.ALERTS?.forgetUser?.(user.id, locale); } catch (error) { console.warn("account_delete_alerts_failed", String(error)); }
        try { await env.CHAT_ADMIN?.purgeUser(user.id); } catch (error) { console.warn("account_delete_chat_failed", String(error)); }
        const auth = await fetch(new URL("/rest/v1/rpc/delete_own_account", env.SUPABASE_URL), {
          method: "POST",
          headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY ?? "", authorization: request.headers.get("Authorization") ?? "", "content-type": "application/json" },
          body: "{}",
        });
        if (!auth.ok) {
          console.error("account_delete_auth_failed", auth.status);
          return errorResponse(request, env, 502, "auth_delete_failed", "Account data removed, but the login could not be deleted. Try again.");
        }
        console.log("account_deleted", JSON.stringify({ reason: rows[0].reason }));
        return json(request, env, { ok: true, deleted: true });
      }

      if (url.pathname === "/me" && request.method === "PATCH") {
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => key !== "display_name")
          || (body.display_name !== undefined && body.display_name !== null && typeof body.display_name !== "string")) {
          return errorResponse(request, env, 400, "invalid_body", "Only display_name can be changed");
        }
        const displayName = body.display_name === undefined
          ? profile.display_name
          : String(body.display_name ?? "").trim();
        if (body.display_name !== undefined && profile.display_name) {
          return errorResponse(request, env, 403, "nickname_locked", "Nickname cannot be changed");
        }
        if (!displayName || !NICKNAME_PATTERN.test(displayName)) {
          return errorResponse(request, env, 400, "invalid_nickname", "Nickname must have 3–24 letters (A–Z) or digits");
        }
        try {
          const rows = await sql`
            SELECT * FROM app_private.update_user_display_name(
              ${user.id}::uuid, ${displayName}
            )
          ` as UserProfile[];
          return json(request, env, { profile: rows[0] });
        } catch (error) {
          if ((error as { code?: string })?.code === "23505") return errorResponse(request, env, 409, "nickname_taken", "This nickname is already taken");
          throw error;
        }
      }

      // Program poleceń (22.12.2026): kod = pseudonim polecającego. Zgłoszenie tylko dla nowego konta (do 7 dni),
      // raz na konto, bez samopolecenia. Nagrodę (+1 miesiąc VIP) przyznaje rozliczenie płatnego VIP poleconego.
      if (url.pathname === "/referrals/claim" && request.method === "POST") {
        const body = await readJson(request);
        const code = typeof body?.code === "string" ? body.code.trim() : "";
        if (!NICKNAME_PATTERN.test(code)) return errorResponse(request, env, 400, "invalid_code", "Nieprawidłowy kod polecający");
        const me = await sql`SELECT created_at, display_name FROM app_private.user_profiles WHERE auth_user_id = ${user.id}::uuid`;
        if (!me[0]) return errorResponse(request, env, 404, "profile_missing", "Profile not found");
        if (Date.now() - new Date(me[0].created_at as string).getTime() > 7 * 86400e3) return errorResponse(request, env, 409, "too_late", "Kod polecający można podać tylko przy nowym koncie");
        const existing = await sql`SELECT 1 FROM app_private.referrals WHERE referred_id = ${user.id}::uuid`;
        if (existing.length) return errorResponse(request, env, 409, "already_referred", "To konto ma już polecającego");
        const ref = await sql`SELECT auth_user_id::text AS id, display_name FROM app_private.user_profiles WHERE lower(display_name) = lower(${code}) AND status = 'active' LIMIT 1`;
        if (!ref[0]) return errorResponse(request, env, 404, "unknown_code", "Nie ma użytkownika z takim kodem");
        if (ref[0].id === user.id) return errorResponse(request, env, 400, "self_referral", "Nie możesz polecić samego siebie");
        await sql`INSERT INTO app_private.referrals (referred_id, referrer_id, code) VALUES (${user.id}::uuid, ${ref[0].id}::uuid, ${ref[0].display_name}) ON CONFLICT (referred_id) DO NOTHING`;
        return json(request, env, { ok: true, referrer: ref[0].display_name }, 201);
      }
      if (url.pathname === "/referrals" && request.method === "GET") {
        const rows = await sql`
          SELECT p.display_name AS nick, r.status, r.created_at, r.qualified_at
          FROM app_private.referrals r JOIN app_private.user_profiles p ON p.auth_user_id = r.referred_id
          WHERE r.referrer_id = ${user.id}::uuid ORDER BY r.created_at DESC LIMIT 200`;
        const mine = await sql`SELECT p.display_name AS nick FROM app_private.referrals r JOIN app_private.user_profiles p ON p.auth_user_id = r.referrer_id WHERE r.referred_id = ${user.id}::uuid`;
        const response = json(request, env, {
          code: profile.display_name ?? null,
          link: profile.display_name ? "https://owltips.app/?ref=" + encodeURIComponent(String(profile.display_name)) : null,
          registered: rows.length, rewarded: rows.filter((r) => r.status === "rewarded").length,
          // Bez statusu zakupu przy nicku — polecający nie widzi, kto kupił VIP (tylko łączną liczbę nagród).
          items: rows.filter((r) => r.status !== "revoked").map((r) => ({ nick: r.nick ?? "—", created_at: r.created_at })),
          referred_by: mine[0]?.nick ?? null,
        });
        response.headers.set("cache-control", "private, no-store");
        return response;
      }

      if (url.pathname === "/settings" && request.method === "PATCH") {
        // 22.12.2026: preferencje interfejsu (format kursów, motyw, strefa czasowa) zapisywane na koncie.
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => !["locale", "timezone", "email_notifications", "odds_format", "theme", "show_votes", "news_tiles"].includes(key))) {
          return errorResponse(request, env, 400, "invalid_body", "Invalid settings data");
        }
        const existing = await sql`
          SELECT locale, timezone, email_notifications, odds_format, theme, show_votes, news_tiles
          FROM app_private.user_settings
          WHERE auth_user_id = ${user.id}::uuid
          LIMIT 1
        `;
        const showVotes = body.show_votes === undefined ? (existing[0]?.show_votes ?? true) : body.show_votes;
        const locale = body.locale === undefined ? existing[0]?.locale : body.locale;
        const timezone = body.timezone === undefined ? existing[0]?.timezone : body.timezone;
        const notifications = body.email_notifications === undefined ? existing[0]?.email_notifications : body.email_notifications;
        const oddsFormat = body.odds_format === undefined ? (existing[0]?.odds_format ?? "dec") : body.odds_format;
        // Kategorie newsów na Dashboardzie (28.12.2026, 17:01), w kolejności wybranej przez użytkownika.
        const newsTiles = body.news_tiles === undefined ? (existing[0]?.news_tiles ?? []).filter((t: string) => NEWS_TILES.includes(t)) : Array.isArray(body.news_tiles) ? body.news_tiles.filter((t: unknown) => t !== "general" && t !== "odds") /* usunięte 31.12.2026; otwarta karta może je jeszcze wysłać */ : body.news_tiles;
        const theme = body.theme === undefined ? (existing[0]?.theme ?? null) : body.theme;
        if (!validString(locale, 12) || !validString(timezone, 80) || typeof notifications !== "boolean" || typeof showVotes !== "boolean"
          || !["dec", "frac", "american"].includes(String(oddsFormat)) || !(theme === null || theme === "light" || theme === "dark")
          || (body.timezone !== undefined && !validTimeZone(timezone)) || !Array.isArray(newsTiles) || newsTiles.length > NEWS_TILES.length || !newsTiles.every((t: unknown) => NEWS_TILES.includes(t as string))) {
          return errorResponse(request, env, 400, "invalid_settings", "Invalid settings data");
        }
        const rows = await sql`
          UPDATE app_private.user_settings
          SET locale = ${locale}, timezone = ${timezone},
              email_notifications = ${notifications}, odds_format = ${oddsFormat}, theme = ${theme}, show_votes = ${showVotes}, news_tiles = ${`{${[...new Set(newsTiles)].join(",")}}`}::text[], updated_at = now()
          WHERE auth_user_id = ${user.id}::uuid
          RETURNING locale, timezone, email_notifications, odds_format, theme, show_votes, news_tiles
        `;
        return json(request, env, { settings: rows[0] });
      }

      return errorResponse(request, env, 405, "method_not_allowed", "Method not allowed");
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown_error";
      if (message === "auth_not_configured" || message === "database_not_configured") {
        return errorResponse(request, env, 503, "service_not_configured", "Service is not configured");
      }
      const dbError = error && typeof error === "object" ? error as {
        code?: unknown; constraint?: unknown; detail?: unknown; hint?: unknown; name?: unknown;
      } : {};
      const errorCode = typeof dbError.code === "string" && /^[0-9A-Z]{5}$/.test(dbError.code)
        ? dbError.code : "runtime_error";
      const requestId = request.headers.get("cf-ray") ?? crypto.randomUUID();
      console.error("[predyktor-user-api] request failed", {
        stage: failureStage,
        path: url.pathname,
        request_id: requestId,
        error_code: errorCode,
        error_name: typeof dbError.name === "string" ? dbError.name : "Error",
        message,
        constraint: typeof dbError.constraint === "string" ? dbError.constraint : undefined,
        detail: typeof dbError.detail === "string" ? dbError.detail : undefined,
        hint: typeof dbError.hint === "string" ? dbError.hint : undefined,
        stack: error instanceof Error ? error.stack : undefined,
      });
      return json(request, env, {
        error: "internal_error",
        message: "Internal server error",
        stage: failureStage,
        error_code: errorCode,
        request_id: requestId,
      }, 500);
    }
}
