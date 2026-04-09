# bilkom-mcp

Eksperymentalny serwer MCP do sprawdzenia, jakie problemy pojawią się przy integracji z BILKOM.

## Co już robi

- wystawia minimalny serwer MCP po `stdio`
- udostępnia narzędzie `search_connections`
- zwraca odpowiedź ze stubowego adaptera BILKOM
- zachowuje granicę integracji, żeby później podmienić `stub` na prawdziwe requesty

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
