# bilkom-mcp

Eksperymentalny serwer MCP do sprawdzenia, jakie problemy pojawią się przy integracji z BILKOM.

## Status

Projekt potrafi już:

- wystawia minimalny serwer MCP po `stdio`
- robić live search połączeń z BILKOM
- przygotować oficjalny krok zakupu przez `POST /koszyk`
- wygenerować lokalny handoff URL do kontynuacji zakupu w Bilkom
- renderować 2 MCP Apps dla hostów wspierających `ext-apps`
- trzymać capture i reverse-engineering osobno w `capture/`

To nie jest jeszcze pełna automatyzacja zakupu. Finalny checkout, dane pasażera i płatność nadal dzieją się po stronie Bilkom.

## Tools

Serwer wystawia 3 główne narzędzia:

- `search_connections`
  Szuka połączeń i zwraca kandydatów wraz z `connectionId`.
- `prepare_purchase`
  Ponawia search w tej samej sesji, wybiera wskazane połączenie i potwierdza, że otwiera się oficjalny koszyk Bilkom.
- `create_purchase_handoff`
  Tworzy tymczasowy lokalny URL, który auto-submituje formularz do `https://bilkom.pl/koszyk`, żeby user mógł dokończyć zakup w oficjalnym checkoutcie Bilkom.

## MCP Apps

Projekt ma teraz dwa widgety MCP App:

- `Bilkom Connections App`
  Podpięta pod `search_connections`. Pokazuje listę połączeń, segmenty trasy i przyciski wyboru konkretnego połączenia.
- `Bilkom Purchase Handoff App`
  Podpięta pod `create_purchase_handoff`. Pokazuje podsumowanie wybranego przejazdu, status koszyka i przycisk przejścia do Bilkom.

Przepływ wygląda tak:

1. `search_connections` zwraca wyniki i renderuje widget z połączeniami
2. user klika przycisk przy wybranym połączeniu
3. widget wywołuje `create_purchase_handoff`
4. host renderuje drugi widget z linkiem do checkoutu

## Quick Start

### 1. Uruchomienie lokalne

```bash
npm run build:apps
npm run dev
```

`npm run build:apps` buduje oba widoki HTML do [src/apps/dist](/Users/pgolinski/Documents/bilkom-mcp/src/apps/dist), skąd serwer ładuje zasoby `ui://...`.

