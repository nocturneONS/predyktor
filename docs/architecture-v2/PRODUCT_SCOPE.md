# PREDYKTOR 2.0 — Product Scope & Architecture Decisions

> **Aktualizacja 19.12.2026 (OwlTips, decyzje właściciela) — ma pierwszeństwo przed tekstem poniżej tam, gdzie się różnią.**
>
> - **Pozycjonowanie:** OwlTips to serwis sygnałów i agregacji informacji o kursach oraz zachowaniu rynku i graczy; typy są dodatkiem. Rdzeń: Valuebety, Dropping Odds, Ruch rynku (moneyflow z kursów; wolumeny rynków predykcyjnych — Etap 13, tylko dla właściciela), Informacje prasowe, Alerty Telegram (@owltipsbot, użytkownik sam wybiera sygnały).
> - **Valuebety w dwóch sekcjach:** Value rynkowe (kurs bukmachera vs mediana bez marży z ≥ 3 innych; „spóźniony bukmacher” / „własny ruch”) i Value modelowe (średni kurs rynku vs szansa z modelu — po walidacji modelu). Bez CLV.
> - **Bez** bankrolla, ROI, dziennika i statystyk stawek użytkownika.
> - **Interakcja z typem:** zamiast Like/Unlike — jeden kciuk w górę lub w dół przy każdym typie, zmiana i wycofanie do startu meczu (blokada w bazie). Głosy nie wpływają na modele, kwalifikację typów ani kursy.
> - **Ranking głosujących** (zastępuje „No user leaderboard”): trafione / oddane, 30 dni i cały czas, bez progu wejścia, bez rankingu autorów. Trafiony głos: kciuk w górę przy wygranym typie albo w dół przy przegranym; zwroty i wycofane typy się nie liczą. Sygnały pochodne: Trending (> 10 kciuków w górę), Users choice (≥ 5 kciuków w górę od top 20 rankingu z 30 dni).
> - **Typy VIP:** VIP może dodawać własne typy (odwieszone, do wdrożenia).
> - **Community:** ranking, czat społeczności (w planie, z moderacją), linki do kanałów Telegram / Discord / X.
> - **UI:** platforma v3 — jasny motyw domyślnie z przełącznikiem na ciemny; menu Home, Value Bets, Community, PRO, Typy (zatwierdzony projekt 19.12.2026). Zastępuje kierunek „dark fintech dashboard” poniżej.
> - **Kolejność końcowa:** Etap 14 (dokończenie UI) → testy całej witryny → zmiana haseł → płatne plany (Etap 10).
>
> Szczegóły: plan główny v1.15 (Etapy 13–14), `docs/architecture-v2/PUBLISHED_TIPS_AND_PRODUCT_API.md` (sekcja „Stan API 19.12.2026”).

Status: agreed requirements baseline; implementation and destructive migrations are not authorized by this document alone.

## Product positioning

PREDYKTOR is a betting-tips product, not a general sports-information portal. Its primary product is the publication and presentation of betting tips. Statistics, match context, AI analysis, odds movement and model evaluation support that product.

## Primary product areas

1. Betting Tips — central product and primary dashboard content.
2. Value Tips — separate user-facing category based on the existing Value qualification logic, subject to audit.
3. Strategic Value — separate category with its own qualification logic; not merely a display filter over ordinary Value.
4. Dropping Odds — odds-market monitoring and detection.
5. Analytics — subsection within the Betting Tips area, not a separate top-level product area.
6. Rankings — deferred from the initial frontend scope. Existing ranking data or model dependencies must not be removed without dependency analysis.

## Explicitly out of product scope

- No public general match calendar (yesterday/today/tomorrow).
- No public feed of all match results.
- No general sports-results portal.
- No Favorites feature.
- No betting coupon / betslip feature.
- No user leaderboard.
- No Zeus strategy or Zeus strategy picks.
- No standalone social feed, comments or discussion system.

The public-facing match list is limited to matches represented by published PREDYKTOR tips. Results remain available internally for model evaluation and for settlement of published tips.

## Tip presentation

