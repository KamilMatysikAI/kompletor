// Druk z panelu: zlecenia z przycisków „Drukuj” (karty, lista wysyłkowa, etykieta próbna), stan stanowisk
// dla nagłówka /pakowanie i /stanowisko oraz status zlecenia do krótkiego odpytywania. Klient bazy zawsze z sesji (RLS).
//
// Karty: `drukujKarty` (lib/stanowisko/karty.ts) bez zmian — OrderCardPrint, plakietka NA SUCHO i pomijanie zamówień
// bez stanu i wysłanych zostają; z listy zamówień (`informacyjne: true`) takie dostają wydruk informacyjny. Woła ją dopiero rysowanie zlecenia, PO rezerwacji z kluczem kliknięcia, więc podwójny
// klik nie daje drugiego numeru wydruku (nowy numer unieważniłby kartę w koszyku).
import { createHash } from 'node:crypto'
import type { PrintJobStatus, PrismaClient } from '@prisma/client'
import { parseOrderIds, shippingListData, SHIPPING_LIST_LIMIT } from '@/lib/pakowanie/dane'
import { czytajBajty, plikiProduktow } from '@/lib/produkty/pliki-druku'
import { BladKart, decyzjaPonownego, drukujKarty } from '@/lib/stanowisko/karty'
import { idZamowien, MAX_ZAMOWIEN } from '@/lib/stanowisko/zamowienia'
import { listaWysylkowa } from '@/lib/wydruki/lista-wysylkowa'
import { etykietaZamowienia } from '@/lib/wysylka/etykieta-przewoznika'
import type { ZrodloEtykiety } from './etykieta'
import {
  agentDziala,
  bladCelu,
  drukarkiZBazy,
  jestEtykietowaKolorowa,
  opisCelu,
  przypisaniaStanowiska,
  rolaDlaTypu,
  roleZRaportu,
  routingStanowiska,
  TYPY_ZLECEN,
  WZOR_ID_STANOWISKA,
  type DrukarkaZRaportu,
  type Przypisanie,
  type TypZlecenia,
} from './role'
import { plikTestowy, typWydrukuTestowego } from './wydruk-testowy'
import { BladDruku, celZlecenia, MAKS_KOPII_PLIK, utworzZlecenie } from './zlecenia'

type Db = PrismaClient

/** Odmowa wydruku testowego na drukarce etykiet kolorowych (strona testowa A4 wyszłaby przycięta). */
export const MSG_BEZ_TESTU_ETYKIET = 'Wydruk testowy na drukarce etykiet kolorowych jest niedostępny: strona testowa A4 wyszłaby przycięta. Sprawdź drukarkę wydrukiem pliku z karty produktu.'

export const WZOR_KLUCZA = /^[A-Za-z0-9_-]{16,64}$/

export interface StanowiskoPanelu {
  id: string
  code: string
  name: string
  agentDziala: boolean
  /** Minuty od ostatniego raportu stanu; null = nigdy. */
  minutOdRaportu: number | null
  wersjaAgenta: string | null
  drukarki: DrukarkaZRaportu[]
  role: string[]
  routing: Record<TypZlecenia, string>
  /** przypisanie każdego rodzaju wydruku (`stanowisko` = drukarka innego komputera). */
  przypisania: Record<TypZlecenia, Przypisanie>
  /** drukarki, których to stanowisko naprawdę używa (także innych komputerów), ze stanem i powodem błędu. */
  uzywane: UzywanaDrukarka[]
  /** false = na tym stanowisku nie ma (jeszcze) programu druku; drukuje wyłącznie na drukarkach innych komputerów. */
  maProgram: boolean
}

export interface UzywanaDrukarka {
  typy: TypZlecenia[]
  stanowiskoId: string
  /** Nazwa komputera z drukarką. */
  stanowisko: string
  rola: string
  /** true = drukarka tego samego stanowiska. */
  wlasna: boolean
  drukarka: DrukarkaZRaportu | null
  agentDziala: boolean
  minutOdRaportu: number | null
  /** Dlaczego zlecenie tego rodzaju nie powstanie (null = powstanie). */
  blad: string | null
}

