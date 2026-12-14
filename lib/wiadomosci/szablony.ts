// Szablony wiadomości do klienta (Ustawienia → Poczta → Wiadomości do klienta): lista, zapis z walidacją i AuditLog,
// włączenie i wyłączenie, kolejność. Kasowania nie ma: szablon się wyłącza (wiadomości w historii pamiętają jego nazwę).
// Szablony startowe (`STARTOWE`) dokłada każdej firmie pierwszy odczyt listy, raz (unikalny `key` w firmie): firma
// edytuje je jak własne, a wyłączony startowy nie wraca. Startowy w niezmienionej treści poprzedniej wersji
// (`POPRZEDNIE_STARTOWE`) odczyt listy podnosi do bieżącej; zmieniony przez firmę zostaje. Klient bazy firmy (RLS).
import type { PrismaClient } from '@prisma/client'
import { klientTylkoDoOdczytu, organizationIdOf } from '../db'
import { MAKS_NAZWY, MAKS_TEMATU, MAKS_TRESCI, sprawdzSzablonWiadomosci } from './zmienne'

type Db = PrismaClient

export const AUDIT_SZABLON_WIADOMOSCI = 'OrderMessageTemplate'
export const MAKS_SZABLONOW = 50

export interface SzablonStartowy {
  key: string
  nazwa: string
  temat: string
  tresc: string
}

const KONTO_DO_ZWROTU = 'Prosimy o odpowiedź na tę wiadomość z numerem konta do zwrotu. Numer konta wystarczy wpisać w odpowiedzi, nigdzie indziej nie trzeba go podawać.'

const ZWROT_PRZEZ_KANAL = 'Pieniądze wrócą przez {{zwrotPrzezKanal}} tą samą drogą, którą zapłacono; nie trzeba podawać numeru konta.'

/** Treść startowego „Prośba o dopłatę” (osobno, żeby kolejna wersja trafiła do `POPRZEDNIE_STARTOWE` bez kopiowania). */
const PROSBA_O_DOPLATE = [
  'Dzień dobry,',
  'prosimy o dopłatę{{#kwotaLinku}} {{kwotaLinku}}{{/kwotaLinku}} do zamówienia {{numerZamowienia}} ze sklepu {{nazwaSklepu}}.{{#tytulLinku}}\nPowód: {{tytulLinku}}{{/tytulLinku}}',
  'Najwygodniej zapłacić online przez PayU pod tym adresem:\n{{linkPlatnosci}}',
  '{{#rachunekFirmy}}Można też zapłacić zwykłym przelewem:\nOdbiorca: {{nazwaFirmy}}\nNumer rachunku: {{rachunekFirmy}}{{#kwotaLinku}}\nKwota: {{kwotaLinku}}{{/kwotaLinku}}\nTytuł przelewu: Zamówienie {{numerZamowienia}}{{/rachunekFirmy}}',
  'Jeśli mają Państwo pytania, prosimy o odpowiedź na tę wiadomość.',
  'Pozdrawiamy\n{{nazwaSklepu}}',
].join('\n\n')

