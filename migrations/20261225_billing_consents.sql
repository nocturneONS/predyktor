-- 25.12.2026: zgody przy zakupie Premium i ręczne sprawdzanie zamówień (decyzja właściciela 25.12, 12:04).
--  * Zamówienia nie da się utworzyć bez zgody na rozpoczęcie dostarczania przed upływem 14 dni i bez wersji regulaminu.
--  * Zapis: zamówienie, konto, data, wersja, język; treść oświadczenia jest w billing.statements i nie da się jej zmienić.
--  * Nowa treść = nowa wersja (INSERT) i active = false dla starej. Nigdy UPDATE treści.
-- Tłumaczenia oświadczenia przygotowało AI; przed sprzedażą musi je sprawdzić prawnik.
-- Regulamin w 8 językach (decyzja właściciela 25.12, 12:36): po polsku oryginał właściciela, reszta to przekład AI. Źródło: i18n/terms w predyktor-www. Wersja robocza: do sprawdzenia przez prawnika.
BEGIN;
CREATE TABLE IF NOT EXISTS billing.statements (
  kind text NOT NULL CHECK (kind IN ('immediate_delivery', 'terms')),
  version text NOT NULL CHECK (version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[a-z0-9-]*$'),
  lang text NOT NULL CHECK (lang ~ '^[a-z]{2}$'),
  body text NOT NULL CHECK (length(btrim(body)) > 20),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, version, lang)
);
CREATE UNIQUE INDEX IF NOT EXISTS statements_one_active ON billing.statements (kind, lang) WHERE active;
CREATE TABLE IF NOT EXISTS billing.consents (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES billing.orders(id),
  auth_user_id uuid NOT NULL,
  kind text NOT NULL,
  version text NOT NULL,
  lang text NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (kind, version, lang) REFERENCES billing.statements (kind, version, lang),
  UNIQUE (order_id, kind, version, lang)
);