/** Czy `routing` stanowiska ma wpis dla rodzaju wydruku (zapisany w ustawieniach), a nie tylko rolę domyślną. */
const jawnePrzypisanie = (routing: unknown, typ: TypZlecenia) => typeof routing === 'object' && routing !== null && !Array.isArray(routing) && typ in routing

const minutOd = (d: Date | null, now: Date) => (d ? Math.max(0, Math.floor((now.getTime() - d.getTime()) / 60_000)) : null)

/**
 * Aktywne stanowiska firmy ze stanem drukarek (nagłówek, wybór stanowiska przy „Drukuj”). Z listą drukarek,
 * których każde stanowisko używa według przypisań, także na innych komputerach (wyłączone komputery czytamy tylko po
 * to, żeby nazwać powód błędu).
 */
export async function stanowiskaDlaPanelu(db: Db, now = new Date()): Promise<StanowiskoPanelu[]> {
  const wszystkie = await db.printStation.findMany({
    orderBy: [{ name: 'asc' }, { code: 'asc' }],
    select: { id: true, code: true, name: true, printers: true, lastReportAt: true, agentVersion: true, routing: true, disabledAt: true, tokenHash: true },
  })
  const poId = new Map(wszystkie.map((s) => [s.id, s]))
  return wszystkie
    .filter((s) => !s.disabledAt)
    .map((s) => {
      const przypisania = przypisaniaStanowiska(s.routing, s.id)
      const uzywane: UzywanaDrukarka[] = []
      for (const t of TYPY_ZLECEN) {
        const p = przypisania[t]
        const cel = p.stanowisko ? (poId.get(p.stanowisko) ?? null) : s
        const id = cel?.id ?? p.stanowisko!
        const byla = uzywane.find((u) => u.stanowiskoId === id && u.rola === p.rola)
        if (byla) {
          byla.typy.push(t)
          continue
        }
        const blad = !p.stanowisko
          ? (() => {
              const r = rolaDlaTypu(s, t)
              return 'blad' in r ? r.blad : null
            })()
          : bladCelu(s.name, t, cel && { ...cel, maToken: !!cel.tokenHash }, p.rola, now)
        // pliki produktów to moduł opcjonalny: stanowisko bez drukarki etykiet kolorowych i bez własnego przypisania
        // plików nie dostaje czerwonego znacznika w nagłówku (błąd i tak wyjdzie przy próbie druku pliku)
        if (t === 'plik' && blad && !jawnePrzypisanie(s.routing, t)) continue
        uzywane.push({
          typy: [t],
          stanowiskoId: id,
          stanowisko: cel?.name ?? 'nieznany komputer',
          rola: p.rola,
          wlasna: !p.stanowisko,
          drukarka: cel ? (drukarkiZBazy(cel.printers).find((d) => d.rola === p.rola) ?? null) : null,
          agentDziala: cel ? agentDziala(cel.lastReportAt, now) : false,
          minutOdRaportu: cel ? minutOd(cel.lastReportAt, now) : null,
          blad,
        })
      }
      return {
        id: s.id,
        code: s.code,
        name: s.name,
        agentDziala: agentDziala(s.lastReportAt, now),
        minutOdRaportu: minutOd(s.lastReportAt, now),
        wersjaAgenta: s.agentVersion,
        drukarki: drukarkiZBazy(s.printers),
        role: roleZRaportu(s.printers),
        routing: routingStanowiska(s.routing),
        przypisania,
        uzywane,
        maProgram: !!s.lastReportAt,
      }
    })
}