/** Szablony startowe każdej firmy: krótko, bez danych klienta w temacie, nazwa sklepu z ustawień poczty. */
export const STARTOWE: readonly SzablonStartowy[] = [
  {
    key: 'bledny-telefon',
    nazwa: 'Błędny numer telefonu',
    temat: 'Zamówienie {{numerZamowienia}}: prosimy o poprawny numer telefonu',
    tresc: [
      'Dzień dobry,',
      'przygotowujemy do wysyłki zamówienie {{numerZamowienia}} ze sklepu {{nazwaSklepu}}. {{#telefon}}Numer telefonu podany w zamówieniu ({{telefon}}) jest niepoprawny{{/telefon}}{{^telefon}}Numer telefonu podany w zamówieniu jest niepoprawny albo go brakuje{{/telefon}}, a bez poprawnego numeru przewoźnik nie nada paczki.',
      'Prosimy o odpowiedź na tę wiadomość z nowym, poprawnym numerem telefonu. Paczkę wyślemy zaraz po jego otrzymaniu.',
      'Pozdrawiamy\n{{nazwaSklepu}}',
    ].join('\n\n'),
  },
  {
    key: 'brak-towaru',
    nazwa: 'Brak towaru, wysyłamy bez niego',
    temat: 'Zamówienie {{numerZamowienia}}: brak części towaru',
    tresc: [
      'Dzień dobry,',
      'przepraszamy, w zamówieniu {{numerZamowienia}} ze sklepu {{nazwaSklepu}} zabrakło części towaru:',
      // wszystko, co nie jedzie w tej paczce (do zwrotu i bez decyzji); „dośle później” nie wchodzi
      '{{pozycjeBezKtorychWysylamy}}',
      'Resztę zamówienia wysyłamy już teraz, bez tych pozycji.',
      // braki bez decyzji: zdanie bez kwoty i bez obietnicy zwrotu (kwota jest wtedy luką, więc tu jej nie używamy)
      // zwrot przez kanał (Allegro, przedpłata): pieniądze wracają tą samą drogą, bez prośby o numer konta
      `{{#brakiBezDecyzji}}Czy brakujące pozycje doślemy później, czy zwrócimy za nie pieniądze, napiszemy w osobnej wiadomości.{{/brakiBezDecyzji}}{{^brakiBezDecyzji}}{{#kwotaDoZwrotu}}Za brakujące pozycje zwrócimy {{kwotaDoZwrotu}}.{{/kwotaDoZwrotu}}{{^kwotaDoZwrotu}}Za brakujące pozycje zwrócimy pieniądze.{{/kwotaDoZwrotu}}\n\n{{#zwrotPrzezKanal}}${ZWROT_PRZEZ_KANAL}{{/zwrotPrzezKanal}}{{^zwrotPrzezKanal}}${KONTO_DO_ZWROTU}{{/zwrotPrzezKanal}}{{/brakiBezDecyzji}}`,
      'Pozdrawiamy\n{{nazwaSklepu}}',
    ].join('\n\n'),
  },
  {
    // link do płatności online z karty zamówienia (lib/platnosci-online): kwota i powód z linku, przelew jako druga
    // droga, gdy firma ma rachunek w Danych firmy. Bez aktywnego linku `{{linkPlatnosci}}` wstrzymuje wysyłkę powodem
    // „Najpierw utwórz link do płatności na karcie zamówienia” (ten sam mechanizm co inne luki)
    key: 'prosba-o-doplate',
    nazwa: 'Prośba o dopłatę',
    temat: 'Zamówienie {{numerZamowienia}}: prośba o dopłatę',
    tresc: PROSBA_O_DOPLATE,
  },
]

/**
 * Wcześniejsze wersje szablonów startowych (temat i treść dokładnie tak, jak trafiły do bazy). Wiersz o tym `key`
 * z tematem i treścią równymi jednej z nich firma nie zmieniała: odczyt listy podmienia go na bieżącą wersję startową.
 * Zmieniony przez firmę zostaje nietknięty. Nowa wersja startowa = dopisz tu poprzednią; starszych nie usuwaj.
 */
