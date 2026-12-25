export type TipPlan = "free" | "premium";
export type TipCategory = "standard" | "value" | "strategic_value" | "dropping_odds";
export type TipAccessTier = "free" | "premium";

export interface TipEntitlementInput {
  role: "user" | "premium" | "admin";
  plan?: TipPlan | null;
  validUntil?: string | null;
  /** Moderator albo Redaktor: Premium z samej roli (25.12.2026). */
  staff?: boolean;
}

export interface TipEntitlements {
  plan: TipPlan;
  isPremium: boolean;
  dailyLimits: Record<TipCategory, number | null>;
  canViewStatistics: boolean;
  canViewAiAnalysis: boolean;
  canViewStrategicValue: boolean;
}

// 21.12.2026 (decyzja właściciela): VIP daje typy PREMIUM, czat i Discord VIP oraz alerty
// Telegram. Pozostałe funkcje — bez limitów dziennych i ze statystykami — są w koncie free.
const FREE_LIMITS: Record<TipCategory, number | null> = {
  standard: null,
  value: null,
  strategic_value: 0,
  dropping_odds: null,
};

const PREMIUM_LIMITS: Record<TipCategory, number | null> = {
  standard: null,
  value: null,
  strategic_value: 0,
  dropping_odds: null,
};

export function resolveTipEntitlements(
  input: TipEntitlementInput,
  now = new Date(),
): TipEntitlements {
  const explicitPlan = input.plan !== undefined && input.plan !== null;
  const explicitPremium = input.plan === "premium"
    && (!input.validUntil || new Date(input.validUntil).getTime() > now.getTime());
  const isPremium = input.role === "admin" || input.staff === true
    || (explicitPlan ? explicitPremium : input.role === "premium");
  return {
    plan: isPremium ? "premium" : "free",
    isPremium,
    dailyLimits: isPremium ? { ...PREMIUM_LIMITS } : { ...FREE_LIMITS },
    canViewStatistics: true,
    // AI-analysis visibility has not been approved as a plan entitlement yet.
    canViewAiAnalysis: false,
    // Strategic Value entitlement is intentionally unresolved at product level.
    // Keep it unavailable through this contract until the product rule is approved.
    canViewStrategicValue: false,
  };
}

export function canAccessTip(
  entitlements: TipEntitlements,
  accessTier: TipAccessTier,
): boolean {
  return accessTier === "free" || entitlements.isPremium;
}

export function dailyTipLimit(
  entitlements: TipEntitlements,
  category: TipCategory,
): number | null {
  return entitlements.dailyLimits[category];
}
