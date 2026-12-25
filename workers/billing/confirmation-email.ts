// E-mail z potwierdzeniem zakupu: numer, plan, kwota, zgoda słowo w słowo i regulamin w załączniku. Prosty wygląd na początek (właściciel, 25.12.2026, 22:44).
export interface Confirmation {
  email: string; lang: string | null; plan_code: string; period_days: number | null; amount_units: string; decimals: number; symbol: string; network: string; created_at: string | Date;
  consent_at: string | Date | null; consent_text: string | null; terms_version: string | null; terms_text: string | null; transactions: string[];
}
export interface EmailBinding { send(message: unknown): Promise<{ messageId: string }> }

type Text = { subject: string; hello: string; intro: string; order: string; product: string; days: string; forever: string; amount: string; date: string; tx: string; once: string; extend: string; consent: string; terms: string; file: string; contact: string; seller: string };
const TEXT: Record<string, Text> = {
  pl: { subject: "Potwierdzenie zakupu Premium", hello: "Dziękujemy za zakup Premium.", intro: "To potwierdzenie zawartej umowy, zachowaj je. Premium włączamy zaraz po wysłaniu tej wiadomości.", order: "Numer zamówienia", product: "Produkt", days: "dni", forever: "bez daty końca", amount: "Cena", date: "Data zamówienia", tx: "Numer transakcji", once: "To jednorazowy zakup. Nic nie odnawia się automatycznie.", extend: "Jeśli masz już aktywne Premium, nowy okres doliczymy na jego końcu.", consent: "Twoja zgoda", terms: "Regulamin w wersji {v} jest w załączniku.", file: "regulamin", contact: "Pytania i reklamacje", seller: "Sprzedawca" },
  en: { subject: "Premium purchase confirmation", hello: "Thank you for buying Premium.", intro: "This confirms your contract, please keep it. We activate Premium right after sending this message.", order: "Order number", product: "Product", days: "days", forever: "no end date", amount: "Price", date: "Order date", tx: "Transaction number", once: "This is a one-time purchase. Nothing renews automatically.", extend: "If you already have active Premium, the new period is added at its end.", consent: "Your consent", terms: "The Terms of Service, version {v}, are attached.", file: "terms", contact: "Questions and complaints", seller: "Seller" },
  de: { subject: "Bestätigung deines Premium-Kaufs", hello: "Danke für den Kauf von Premium.", intro: "Dies bestätigt den geschlossenen Vertrag, bitte bewahre die Nachricht auf. Premium schalten wir direkt nach dem Versand dieser Nachricht frei.", order: "Bestellnummer", product: "Produkt", days: "Tage", forever: "ohne Enddatum", amount: "Preis", date: "Bestelldatum", tx: "Transaktionsnummer", once: "Dies ist ein einmaliger Kauf. Nichts verlängert sich automatisch.", extend: "Wenn du bereits aktives Premium hast, wird der neue Zeitraum am Ende angehängt.", consent: "Deine Zustimmung", terms: "Die Nutzungsbedingungen in der Version {v} sind angehängt.", file: "nutzungsbedingungen", contact: "Fragen und Reklamationen", seller: "Verkäufer" },
  es: { subject: "Confirmación de tu compra de Premium", hello: "Gracias por comprar Premium.", intro: "Este mensaje confirma el contrato, consérvalo. Activamos Premium justo después de enviarlo.", order: "Número de pedido", product: "Producto", days: "días", forever: "sin fecha de fin", amount: "Precio", date: "Fecha del pedido", tx: "Número de transacción", once: "Es una compra única. Nada se renueva automáticamente.", extend: "Si ya tienes Premium activo, el nuevo periodo se añade al final.", consent: "Tu consentimiento", terms: "Los términos del servicio, versión {v}, van adjuntos.", file: "terminos", contact: "Preguntas y reclamaciones", seller: "Vendedor" },
  it: { subject: "Conferma dell'acquisto di Premium", hello: "Grazie per aver acquistato Premium.", intro: "Questo messaggio conferma il contratto, conservalo. Attiviamo Premium subito dopo l'invio.", order: "Numero dell'ordine", product: "Prodotto", days: "giorni", forever: "senza data di fine", amount: "Prezzo", date: "Data dell'ordine", tx: "Numero della transazione", once: "È un acquisto una tantum. Nulla si rinnova automaticamente.", extend: "Se hai già Premium attivo, il nuovo periodo si aggiunge alla fine.", consent: "Il tuo consenso", terms: "I termini di servizio, versione {v}, sono in allegato.", file: "termini", contact: "Domande e reclami", seller: "Venditore" },
  pt: { subject: "Confirmação da compra do Premium", hello: "Obrigado por comprar o Premium.", intro: "Esta mensagem confirma o contrato, guarde-a. Ativamos o Premium logo após o envio.", order: "Número da encomenda", product: "Produto", days: "dias", forever: "sem data de fim", amount: "Preço", date: "Data da encomenda", tx: "Número da transação", once: "É uma compra única. Nada se renova automaticamente.", extend: "Se já tiver o Premium ativo, o novo período é acrescentado no fim.", consent: "O seu consentimento", terms: "Os termos de serviço, versão {v}, seguem em anexo.", file: "termos", contact: "Perguntas e reclamações", seller: "Vendedor" },
  uk: { subject: "Підтвердження купівлі Premium", hello: "Дякуємо за купівлю Premium.", intro: "Це підтвердження укладеного договору, збережіть його. Ми вмикаємо Premium одразу після надсилання цього листа.", order: "Номер замовлення", product: "Продукт", days: "днів", forever: "без дати завершення", amount: "Ціна", date: "Дата замовлення", tx: "Номер транзакції", once: "Це одноразова купівля. Нічого не поновлюється автоматично.", extend: "Якщо у вас уже є активний Premium, новий період додамо в кінці.", consent: "Ваша згода", terms: "Умови користування, версія {v}, у вкладенні.", file: "umovy", contact: "Запитання та скарги", seller: "Продавець" },
};
export const EMAIL_LANGS = Object.keys(TEXT);
const NETWORK: Record<string, string> = { polygon: "Polygon", arbitrum: "Arbitrum One", base: "Base", "polygon-amoy": "Polygon Amoy (test)", "arbitrum-sepolia": "Arbitrum Sepolia (test)", "base-sepolia": "Base Sepolia (test)" };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const utc = (v: string | Date) => new Date(v).toISOString().slice(0, 16).replace("T", " ") + " UTC";
/** Kwota bez liczb zmiennoprzecinkowych. */
const money = (units: string, decimals: number) => { const p = units.padStart(decimals + 1, "0"); return `${p.slice(0, -decimals)}.${p.slice(-decimals).replace(/0+$/, "").padEnd(2, "0")}`; };