A tip may include, when available and permitted by the account plan:
- selection and market;
- bookmaker and quoted odds;
- odds movement/context;
- Value classification;
- H2H and player statistics;
- AI analysis;
- tip status and settlement.

Statistics attached to tips are Premium-only. Free users receive no tip statistics.

## User interaction

The only per-tip social interaction is Like / Unlike. A user can have at most one current reaction per tip. Reactions must not influence model probabilities, model evaluation, tip qualification or odds calculations. Favorites and saved-tip functionality are out of scope.

## Account access baseline

Free:
- up to 3 ordinary tips per day;
- up to 3 Value tips per day;
- up to 3 visible Dropping Odds entries;
- no statistics attached to tips.

Premium:
- all ordinary tips;
- all Value tips;
- full Dropping Odds list;
- full tip statistics.

Access rules for Strategic Value and AI analysis remain to be explicitly decided. Enforce entitlements and quotas server-side; UI hiding alone is not authorization.

## Models and evaluation

Keep both existing prediction models and their prediction-generation processes. Keep independent model prediction settlement and evaluation so model 1 and model 2 can be compared over time. Do not restrict model evaluation to published tips.

Published tips and model predictions are separate concepts:
- a model prediction is an output used to evaluate a model;
- a published tip is a product item selected for users;
- a published tip may reference one or more underlying predictions, but the concepts must not be conflated.

## Results and settlement

Keep internal result retrieval from the existing result providers (including TDI/TNS where currently used) for:
1. settling predictions from both models; and
2. settling only matches that have published tips for the public product.

Do not publish general match results or a general calendar. Settlement must be idempotent and support multiple markets/tips for the same match, retirements, cancellations, voids and corrections according to the existing settlement rules.

## Odds monitoring and retention

Continuous bookmaker odds observation is essential and must remain independent from public tip publication, so the system can discover opportunities before a tip is published.

Raw odds-history observations have a rolling maximum retention of **72 hours**. Older raw observations should be eligible for automated deletion after verifying that all required downstream processing has completed.

Do not delete the minimal durable odds facts needed to audit a published tip or evaluate model outputs. At minimum, preserve the quoted odds, bookmaker, market/selection identity and timestamp captured at publication (and any explicitly required reference/closing price used by existing evaluation). Preserve compact Dropping Odds detection/qualification records only where required for current product state or audit; do not retain the full raw tick history as a substitute.

Before implementing TTL cleanup, audit all consumers of odds-history tables, including Value qualification, Dropping Odds confirmation, tip publication, model evaluation, API responses and reports. Cleanup must be idempotent, observable, timezone-safe and must not race with ingestion or settlement.

## Zeus removal

Remove the Zeus strategy as a product and backend capability, including Zeus-specific picks, qualification logic, API/UI code and workflows, after a dependency and data-retention audit. Do not delete shared tables, generic prediction data, or historical records required by the two-model evaluation process. Confirm whether Zeus data has any independent audit value before destructive deletion.

## UX direction

Use a dark, information-dense dashboard layout inspired by the supplied fintech dashboard reference (visual direction only; no banking content). The dashboard should prioritize published tips and product-relevant odds information. No right-sidebar Favorites or coupon. No user ranking.

## Architecture and migration principles

- Preserve production behavior while auditing and designing.
- Do not modify or retrain existing models as part of the restructuring unless separately approved.
- Do not remove historical data or tables before proving they are unused and agreeing on a migration/backup plan.
- Prefer additive, reversible migrations and explicit API contracts.
- Separate ingestion/market monitoring, model predictions/evaluation, published tips, settlement, entitlements and frontend read models.
- Audit source-of-truth ownership and identifiers before proposing schema changes.
- No production destructive operation without a reviewed migration plan and explicit approval.

## Open decisions

- Exact access policy for Strategic Value.
- Exact access policy for AI analysis.
- ~~Like/Unlike semantics~~ — rozstrzygnięte 19.12.2026: głos w górę / w dół, jeden na typ, zmiana do startu meczu.
- Exact definition of the odds reference/closing price retained for tip analytics.
- Whether any compact Dropping Odds event record requires retention beyond the 72-hour raw-observation window.
- Final dashboard widget inventory and navigation labels.
