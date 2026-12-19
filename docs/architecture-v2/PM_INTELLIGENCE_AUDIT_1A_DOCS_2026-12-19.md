# Etap 13 — Prediction Market Intelligence: audyt, część 1A (dokumentacja)

Stan: 19.12.2026. Źródło: publiczna dokumentacja Polymarket i Kalshi (bez połączeń na żywo — te w części 1B, przez Worker na stagingu). Zakres zgodny z planem v1.14 (Etap 13): Polymarket i Kalshi, bez Predict.fun; moduł tylko dla właściciela; bez adresów portfeli i danych o uczestnikach.

## 1. Macierz dostępności danych

| Dane | Polymarket | Kalshi |
|---|---|---|
| Lista wydarzeń / rynków sportowych | Gamma API: `GET /sports` (kod sportu + tag IDs), `GET /sports/market-types` (moneyline, spreads, totals), `GET /events/keyset?tag_id=…&closed=false`, `GET /markets/keyset?sports_market_types=…`, grupowanie meczu po `gameId` | `GET /series`, `GET /events`, `GET /markets` z filtrami; `GET /search/filters` wg sportu |
| Orderbook (stan) | CLOB REST: order book; WS `book` (bids/asks z price/size) | `GET /markets/{ticker}/orderbook` (tylko bidy YES i NO), wiele rynków naraz |
| Zmiany orderbooka na żywo | WS `price_change` (asset_id, price, size, side, best_bid, best_ask) | WS kanał zmian orderbooka (nazwa do potwierdzenia w 1B) |
| Transakcje na żywo | WS `last_trade_price`: price, size, side, fee_rate_bps, transaction_hash — bez adresu portfela | WS kanał `trade`: trade_id, market_ticker, yes/no_price_dollars, count_fp, taker_outcome_side, taker_book_side, is_block_trade, ts_ms |
| Transakcje historyczne (REST) | Data API `/trades` i `/v2/trades` — zawiera `proxy_wallet` (adres): pole odrzucane w adapterze, nigdy nie zapisywane | `GET /markets/trades` (bez wymagań bezpieczeństwa w specyfikacji): ticker, min_ts/max_ts, limit ≤ 1000, cursor, is_block_trade |
| Wolumen | Data API `/live-volume?id=<event>` (suma i per rynek) | WS ticker (cena, wolumen, open interest) |
| Strona agresora (do Net Flow) | `side` w `last_trade_price` — znaczenie (kupno/sprzedaż którego tokenu) do weryfikacji w 1B | `taker_outcome_side` / `taker_book_side` — wiarygodne |
| Historia cen | CLOB prices-history | Świece 1 min / 1 h / 1 dzień, także archiwalne |
| Status meczu na żywo | WS sportowy `wss://sports-api.polymarket.com/ws` (gameId, status, score, period; dokumentacja: dane mogą być opóźnione) | — |
| Uwierzytelnienie | Market WS i REST danych publicznych: bez klucza | REST publiczny bez klucza; **WebSocket wymaga klucza API w handshake także dla kanałów publicznych** |

## 2. Endpointy i kanały

**Polymarket**
- Gamma: `https://gamma-api.polymarket.com` — `/sports`, `/sports/market-types`, `/events/keyset`, `/markets/keyset`, `/events/slug/{slug}`, `/series`. Paginacja przez `after_cursor` (parametr `offset` odrzucany).
- Data API: `https://data-api.polymarket.com` — `/trades`, `/v2/trades`, `/live-volume`.
- Market WS: `wss://ws-subscriptions-clob.polymarket.com/ws/market`; subskrypcja `{"assets_ids": [...], "type": "market"}`, zmiana przez `operation: subscribe|unsubscribe`; heartbeat: tekst `PING` co 10 s. Opcja `custom_feature_enabled` dodaje `best_bid_ask`, `new_market`, `market_resolved`.
- Sports WS: `wss://sports-api.polymarket.com/ws`; serwer wysyła `ping` co 5 s, odpowiedź `pong` w 10 s.
- Limity (z indeksu dokumentacji): m.in. `/markets` + `/events` 900 zapytań / 10 s; Data API `/trades` 900 / 10 s.

