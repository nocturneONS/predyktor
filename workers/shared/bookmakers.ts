// Kraj bukmachera (25.12.2026). Tabela public.bookmakers mówi, który dostawca należy do którego kraju; kursy łączymy tylko w obrębie jednego.
// Każde zapytanie, które zbiera kursy wielu bukmacherów, ma warunek: provider IN (SELECT provider FROM public.bookmakers WHERE country = … AND active).
export type Country = "pl" | "fr";
export const HOME_COUNTRY: Country = "pl";