export const POPRZEDNIE_STARTOWE: Readonly<Record<string, readonly { temat: string; tresc: string }[]>> = {
  'bledny-telefon': [
    {
      temat: 'Zamówienie {{numerZamowienia}}: prosimy o poprawny numer telefonu',
      tresc: [
        'Dzień dobry,',
        'przygotowujemy do wysyłki zamówienie {{numerZamowienia}} ze sklepu {{nazwaSklepu}}. {{#telefonZamaskowany}}Numer telefonu podany w zamówieniu ({{telefonZamaskowany}}) jest niepoprawny{{/telefonZamaskowany}}{{^telefonZamaskowany}}W zamówieniu brakuje poprawnego numeru telefonu{{/telefonZamaskowany}}, a bez niego przewoźnik nie nada paczki.',
        'Prosimy o odpowiedź na tę wiadomość z poprawnym numerem telefonu. Paczkę wyślemy zaraz po jego otrzymaniu.',
        'Pozdrawiamy\n{{nazwaSklepu}}',
      ].join('\n\n'),
    },
  ],
  'brak-towaru': [
    {
      temat: 'Zamówienie {{numerZamowienia}}: brak części towaru',
      tresc: [
        'Dzień dobry,',
        'przepraszamy, w zamówieniu {{numerZamowienia}} ze sklepu {{nazwaSklepu}} zabrakło części towaru:',
        '{{pozycjeBezKtorychWysylamy}}',
        'Resztę zamówienia wysyłamy już teraz, bez tych pozycji.',
        `{{#brakiBezDecyzji}}Czy brakujące pozycje doślemy później, czy zwrócimy za nie pieniądze, napiszemy w osobnej wiadomości.{{/brakiBezDecyzji}}{{^brakiBezDecyzji}}{{#kwotaDoZwrotu}}Za brakujące pozycje zwrócimy {{kwotaDoZwrotu}}.{{/kwotaDoZwrotu}}{{^kwotaDoZwrotu}}Za brakujące pozycje zwrócimy pieniądze.{{/kwotaDoZwrotu}}\n\n${KONTO_DO_ZWROTU}{{/brakiBezDecyzji}}`,
        'Pozdrawiamy\n{{nazwaSklepu}}',
      ].join('\n\n'),
    },
    {
      temat: 'Zamówienie {{numerZamowienia}}: brak części towaru',
      tresc: [
        'Dzień dobry,',
        'przepraszamy, w zamówieniu {{numerZamowienia}} ze sklepu {{nazwaSklepu}} zabrakło części towaru:',
        '{{brakujacePozycje}}',
        'Resztę zamówienia wysyłamy już teraz, bez tych pozycji.',
        `{{#brakiBezDecyzji}}Czy brakujące pozycje doślemy później, czy zwrócimy za nie pieniądze, napiszemy w osobnej wiadomości.{{/brakiBezDecyzji}}{{^brakiBezDecyzji}}{{#kwotaDoZwrotu}}Za brakujące pozycje zwrócimy {{kwotaDoZwrotu}}.{{/kwotaDoZwrotu}}{{^kwotaDoZwrotu}}Za brakujące pozycje zwrócimy pieniądze.{{/kwotaDoZwrotu}}\n\n${KONTO_DO_ZWROTU}{{/brakiBezDecyzji}}`,
        'Pozdrawiamy\n{{nazwaSklepu}}',
      ].join('\n\n'),
    },
    {
      temat: 'Zamówienie {{numerZamowienia}}: brak części towaru',
      tresc: [
        'Dzień dobry,',
        'przepraszamy, w zamówieniu {{numerZamowienia}} ze sklepu {{nazwaSklepu}} zabrakło części towaru:',
        '{{brakujacePozycje}}',
        'Resztę zamówienia wysyłamy już teraz, bez brakujących pozycji. {{#kwotaDoZwrotu}}Za brakujące pozycje zwrócimy {{kwotaDoZwrotu}}.{{/kwotaDoZwrotu}}{{^kwotaDoZwrotu}}Za brakujące pozycje zwrócimy pieniądze.{{/kwotaDoZwrotu}}',
        KONTO_DO_ZWROTU,
        'Pozdrawiamy\n{{nazwaSklepu}}',
      ].join('\n\n'),
    },
  ],
}

export interface SzablonWiadomosci {
  id: string
  key: string | null
  nazwa: string
  temat: string
  tresc: string
  wlaczony: boolean
  kolejnosc: number
  zmienionyKiedy: Date
}

export class BladSzablonuWiadomosci extends Error {}

/**
 * Dokłada brakujące szablony startowe (idempotentnie: unikalny `key`, równoległy odczyt nie zdubluje) i podnosi
 * niezmienione startowe do bieżącej wersji. Podmiana to zapis warunkowy (`updateMany` po id ORAZ starym temacie
 * i treści): równoległy odczyt albo edycja firmy w tej samej chwili nie nadpisze cudzej zmiany, a druga podmiana trafia
 * w 0 wierszy (bez drugiego wpisu w dzienniku). Włączenie, nazwa i kolejność zostają takie, jakie ustawiła firma.
 * Klient tylko do odczytu (panel zawieszonego konta hostingu) wraca bez zapisu: karta zamówienia i ekran szablonów
 * czytają wtedy to, co już jest, a startowe dojdą (i podniosą się) przy pierwszym odczycie po odwieszeniu.
 */
