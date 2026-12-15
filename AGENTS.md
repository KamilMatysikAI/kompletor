# AGENTS.md

Wskazówki dla agentów AI (i ludzi), którzy zmieniają kod Kompletora. Plik jest krótki celowo: mówi, gdzie co leży,
streszcza zasady i czego pilnują testy. Przy rozbieżności wiąże [`CONTRIBUTING.md`](CONTRIBUTING.md). Dalej:
[`README.md`](README.md) (część „Dla developerów”) i [`docs/`](docs/README.md).

## Gdzie co leży

- `lib/rdzen/`: rdzeń. Rezerwacje, zamówienia, stany, zwroty, kolejka wFirmy. Stan zmienia się tylko tędy, w transakcji,
  z niezmiennikami z `lib/rdzen/niezmienniki.ts`.
- `lib/adaptery/`: kontrakt (`kontrakt.ts`), rejestr (`domyslne.ts`), wspólna suita `suita-kontraktowa.ts`, fałszywy
  kanał do testów (`falszywy.ts`) i adaptery kanałów oraz przewoźników (Allegro, Woo, DPD, GLS, InPost i inne).
- `lib/zrodla/`: klienty zewnętrznych API, m.in. BaseLinker, wFirma, Mirakl, Allegro, Woo, InPost, DPD, GLS
  (`http.ts`: limit tempa, ponawianie).
- `lib/wysylka/`: logika przesyłek (reguły przewoźników, nadanie, etykiety, śledzenie). `lib/ksef/` i `lib/wfirma/`:
  dostawcy dokumentów sprzedaży.
- `lib/kanaly/`: konta kanałów z panelu. `lib/panel/`: odczyty i formatowanie ekranów.
- `lib/mcp/`: serwer MCP tylko do odczytu ([`docs/mcp.md`](docs/mcp.md)).
- `lib/worker/` i `worker/index.ts`: kolejka zadań (`Job` w Postgresie) i osobny proces.
- `lib/db.ts`: klienci bazy (firmy z RLS, systemowy). `app/`: panel w Next.js. `prisma/`: schemat i migracje.
- `seed/presety/`: presety firm (JSON). `scripts/`: CLI. `tests/`: testy i strażniki.

## Zasady

- Testy: `npm run typecheck`, `npm run test:unit` (bez bazy). Przed zgłoszeniem `npm run test:all` i `npm run build`.
  Nie zmieniaj limitów czasowych i nie wyłączaj testów (CONTRIBUTING, „Testy”).
- Migracje: nowy plik w `prisma/migrations/`, istniejących się nie zmienia. Nowa tabela z danymi firmy ma
  `organizationId` i RLS w tej samej migracji (CONTRIBUTING, „Jak dodać migrację bazy”).
- Izolację firm robi Postgres. Kod pracuje klientem firmy (`createOrgClient`), klient systemowy tylko w plikach z
  listy w `tests/organizacje-izolacja.integration.test.ts`.
- Dane osobowe klientów nie wchodzą do kontraktu kanałów, testów, fixtur, seedów, logów ani raportów.
- Sekrety: w repo wyłącznie `.env.example`. W hostingu (`APP_MODE=hosted`) klucze integracji są tylko w sekretach firmy
  w bazie; w self-hoście (domyślnie) mogą też być w `.env`, ale tylko dla jedynej albo wskazanej firmy (README, tabela
  „Jedna firma vs wiele firm”).
- Konfiguracja firmy jest w bazie albo w presecie, nie w kodzie. Bez osobnej decyzji nic nie zapisuje w kanałach
  sprzedaży, BaseLinkerze ani wFirmie (tryb cienia).
- Adapter kanału: CONTRIBUTING, „Jak dopisać adapter kanału”.
- Gałąź od `main`, jedno zadanie na gałąź, commity po polsku. Opis PR mówi, jak sprawdzić zmianę, i wymienia nowe
  testy; pierwszy PR wymaga akceptacji CLA (CONTRIBUTING, „Gałęzie i zgłoszenia zmian”, „Licencja wkładu”).
- Podatności zgłasza się mailem, nie w issue ani PR ([`SECURITY.md`](SECURITY.md)).

## Strażniki w testach

Test, który pada, mówi coś o kodzie. Gdy strażnik przeszkadza, opisz w zgłoszeniu, dlaczego, zamiast go obchodzić.

- `tests/*-straznik.test.ts` (archiwum zamówień, dane klienta w `lib/klienci/`, odbiorca z kanału, klucz `Stock`, zapis
  `Organization.settings`): każdy ma w nagłówku regułę, większość też sposób na świadomy wyjątek. Są też strażniki obok kodu
  (`lib/**/*-straznik.test.ts`) i te z CONTRIBUTING, „Zasady rdzenia”.
- `tests/publiczne-wydanie.test.ts`: w kodzie produkcyjnym nic specyficznego dla jednej firmy.
- `tests/rdzen-importy-straznik.test.ts`: kierunek importów. Rdzeń (`lib/rdzen/`) nie importuje nic spoza siebie poza
  krawędziami z listy `ALLOWED`, które istnieją dziś. Nowa krawędź łamie test: albo zostaw rdzeń niezależny
  (zależność przekaż parametrem), albo świadomie dopisz wpis. `lib/db` jest wyjątkiem (liść bez importów z repo).