Serwer przyjmuje komunikaty JSON-RPC po jednej linii. Minimalny przykład:

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"manual-test","version":"0.0.0"}}}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search_connections","arguments":{"from":"Warszawa Centralna","to":"Krakow Glowny","date":"2026-04-15","passengers":1}}}
```

### 2. Claude Desktop

Do local dev najprościej podpiąć ten serwer jako lokalny MCP po `stdio`.

Przykładowa konfiguracja jest w [claude-desktop.example.json](/Users/pgolinski/Documents/bilkom-mcp/claude-desktop.example.json).

Najważniejsze:

- ustaw `command` na absolutną ścieżkę do binarki `node`
- przekaż `--experimental-strip-types` i ścieżkę do [src/index.ts](/Users/pgolinski/Documents/bilkom-mcp/src/index.ts)
- serwer sam znajdzie [python/bilkom_search.py](/Users/pgolinski/Documents/bilkom-mcp/python/bilkom_search.py), więc nie musi polegać na `cwd`
- najlepiej jawnie ustawić `PYTHON_BIN`, bo Claude Desktop często startuje z uboższym `PATH` niż terminal

Po podpięciu powinieneś zobaczyć:

- `search_connections`
- `prepare_purchase`
- `create_purchase_handoff`

Jeśli host wspiera MCP Apps, `search_connections` i `create_purchase_handoff` powinny dodatkowo renderować widgety.

### 3. Test widgetów

Najprostszy test w Claude Desktop:

```text
Chcę kupić bilet z Ostrołęki do Warszawy Centralnej na 11 kwietnia 2026 po 15:31.
```

Oczekiwany przebieg:

1. Claude wywołuje `search_connections`
2. pojawia się widget z listą połączeń
3. klikasz `Wybierz to połączenie`
4. host wywołuje `create_purchase_handoff`
5. pojawia się drugi widget z przyciskiem `Przejdź do Bilkom`
6. kliknięcie prowadzi do lokalnego handoff URL, który przekierowuje do oficjalnego koszyka Bilkom

## Realistyczny Flow

Najbardziej naturalny scenariusz dla Claude Desktop wygląda tak:

1. User: "Znajdź mi połączenia z Ostrołęki do Warszawy Centralnej 11 kwietnia 2026 po 15:30."
2. Claude: wywołuje `search_connections`, pokazuje kilka opcji i pyta, którą wybrać.
3. User: "Biorę drugą opcję."
4. Claude: wywołuje `create_purchase_handoff`, najlepiej przekazując `connectionId` z wybranego wyniku.
5. Claude: oddaje `handoff.url` i mówi userowi, że to link do kontynuacji zakupu w oficjalnym checkoutcie Bilkom.

W praktyce:

- `search_connections` służy do wyboru połączenia
- `prepare_purchase` służy do potwierdzenia, że koszyk Bilkom się otwiera
- `create_purchase_handoff` służy do oddania userowi linku do kontynuacji zakupu
- w hostach wspierających MCP Apps najwygodniejszy flow to `search_connections` -> `create_purchase_handoff`

Ważne:

- przy `prepare_purchase` i `create_purchase_handoff` najlepiej reuse'ować dokładnie te same `from/to/date/time`, których użyto przy `search_connections`
- najlepiej przekazywać `connectionId`, nie tylko `connectionIndex`

## Example Prompts

Prompt techniczny do testu:

```text
Chcę kupić bilet z Ostrołęki do Warszawy Centralnej na 11 kwietnia 2026 po 15:31. Użyj search_connections, pokaż mi 2-3 najlepsze opcje z numerami, a kiedy wybiorę jedną, użyj create_purchase_handoff i podaj mi link do kontynuacji zakupu w Bilkom.
```

Bardziej naturalny prompt użytkownika:

```text
Chcę kupić bilet z Ostrołęki do Warszawy Centralnej na 11 kwietnia 2026 po 15:31.
```

Docelowo Claude powinien sam przejść przez:

1. wyszukiwanie
2. wybór połączenia
3. przygotowanie handoffu do Bilkom

## Known Limitations

- ceny nadal nie są wiarygodnie rozwiązywane dla wszystkich połączeń już na etapie search results
- finalny checkout, dane pasażera i płatność pozostają po stronie Bilkom
- lokalny handoff URL działa dla lokalnego klienta, np. Claude Desktop; dla produktu webowego trzeba go wystawić publicznie
- flow może być wrażliwe na zmiany HTML-a i zachowania Bilkom
- port lokalnego handoff servera domyślnie to `43123`, ale serwer umie już fallbackować na wolny port

## Repo Layout

- [src/index.ts](/Users/pgolinski/Documents/bilkom-mcp/src/index.ts)
  Serwer MCP oparty o SDK i rejestracja zasobów MCP App.
- [src/bilkom.ts](/Users/pgolinski/Documents/bilkom-mcp/src/bilkom.ts)
  Logika Bilkom, handoff server i integracja z klientem Python.
- [src/apps](/Users/pgolinski/Documents/bilkom-mcp/src/apps)
  Źródła dwóch widgetów MCP App.
- [python/bilkom_search.py](/Users/pgolinski/Documents/bilkom-mcp/python/bilkom_search.py)
  Reverse-engineered klient Bilkom dla search i prepare-purchase.
- [capture/README.md](/Users/pgolinski/Documents/bilkom-mcp/capture/README.md)
  Osobna przestrzeń na capture, HAR-y i artefakty reverse-engineeringu.
