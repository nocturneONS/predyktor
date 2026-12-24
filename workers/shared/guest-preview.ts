// 24.12.2026 (decyzja właściciela, 13:15): niezalogowany widzi w Dropping odds i Value Bets tylko 3 pierwsze kafelki.
// Resztę odcina serwer: strona dostaje wyłącznie liczbę ukrytych kafelków, więc rozmycia nie da się obejść.
export const GUEST_TILES = 3;

type Row = Record<string, any>;
const upcoming = (e: Row, now: number) => Date.parse(String(e.event_start)) > now;

/** Kafelkiem jest pojedynczy sygnał wydarzenia (spadek albo value). Zostają `limit` najwyższych; wydarzenia bez nich znikają. */
export function guestEvents<T extends Row>(events: T[], key: string, score: (signal: Row) => number, now = Date.now(), limit = GUEST_TILES): { events: T[]; locked: number } {
  const tiles = events.filter((e) => upcoming(e, now)).flatMap((e) => ((e[key] ?? []) as Row[]).map((s) => ({ e, s })));
  tiles.sort((a, b) => score(b.s) - score(a.s));
  const kept = new Map<T, Row[]>();
  for (const { e, s } of tiles.slice(0, limit)) kept.set(e, [...(kept.get(e) ?? []), s]);
  return { events: [...kept].map(([e, list]) => ({ ...e, [key]: list })), locked: Math.max(0, tiles.length - limit) };
}

export function guestItems<T extends Row>(items: T[], now = Date.now(), limit = GUEST_TILES): { items: T[]; locked: number } {
  const open = items.filter((i) => upcoming(i, now));
  return { items: open.slice(0, limit), locked: Math.max(0, open.length - limit) };
}