export async function zapewnijStartowe(db: Db): Promise<void> {
  organizationIdOf(db)
  if (klientTylkoDoOdczytu(db)) return
  const rows = await db.orderMessageTemplate.findMany({ where: { key: { in: STARTOWE.map((s) => s.key) } }, select: { id: true, key: true, subject: true, body: true } })
  const jest = new Set(rows.map((r) => r.key))
  const brak = STARTOWE.map((s, i) => ({ s, i })).filter(({ s }) => !jest.has(s.key))
  // zapisy są dodatkiem do odczytu listy: błąd zapisu nie wywraca karty ani Ustawień (lista wraca z tym, co jest
  // w bazie), w logu tylko nazwa albo kod błędu; następny odczyt spróbuje ponownie
  if (brak.length)
    try {
      await db.orderMessageTemplate.createMany({
        data: brak.map(({ s, i }) => ({ key: s.key, name: s.nazwa, subject: s.temat, body: s.tresc, sortOrder: (i + 1) * 10 })),
        skipDuplicates: true,
      })
    } catch (e) {
      console.error('szablony wiadomości: dołożenie startowych nieudane', nazwaBledu(e))
    }
  for (const r of rows) {
    const biezacy = doPodmiany(r.key, r.subject, r.body)
    if (!biezacy) continue
    try {
      await db.$transaction(async (tx) => {
        const u = await tx.orderMessageTemplate.updateMany({ where: { id: r.id, subject: r.subject, body: r.body }, data: { subject: biezacy.temat, body: biezacy.tresc } })
        if (u.count === 1) await tx.auditLog.create({ data: { entity: AUDIT_SZABLON_WIADOMOSCI, entityId: r.id, actorId: 'system:szablony', after: { temat: biezacy.temat, zmiana: 'nowa wersja szablonu startowego' } } })
      })
    } catch (e) {
      console.error('szablony wiadomości: podmiana szablonu startowego nieudana', nazwaBledu(e))
    }
  }
}

/** Do logu sama nazwa albo kod błędu (np. P2034), bez komunikatu: komunikat bazy może cytować treść szablonu. */
function nazwaBledu(e: unknown): string {
  if (!(e instanceof Error)) return 'błąd'
  const kod = (e as { code?: unknown }).code
  return typeof kod === 'string' && /^[A-Z0-9_]{1,20}$/.test(kod) ? `${e.name} ${kod}` : e.name
}

/** Bieżąca wersja startowa, gdy wiersz ma temat i treść jednej z poprzednich (firma go nie zmieniała); inaczej null. */
export function doPodmiany(key: string | null, temat: string, tresc: string): SzablonStartowy | null {
  const biezacy = key ? STARTOWE.find((s) => s.key === key) : undefined
  if (!biezacy || (biezacy.temat === temat && biezacy.tresc === tresc)) return null
  return (POPRZEDNIE_STARTOWE[biezacy.key] ?? []).some((p) => p.temat === temat && p.tresc === tresc) ? biezacy : null
}

const naWidok = (r: { id: string; key: string | null; name: string; subject: string; body: string; enabled: boolean; sortOrder: number; updatedAt: Date }): SzablonWiadomosci => ({
  id: r.id,
  key: r.key,
  nazwa: r.name,
  temat: r.subject,
  tresc: r.body,
  wlaczony: r.enabled,
  kolejnosc: r.sortOrder,
  zmienionyKiedy: r.updatedAt,
})

/** Szablony firmy w kolejności (najpierw dokłada startowe). `tylkoWlaczone` = lista na karcie zamówienia. */
export async function szablonyWiadomosci(db: Db, o: { tylkoWlaczone?: boolean } = {}): Promise<SzablonWiadomosci[]> {
  await zapewnijStartowe(db)
  const rows = await db.orderMessageTemplate.findMany({ where: o.tylkoWlaczone ? { enabled: true } : {}, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }], take: MAKS_SZABLONOW })
  return rows.map(naWidok)
}