CREATE OR REPLACE FUNCTION billing.guard_consents() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'pg_catalog' AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR TG_TABLE_NAME = 'consents' THEN RAISE EXCEPTION 'billing.% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation'; END IF;
  IF (OLD.kind, OLD.version, OLD.lang, OLD.body, OLD.created_at) IS DISTINCT FROM (NEW.kind, NEW.version, NEW.lang, NEW.body, NEW.created_at) THEN
    RAISE EXCEPTION 'statement text is frozen: add a new version' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['statements', 'consents'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS guard_rows ON billing.%I', t);
    EXECUTE format('CREATE TRIGGER guard_rows BEFORE UPDATE OR DELETE ON billing.%I FOR EACH ROW EXECUTE FUNCTION billing.guard_consents()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS guard_truncate ON billing.%I', t);
    EXECUTE format('CREATE TRIGGER guard_truncate BEFORE TRUNCATE ON billing.%I FOR EACH STATEMENT EXECUTE FUNCTION billing.guard_consents()', t);
  END LOOP;
END $$;

INSERT INTO billing.statements (kind, version, lang, body) VALUES
  ('immediate_delivery', '2026-12-25', 'pl', $t$Wyrażam zgodę na rozpoczęcie dostarczania zakupionej treści cyfrowej przed upływem 14 dni i przyjmuję do wiadomości, że z chwilą rozpoczęcia jej dostarczania utracę prawo odstąpienia od umowy.$t$),
  ('immediate_delivery', '2026-12-25', 'en', $t$I agree that delivery of the purchased digital content may begin before the 14 days have passed, and I acknowledge that I will lose my right of withdrawal once delivery begins.$t$),
  ('immediate_delivery', '2026-12-25', 'de', $t$Ich stimme zu, dass mit der Bereitstellung der gekauften digitalen Inhalte vor Ablauf von 14 Tagen begonnen wird, und nehme zur Kenntnis, dass ich mit Beginn der Bereitstellung mein Widerrufsrecht verliere.$t$),
  ('immediate_delivery', '2026-12-25', 'es', $t$Acepto que el suministro del contenido digital comprado comience antes de que pasen 14 días y reconozco que, en cuanto comience, perderé mi derecho de desistimiento.$t$),
  ('immediate_delivery', '2026-12-25', 'fr', $t$J'accepte que la fourniture du contenu numérique acheté commence avant la fin du délai de 14 jours et je reconnais que je perdrai mon droit de rétractation dès le début de cette fourniture.$t$),
  ('immediate_delivery', '2026-12-25', 'it', $t$Accetto che la fornitura del contenuto digitale acquistato inizi prima della scadenza dei 14 giorni e prendo atto che, dal momento in cui inizia, perderò il diritto di recesso.$t$),
  ('immediate_delivery', '2026-12-25', 'pt', $t$Aceito que o fornecimento do conteúdo digital comprado comece antes de decorridos 14 dias e reconheço que, a partir desse momento, perco o direito de livre resolução.$t$),
  ('immediate_delivery', '2026-12-25', 'uk', $t$Я погоджуюся, щоб надання придбаного цифрового контенту почалося до закінчення 14 днів, і беру до відома, що з моменту початку надання втрачу право на відмову від договору.$t$),
  ('terms', '2026-12-25', 'pl', $t$REGULAMIN SERWISU OWLTIPS
Data obowiązywania: do odwołania.
§1. Postanowienia ogólne
1. Sprzedawcą produktów i usług dostępnych w serwisie jest Owltips (dalej: „Owltips” lub „Sprzedawca”).
2. Serwis dostępny jest pod adresem: owltips.app
3. Korzystanie z płatnych usług oznacza akceptację niniejszego regulaminu.
4. Usługi związane z analizami sportowymi i zakładami sportowymi przeznaczone są wyłącznie dla osób pełnoletnich.
§2. Zakres usług
1. Owltips oferuje odpłatne treści cyfrowe, w szczególności:
- Analizy wydarzeń sportowych.
- Predykcje i typy sportowe.
- Statystyki i zestawienia sportowe.
- Modele analityczne i materiały premium.
2. Szczegółowy zakres zakupionego produktu określany jest w ofercie dostępnej w momencie zakupu.
3. Owltips nie gwarantuje skuteczności predykcji, osiągnięcia zysku ani wygranej u bukmachera.
4. Owltips nie jest bukmacherem, nie przyjmuje stawek na zakłady i nie wypłaca wygranych.
5. Użytkownik samodzielnie podejmuje decyzje dotyczące zawierania zakładów i ponosi odpowiedzialność za swoje działania.
§3. Konto użytkownika
1. Korzystanie z usług wymagających logowania wymaga utworzenia konta.
2. Użytkownik zobowiązany jest do ochrony swoich danych logowania.
3. Zabronione jest udostępnianie konta osobom trzecim, odsprzedaż dostępu oraz kopiowanie lub dalsze rozpowszechnianie płatnych treści.
4. Owltips może ograniczyć lub zablokować konto w przypadku naruszenia regulaminu lub działania na szkodę serwisu.
§4. Ceny i płatności
1. Wszystkie produkty oferowane przez Owltips kupowane są jednorazowo.
2. Zakup nie stanowi subskrypcji i nie wiąże się z automatycznym odnawianiem płatności.
3. Płatności realizowane są za pomocą kryptowalut USDT i USDC w sieciach blockchain udostępnionych w systemie płatności.
4. Przed dokonaniem płatności użytkownik otrzymuje informację o wymaganej kwocie, kryptowalucie i właściwej sieci.
5. Użytkownik zobowiązany jest do przesłania prawidłowej kwoty na wskazany adres.
6. Dostęp do zakupionego produktu aktywowany jest po otrzymaniu i potwierdzeniu płatności.
7. Opłaty transakcyjne sieci blockchain ponosi użytkownik.
8. Transakcje blockchain są co do zasady nieodwracalne. Owltips nie odpowiada za środki przesłane przez użytkownika na niewłaściwy adres lub w niewłaściwej sieci, z zastrzeżeniem obowiązujących przepisów prawa.
§5. Zwroty i odstąpienie od umowy
1. Zakup produktów Owltips ma charakter jednorazowy.
2. Produkty stanowią treści cyfrowe dostarczane drogą elektroniczną.
3. Użytkownik wyraża zgodę na rozpoczęcie dostarczania zakupionej treści cyfrowej przed upływem ustawowego terminu na odstąpienie od umowy oraz przyjmuje do wiadomości, że z chwilą rozpoczęcia dostarczania treści utraci prawo odstąpienia od umowy.
4. Zgoda, o której mowa powyżej, udzielana jest podczas składania zamówienia za pomocą odrębnego pola wyboru.
5. Po rozpoczęciu dostarczania treści cyfrowej zgodnie z powyższymi zasadami Owltips nie przyjmuje dobrowolnych zwrotów z powodu zmiany decyzji zakupowej, niezadowolenia z wyników predykcji lub nietrafionych typów sportowych.
6. Postanowienia dotyczące braku zwrotów nie ograniczają ustawowych praw użytkownika w przypadku niedostarczenia produktu lub jego niezgodności z umową.
7. Reklamacje można składać pod adresem: support@owltips.app.
8. Reklamacja powinna zawierać adres e-mail użytkownika, identyfikator zamówienia oraz opis problemu.
9. Owltips udziela odpowiedzi na reklamację konsumenta w terminie 14 dni.
§6. Odpowiedzialność
1. Owltips dokłada starań, aby publikowane analizy, statystyki i predykcje były możliwie aktualne i prawidłowe.
2. Owltips nie gwarantuje poprawności prognoz sportowych ani osiągnięcia określonych wyników finansowych.
3. Użytkownik ponosi odpowiedzialność za własne decyzje dotyczące zakładów sportowych.
4. Owltips nie ponosi odpowiedzialności za straty wynikające z decyzji użytkownika dotyczących zakładów, z zastrzeżeniem odpowiedzialności, której nie można wyłączyć na podstawie obowiązującego prawa.
§7. Dane osobowe
1. Dane osobowe użytkowników przetwarzane są zgodnie z obowiązującymi przepisami.
2. Szczegółowe informacje dotyczące przetwarzania danych osobowych i plików cookies znajdują się w Polityce Prywatności Owltips.
§8. Postanowienia końcowe
1. W sprawach nieuregulowanych niniejszym regulaminem zastosowanie mają właściwe przepisy prawa.
2. Owltips zastrzega sobie prawo do aktualizacji regulaminu z uzasadnionych przyczyn prawnych, technicznych lub organizacyjnych.
3. Aktualna wersja regulaminu dostępna jest na stronie Owltips.$t$),
  ('terms', '2026-12-25', 'en', $t$OWLTIPS TERMS OF SERVICE
Effective: until further notice.
§1. General provisions
1. The seller of the products and services available on the website is Owltips (hereinafter: "Owltips" or the "Seller").
2. The website is available at: owltips.app
3. Using paid services means accepting these terms of service.
4. Services related to sports analysis and sports betting are intended for adults only.
§2. Scope of services
1. Owltips offers paid digital content, in particular:
- Analyses of sports events.
- Sports predictions and tips.
- Sports statistics and summaries.
- Analytical models and premium materials.
2. The detailed scope of the purchased product is set out in the offer available at the time of purchase.
3. Owltips does not guarantee that predictions will be accurate, that a profit will be made or that a bet with a bookmaker will be won.
4. Owltips is not a bookmaker, does not accept stakes for bets and does not pay out winnings.
5. Users make their own decisions about placing bets and are responsible for their actions.
§3. User account
1. Using services that require signing in requires creating an account.
2. Users are obliged to protect their login details.
3. Sharing an account with third parties, reselling access and copying or further distributing paid content are prohibited.
4. Owltips may restrict or block an account if these terms are breached or if the user acts to the detriment of the website.
§4. Prices and payments
1. All products offered by Owltips are one-time purchases.
2. A purchase is not a subscription and does not involve automatic renewal of payments.
3. Payments are made in the cryptocurrencies USDT and USDC on the blockchain networks made available in the payment system.
4. Before making a payment, the user is informed of the required amount, the cryptocurrency and the correct network.
5. The user is obliged to send the correct amount to the address provided.
6. Access to the purchased product is activated after the payment has been received and confirmed.
7. Blockchain network transaction fees are paid by the user.
8. Blockchain transactions are, as a rule, irreversible. Owltips is not liable for funds sent by the user to a wrong address or on a wrong network, subject to applicable law.
§5. Refunds and withdrawal from the contract
1. Purchases of Owltips products are one-time purchases.
2. The products are digital content delivered electronically.
3. The user agrees that delivery of the purchased digital content may begin before the statutory withdrawal period expires and acknowledges that, once delivery of the content begins, they will lose the right to withdraw from the contract.
4. The consent referred to above is given when placing the order, by means of a separate checkbox.
5. Once delivery of the digital content has begun in accordance with the above rules, Owltips does not accept voluntary refunds because of a change of mind, dissatisfaction with the results of predictions or losing sports tips.
6. The provisions on no refunds do not limit the user's statutory rights if the product is not delivered or does not conform to the contract.
7. Complaints can be submitted to: support@owltips.app.
8. A complaint should include the user's e-mail address, the order identifier and a description of the problem.
9. Owltips responds to a consumer's complaint within 14 days.
§6. Liability
1. Owltips makes every effort to ensure that the published analyses, statistics and predictions are as up to date and correct as possible.
2. Owltips does not guarantee that sports forecasts are correct or that specific financial results will be achieved.
3. Users are responsible for their own decisions about sports betting.
4. Owltips is not liable for losses resulting from the user's betting decisions, subject to liability that cannot be excluded under applicable law.
§7. Personal data
1. Users' personal data is processed in accordance with applicable law.
2. Detailed information on the processing of personal data and on cookies can be found in the Owltips Privacy Policy.
§8. Final provisions
1. Matters not covered by these terms are governed by the applicable law.
2. Owltips reserves the right to update these terms for justified legal, technical or organisational reasons.
3. The current version of these terms is available on the Owltips website.$t$),
  ('terms', '2026-12-25', 'de', $t$NUTZUNGSBEDINGUNGEN VON OWLTIPS
Gültig: bis auf Weiteres.
§1. Allgemeine Bestimmungen
1. Verkäufer der auf der Website verfügbaren Produkte und Dienstleistungen ist Owltips (nachfolgend: „Owltips“ oder „Verkäufer“).
2. Die Website ist erreichbar unter: owltips.app
3. Mit der Nutzung kostenpflichtiger Dienste werden diese Nutzungsbedingungen akzeptiert.
4. Dienste rund um Sportanalysen und Sportwetten sind ausschließlich für Volljährige bestimmt.
§2. Umfang der Dienste
1. Owltips bietet kostenpflichtige digitale Inhalte an, insbesondere:
- Analysen von Sportereignissen.
- Sportprognosen und Tipps.
- Sportstatistiken und Übersichten.
- Analysemodelle und Premium-Materialien.
2. Der genaue Umfang des gekauften Produkts ergibt sich aus dem zum Zeitpunkt des Kaufs verfügbaren Angebot.
3. Owltips garantiert weder die Treffsicherheit der Prognosen noch einen Gewinn oder den Erfolg einer Wette bei einem Buchmacher.
4. Owltips ist kein Buchmacher, nimmt keine Wetteinsätze an und zahlt keine Gewinne aus.
5. Nutzer entscheiden selbst über den Abschluss von Wetten und tragen die Verantwortung für ihr Handeln.
§3. Nutzerkonto
1. Für Dienste, die eine Anmeldung erfordern, muss ein Konto erstellt werden.
2. Nutzer sind verpflichtet, ihre Anmeldedaten zu schützen.
3. Es ist verboten, das Konto Dritten zu überlassen, den Zugang weiterzuverkaufen sowie kostenpflichtige Inhalte zu kopieren oder weiterzuverbreiten.
4. Owltips kann ein Konto einschränken oder sperren, wenn gegen diese Nutzungsbedingungen verstoßen oder zum Schaden der Website gehandelt wird.
§4. Preise und Zahlungen
1. Alle von Owltips angebotenen Produkte werden einmalig gekauft.
2. Der Kauf ist kein Abonnement und führt nicht zu einer automatischen Verlängerung der Zahlungen.
3. Zahlungen erfolgen in den Kryptowährungen USDT und USDC in den Blockchain-Netzwerken, die im Zahlungssystem zur Verfügung stehen.
4. Vor der Zahlung wird der Nutzer über den erforderlichen Betrag, die Kryptowährung und das richtige Netzwerk informiert.
5. Der Nutzer ist verpflichtet, den richtigen Betrag an die angegebene Adresse zu senden.
6. Der Zugang zum gekauften Produkt wird nach Eingang und Bestätigung der Zahlung freigeschaltet.
7. Die Transaktionsgebühren des Blockchain-Netzwerks trägt der Nutzer.
8. Blockchain-Transaktionen sind grundsätzlich unumkehrbar. Owltips haftet nicht für Beträge, die der Nutzer an eine falsche Adresse oder in einem falschen Netzwerk gesendet hat, vorbehaltlich der geltenden gesetzlichen Vorschriften.
§5. Rückerstattungen und Widerruf
1. Der Kauf von Owltips-Produkten ist ein einmaliger Kauf.
2. Die Produkte sind digitale Inhalte, die auf elektronischem Weg bereitgestellt werden.
3. Der Nutzer stimmt zu, dass mit der Bereitstellung der gekauften digitalen Inhalte vor Ablauf der gesetzlichen Widerrufsfrist begonnen wird, und nimmt zur Kenntnis, dass er mit Beginn der Bereitstellung der Inhalte sein Widerrufsrecht verliert.
4. Die oben genannte Zustimmung wird bei der Bestellung über ein separates Kontrollkästchen erteilt.
5. Nach Beginn der Bereitstellung der digitalen Inhalte gemäß den vorstehenden Regeln gewährt Owltips keine freiwilligen Rückerstattungen wegen einer geänderten Kaufentscheidung, Unzufriedenheit mit den Ergebnissen der Prognosen oder nicht eingetroffener Sporttipps.
6. Die Bestimmungen zum Ausschluss von Rückerstattungen schränken die gesetzlichen Rechte des Nutzers nicht ein, wenn das Produkt nicht bereitgestellt wird oder nicht vertragsgemäß ist.
7. Reklamationen können gerichtet werden an: support@owltips.app.
8. Eine Reklamation sollte die E-Mail-Adresse des Nutzers, die Bestellkennung und eine Beschreibung des Problems enthalten.
9. Owltips beantwortet die Reklamation eines Verbrauchers innerhalb von 14 Tagen.
§6. Haftung
1. Owltips bemüht sich, dass die veröffentlichten Analysen, Statistiken und Prognosen möglichst aktuell und richtig sind.
2. Owltips garantiert weder die Richtigkeit von Sportprognosen noch das Erreichen bestimmter finanzieller Ergebnisse.
3. Nutzer tragen die Verantwortung für ihre eigenen Entscheidungen über Sportwetten.
4. Owltips haftet nicht für Verluste, die aus Wettentscheidungen des Nutzers entstehen, vorbehaltlich einer Haftung, die nach geltendem Recht nicht ausgeschlossen werden kann.
§7. Personenbezogene Daten
1. Personenbezogene Daten der Nutzer werden gemäß den geltenden Vorschriften verarbeitet.
2. Ausführliche Informationen zur Verarbeitung personenbezogener Daten und zu Cookies enthält die Datenschutzerklärung von Owltips.
§8. Schlussbestimmungen
1. Für Angelegenheiten, die in diesen Nutzungsbedingungen nicht geregelt sind, gelten die einschlägigen gesetzlichen Vorschriften.
2. Owltips behält sich das Recht vor, diese Nutzungsbedingungen aus berechtigten rechtlichen, technischen oder organisatorischen Gründen zu aktualisieren.
3. Die aktuelle Fassung der Nutzungsbedingungen ist auf der Website von Owltips verfügbar.$t$),
  ('terms', '2026-12-25', 'es', $t$TÉRMINOS DEL SERVICIO DE OWLTIPS
Vigencia: hasta nuevo aviso.
§1. Disposiciones generales
1. El vendedor de los productos y servicios disponibles en el sitio web es Owltips (en adelante: «Owltips» o el «Vendedor»).
2. El sitio web está disponible en la dirección: owltips.app
3. El uso de los servicios de pago supone la aceptación de estos términos.
4. Los servicios relacionados con análisis deportivos y apuestas deportivas están destinados exclusivamente a personas mayores de edad.
§2. Alcance de los servicios
1. Owltips ofrece contenido digital de pago, en particular:
- Análisis de eventos deportivos.
- Predicciones y pronósticos deportivos.
- Estadísticas y resúmenes deportivos.
- Modelos analíticos y materiales premium.
2. El alcance detallado del producto comprado se indica en la oferta disponible en el momento de la compra.
3. Owltips no garantiza el acierto de las predicciones, la obtención de beneficios ni ganar una apuesta en una casa de apuestas.
4. Owltips no es una casa de apuestas, no acepta importes para apuestas ni paga premios.
5. El usuario decide por sí mismo si apuesta y es responsable de sus actos.
§3. Cuenta de usuario
1. Para usar los servicios que requieren iniciar sesión es necesario crear una cuenta.
2. El usuario está obligado a proteger sus datos de acceso.
3. Está prohibido compartir la cuenta con terceros, revender el acceso y copiar o seguir difundiendo el contenido de pago.
4. Owltips puede limitar o bloquear una cuenta si se incumplen estos términos o se actúa en perjuicio del sitio web.
§4. Precios y pagos
1. Todos los productos que ofrece Owltips se compran con un pago único.
2. La compra no es una suscripción y no implica la renovación automática de los pagos.
3. Los pagos se realizan con las criptomonedas USDT y USDC en las redes blockchain disponibles en el sistema de pago.
4. Antes de pagar, el usuario recibe información sobre el importe requerido, la criptomoneda y la red correcta.
5. El usuario está obligado a enviar el importe correcto a la dirección indicada.
6. El acceso al producto comprado se activa una vez recibido y confirmado el pago.
7. Las comisiones de transacción de la red blockchain corren a cargo del usuario.
8. Las transacciones en blockchain son, por norma general, irreversibles. Owltips no responde de los fondos que el usuario envíe a una dirección incorrecta o por una red incorrecta, sin perjuicio de la legislación aplicable.
§5. Reembolsos y desistimiento del contrato
1. La compra de productos de Owltips es una compra única.
2. Los productos son contenido digital suministrado por vía electrónica.
3. El usuario acepta que el suministro del contenido digital comprado comience antes de que venza el plazo legal de desistimiento y reconoce que, en cuanto comience el suministro del contenido, perderá el derecho a desistir del contrato.
4. El consentimiento mencionado se otorga al realizar el pedido, mediante una casilla independiente.
5. Una vez iniciado el suministro del contenido digital conforme a las reglas anteriores, Owltips no acepta reembolsos voluntarios por cambio de decisión de compra, descontento con los resultados de las predicciones o pronósticos deportivos fallidos.
6. Las disposiciones sobre la ausencia de reembolsos no limitan los derechos legales del usuario si el producto no se suministra o no es conforme con el contrato.
7. Las reclamaciones pueden enviarse a: support@owltips.app.
8. La reclamación debe incluir el correo electrónico del usuario, el identificador del pedido y una descripción del problema.
9. Owltips responde a la reclamación de un consumidor en un plazo de 14 días.
§6. Responsabilidad
1. Owltips procura que los análisis, las estadísticas y las predicciones publicados sean lo más actuales y correctos posible.
2. Owltips no garantiza que los pronósticos deportivos sean correctos ni que se obtengan determinados resultados económicos.
3. El usuario es responsable de sus propias decisiones sobre apuestas deportivas.
4. Owltips no responde de las pérdidas derivadas de las decisiones de apuesta del usuario, sin perjuicio de la responsabilidad que no pueda excluirse según la legislación aplicable.
§7. Datos personales
1. Los datos personales de los usuarios se tratan conforme a la normativa vigente.
2. La información detallada sobre el tratamiento de los datos personales y las cookies figura en la Política de privacidad de Owltips.
§8. Disposiciones finales
1. En lo no regulado por estos términos se aplica la legislación correspondiente.
2. Owltips se reserva el derecho de actualizar estos términos por motivos legales, técnicos u organizativos justificados.
3. La versión vigente de estos términos está disponible en el sitio web de Owltips.$t$),
  ('terms', '2026-12-25', 'fr', $t$CONDITIONS D'UTILISATION D'OWLTIPS
Applicables : jusqu'à nouvel ordre.
§1. Dispositions générales
1. Le vendeur des produits et services disponibles sur le site est Owltips (ci-après : « Owltips » ou le « Vendeur »).
2. Le site est accessible à l'adresse : owltips.app
3. L'utilisation des services payants vaut acceptation des présentes conditions.
4. Les services liés aux analyses sportives et aux paris sportifs sont réservés aux personnes majeures.
§2. Étendue des services
1. Owltips propose des contenus numériques payants, en particulier :
- Des analyses d'événements sportifs.
- Des prédictions et pronostics sportifs.
- Des statistiques et récapitulatifs sportifs.
- Des modèles d'analyse et du contenu premium.
2. L'étendue détaillée du produit acheté est précisée dans l'offre disponible au moment de l'achat.
3. Owltips ne garantit ni l'exactitude des prédictions, ni la réalisation d'un gain, ni la réussite d'un pari chez un bookmaker.
4. Owltips n'est pas un bookmaker, n'accepte pas de mises et ne verse pas de gains.
5. L'utilisateur décide seul de parier et assume la responsabilité de ses actes.
§3. Compte utilisateur
1. L'utilisation des services nécessitant une connexion exige la création d'un compte.
2. L'utilisateur est tenu de protéger ses identifiants de connexion.
3. Il est interdit de partager son compte avec des tiers, de revendre l'accès ainsi que de copier ou de rediffuser les contenus payants.
4. Owltips peut limiter ou bloquer un compte en cas de violation des présentes conditions ou d'agissements portant préjudice au site.
§4. Prix et paiements
1. Tous les produits proposés par Owltips font l'objet d'un achat unique.
2. L'achat n'est pas un abonnement et n'entraîne aucun renouvellement automatique des paiements.
3. Les paiements s'effectuent dans les cryptomonnaies USDT et USDC, sur les réseaux blockchain proposés dans le système de paiement.
4. Avant le paiement, l'utilisateur est informé du montant requis, de la cryptomonnaie et du réseau à utiliser.
5. L'utilisateur est tenu d'envoyer le montant exact à l'adresse indiquée.
6. L'accès au produit acheté est activé après réception et confirmation du paiement.
7. Les frais de transaction du réseau blockchain sont à la charge de l'utilisateur.
8. Les transactions sur la blockchain sont en principe irréversibles. Owltips n'est pas responsable des fonds envoyés par l'utilisateur à une mauvaise adresse ou sur un mauvais réseau, sous réserve des dispositions légales applicables.
§5. Remboursements et rétractation
1. L'achat de produits Owltips est un achat unique.
2. Les produits sont des contenus numériques fournis par voie électronique.
3. L'utilisateur accepte que la fourniture du contenu numérique acheté commence avant la fin du délai légal de rétractation et reconnaît qu'il perdra son droit de rétractation dès le début de la fourniture du contenu.
4. L'accord mentionné ci-dessus est donné lors de la commande, au moyen d'une case à cocher distincte.
5. Une fois la fourniture du contenu numérique commencée conformément aux règles ci-dessus, Owltips n'accorde pas de remboursement volontaire en raison d'un changement d'avis, d'une insatisfaction quant aux résultats des prédictions ou de pronostics sportifs perdants.
6. Les dispositions relatives à l'absence de remboursement ne limitent pas les droits légaux de l'utilisateur en cas de non-fourniture du produit ou de non-conformité de celui-ci au contrat.
7. Les réclamations peuvent être adressées à : support@owltips.app.
8. La réclamation doit contenir l'adresse e-mail de l'utilisateur, l'identifiant de la commande et une description du problème.
9. Owltips répond à la réclamation d'un consommateur dans un délai de 14 jours.
§6. Responsabilité
1. Owltips s'efforce de publier des analyses, des statistiques et des prédictions aussi actuelles et correctes que possible.
2. Owltips ne garantit ni l'exactitude des pronostics sportifs ni l'obtention de résultats financiers déterminés.
3. L'utilisateur est responsable de ses propres décisions en matière de paris sportifs.
4. Owltips n'est pas responsable des pertes résultant des décisions de pari de l'utilisateur, sous réserve de la responsabilité qui ne peut être exclue en vertu du droit applicable.
§7. Données personnelles
1. Les données personnelles des utilisateurs sont traitées conformément à la réglementation en vigueur.
2. Des informations détaillées sur le traitement des données personnelles et sur les cookies figurent dans la Politique de confidentialité d'Owltips.
§8. Dispositions finales
1. Les questions non régies par les présentes conditions relèvent des dispositions légales applicables.
2. Owltips se réserve le droit de mettre à jour les présentes conditions pour des raisons juridiques, techniques ou organisationnelles justifiées.
3. La version en vigueur des présentes conditions est disponible sur le site d'Owltips.$t$),
  ('terms', '2026-12-25', 'it', $t$TERMINI DI SERVIZIO DI OWLTIPS
Validità: fino a nuovo avviso.
§1. Disposizioni generali
1. Il venditore dei prodotti e dei servizi disponibili sul sito è Owltips (di seguito: "Owltips" o il "Venditore").
2. Il sito è disponibile all'indirizzo: owltips.app
3. L'uso dei servizi a pagamento comporta l'accettazione dei presenti termini.
4. I servizi relativi ad analisi sportive e scommesse sportive sono destinati esclusivamente ai maggiorenni.
§2. Ambito dei servizi
1. Owltips offre contenuti digitali a pagamento, in particolare:
- Analisi di eventi sportivi.
- Previsioni e pronostici sportivi.
- Statistiche e riepiloghi sportivi.
- Modelli analitici e materiali premium.
2. L'ambito dettagliato del prodotto acquistato è indicato nell'offerta disponibile al momento dell'acquisto.
3. Owltips non garantisce l'esattezza delle previsioni, il conseguimento di un profitto né la vincita presso un bookmaker.
4. Owltips non è un bookmaker, non accetta puntate e non paga vincite.
5. L'utente decide autonomamente se scommettere ed è responsabile delle proprie azioni.
§3. Account utente
1. Per usare i servizi che richiedono l'accesso è necessario creare un account.
2. L'utente è tenuto a proteggere i propri dati di accesso.
3. È vietato condividere l'account con terzi, rivendere l'accesso e copiare o diffondere ulteriormente i contenuti a pagamento.
4. Owltips può limitare o bloccare un account in caso di violazione dei presenti termini o di azioni a danno del sito.
§4. Prezzi e pagamenti
1. Tutti i prodotti offerti da Owltips si acquistano una tantum.
2. L'acquisto non è un abbonamento e non comporta il rinnovo automatico dei pagamenti.
3. I pagamenti si effettuano con le criptovalute USDT e USDC sulle reti blockchain disponibili nel sistema di pagamento.
4. Prima del pagamento l'utente riceve informazioni sull'importo richiesto, sulla criptovaluta e sulla rete corretta.
5. L'utente è tenuto a inviare l'importo corretto all'indirizzo indicato.
6. L'accesso al prodotto acquistato viene attivato dopo la ricezione e la conferma del pagamento.
7. Le commissioni di transazione della rete blockchain sono a carico dell'utente.
8. Le transazioni blockchain sono, di norma, irreversibili. Owltips non risponde dei fondi inviati dall'utente a un indirizzo errato o su una rete errata, fatte salve le disposizioni di legge applicabili.
§5. Rimborsi e recesso dal contratto
1. L'acquisto dei prodotti Owltips è un acquisto una tantum.
2. I prodotti sono contenuti digitali forniti per via elettronica.
3. L'utente accetta che la fornitura del contenuto digitale acquistato inizi prima della scadenza del termine legale di recesso e prende atto che, dal momento in cui inizia la fornitura del contenuto, perderà il diritto di recedere dal contratto.
4. Il consenso di cui sopra viene prestato al momento dell'ordine tramite un'apposita casella separata.
5. Una volta iniziata la fornitura del contenuto digitale secondo le regole di cui sopra, Owltips non concede rimborsi volontari per ripensamento, insoddisfazione per i risultati delle previsioni o pronostici sportivi errati.
6. Le disposizioni sull'assenza di rimborsi non limitano i diritti di legge dell'utente in caso di mancata fornitura del prodotto o di sua non conformità al contratto.
7. I reclami possono essere inviati a: support@owltips.app.
8. Il reclamo deve contenere l'indirizzo e-mail dell'utente, l'identificativo dell'ordine e una descrizione del problema.
9. Owltips risponde al reclamo di un consumatore entro 14 giorni.
§6. Responsabilità
1. Owltips si impegna affinché le analisi, le statistiche e le previsioni pubblicate siano il più possibile aggiornate e corrette.
2. Owltips non garantisce la correttezza dei pronostici sportivi né il raggiungimento di determinati risultati economici.
3. L'utente è responsabile delle proprie decisioni in materia di scommesse sportive.
4. Owltips non risponde delle perdite derivanti dalle decisioni di scommessa dell'utente, fatta salva la responsabilità che non può essere esclusa in base alla legge applicabile.
§7. Dati personali
1. I dati personali degli utenti sono trattati in conformità alle norme vigenti.
2. Le informazioni dettagliate sul trattamento dei dati personali e sui cookie si trovano nell'Informativa sulla privacy di Owltips.
§8. Disposizioni finali
1. Per quanto non regolato dai presenti termini si applicano le disposizioni di legge pertinenti.
2. Owltips si riserva il diritto di aggiornare i presenti termini per giustificati motivi legali, tecnici o organizzativi.
3. La versione attuale dei presenti termini è disponibile sul sito di Owltips.$t$),
  ('terms', '2026-12-25', 'pt', $t$TERMOS DE SERVIÇO DA OWLTIPS
Em vigor: até indicação em contrário.
§1. Disposições gerais
1. O vendedor dos produtos e serviços disponíveis no site é a Owltips (a seguir: «Owltips» ou o «Vendedor»).
2. O site está disponível no endereço: owltips.app
3. A utilização de serviços pagos implica a aceitação destes termos.
4. Os serviços relacionados com análises desportivas e apostas desportivas destinam-se exclusivamente a maiores de idade.
§2. Âmbito dos serviços
1. A Owltips oferece conteúdos digitais pagos, em especial:
- Análises de eventos desportivos.
- Previsões e prognósticos desportivos.
- Estatísticas e resumos desportivos.
- Modelos analíticos e materiais premium.
2. O âmbito detalhado do produto comprado consta da oferta disponível no momento da compra.
3. A Owltips não garante o acerto das previsões, a obtenção de lucro nem o ganho de uma aposta numa casa de apostas.
4. A Owltips não é uma casa de apostas, não aceita valores para apostas e não paga prémios.
5. O utilizador decide por si próprio se aposta e é responsável pelos seus atos.
§3. Conta de utilizador
1. Para utilizar os serviços que exigem início de sessão é necessário criar uma conta.
2. O utilizador é obrigado a proteger os seus dados de acesso.
3. É proibido partilhar a conta com terceiros, revender o acesso e copiar ou voltar a divulgar os conteúdos pagos.
4. A Owltips pode limitar ou bloquear uma conta em caso de violação destes termos ou de atuação em prejuízo do site.
§4. Preços e pagamentos
1. Todos os produtos oferecidos pela Owltips são comprados com um pagamento único.
2. A compra não constitui uma subscrição e não implica a renovação automática dos pagamentos.
3. Os pagamentos são efetuados nas criptomoedas USDT e USDC, nas redes blockchain disponíveis no sistema de pagamento.
4. Antes do pagamento, o utilizador é informado do valor exigido, da criptomoeda e da rede correta.
5. O utilizador é obrigado a enviar o valor correto para o endereço indicado.
6. O acesso ao produto comprado é ativado após a receção e a confirmação do pagamento.
7. As taxas de transação da rede blockchain são suportadas pelo utilizador.
8. As transações em blockchain são, em regra, irreversíveis. A Owltips não é responsável por fundos enviados pelo utilizador para um endereço errado ou numa rede errada, sem prejuízo da legislação aplicável.
§5. Reembolsos e livre resolução do contrato
1. A compra de produtos da Owltips é uma compra única.
2. Os produtos são conteúdos digitais fornecidos por via eletrónica.
3. O utilizador aceita que o fornecimento do conteúdo digital comprado comece antes de terminar o prazo legal de livre resolução e reconhece que, a partir do momento em que o fornecimento do conteúdo começar, perderá o direito de livre resolução do contrato.
4. O consentimento acima referido é dado ao fazer a encomenda, através de uma caixa de seleção separada.
5. Depois de iniciado o fornecimento do conteúdo digital de acordo com as regras acima, a Owltips não aceita reembolsos voluntários por mudança de decisão de compra, insatisfação com os resultados das previsões ou prognósticos desportivos falhados.
6. As disposições sobre a ausência de reembolsos não limitam os direitos legais do utilizador em caso de não fornecimento do produto ou de falta de conformidade deste com o contrato.
7. As reclamações podem ser enviadas para: support@owltips.app.
8. A reclamação deve incluir o endereço de e-mail do utilizador, o identificador da encomenda e uma descrição do problema.
9. A Owltips responde à reclamação de um consumidor no prazo de 14 dias.
§6. Responsabilidade
1. A Owltips procura que as análises, as estatísticas e as previsões publicadas sejam tão atuais e corretas quanto possível.
2. A Owltips não garante a exatidão dos prognósticos desportivos nem a obtenção de determinados resultados financeiros.
3. O utilizador é responsável pelas suas próprias decisões sobre apostas desportivas.
4. A Owltips não é responsável por perdas resultantes das decisões de aposta do utilizador, sem prejuízo da responsabilidade que não possa ser excluída nos termos da legislação aplicável.
§7. Dados pessoais
1. Os dados pessoais dos utilizadores são tratados de acordo com a legislação em vigor.
2. As informações detalhadas sobre o tratamento de dados pessoais e sobre cookies constam da Política de Privacidade da Owltips.
§8. Disposições finais
1. Nas matérias não reguladas por estes termos aplica-se a legislação pertinente.
2. A Owltips reserva-se o direito de atualizar estes termos por motivos legais, técnicos ou organizativos justificados.
3. A versão atual destes termos está disponível no site da Owltips.$t$),
  ('terms', '2026-12-25', 'uk', $t$УМОВИ КОРИСТУВАННЯ OWLTIPS
Чинні: до скасування.
§1. Загальні положення
1. Продавцем продуктів і послуг, доступних на сайті, є Owltips (далі: «Owltips» або «Продавець»).
2. Сайт доступний за адресою: owltips.app
3. Користування платними послугами означає прийняття цих умов.
4. Послуги, пов'язані зі спортивною аналітикою та ставками на спорт, призначені виключно для повнолітніх.
§2. Обсяг послуг
1. Owltips пропонує платний цифровий контент, зокрема:
- Аналіз спортивних подій.
- Спортивні прогнози та поради щодо ставок.
- Спортивну статистику та огляди.
- Аналітичні моделі та преміум-матеріали.
2. Детальний обсяг придбаного продукту визначено в пропозиції, доступній на момент купівлі.
3. Owltips не гарантує точності прогнозів, отримання прибутку чи виграшу в букмекера.
4. Owltips не є букмекером, не приймає ставок і не виплачує виграшів.
5. Користувач самостійно вирішує, чи робити ставки, і несе відповідальність за свої дії.
§3. Обліковий запис користувача
1. Щоб користуватися послугами, які потребують входу, необхідно створити обліковий запис.
2. Користувач зобов'язаний захищати свої дані для входу.
3. Заборонено передавати обліковий запис третім особам, перепродавати доступ, а також копіювати чи надалі поширювати платний контент.
4. Owltips може обмежити або заблокувати обліковий запис у разі порушення цих умов чи дій на шкоду сайту.
§4. Ціни та оплата
1. Усі продукти, які пропонує Owltips, купуються одноразово.
2. Купівля не є підпискою і не передбачає автоматичного поновлення платежів.
3. Оплата здійснюється криптовалютами USDT і USDC у мережах блокчейн, доступних у платіжній системі.
4. Перед оплатою користувач отримує інформацію про потрібну суму, криптовалюту та правильну мережу.
5. Користувач зобов'язаний надіслати правильну суму на вказану адресу.
6. Доступ до придбаного продукту активується після отримання та підтвердження платежу.
7. Комісію за транзакції в мережі блокчейн сплачує користувач.
8. Транзакції в блокчейні, як правило, незворотні. Owltips не відповідає за кошти, які користувач надіслав на неправильну адресу або в неправильній мережі, з урахуванням чинного законодавства.
§5. Повернення коштів і відмова від договору
1. Купівля продуктів Owltips є одноразовою.
2. Продукти є цифровим контентом, що надається в електронному вигляді.
3. Користувач погоджується, щоб надання придбаного цифрового контенту почалося до закінчення встановленого законом строку для відмови від договору, і бере до відома, що з моменту початку надання контенту втратить право на відмову від договору.
4. Зазначена вище згода надається під час оформлення замовлення за допомогою окремого прапорця.
5. Після початку надання цифрового контенту відповідно до наведених вище правил Owltips не здійснює добровільного повернення коштів через зміну рішення про купівлю, невдоволення результатами прогнозів або невдалі спортивні прогнози.
6. Положення про відсутність повернення коштів не обмежують законних прав користувача, якщо продукт не надано або він не відповідає договору.
7. Скарги можна надсилати на адресу: support@owltips.app.
8. Скарга має містити адресу електронної пошти користувача, ідентифікатор замовлення та опис проблеми.
9. Owltips відповідає на скаргу споживача протягом 14 днів.
§6. Відповідальність
1. Owltips докладає зусиль, щоб опубліковані аналізи, статистика та прогнози були якомога актуальнішими й правильнішими.
2. Owltips не гарантує правильності спортивних прогнозів чи досягнення певних фінансових результатів.
3. Користувач несе відповідальність за власні рішення щодо ставок на спорт.
4. Owltips не відповідає за збитки, спричинені рішеннями користувача щодо ставок, за винятком відповідальності, яку не можна виключити згідно з чинним законодавством.
§7. Персональні дані
1. Персональні дані користувачів обробляються відповідно до чинного законодавства.
2. Докладна інформація про обробку персональних даних і файли cookie міститься в Політиці конфіденційності Owltips.
§8. Прикінцеві положення
1. У питаннях, не врегульованих цими умовами, застосовуються відповідні норми законодавства.
2. Owltips залишає за собою право оновлювати ці умови з обґрунтованих правових, технічних або організаційних причин.
3. Актуальна версія цих умов доступна на сайті Owltips.$t$)
ON CONFLICT DO NOTHING;

-- Zapis zgód dla zamówienia użytkownika. Pierwsza data zostaje; powtórne kliknięcie jej nie zmienia.
CREATE OR REPLACE FUNCTION billing.accept_statements(p_user uuid, p_order uuid, p_consent text, p_terms text, p_lang text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
DECLARE v_terms_lang text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM billing.orders WHERE id = p_order AND auth_user_id = p_user) THEN RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001'; END IF;
  -- Zgoda musi dotyczyć obowiązującej treści, w języku, który klient widział.
  IF NOT EXISTS (SELECT 1 FROM billing.statements WHERE kind = 'immediate_delivery' AND version = p_consent AND lang = p_lang AND active) THEN RAISE EXCEPTION 'statement_outdated' USING ERRCODE = 'P0001'; END IF;
  SELECT lang INTO v_terms_lang FROM billing.statements WHERE kind = 'terms' AND version = p_terms AND active AND lang IN (p_lang, 'en') ORDER BY (lang = p_lang) DESC LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'statement_outdated' USING ERRCODE = 'P0001'; END IF;
  INSERT INTO billing.consents (order_id, auth_user_id, kind, version, lang) VALUES
    (p_order, p_user, 'immediate_delivery', p_consent, p_lang), (p_order, p_user, 'terms', p_terms, v_terms_lang) ON CONFLICT DO NOTHING;
END $$;

-- Zamówienie i zgody powstają razem albo wcale. Dawna funkcja bez zgód znika z zasięgu User API.
CREATE OR REPLACE FUNCTION billing.create_order(p_user uuid, p_plan text, p_asset text, p_index bigint, p_address text, p_consent text, p_terms text, p_lang text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
DECLARE v_id uuid;
BEGIN
  v_id := billing.create_order(p_user, p_plan, p_asset, p_index, p_address);
  PERFORM billing.accept_statements(p_user, v_id, p_consent, p_terms, p_lang);
  RETURN v_id;
END $$;

-- Ręczne sprawdzanie ------------------------------------------------------------------------------------------------
ALTER TABLE billing.orders ADD COLUMN IF NOT EXISTS reviewed_at timestamptz, ADD COLUMN IF NOT EXISTS reviewed_by uuid, ADD COLUMN IF NOT EXISTS review_note text,
  ADD COLUMN IF NOT EXISTS manual_grant boolean NOT NULL DEFAULT false;
-- Nowy powód sprawdzenia otwiera sprawę od nowa.
CREATE OR REPLACE FUNCTION billing.reopen_review() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'pg_catalog' AS $$
BEGIN
  IF NEW.review_reason IS DISTINCT FROM OLD.review_reason AND NEW.review_reason IS NOT NULL THEN NEW.reviewed_at := NULL; NEW.reviewed_by := NULL; NEW.review_note := NULL; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS reopen_review ON billing.orders;
CREATE TRIGGER reopen_review BEFORE UPDATE ON billing.orders FOR EACH ROW EXECUTE FUNCTION billing.reopen_review();

-- Jak w 20261225_billing_core.sql, z jedną zmianą: zamówienie zatwierdzone ręcznie mimo niepełnej kwoty nie jest „zniknięciem wpłaty”.
CREATE OR REPLACE FUNCTION billing.settle_order(p_order uuid)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
DECLARE o billing.orders%ROWTYPE; v_user uuid; v_ok numeric; v_all numeric; v_last timestamptz; v_wrong boolean; v_status text; v_reason text;
  v_lifetime boolean; v_until timestamptz; v_end timestamptz; v_grant bigint; v_over numeric;
BEGIN
  -- Kolejność blokad: konto, potem zamówienie. Dwa zamówienia jednej osoby rozliczają się po kolei i nie nadpisują końca Premium.
  SELECT auth_user_id INTO v_user FROM billing.orders WHERE id = p_order;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found' USING ERRCODE = 'no_data_found'; END IF;
  PERFORM 1 FROM app_private.user_profiles WHERE auth_user_id = v_user FOR UPDATE;
  IF NOT FOUND THEN v_reason := 'account_deleted'; END IF;
  SELECT * INTO o FROM billing.orders WHERE id = p_order FOR UPDATE;
  -- Nadpłatę sprawdza człowiek dopiero od 1 USD (decyzja właściciela 25.12, 13:23); mniejszą widać w kwocie zamówienia.
  SELECT o.amount_units + 10::numeric ^ a.decimals INTO v_over FROM billing.assets a WHERE a.id = o.asset_id;

  SELECT COALESCE(sum(amount_units) FILTER (WHERE status = 'confirmed' AND kind = 'match'), 0),
         COALESCE(sum(amount_units) FILTER (WHERE status <> 'reorged' AND kind = 'match'), 0),
         max(block_time) FILTER (WHERE status = 'confirmed' AND kind = 'match'),
         COALESCE(bool_or(kind = 'wrong_asset' AND status <> 'reorged'), false)
    INTO v_ok, v_all, v_last, v_wrong FROM billing.transfers WHERE order_id = o.id;

  IF o.status = 'paid' THEN
    -- Premium nie cofa się samo: sprawdza człowiek.
    v_reason := CASE WHEN v_ok < o.min_units AND NOT o.manual_grant THEN 'reorg_after_paid' WHEN v_wrong THEN 'wrong_asset' WHEN v_ok >= v_over THEN 'overpaid' END;
    IF v_ok <> o.received_units OR v_reason IS DISTINCT FROM o.review_reason THEN
      UPDATE billing.orders SET received_units = v_ok, review_reason = v_reason WHERE id = o.id;
      INSERT INTO billing.events (order_id, type, data) VALUES (o.id, 'paid_order_changed', jsonb_build_object('received_units', v_ok::text, 'review', v_reason));
    END IF;
    RETURN 'paid';
  END IF;

  IF v_ok >= o.min_units AND v_reason IS NULL THEN
    -- clock_timestamp(), nie now(): now() to początek transakcji, a ta mogła czekać na blokadę konta i nie widziałaby okresu dopisanego w tym czasie.
    SELECT COALESCE(bool_or(g.ends_at IS NULL), false), max(g.ends_at) INTO v_lifetime, v_until FROM app_private.entitlement_grants g
      WHERE g.auth_user_id = v_user AND g.revoked_at IS NULL AND g.starts_at <= clock_timestamp() AND (g.ends_at IS NULL OR g.ends_at > now());
    IF v_lifetime THEN v_reason := 'already_lifetime';
    ELSE
      v_end := CASE WHEN o.period_days IS NULL THEN NULL ELSE greatest(now(), COALESCE(v_until, now())) + make_interval(days => o.period_days) END;
      INSERT INTO app_private.entitlement_grants (auth_user_id, source, source_ref, starts_at, ends_at, reason)
        VALUES (v_user, 'order', 'crypto:' || o.id, now(), v_end, 'Zakup Premium: ' || o.plan_code) RETURNING id INTO v_grant;
      INSERT INTO app_private.entitlement_audit (auth_user_id, action, grant_id, after_state, reason)
        VALUES (v_user, 'granted', v_grant, jsonb_build_object('ends_at', v_end, 'order_id', o.id), 'crypto order');
      PERFORM 1 FROM app_private.recompute_entitlement(v_user);
      UPDATE billing.orders SET status = 'paid', paid_at = now(), grant_id = v_grant, received_units = v_ok, late = (v_last > o.expires_at),
        review_reason = CASE WHEN v_wrong THEN 'wrong_asset' WHEN v_ok >= v_over THEN 'overpaid' END WHERE id = o.id;
      INSERT INTO billing.events (order_id, type, data) VALUES (o.id, 'paid', jsonb_build_object('grant_id', v_grant, 'ends_at', v_end, 'received_units', v_ok::text, 'late', v_last > o.expires_at));
      -- Nagroda za polecenie jest dodatkiem: jej błąd nie może zatrzymać opłaconego Premium.
      IF to_regprocedure('app_private.referral_reward(uuid,text,integer)') IS NOT NULL THEN
        BEGIN
          PERFORM 1 FROM app_private.referral_reward(v_user, 'crypto:' || o.id, o.referral_months);
        EXCEPTION WHEN OTHERS THEN
          INSERT INTO billing.events (order_id, type, data) VALUES (o.id, 'referral_reward_failed', jsonb_build_object('error', SQLERRM));
        END;
      END IF;
      RETURN 'paid';
    END IF;
  END IF;

  IF v_reason IS NOT NULL AND v_all = 0 AND NOT v_wrong THEN v_reason := NULL; END IF; -- bez pieniędzy nie ma czego sprawdzać
  v_status := CASE
    WHEN v_reason IS NOT NULL THEN 'manual_review'
    WHEN v_all >= o.min_units THEN 'confirming'
    WHEN v_wrong THEN 'manual_review'
    WHEN v_all > 0 THEN 'partially_paid'
    WHEN o.expires_at <= now() THEN 'expired'
    ELSE 'pending' END;
  v_reason := COALESCE(v_reason, CASE WHEN v_wrong THEN 'wrong_asset' WHEN v_status = 'partially_paid' AND o.expires_at <= now() THEN 'underpaid' END);
  IF (v_status, v_ok) IS DISTINCT FROM (o.status, o.received_units) OR v_reason IS DISTINCT FROM o.review_reason THEN
    UPDATE billing.orders SET status = v_status, received_units = v_ok, review_reason = v_reason WHERE id = o.id;
    INSERT INTO billing.events (order_id, type, data) VALUES (o.id, 'status', jsonb_build_object('from', o.status, 'to', v_status, 'received_units', v_ok::text, 'review', v_reason));
  END IF;
  RETURN v_status;
END $$;

-- grant = nadaj Premium mimo problemu (tylko gdy jakieś pieniądze dotarły); close = sprawdzone, bez zmiany dostępu.
CREATE OR REPLACE FUNCTION billing.admin_resolve(p_order uuid, p_action text, p_note text, p_actor uuid)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
DECLARE o billing.orders%ROWTYPE; v_user uuid; v_lifetime boolean; v_until timestamptz; v_end timestamptz; v_grant bigint;
BEGIN
  IF p_note IS NULL OR length(btrim(p_note)) = 0 THEN RAISE EXCEPTION 'note_required' USING ERRCODE = 'P0001'; END IF;
  IF p_action IS NULL OR p_action NOT IN ('grant', 'close') THEN RAISE EXCEPTION 'action_invalid' USING ERRCODE = 'P0001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM app_private.user_profiles WHERE auth_user_id = p_actor AND role = 'admin') THEN RAISE EXCEPTION 'admin_required' USING ERRCODE = 'P0001'; END IF;
  SELECT auth_user_id INTO v_user FROM billing.orders WHERE id = p_order;
  IF NOT FOUND THEN RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001'; END IF;
  PERFORM 1 FROM app_private.user_profiles WHERE auth_user_id = v_user FOR UPDATE; -- ta sama kolejność blokad co w settle_order
  IF NOT FOUND AND p_action = 'grant' THEN RAISE EXCEPTION 'user_not_found' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO o FROM billing.orders WHERE id = p_order FOR UPDATE;
  IF p_action = 'grant' THEN
    IF o.status = 'paid' THEN RAISE EXCEPTION 'already_paid' USING ERRCODE = 'P0001'; END IF;
    IF NOT EXISTS (SELECT 1 FROM billing.transfers WHERE order_id = o.id AND status = 'confirmed') THEN RAISE EXCEPTION 'no_confirmed_payment' USING ERRCODE = 'P0001'; END IF;
    -- clock_timestamp(), nie now(): now() to początek transakcji, a ta mogła czekać na blokadę konta i nie widziałaby okresu dopisanego w tym czasie.
    SELECT COALESCE(bool_or(g.ends_at IS NULL), false), max(g.ends_at) INTO v_lifetime, v_until FROM app_private.entitlement_grants g
      WHERE g.auth_user_id = v_user AND g.revoked_at IS NULL AND g.starts_at <= clock_timestamp() AND (g.ends_at IS NULL OR g.ends_at > now());
    IF v_lifetime THEN RAISE EXCEPTION 'already_lifetime' USING ERRCODE = 'P0001'; END IF;
    v_end := CASE WHEN o.period_days IS NULL THEN NULL ELSE greatest(now(), COALESCE(v_until, now())) + make_interval(days => o.period_days) END;
    INSERT INTO app_private.entitlement_grants (auth_user_id, source, source_ref, starts_at, ends_at, reason, created_by)
      VALUES (v_user, 'order', 'crypto:' || o.id, now(), v_end, 'Zakup Premium (ręcznie): ' || o.plan_code, p_actor) RETURNING id INTO v_grant;
    INSERT INTO app_private.entitlement_audit (auth_user_id, action, grant_id, after_state, reason, actor_user_id)
      VALUES (v_user, 'granted', v_grant, jsonb_build_object('ends_at', v_end, 'order_id', o.id), left(btrim(p_note), 500), p_actor);
    PERFORM 1 FROM app_private.recompute_entitlement(v_user);
    UPDATE billing.orders SET status = 'paid', paid_at = now(), grant_id = v_grant, manual_grant = true WHERE id = o.id;
  END IF;
  UPDATE billing.orders SET reviewed_at = now(), reviewed_by = p_actor, review_note = left(btrim(p_note), 500) WHERE id = o.id;
  INSERT INTO billing.events (order_id, type, data) VALUES (o.id, 'admin_' || p_action, jsonb_build_object('actor', p_actor, 'note', left(btrim(p_note), 500), 'grant_id', v_grant));
  RETURN CASE WHEN p_action = 'grant' THEN 'paid' ELSE o.status END;
END $$;

REVOKE ALL ON billing.statements, billing.consents FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA billing FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  -- Role *_test istnieją tylko na stagingu.
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('predyktor_user_api', 'predyktor_user_api_test') LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION billing.create_order(uuid, text, text, bigint, text) FROM %I', r);
    EXECUTE format('GRANT SELECT ON billing.statements TO %I', r);
    EXECUTE format('GRANT EXECUTE ON FUNCTION billing.create_order(uuid, text, text, bigint, text, text, text, text), billing.accept_statements(uuid, uuid, text, text, text) TO %I', r);
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('predyktor_admin_api', 'predyktor_admin_test') LOOP
    EXECUTE format('GRANT SELECT ON billing.statements, billing.consents TO %I', r);
    EXECUTE format('GRANT EXECUTE ON FUNCTION billing.admin_resolve(uuid, text, text, uuid) TO %I', r);
  END LOOP;
END $$;
COMMIT;