export interface ZlecenieZPanelu {
  typ: 'karta' | 'lista' | 'etykieta'
  ids: string[]
  stationId: string
  klucz: string
  /** karty z listy zamówień — zamówienia bez karty do zbierania dostają wydruk informacyjny zamiast pominięcia. */
  informacyjne?: boolean
  /**
   * karty, które już mają wydruk: „nowe” = drukuj tylko zamówienia bez karty, „wszystkie” = także ponownie. Brak =
   * serwer odmawia, jeśli któreś zamówienie ma już kartę (panel najpierw pyta, lib/stanowisko/karty.ts).
   */
  ponowne?: 'nowe' | 'wszystkie'
}

/** Treść POST /api/wydruki/zlecenia → dane zlecenia albo komunikat błędu (400). */
export function parsujZlecenieZPanelu(v: unknown): ZlecenieZPanelu | { blad: string } {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return { blad: 'Treść żądania: { typ, z, stanowisko, klucz }' }
  const o = v as Record<string, unknown>
  if (o.typ !== 'karta' && o.typ !== 'lista' && o.typ !== 'etykieta') return { blad: 'Typ wydruku: karta, lista albo etykieta' }
  if (typeof o.stanowisko !== 'string' || !/^[a-z0-9]{1,40}$/i.test(o.stanowisko)) return { blad: 'Wybierz stanowisko druku' }
  if (typeof o.klucz !== 'string' || !WZOR_KLUCZA.test(o.klucz)) return { blad: 'Brak klucza kliknięcia — odśwież stronę' }
  const surowe = Array.isArray(o.z) ? o.z.filter((x): x is string => typeof x === 'string').join(',') : typeof o.z === 'string' ? o.z : ''
  const limit = o.typ === 'lista' ? SHIPPING_LIST_LIMIT : o.typ === 'karta' ? MAX_ZAMOWIEN : 1
  const ids = o.typ === 'lista' ? parseOrderIds(surowe).ids : idZamowien(surowe)
  if (!ids.length) return { blad: 'Brak zamówień do wydruku' }
  if (surowe.split(',').filter((x) => x.trim()).length > limit) return { blad: `Najwyżej ${limit} zamówień w jednym wydruku` }
  const ponowne = o.typ === 'karta' ? decyzjaPonownego(o.ponowne) : 'pytaj'
  return {
    typ: o.typ,
    ids,
    stationId: o.stanowisko,
    klucz: o.klucz,
    ...(o.typ === 'karta' && o.informacyjne === true ? { informacyjne: true } : {}),
    ...(ponowne !== 'pytaj' ? { ponowne } : {}),
  }
}

export interface OdpowiedzZlecenia {
  zlecenie: StatusZlecenia
  istnialo: boolean
  /** Numery zamówień pominiętych w kartach (bez stanu, wysłane, anulowane). */
  pominiete: string[]
  /** numery zamówień wydrukowanych informacyjnie (bez kodu karty); tylko przy `informacyjne`. */
  informacyjne: string[]
  /** numery zamówień pominiętych, bo mają już kartę (decyzja „nowe”). */
  juzWydrukowane: string[]
}

