# bilkom-mcp

Eksperymentalny serwer MCP do sprawdzenia, jakie problemy pojawią się przy integracji z BILKOM.

## Co już robi

- wystawia minimalny serwer MCP po `stdio`
- udostępnia narzędzie `search_connections`
- odpala pythonowy adapter BILKOM i zwraca live search results
- trzyma capture i reverse-engineering osobno w `capture/`

## Jak uruchomić

```bash
npm run dev
```

Serwer przyjmuje komunikaty JSON-RPC po jednej linii. Przykład:

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"manual-test","version":"0.0.0"}}}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search_connections","arguments":{"from":"Warszawa Centralna","to":"Krakow Glowny","date":"2026-04-15","passengers":1}}}
```

## Claude Desktop

Do local dev najprościej podpiąć ten serwer jako lokalny MCP po `stdio`.

Przykładowa konfiguracja jest w [claude-desktop.example.json](/Users/pgolinski/Documents/bilkom-mcp/claude-desktop.example.json).

Najważniejsze:

- ustaw `command` na absolutną ścieżkę do binarki `node`
- przekaż `--experimental-strip-types` i ścieżkę do [src/index.ts](/Users/pgolinski/Documents/bilkom-mcp/src/index.ts)
- serwer sam znajdzie [python/bilkom_search.py](/Users/pgolinski/Documents/bilkom-mcp/python/bilkom_search.py), więc nie musi polegać na `cwd`
- najlepiej jawnie ustawić `PYTHON_BIN`, bo Claude Desktop często startuje z uboższym `PATH` niż terminal

Po podpięciu powinieneś zobaczyć narzędzie `search_connections`.

### Realistyczny scenariusz dla Claude

1. User: "Znajdź mi połączenia z Ostrołęki do Warszawy Centralnej 11 kwietnia 2026 po 15:30."
2. Claude: wywołuje `search_connections`, pokazuje kilka opcji i pyta, którą wybrać.
3. User: "Biorę drugą opcję."
4. Claude: wywołuje `create_purchase_handoff`, najlepiej przekazując `connectionId` z wybranego wyniku.
5. Claude: oddaje `handoff.url` i mówi userowi, że to link do kontynuacji zakupu w oficjalnym checkoutcie Bilkom.

W skrócie:

- `search_connections` służy do wyboru połączenia
- `prepare_purchase` służy do potwierdzenia, że koszyk Bilkom się otwiera
- `create_purchase_handoff` służy do oddania userowi linku do kontynuacji zakupu

## Gdzie zaczną się schody

- wykrycie prawdziwego endpointu wyszukiwania i formatu payloadu
- mapowanie nazw stacji na identyfikatory akceptowane przez backend
- utrzymanie sesji, cookies, tokenów i ewentualnych mechanizmów anty-bot
- rozróżnienie danych rozkładowych od danych sprzedażowych
- normalizacja cen, ulg, miejscówek i przewoźników w jeden model
- ocena, czy zakup i dane pasażera nie wymagają flow trudnego do stabilnego zautomatyzowania

## Sugerowana kolejność eksperymentów

1. Potwierdź ręcznie flow `initialize -> tools/list -> tools/call`.
2. Zbierz requesty tylko dla wyszukiwania połączeń.
3. Dodaj tryb `live-search` obok `stub`, ale bez zakupu.
4. Dopiero potem oceń, czy price details i booking mają sens.
