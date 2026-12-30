// Zapis decyzji redakcji przy propozycjach newsów (30.12.2026). Ocen AI przy newsach nie ma: właściciel zrezygnował z automatyzacji newsów (17:19).
export const REASONS = { minor: "Mało ważne", old: "Stare", rumour: "Plotka", scope: "Nie nasza liga lub sport", duplicate: "Powtórka", unclear: "Niejasne albo pomyłka AI", other: "Inny powód" } as const;
export type Reason = keyof typeof REASONS;
export const isReason = (v: unknown): v is Reason => typeof v === "string" && Object.hasOwn(REASONS, v);
export interface Item { title: string; title_pl: string | null; lead: string | null; sport: string; topic: string; trust: string | null; sources: string[]; weight: number; soon: string | null; hours: number }