/** Zlecenie z panelu: rezerwacja → rysowanie (karty / lista / etykieta próbna) → kolejka agenta. */
export async function zlecZPanelu(
  db: Db,
  kto: { userId: string; nazwa: string },
  z: ZlecenieZPanelu,
  opcje: { now?: Date; etykiety?: ZrodloEtykiety } = {},
): Promise<OdpowiedzZlecenia> {
  const now = opcje.now ?? new Date()
  const typ: TypZlecenia = z.typ
  const w = await utworzZlecenie<{ pominiete: string[]; informacyjne?: string[]; juzWydrukowane?: string[] }>(db, {
    stationId: z.stationId,
    typ,
    zrodlo: 'PANEL',
    klucz: z.klucz,
    kto: kto.userId,
    orderIds: z.ids,
    now,
    rysuj: async () => {
      if (z.typ === 'karta') {
        // BladKart niesie komunikat dla człowieka; utworzZlecenie przepuszcza do panelu tylko BladDruku.
        const { pdf, wydruki, pominiete, informacyjne, juzWydrukowane } = await drukujKarty(db, z.ids, { userId: kto.userId, nazwa: kto.nazwa }, now, { informacyjne: z.informacyjne === true, ponowne: z.ponowne ?? 'pytaj' }).catch((e: unknown) => {
          throw e instanceof BladKart ? new BladDruku(e.message, e.status) : e
        })
        const opis = [wydruki.length ? `Karty: ${wydruki.map((x) => x.kod).join(', ')}` : null, informacyjne.length ? `Wydruk informacyjny: ${informacyjne.length}` : null].filter(Boolean).join(' · ')
        return { pliki: { pdf }, opis, dodatkowe: { pominiete: pominiete.map((p) => p.numer), informacyjne: informacyjne.map((p) => p.numer), juzWydrukowane: juzWydrukowane.map((p) => p.numer) } }
      }
      if (z.typ === 'lista') {
        const dane = await shippingListData(db, z.ids, { now, drukujacy: kto.nazwa })
        if (!dane) throw new BladDruku('Brak zamówień do wydruku', 404)
        return { pliki: { pdf: await listaWysylkowa(dane) }, opis: `Lista wysyłkowa: ${z.ids.length} zam.` }
      }
      // etykieta przewoźnika, gdy zamówienie ma utworzoną przesyłkę; atrapa próbna tylko bez przesyłki;
      // odbiór osobisty = etykieta odbioru (dane odbiorcy wg uprawnień zlecającego)
      const e = await (opcje.etykiety ?? etykietaZamowienia).etykieta(db, z.ids[0]!, now, { userId: kto.userId })
      return { pliki: { pdf: e.pdf, zpl: e.zpl }, opis: e.opis }
    },
  })
  return { zlecenie: await statusZlecenia(db, w.zlecenie.id), istnialo: w.istnialo, pominiete: w.dodatkowe?.pominiete ?? [], informacyjne: w.dodatkowe?.informacyjne ?? [], juzWydrukowane: w.dodatkowe?.juzWydrukowane ?? [] }
}

export interface StatusZlecenia {
  id: string
  status: PrintJobStatus
  typ: TypZlecenia
  zrodlo: string
  rola: string
  stanowisko: string
  /** gdzie wychodzi wydruk, np. „Komputer główny, A4” (komputer z drukarką, nie wybrane stanowisko). */
  cel: string
  komunikat: string | null
  drukarka: string | null
  opis: string | null
  utworzono: string
  /** Zlecenie zapasowe utworzone po awarii (inna drukarka) i jego stan. */
  zapas: { id: string; status: PrintJobStatus; rola: string; komunikat: string | null } | null
}

/** Stan zlecenia do odpytywania z panelu; brak (albo cudze — RLS) = BladDruku 404. */
export async function statusZlecenia(db: Db, id: string): Promise<StatusZlecenia> {
  const s = await statusZleceniaLubNull(db, id)
  if (!s) throw new BladDruku('Nie znaleziono zlecenia', 404)
  return s
}

export async function statusZleceniaLubNull(db: Db, id: string): Promise<StatusZlecenia | null> {
  const j = await db.printJob.findUnique({
    where: { id },
    select: {
      id: true, status: true, type: true, source: true, role: true, resultMessage: true, resultPrinter: true, summary: true, createdAt: true,
      station: { select: { name: true } },
      fallback: { select: { id: true, status: true, role: true, resultMessage: true } },
    },
  })
  if (!j) return null
  return {
    id: j.id,
    status: j.status,
    typ: j.type,
    zrodlo: j.source,
    rola: j.role,
    stanowisko: j.station.name,
    cel: opisCelu(j.station.name, j.role),
    komunikat: j.resultMessage,
    drukarka: j.resultPrinter,
    opis: j.summary,
    utworzono: j.createdAt.toISOString(),
    zapas: j.fallback ? { id: j.fallback.id, status: j.fallback.status, rola: j.fallback.role, komunikat: j.fallback.resultMessage } : null,
  }
}