export interface WejscieSzablonu {
  id?: string | null
  nazwa: string
  temat: string
  tresc: string
}

export function wejscieZFormularza(form: FormData): WejscieSzablonu {
  const s = (k: string, max: number) => String(form.get(k) ?? '').replace(/\r\n?/g, '\n').slice(0, max + 1)
  const id = String(form.get('id') ?? '').trim()
  return { id: id || null, nazwa: s('nazwa', MAKS_NAZWY).trim(), temat: s('temat', MAKS_TEMATU).trim(), tresc: s('tresc', MAKS_TRESCI).trim() }
}

/** Zapis nowego albo istniejącego szablonu; błędy walidacji = BladSzablonuWiadomosci (jedna linia). Zwraca id. */
export async function zapiszSzablonWiadomosci(db: Db, w: WejscieSzablonu, actorId: string): Promise<string> {
  organizationIdOf(db)
  const bledy = sprawdzSzablonWiadomosci(w)
  if (bledy.length) throw new BladSzablonuWiadomosci(bledy.join('; '))
  return db.$transaction(async (tx) => {
    let id: string
    if (w.id) {
      const r = await tx.orderMessageTemplate.updateMany({ where: { id: w.id }, data: { name: w.nazwa, subject: w.temat, body: w.tresc, updatedById: actorId } })
      if (r.count !== 1) throw new BladSzablonuWiadomosci('Nie ma takiego szablonu')
      id = w.id
    } else {
      const ile = await tx.orderMessageTemplate.count()
      if (ile >= MAKS_SZABLONOW) throw new BladSzablonuWiadomosci(`Najwyżej ${MAKS_SZABLONOW} szablonów; wyłącz albo zmień istniejący`)
      const max = await tx.orderMessageTemplate.aggregate({ _max: { sortOrder: true } })
      id = (await tx.orderMessageTemplate.create({ data: { name: w.nazwa, subject: w.temat, body: w.tresc, sortOrder: (max._max.sortOrder ?? 0) + 10, updatedById: actorId }, select: { id: true } })).id
    }
    await tx.auditLog.create({ data: { entity: AUDIT_SZABLON_WIADOMOSCI, entityId: id, actorId, after: { nazwa: w.nazwa, temat: w.temat, zmiana: w.id ? 'edycja' : 'nowy' } } })
    return id
  })
}

export async function ustawWlaczenie(db: Db, id: string, wlaczony: boolean, actorId: string): Promise<boolean> {
  organizationIdOf(db)
  return db.$transaction(async (tx) => {
    const r = await tx.orderMessageTemplate.updateMany({ where: { id }, data: { enabled: wlaczony, updatedById: actorId } })
    if (r.count === 1) await tx.auditLog.create({ data: { entity: AUDIT_SZABLON_WIADOMOSCI, entityId: id, actorId, after: { wlaczony } } })
    return r.count === 1
  })
}

/** Przesunięcie o jedno miejsce w górę albo w dół (zamiana z sąsiadem; kolejność przenumerowana co 10). */
export async function przesunSzablon(db: Db, id: string, kierunek: 'gora' | 'dol', actorId: string): Promise<boolean> {
  organizationIdOf(db)
  return db.$transaction(async (tx) => {
    const rows = await tx.orderMessageTemplate.findMany({ orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }], select: { id: true } })
    const i = rows.findIndex((r) => r.id === id)
    const j = kierunek === 'gora' ? i - 1 : i + 1
    if (i < 0 || j < 0 || j >= rows.length) return false
    ;[rows[i], rows[j]] = [rows[j]!, rows[i]!]
    for (const [k, r] of rows.entries()) await tx.orderMessageTemplate.update({ where: { id: r.id }, data: { sortOrder: (k + 1) * 10 } })
    await tx.auditLog.create({ data: { entity: AUDIT_SZABLON_WIADOMOSCI, entityId: id, actorId, after: { kolejnosc: kierunek } } })
    return true
  })
}