export function confirmationEmail(orderId: string, c: Confirmation, test: boolean) {
  // Bez zgody albo regulaminu to nie byłoby potwierdzenie umowy. Lepiej głośny błąd niż niepełny dokument.
  if (!c.consent_text || !c.consent_at || !c.terms_text || !c.terms_version) throw new Error("confirmation_incomplete");
  const lang = c.lang && Object.hasOwn(TEXT, c.lang) ? c.lang : "en", t = TEXT[lang];
  const rows: Array<[string, string]> = [
    [t.order, orderId], [t.product, `Owltips Premium, ${c.period_days === null ? t.forever : `${c.period_days} ${t.days}`}`],
    [t.amount, `${money(c.amount_units, c.decimals)} ${c.symbol} (${NETWORK[c.network] ?? c.network})`], [t.date, utc(c.created_at)], ...c.transactions.map((x): [string, string] => [t.tx, x]),
  ];
  const consent = `${t.consent} (${utc(c.consent_at)})`, terms = t.terms.replace("{v}", c.terms_version);
  const foot: Array<[string, string]> = [[t.contact, "support@owltips.app"], [t.seller, "Owltips, owltips.app"]];
  const line = ([k, v]: [string, string]) => `${k}: ${v}`, p = (s: string) => `<p>${s}</p>`;
  return {
    from: { email: "no-reply@owltips.app", name: "Owltips" }, to: c.email, replyTo: "support@owltips.app",
    subject: `${test ? "[TEST] " : ""}${t.subject}`,
    text: [t.hello, t.intro, rows.map(line).join("\n"), [t.once, ...(c.period_days === null ? [] : [t.extend])].join("\n"), `${consent}:\n${c.consent_text}`, terms, foot.map(line).join("\n")].join("\n\n") + "\n",
    html: `<!doctype html><html lang="${lang}"><meta charset="utf-8"><body style="font:16px/1.6 Arial,sans-serif;color:#111827;max-width:600px;margin:0 auto;padding:24px">`
      + p(`<b>${esc(t.hello)}</b>`) + p(esc(t.intro)) + `<p style="overflow-wrap:anywhere">${rows.map(([k, v]) => `${esc(k)}: <b>${esc(v)}</b>`).join("<br>")}</p>`
      + p([t.once, ...(c.period_days === null ? [] : [t.extend])].map(esc).join("<br>")) + p(`<b>${esc(consent)}</b><br>${esc(c.consent_text)}`) + p(esc(terms)) + p(foot.map((x) => esc(line(x))).join("<br>")) + "</body></html>",
    attachments: [{ content: new TextEncoder().encode("\ufeff" + c.terms_text + "\n"), filename: `owltips-${t.file}-${c.terms_version}.txt`, type: "text/plain", disposition: "attachment" }],
  };
}
