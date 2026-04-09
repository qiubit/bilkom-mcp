# Bilkom Capture

Ten katalog zawiera wszystko, co dotyczy reverse engineeringu i zbierania danych z BILKOM, oddzielnie od kodu MCP.

## Struktura

- `artifacts/` - zapisane odpowiedzi HTML, JSON i inne wyniki przechwycenia
- `inputs/` - wejściowe pliki do analizy, np. eksporty HAR
- `scripts/` - skrypty Playwright do automatycznego capture

## Uruchamianie

```bash
npm run capture:bilkom
npm run capture:bilkom-search
```

Skrypty zawsze zapisują wyniki do `capture/artifacts/`, niezależnie od bieżącego katalogu roboczego.
