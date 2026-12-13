// r2: strażnik kodu. Zawieszona firma ma w panelu klienta bazy tylko do odczytu, ale kod
// z klientem SYSTEMOWYM (omija RLS i tryb tylko do odczytu) musi stan konta sprawdzić sam: `zapisFirmyWstrzymany`
// w swojej transakcji. Każdy plik aplikacji (app/, lib/), który tworzy klienta systemowego, jest tu sklasyfikowany:
// albo woła kontrolę, albo ma opisany powód, dlaczego jej nie potrzebuje. Nowy plik bez wpisu = czerwony test.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '..', '..')
const KONTROLA = 'kontrola'

/** Plik → 'kontrola' (woła zapisFirmyWstrzymany) albo powód świadomego wyjątku. */
const KLIENT_SYSTEMOWY: Record<string, string> = {
  'lib/panel/uzytkownicy.ts': KONTROLA, // osoby i zaproszenia: każdy zapis przez `locked()` z kontrolą
  'lib/auth/zaproszenia.ts': KONTROLA, // przyjęcie zaproszenia (dostaje klienta systemowego z app/akcje.ts)
  'lib/db.ts': 'definicja klientów; sam niczego nie zapisuje w imieniu firmy',
  'lib/panel/ustawienia-rezerwacji.ts': 'sam odczyt imion osób (tabela kont poza rolą aplikacji)',
  'lib/panel/kontekst.ts': 'odczyt sesji i zaproszenia; ekranom oddaje klienta firmy (tylko do odczytu przy zawieszeniu)',
  'app/akcje.ts':
    'świadome wyjątki: logowanie, wylogowanie, przełączenie firmy, preferencje osoby (gęstość, kolumny, ukryte alerty), reset własnego hasła; przyjęcie zaproszenia sprawdza lib/auth/zaproszenia.ts; „własna firma z demo” tylko self-host i firma demo',
  'app/nowe-haslo/page.tsx': 'sam odczyt ważności linku resetu hasła',
  'app/api/health/route.ts': 'sam odczyt stanu instalacji',
  'lib/api/klucze.ts': 'odczyt klucza po skrócie i stanu konta (zamknięta = 403); dalej klient firmy, zawieszona czyta i przyjmuje zamówienia (kontrakt)',
  'lib/druk/tokeny.ts': 'odczyt stanowiska po skrócie i stanu konta (zamknięta = 403, zawieszona = brak zleceń w lib/druk/agent-api.ts)',
  'lib/instalacja/kreator.ts': 'kreator /start i firma z demo: tylko self-host, zakłada NOWĄ firmę',
  'lib/poczta/zadanie.ts': 'worker: mail resetu hasła osoby (konto osoby, nie dane firmy)',
  'lib/operator/trasy.ts': 'API operatora: to ono zmienia stan konta hostingu (musi działać przy zawieszeniu)',
  'lib/klienci/dziennik.ts':
    'tylko wpis dziennika podglądów danych klienta (ślad odczytu, nie zmiana danych firmy) przy kliencie tylko do odczytu: firma z klienta firmy z sesji, autor z członkostwem, wyłącznie stan `suspended` (`closed` = odmowa)',
  'app/rejestracja/akcje.ts': 'rejestracja: zapis tylko tabeli rejestracji osoby bez firmy, potwierdzenie zakłada NOWĄ firmę (konto trial)',
  'app/rejestracja/potwierdz/page.tsx': 'sam odczyt ważności linku rejestracji',
  'lib/cyfrowe/pobranie.ts':
    'link do pobrania z maila: klientem systemowym tylko odnalezienie dostarczenia po skrócie tokenu; licznik pobrań i zdarzenie klientem firmy (klient sklepu pobiera opłacony plik także przy zawieszonym koncie, jak zamówienia z kanałów)',
  'lib/platnosci-online/link.ts':
    'link do płatności i powiadomienie PayU: klientem systemowym tylko odnalezienie linku po skrócie tokenu i próby po extOrderId; zapis klientem firmy (wpłata klienta sklepu zapisuje się także przy zawieszonym koncie, jak zamówienia z kanałów; nowych linków zawieszona firma nie utworzy, bo karta ma klienta tylko do odczytu)',
}

// sam identyfikator w kodzie bez komentarzy: łapie też `(deps.sys ?? systemPrisma)()` i `opts.sys ?? systemPrisma`
const SYSTEM_RE = /\b(createSystemClient|systemPrisma)\b/
const bezKomentarzy = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

function pliki(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = path.join(dir, f)
      if (statSync(p).isDirectory()) walk(p)
      else if (/\.(ts|tsx)$/.test(f) && !/\.test\.ts$/.test(f)) out.push(path.relative(ROOT, p).replace(/\\/g, '/'))
    }
  }
  for (const d of ['lib', 'app']) walk(path.join(ROOT, d))
  return out
}

describe('strażnik: zapis klientem systemowym a zawieszone konto firmy', () => {
  const wszystkie = pliki()
  const tresc = (f: string) => readFileSync(path.join(ROOT, f), 'utf8')

  it('każdy plik app/ i lib/ z klientem systemowym jest sklasyfikowany', () => {
    const bez = wszystkie.filter((f) => SYSTEM_RE.test(bezKomentarzy(tresc(f))) && !(f in KLIENT_SYSTEMOWY))
    expect(bez, 'nowy plik z klientem systemowym: dopisz kontrolę zapisFirmyWstrzymany albo powód wyjątku').toEqual([])
  })

  it('pliki „kontrola” naprawdę wołają zapisFirmyWstrzymany, a lista nie trzyma nieistniejących plików', () => {
    const bezKontroli = Object.entries(KLIENT_SYSTEMOWY)
      .filter(([, v]) => v === KONTROLA)
      .map(([f]) => f)
      .filter((f) => !/\bzapisFirmyWstrzymany\s*\(/.test(tresc(f)))
    expect(bezKontroli).toEqual([])
    expect(Object.keys(KLIENT_SYSTEMOWY).filter((f) => !wszystkie.includes(f))).toEqual([])
  })

  it('każda funkcja zapisu w Ustawienia → Zespół i dostęp idzie przez locked() (bez bezpośredniego zapisu klientem systemowym)', () => {
    const src = tresc('lib/panel/uzytkownicy.ts')
    // zapis poza `locked` = wywołanie metody zapisu na `sys`/`deps.sys` (w locked pracuje `tx`)
    expect(src.match(/\b(sys|deps\.sys \?\? systemPrisma\(\))\.\w+\.(create|update|upsert|delete)\w*\(/g) ?? []).toEqual([])
    // jedyny zapis poza transakcją: znacznik doręczenia zaproszenia, wołany dopiero po udanym `locked` (invite)
    expect((src.match(/markInvitationDelivered\(/g) ?? []).length).toBe(1)
  })
})