/** Ostatnie zlecenia firmy (Ustawienia → Druk): bez bajtów plików. */
export async function ostatnieZlecenia(db: Db, ile = 20) {
  return db.printJob.findMany({
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: ile,
    select: {
      id: true, status: true, type: true, source: true, role: true, format: true, copies: true, summary: true, resultMessage: true,
      resultPrinter: true, createdAt: true, reportedAt: true, fallbackOfId: true, station: { select: { name: true, code: true } },
    },
  })
}

/** „Wydruk testowy” na jedną drukarkę stanowiska (rola z ostatniego raportu), bez danych zamówień. */
export async function wydrukTestowy(db: Db, stationId: string, rola: string, kto: string, now = new Date()): Promise<StatusZlecenia> {
  // strona testowa jest A4, a drukarka etykiet kolorowych drukuje bez skalowania: wyszłaby przycięta
  if (jestEtykietowaKolorowa(rola)) throw new BladDruku(MSG_BEZ_TESTU_ETYKIET, 400)
  const st = await db.printStation.findUnique({ where: { id: stationId }, select: { name: true, code: true, printers: true } })
  if (!st) throw new BladDruku('Nie znaleziono stanowiska — odśwież stronę', 404)
  const drukarka = drukarkiZBazy(st.printers).find((d) => d.rola === rola)?.nazwa
  const w = await utworzZlecenie(db, {
    stationId,
    typ: typWydrukuTestowego(rola),
    zrodlo: 'TEST',
    rola,
    kto,
    now,
    rysuj: async () => ({
      pliki: await plikTestowy({ stanowisko: st.name, kod: st.code, rola, ...(drukarka ? { drukarka } : {}), data: now }),
      opis: `Wydruk testowy: ${rola}`,
    }),
  })
  return statusZlecenia(db, w.zlecenie.id)
}

// ─── pliki produktów (karta produktu, druk masowy z listy) ──────────────────────────────────────────────────────

/** Najwięcej pozycji (produkt × rodzaj pliku) w jednym wywołaniu; większy wybór panel dzieli na partie. */
export const MAKS_POZYCJI_PLIKOW = 200
const WZOR_ID = /^[A-Za-z0-9_-]{1,64}$/

export interface PozycjaPlikow {
  productId: string
  kindId: string
  kopie: number
}

export interface ZleceniePlikow {
  stationId: string
  /** klucz kliknięcia (jeden na akcję); klucz zlecenia każdej pozycji jest z niego wyprowadzony */
  klucz: string
  pozycje: PozycjaPlikow[]
}

export type StanPozycjiPlikow = 'zlecone' | 'brak-pliku' | 'blad'

export interface WynikPozycjiPlikow {
  productId: string
  kindId: string
  stan: StanPozycjiPlikow
  /** zlecenie druku (stan odpytuje GET /api/wydruki/zlecenia/<id>); przy `blad` tylko, gdy zlecenie powstało */
  jobId?: string
  /** komunikat dla człowieka przy `brak-pliku` i `blad` */
  powod?: string
}

export const POWOD_BRAK_PLIKU = 'Produkt nie ma pliku tego rodzaju.'

/**
 * Najwięcej bajtów plików (suma `size` z wierszy, bez czytania bajtów) kopiowanych do zleceń w jednym żądaniu:
 * każda pozycja to odczyt z magazynu i zapis kopii w zleceniu, więc 200 pozycji po 20 MiB zajęłoby proces na minuty.
 */
export const MAKS_BAJTOW_PLIKOW = 200 * 1024 * 1024
export const POWOD_ZA_DUZO_DANYCH = 'Za dużo danych w jednym zleceniu. Zleć pozostałe pliki osobno.'
export const komunikatDrukarkiRodzaju = (rodzaj: string) =>
  `Rodzaj „${rodzaj}” ma ustawioną drukarkę, której nie ma na tym stanowisku. Wybierz inne stanowisko albo zmień drukarkę rodzaju w Ustawieniach.`


