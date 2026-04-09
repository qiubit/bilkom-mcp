# Bilkom Capture

Ten katalog zawiera wszystko, co dotyczy reverse engineeringu i zbierania danych z BILKOM, oddzielnie od kodu MCP.

## Co udało się ustalić

Na bazie HAR-ów, ręcznej analizy i automatycznego capture udało się potwierdzić ten flow:

- lookup stacji idzie przez `GET /stacje/szukaj`
- właściwe wyniki połączeń przychodzą z `GET /podroz`
- ceny są dociągane osobno przez `POST /podroz/ceny`
- wybór konkretnego połączenia do zakupu idzie przez formularz `POST /koszyk`

Z samego HTML-a wyników udało się też wyciągnąć:

- `tripId`, który identyfikuje konkretne połączenie
- ukryte pola formularza potrzebne do przejścia do koszyka
- segmenty podróży zakodowane w `tripId`
- podstawowe sygnały o tym, czy Bilkom otworzył oficjalny koszyk

To właśnie te ustalenia zasiliły później:

- live `search_connections`
- `prepare_purchase`
- `create_purchase_handoff`

## Struktura

- `artifacts/` - zapisane odpowiedzi HTML, JSON i inne wyniki przechwycenia
- `inputs/` - wejściowe pliki do analizy, np. eksporty HAR
- `scripts/` - skrypty Playwright do automatycznego capture

## Najważniejsze pliki

- `inputs/bilkom.pl.har` - wejściowy HAR z pierwszej analizy ruchu
- `artifacts/bilkom-search-network.json` - zapis przechwyconych requestów związanych z flow wyszukiwania
- `artifacts/bilkom-search-results.html` - pełny HTML wyników wyszukiwania, na którym budowany był parser
- `artifacts/bilkom-search-summary.json` - skrót najważniejszych obserwacji z capture search flow
- `artifacts/bilkom-network.json` - szerszy zapis ruchu z ogólnego capture strony
- `artifacts/bilkom-home.html` - zapis HTML strony startowej Bilkom

## Jak tego używać

Ten katalog jest archiwum reverse-engineeringu, nie runtime'em aplikacji.

Najczęstsze zastosowania:

- porównanie, czy Bilkom zmienił markup albo request shape
- odtworzenie, skąd wzięły się pola używane dziś przez klienta Python
- dopisanie kolejnych parserów albo kolejnych kroków flow zakupu
- debugging regresji, gdy live search albo handoff przestają działać

## Uruchamianie

```bash
npm run capture:bilkom
npm run capture:bilkom-search
```

Skrypty zawsze zapisują wyniki do `capture/artifacts/`, niezależnie od bieżącego katalogu roboczego.
