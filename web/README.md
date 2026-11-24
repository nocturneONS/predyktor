# PREDYKTOR web dashboard

Uruchom z katalogu głównego repo:
python -m http.server 8000 --directory web
Otwórz http://localhost:8000 (serwer HTTP jest potrzebny do pobrania domyślnego JSON).

Strona automatycznie odczytuje data/predictions.json. Można też wczytać JSON z tablicą rekordów lub obiektem zawierającym pole predictions. CSV powinien zawierać analogiczne kolumny: tour, match_date, player_a, player_b, surface, competition_level, model_probability_a, model_probability_b, market_probability_a, market_probability_b, odds_a, odds_b, edge_a, edge_b.

To tylko warstwa prezentacji. Nie uruchamia Pythona, nie pobiera kursów i nie oblicza predykcji. Pusty plik danych jest zamierzony — repo nie ma jeszcze automatycznego feedu fixtures/odds.