/**
 * Treść POST /api/wydruki/pliki-produktow → dane zlecenia albo komunikat błędu (400):
 * `{ stanowisko, klucz, pozycje: [{ productId, kindId, kopie }] }`, najwyżej 200 pozycji, kopie 1–500, bez powtórzeń.
 */
export function parsujPlikiProduktow(v: unknown): ZleceniePlikow | { blad: string } {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return { blad: 'Treść żądania: { stanowisko, klucz, pozycje }' }
  const o = v as Record<string, unknown>
  if (typeof o.stanowisko !== 'string' || !WZOR_ID_STANOWISKA.test(o.stanowisko)) return { blad: 'Wybierz stanowisko druku' }
  if (typeof o.klucz !== 'string' || !WZOR_KLUCZA.test(o.klucz)) return { blad: 'Brak klucza kliknięcia — odśwież stronę' }
  if (!Array.isArray(o.pozycje) || o.pozycje.length === 0) return { blad: 'Wybierz pliki do wydruku' }
  if (o.pozycje.length > MAKS_POZYCJI_PLIKOW) return { blad: `Najwyżej ${MAKS_POZYCJI_PLIKOW} plików w jednym zleceniu` }
  const pozycje: PozycjaPlikow[] = []
  const byly = new Set<string>()
  for (const x of o.pozycje) {
    if (typeof x !== 'object' || x === null || Array.isArray(x)) return { blad: 'Pozycja: { productId, kindId, kopie }' }
    const p = x as Record<string, unknown>
    if (typeof p.productId !== 'string' || !WZOR_ID.test(p.productId) || typeof p.kindId !== 'string' || !WZOR_ID.test(p.kindId)) return { blad: 'Nieznany produkt albo rodzaj pliku — odśwież stronę' }
    if (typeof p.kopie !== 'number' || !Number.isInteger(p.kopie) || p.kopie < 1 || p.kopie > MAKS_KOPII_PLIK) return { blad: `Liczba sztuk od 1 do ${MAKS_KOPII_PLIK}` }
    const k = `${p.productId}/${p.kindId}`
    if (byly.has(k)) return { blad: 'Ten sam plik produktu jest na liście dwa razy' }
    byly.add(k)
    pozycje.push({ productId: p.productId, kindId: p.kindId, kopie: p.kopie })
  }
  return { stationId: o.stanowisko, klucz: o.klucz, pozycje }
}

/**
 * Klucz idempotencji zlecenia pozycji: stała długość (45 znaków) niezależnie od długości identyfikatorów i klucza
 * kliknięcia; ta sama akcja i ta sama pozycja = ten sam klucz (powtórka nie dubluje wydruku).
 */
export const kluczPozycjiPlikow = (klucz: string, productId: string, kindId: string) =>
  `plik-${createHash('sha256').update(`${klucz}\u0000${productId}\u0000${kindId}`).digest('hex').slice(0, 40)}`

/**
 * Druk plików produktów: jedno zlecenie typu `plik` na każdą pozycję (produkt, rodzaj), z liczbą kopii. Rola drukarki
 * = rola zapisana w rodzaju (musi być w ostatnim raporcie stanowiska, jak wydruk testowy) albo przypisanie stanowiska
 * dla plików produktów. Plik sprawdzany PRZED zleceniem: brak aktywnego pliku, rodzaj zarchiwizowany, produkt
 * albo rodzaj innej firmy (RLS) = `brak-pliku` bez zlecenia. Błąd jednej pozycji nie zatrzymuje pozostałych; wynik
 * w kolejności pozycji.
 *
 * Błąd całego żądania (BladDruku, trasa zwraca `{ error }`): brak stanowiska (404), stanowisko wyłączone (409) oraz
 * jeden wspólny powód dla wszystkich pozycji z plikiem (409, np. stary program druku na stanowisku docelowym). Cel
 * (stanowisko, drukarka, wersja programu) sprawdzany raz na rodzaj pliku, nie raz na pozycję. Suma rozmiarów plików
 * ponad MAKS_BAJTOW_PLIKOW: ta i kolejne pozycje = `blad` (POWOD_ZA_DUZO_DANYCH), wcześniejsze idą normalnie.
 */