**Kalshi**
- REST: `https://external-api.kalshi.com/trade-api/v2` — `/series`, `/events`, `/markets`, `/markets/trades`, `/markets/{ticker}/orderbook`, świece.
- WS: `wss://external-api-ws.kalshi.com`; kanały `trade`, ticker, zmiany orderbooka; `subscribe` z `market_ticker(s)`, `update_subscription` z `add_markets` / `delete_markets`.
- Limity (Basic): 200 tokenów/s odczytu, 10 tokenów za zapytanie (≈ 20 zapytań/s); HTTP 429 bez `Retry-After` → backoff wykładniczy; do 200 równoległych połączeń WS.

## 3. Pokrycie tenisa (stan z publicznych stron, do potwierdzenia w 1B)
- Polymarket: oficjalny dostawca rynków predykcyjnych ATP od 3.08.2026 (Tennis Data Innovations), w tym ATP Tour i ATP Challenger. Kod sportu i tag IDs tenisa — do odczytu z `GET /sports`.
- Kalshi: mecze ATP/WTA, Challenger, WTA 125, ITF; typy: mecz, zwycięzca seta, suma gemów, dokładny wynik.
- W grudniu sezon ATP/WTA ma przerwę (pokazówki, ITF, przygotowania do Australian Open) — **pokrycie i wolumeny zmierzone teraz będą niższe niż w sezonie**; pełna obserwacja (faza 2) najlepiej od startu sezonu (United Cup / Brisbane / Auckland, początek stycznia).

## 4. Warunki
- Polymarket: Polska na liście „close-only” dla handlu (dotyczy zleceń, nie odczytu danych). Treść Terms of Use dotycząca automatycznego pobierania i użycia danych — do odczytu przez właściciela lub w 1B; moduł tylko na własny użytek właściciela.
- Kalshi: umowa deweloperska ogranicza przechowywanie i zakazuje udostępniania danych osobom trzecim bez zgody. Właściciel potwierdził zgodę na przetwarzanie na własny użytek (19.12.2026). Bez publikowania surowych danych.

## 5. Konsekwencje dla projektu
- **Strumień transakcji bez danych osobowych jest dostępny na żywo na obu platformach** (Polymarket `last_trade_price`, Kalshi `trade`) — nie trzeba używać Data API z adresami portfeli poza backfillem (wtedy pole adresu odrzucane w adapterze).
- **Net Flow:** Kalshi — dokładny (strona agresora w każdej transakcji); Polymarket — do potwierdzenia znaczenia `side` (YES/NO, kupno/sprzedaż) w 1B; do tego czasu „przybliżony”.
- **Duże transakcje:** Kalshi ma flagę `is_block_trade`; progi i tak liczone z rozkładu wielkości per rynek.
- **Kalshi WS wymaga klucza API** — właściciel zakłada klucz w swoim koncie Kalshi i wpisuje go sam jako sekret Workera (klucz prywatny RSA + ID klucza), bez wysyłania w czacie.
- Połączenia WS trzymane w Durable Objects (Workers nie utrzymują długich połączeń same); limit Basic Kalshi (200 połączeń) wystarcza z dużym zapasem.

## 6. Następny krok — część 1B (sondy na żywo, staging)
Worker na stagingu przez 48–72 h, tylko rynki tenisowe:
1. Odkrycie rynków (Polymarket `/sports` → tag tenisa → wydarzenia; Kalshi seria/wydarzenia tenisowe) i dopasowanie do meczów z naszej oferty (rejestr zawodników).
2. Polymarket market WS + Kalshi `trade` WS: liczba transakcji/h, rozkład wielkości, luki (`seq` w Kalshi), opóźnienie (czas zdarzenia vs odbioru).
3. Porównanie strumienia WS z REST (`/markets/trades`, `/trades`) — kompletność.
4. Zapis surowy do prywatnego R2 stagingu (bez adresów), raport 1B z przykładowymi odpowiedziami.
Warunek startu: klucz API Kalshi jako sekret Workera (tylko dla części WS Kalshi; REST i Polymarket działają bez klucza).
