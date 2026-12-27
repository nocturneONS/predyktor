// Panel admina → Statystyki (27.12.2026, etap 10): konta i aktywność. Wyłącznie zbiorcze liczby, bez adresów i pseudonimów.
type Sql = (strings: TemplateStringsArray, ...values: any[]) => Promise<any[]>;
type Row = Record<string, any>;
type Range = { from: string; to: string; days: number; before: string };
const days = (r: Range) => Array.from({ length: r.days }, (_, i) => new Date(Date.parse(r.from + "T12:00:00Z") + i * 86400e3).toISOString().slice(0, 10));
const n = (v: unknown) => Number(v ?? 0);

/** admin: połączenie panelu (profile, plany, role), reader: połączenie zwykłe (ustawienia, głosy). */
export async function accountStats(admin: Sql, reader: Sql, r: Range): Promise<Row> {
  const [state, fresh, langs] = await Promise.all([
    admin`SELECT count(*)::int AS total, count(*) FILTER (WHERE p.status = 'suspended')::int AS suspended, count(*) FILTER (WHERE p.role = 'admin' OR m.auth_user_id IS NOT NULL OR ed.auth_user_id IS NOT NULL)::int AS staff,
        count(*) FILTER (WHERE p.role <> 'admin' AND m.auth_user_id IS NULL AND ed.auth_user_id IS NULL AND e.plan = 'premium' AND (e.valid_until IS NULL OR e.valid_until > now()))::int AS premium,
        count(*) FILTER (WHERE (p.created_at AT TIME ZONE 'Europe/Warsaw')::date < ${r.from}::date)::int AS earlier,
        count(*) FILTER (WHERE (p.created_at AT TIME ZONE 'Europe/Warsaw')::date >= ${r.before}::date AND (p.created_at AT TIME ZONE 'Europe/Warsaw')::date < ${r.from}::date)::int AS new_before
      FROM app_private.user_profiles p LEFT JOIN app_private.user_entitlements e ON e.auth_user_id = p.auth_user_id
      LEFT JOIN app_private.chat_moderators m ON m.auth_user_id = p.auth_user_id LEFT JOIN app_private.editors ed ON ed.auth_user_id = p.auth_user_id`,
    admin`SELECT to_char(p.created_at AT TIME ZONE 'Europe/Warsaw', 'YYYY-MM-DD') AS day, count(*)::int AS n FROM app_private.user_profiles p
      WHERE (p.created_at AT TIME ZONE 'Europe/Warsaw')::date BETWEEN ${r.from}::date AND ${r.to}::date GROUP BY 1`,
    reader`SELECT COALESCE(NULLIF(lower(split_part(locale, '-', 1)), ''), 'us') AS k, count(*)::int AS n FROM app_private.user_settings GROUP BY 1 ORDER BY 2 DESC, 1`,
  ]);
  const t = state[0] ?? {}, by = new Map(fresh.map((d) => [d.day, n(d.n)])); let sum = n(t.earlier);
  const series = days(r).map((day) => ({ day, new: by.get(day) ?? 0, total: sum += by.get(day) ?? 0 }));
  return { total: n(t.total), premium: n(t.premium), staff: n(t.staff), suspended: n(t.suspended), free: n(t.total) - n(t.premium) - n(t.staff), new: series.reduce((s, d) => s + d.new, 0), new_before: n(t.new_before), series, languages: langs };
}

export async function activityStats(reader: Sql, r: Range): Promise<Row> {
  const [odds, tips, referrals] = await Promise.all([
    reader`SELECT to_char(created_at AT TIME ZONE 'Europe/Warsaw', 'YYYY-MM-DD') AS day, section, vote, count(*)::int AS n, count(DISTINCT auth_user_id)::int AS people FROM app_private.odds_votes
      WHERE (created_at AT TIME ZONE 'Europe/Warsaw')::date BETWEEN ${r.before}::date AND ${r.to}::date GROUP BY 1, 2, 3`,
    reader`SELECT to_char(created_at AT TIME ZONE 'Europe/Warsaw', 'YYYY-MM-DD') AS day, 'tips' AS section, reaction AS vote, count(*)::int AS n, count(DISTINCT auth_user_id)::int AS people FROM app_private.published_tip_reactions
      WHERE (created_at AT TIME ZONE 'Europe/Warsaw')::date BETWEEN ${r.before}::date AND ${r.to}::date GROUP BY 1, 2, 3`,
    reader`SELECT status AS k, count(*)::int AS n FROM app_private.referrals WHERE (created_at AT TIME ZONE 'Europe/Warsaw')::date BETWEEN ${r.from}::date AND ${r.to}::date GROUP BY 1 ORDER BY 2 DESC`,
  ]);
  const all = [...odds, ...tips], now = all.filter((v) => v.day >= r.from), count = (l: Row[]) => l.reduce((s, v) => s + n(v.n), 0), sections = new Map<string, Row>();
  for (const v of now) { const s = sections.get(v.section) ?? { k: v.section, n: 0, up: 0, down: 0 }; s.n += n(v.n); s[v.vote === "down" ? "down" : "up"] += n(v.n); sections.set(v.section, s); }
  return { votes: count(now), votes_before: count(all) - count(now), sections: [...sections.values()].sort((a, b) => b.n - a.n), series: days(r).map((day) => ({ day, n: count(now.filter((v) => v.day === day)) })), referrals };
}