export async function zlecPlikiProduktow(
  db: Db,
  kto: { userId: string; nazwa: string },
  z: ZleceniePlikow,
  opcje: { now?: Date; env?: Record<string, string | undefined> } = {},
): Promise<{ wyniki: WynikPozycjiPlikow[] }> {
  if (z.pozycje.length > MAKS_POZYCJI_PLIKOW) throw new BladDruku(`Najwyżej ${MAKS_POZYCJI_PLIKOW} plików w jednym zleceniu`, 400)
  if (!WZOR_KLUCZA.test(z.klucz)) throw new BladDruku('Brak klucza kliknięcia — odśwież stronę', 400)
  const now = opcje.now ?? new Date()
  // Powtórka tego samego kliknięcia (np. po zerwanym połączeniu): pozycje, które już mają zlecenie, wracają jako to
  // zlecenie niezależnie od tego, co stało się potem ze stanowiskiem albo drukarką. Inaczej użytkownik zobaczyłby
  // „nie zlecono”, zlecił drugi raz nowym kliknięciem, a czekające zlecenia wydrukowałyby się podwójnie.
  const kluczPoz = (poz: PozycjaPlikow) => kluczPozycjiPlikow(z.klucz, poz.productId, poz.kindId)
  const juzZlecone = new Set(
    (await db.printJob.findMany({ where: { idempotencyKey: { in: z.pozycje.map(kluczPoz) } }, select: { idempotencyKey: true } })).flatMap((j) => (j.idempotencyKey ? [j.idempotencyKey] : [])),
  )
  const st = await db.printStation.findUnique({ where: { id: z.stationId }, select: { name: true, disabledAt: true, printers: true } })
  const bladStanowiska = !st ? { tekst: 'Nie ma takiego stanowiska druku — odśwież stronę', kod: 404 as const } : st.disabledAt ? { tekst: `Stanowisko „${st.name}” jest wyłączone`, kod: 409 as const } : null
  if (bladStanowiska && juzZlecone.size === 0) throw new BladDruku(bladStanowiska.tekst, bladStanowiska.kod)
  const pliki = await plikiProduktow(
    db,
    z.pozycje.map((p) => p.productId),
    z.pozycje.map((p) => p.kindId),
  )
  const plikPozycji = new Map(pliki.filter((f) => !f.kind.archivedAt).map((f) => [`${f.productId}/${f.kindId}`, f]))
  const produkty = new Map((await db.product.findMany({ where: { id: { in: [...new Set(pliki.map((f) => f.productId))] } }, select: { id: true, sku: true } })).map((p) => [p.id, p.sku]))

  // cel raz na rodzaj pliku (rola jawna rodzaju albo przypisanie stanowiska): komunikat błędu albo null
  const bladCeluRodzaju = new Map<string, string | null>()
  const rolePlikow = roleZRaportu(st?.printers ?? null)
  for (const plik of new Map([...plikPozycji.values()].map((f) => [f.kindId, f])).values()) {
    let blad: string | null = bladStanowiska?.tekst ?? null
    if (blad) {
      // stanowisko zniknęło albo jest wyłączone: nowe pozycje nie idą, wcześniej zlecone wracają niżej po kluczu
    } else if (plik.kind.role && !rolePlikow.includes(plik.kind.role)) blad = komunikatDrukarkiRodzaju(plik.kind.name)
    else
      try {
        await celZlecenia(db, { stationId: z.stationId, typ: 'plik', ...(plik.kind.role ? { rola: plik.kind.role } : {}) }, now)
      } catch (e) {
        if (!(e instanceof BladDruku)) throw e
        blad = e.message
      }
    bladCeluRodzaju.set(plik.kindId, blad)
  }
  // ten sam powód dla każdej pozycji z plikiem = jeden komunikat dla całego żądania zamiast 200 jednakowych wierszy
  const powodyPozycji = z.pozycje.flatMap((poz) => {
    const f = plikPozycji.get(`${poz.productId}/${poz.kindId}`)
    return f ? [bladCeluRodzaju.get(f.kindId) ?? null] : []
  })
  if (juzZlecone.size === 0 && powodyPozycji.length && powodyPozycji.every((b) => b !== null && b === powodyPozycji[0])) throw new BladDruku(powodyPozycji[0]!, 409)

  const wyniki: WynikPozycjiPlikow[] = []
  let bajty = 0
  let zaDuzo = false
  for (const poz of z.pozycje) {
    const wynik = (stan: StanPozycjiPlikow, o: { jobId?: string; powod?: string } = {}): WynikPozycjiPlikow => ({ productId: poz.productId, kindId: poz.kindId, stan, ...o })
    const plik = plikPozycji.get(`${poz.productId}/${poz.kindId}`)
    if (!plik) {
      wyniki.push(wynik('brak-pliku', { powod: POWOD_BRAK_PLIKU }))
      continue
    }
    const powtorka = juzZlecone.has(kluczPoz(poz))
    const bladCelu = bladCeluRodzaju.get(plik.kindId)
    if (bladCelu && !powtorka) {
      wyniki.push(wynik('blad', { powod: bladCelu }))
      continue
    }
    if (!powtorka && (zaDuzo || bajty + plik.size > MAKS_BAJTOW_PLIKOW)) {
      zaDuzo = true
      wyniki.push(wynik('blad', { powod: POWOD_ZA_DUZO_DANYCH }))
      continue
    }
    if (!powtorka) bajty += plik.size
    try {
      const w = await utworzZlecenie(db, {
        stationId: z.stationId,
        typ: 'plik',
        zrodlo: 'PANEL',
        ...(plik.kind.role ? { rola: plik.kind.role } : {}),
        kopie: poz.kopie,
        klucz: kluczPoz(poz),
        kto: kto.userId,
        now,
        rysuj: async () => {
          const r = await czytajBajty(db, plik.id, opcje.env ? { env: opcje.env } : {})
          if (!r) throw new BladDruku('Pliku nie ma w magazynie plików. Wgraj go ponownie na karcie produktu.', 404)
          return { pliki: { pdf: r.bytes }, opis: `${plik.kind.name}: ${produkty.get(plik.productId) ?? plik.productId} × ${poz.kopie}` }
        },
      })
      if (w.istnialo && (w.zlecenie.status === 'BLAD' || w.zlecenie.status === 'WYGASLO'))
        wyniki.push(wynik('blad', { jobId: w.zlecenie.id, powod: w.zlecenie.resultMessage ?? 'Poprzednie zlecenie druku nie powiodło się. Zleć wydruk ponownie.' }))
      else wyniki.push(wynik('zlecone', { jobId: w.zlecenie.id }))
    } catch (e) {
      if (e instanceof BladDruku) {
        // zlecenie mogło powstać i dostać BLAD (np. brak bajtów w magazynie)
        wyniki.push(wynik('blad', { powod: e.message }))
        continue
      }
      console.error(`[druk] pliki produktów: pozycja ${poz.productId}/${poz.kindId}: ${e instanceof Error ? `${e.name}: ${e.message.slice(0, 300)}` : String(e).slice(0, 300)}`)
      wyniki.push(wynik('blad', { powod: 'Nieoczekiwany błąd. Spróbuj ponownie; jeśli wraca, zgłoś go obsłudze.' }))
    }
  }
  return { wyniki }
}
