// Przebieg Fakturowni firmy (zadanie workera `fakturownia`, co 2 min). Działa tylko, gdy program do faktur firmy to
// `fakturownia.v1`, jest magazyn i są sekrety. Każdy krok za własnym przełącznikiem (domyślnie wyłączone):
//   1. rezerwacje `res` dla zamówień przyjętych po włączeniu rezerwacji (konta w trybie Aktywny);
//   2. zwolnienie rezerwacji anulowanych zamówień (dokument sprzedaży już jest = błąd dla obsługi, nie usuwanie);
//   3. katalog: stany co 10 min oraz po zmianach RES w pełnym obiegu ZK, ceny co 90 min;
//   4. sprzedaż w obiegu ZK po etykiecie oraz odczyt wcześniejszych prób.
// Suchy przebieg nie zmienia bazy ani Fakturowni.
// Błąd jednego zamówienia zostaje przy nim (alert, stan BLAD), reszta przebiegu idzie dalej.
import type { Prisma, PrismaClient } from '@prisma/client'
import { parseUstawieniaDokumentow } from '../dokumenty/ustawienia'
import { resolveUnknownInvoices } from '../rdzen/rozchod'
import { resolveSecrets, type SecretSource } from '../sekrety'
import type { FetchLike } from '../zrodla/http'
import { zewnetrznyStan } from './zrodlo-stanu'
import { zakonczDokument } from './finalizacja'
import { BladPrzekazania } from './allegro'
import { BladTresci } from './dokument'
import { sprzedaj } from './sprzedaz'
import { FakturyFakturowni } from './faktury'
import { przebiegKorektFakturowni } from './korekta-zadanie'
import { zapisKorektFakturowni } from '../zwroty/dane-korekty-fakturowni'
import { zapiszOczekiwanieNaDokument } from './etap-dokumentu'
import { przebiegKatalogu, type WynikKatalogu, indeksTowarow } from './katalog'
import { KlientFakturowni } from './klient'
import { KANALY_OBIEGU_ZK, kanalObieguZk, obiegZkWlaczony } from './obieg-zk'
import { CZEKA_NA_KSEF } from './oczekiwanie-ksef'
import { BladRezerwacji, oznaczBladRezerwacji, oznaczBladZk, STATUSY_REZERWACJI, zarezerwuj, zwolnij } from './rezerwacje'
import { FAKTUROWNIA_BRAK_NADANIA, FAKTUROWNIA_JOB, FAKTUROWNIA_KEY, katalogNalezny, parseUstawieniaFakturowni, SEKRET_DOMENA, SEKRET_TOKEN, SEKRETY_FAKTUROWNI } from './ustawienia'


export interface WynikPrzebiegu {
  pominiety?: string
  suchy?: boolean
  katalog?: Pick<WynikKatalogu, 'zapisane' | 'suchy'> & { zmian: { stany: number; ceny: number }; pominiete: number }
  rezerwacje?: Record<string, number>
  zwolnienia?: Record<string, number>
  dokumenty?: { wystawione: number; blokada?: string; odzyskane?: number; oczekujace?: number }
  korekty?: Awaited<ReturnType<typeof przebiegKorektFakturowni>>
  bledy: string[]
}

const ostatniKatalog = new Map<string, { konfiguracja: string; stany?: number; ceny?: number }>()

export interface ZaleznosciPrzebiegu {
  secrets: SecretSource
  organizationId: string
  fetch?: FetchLike
  now?: Date
  signal?: AbortSignal
  /** Odstęp klienta HTTP (testy: 0). */
  minIntervalMs?: number
}

const licz = (m: Record<string, number>, k: string) => (m[k] = (m[k] ?? 0) + 1)

export async function przebiegFakturowni(db: PrismaClient, deps: ZaleznosciPrzebiegu): Promise<WynikPrzebiegu> {
  const now = deps.now ?? new Date()
  const wynik: WynikPrzebiegu = { bledy: [] }
  const org = await db.organization.findFirst({ select: { settings: true } })
  if (parseUstawieniaDokumentow(org?.settings ?? null, { maWfirme: false }).program !== FAKTUROWNIA_KEY) return { ...wynik, pominiety: 'program do faktur to nie Fakturownia' }
  const u = parseUstawieniaFakturowni(org?.settings ?? null)
  if (!u.magazynId) return { ...wynik, pominiety: 'brak magazynu Fakturowni' }
  const proby = await db.invoiceAttempt.count({ where: { program: FAKTUROWNIA_KEY, documentOnly: true, state: { in: ['UNKNOWN', 'SENDING'] } } })
  const korekty = zapisKorektFakturowni(org?.settings)
  if (!(u.stany || u.ceny || u.rezerwacje || u.dokumenty || proby || korekty)) return { ...wynik, pominiety: 'wszystkie funkcje wyłączone' }
  const s = await resolveSecrets(db, SEKRETY_FAKTUROWNI, { ...deps.secrets, envFallback: false })
  if (!s[SEKRET_DOMENA] || !s[SEKRET_TOKEN]) return { ...wynik, pominiety: 'brak subdomeny albo tokenu Fakturowni' }
  const fetchApi: FetchLike = (url, init) => {
    deps.signal?.throwIfAborted()
    return (deps.fetch ?? fetch)(url, init)
  }
  const api = new KlientFakturowni({ subdomena: s[SEKRET_DOMENA], token: s[SEKRET_TOKEN], fetch: fetchApi, ...(deps.minIntervalMs !== undefined ? { minIntervalMs: deps.minIntervalMs, przerwaMs: 1 } : {}) })
  wynik.suchy = u.suchyPrzebieg

  let indeks: Promise<Map<string, number>> | undefined
  const towary = () => indeks ??= api.wszystkie('/products.json').then((rows) => indeksTowarow(rows).poKodzie)

  const konfiguracja = JSON.stringify([api.origin, u.magazynId, u.cennikId, u.cennikKlucz, u.pelnyKatalog ? null : u.produkty, u.stany, u.ceny, u.suchyPrzebieg, !!u.rezerwacjeZewnetrzne])
  const poprzedni = ostatniKatalog.get(deps.organizationId)
  const ostatni = poprzedni?.konfiguracja === konfiguracja ? poprzedni : { konfiguracja }
  const konta = u.rezerwacje && u.rezerwacjeOd
    ? await db.channelConfig.findMany({ where: { statusMode: 'PRACA' }, select: { channel: true, channelAccountId: true } })
    : []
  if (u.rezerwacje && u.rezerwacjeOd) {
    const zk = obiegZkWlaczony(u)
    wynik.rezerwacje = {}
    wynik.zwolnienia = {}
    const zPodzbioru = !u.pelnyKatalog && u.produkty.length
      ? (await db.product.findMany({ where: { kind: 'STOCKED', sku: { in: u.produkty, mode: 'insensitive' } }, select: { id: true } })).map((p) => p.id)
      : []
    const kwalifikacja: Prisma.OrderWhereInput = {
      status: { in: [...STATUSY_REZERWACJI] },
      OR: konta.map((konto) => zk && kanalObieguZk(konto.channel)
        ? { ...konto, OR: [
            { reservations: { some: { state: 'ACTIVE' } } },
            { lines: { some: { removed: false, productId: null } } },
          ] }
        : { ...konto, reservations: { some: { state: 'ACTIVE', ...(u.pelnyKatalog ? {} : { productId: { in: zPodzbioru } }) } } }),
      events: { some: { kind: 'PRZYJETE', createdAt: { gte: new Date(u.rezerwacjeOd) } } },
      invoices: { none: { state: { in: ['SENDING', 'UNKNOWN', 'ISSUED'] } } },
    }
    const wToku = u.suchyPrzebieg ? [] : await db.fakturowniaRezerwacja.findMany({
      where: { stan: 'TWORZENIE', order: kwalifikacja }, orderBy: [{ updatedAt: 'asc' }, { orderId: 'asc' }], take: 25, select: { orderId: true },
    })
    const nowe = await db.order.findMany({
      where: { ...kwalifikacja, fakturowniaRezerwacje: { none: {} } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: (zk ? 45 : 50) - wToku.length, select: { id: true },
    })
    const doPonowienia = zk ? await db.fakturowniaRezerwacja.findMany({
      where: { stan: 'BLAD', docId: null, providerAccountKey: null, pozycje: { equals: {} }, order: { ...kwalifikacja, channel: { in: [...KANALY_OBIEGU_ZK] } } },
      orderBy: [{ updatedAt: 'asc' }, { orderId: 'asc' }],
      take: 50 - wToku.length - nowe.length,
      select: { orderId: true },
    }) : []
    for (const id of [...wToku.map((r) => r.orderId), ...nowe.map((r) => r.id), ...doPonowienia.map((r) => r.orderId)]) {
      deps.signal?.throwIfAborted()
      try {
        licz(wynik.rezerwacje, await zarezerwuj(db, api, id, u, await towary(), { now }))
      } catch (e) {
        licz(wynik.rezerwacje, 'BLAD')
        if (e instanceof BladRezerwacji && zk && await db.order.count({ where: { id, channel: { in: [...KANALY_OBIEGU_ZK] } } })) await oznaczBladZk(db, id, e)
        else if (e instanceof BladRezerwacji && e.trwaly && !u.suchyPrzebieg) await oznaczBladRezerwacji(db, id, e)
        else wynik.bledy.push(`rezerwacja ${id}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300))
      }
    }
    const anulowane = await db.fakturowniaRezerwacja.findMany({
      where: { stan: { in: ['TWORZENIE', 'AKTYWNA', 'ZWALNIANIE'] }, order: { status: 'ANULOWANE' } },
      orderBy: [{ updatedAt: 'asc' }, { orderId: 'asc' }],
      select: { orderId: true },
      take: 50,
    })
    for (const { orderId: id } of anulowane) {
      deps.signal?.throwIfAborted()
      if (u.suchyPrzebieg) { licz(wynik.zwolnienia, 'SUCHY'); continue }
      try {
        licz(wynik.zwolnienia, await zwolnij(db, api, id, u, await towary()))
      } catch (e) {
        licz(wynik.zwolnienia, 'BLAD')
        if (e instanceof BladRezerwacji && e.trwaly && !u.suchyPrzebieg) await oznaczBladRezerwacji(db, id, e)
        else wynik.bledy.push(`zwolnienie ${id}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300))
      }
    }
  }

  const nalezny = katalogNalezny(u, ostatni, now)
  if (zewnetrznyStan(u) && (wynik.rezerwacje?.UTWORZONA || wynik.rezerwacje?.ZNALEZIONA || wynik.zwolnienia?.ZWOLNIONA)) nalezny.stany = true
  deps.signal?.throwIfAborted()
  if (nalezny.stany || nalezny.ceny) {
    try {
      const k = await przebiegKatalogu(db, api, { ...u, ...nalezny }, { now, ...(deps.signal ? { signal: deps.signal } : {}) })
      ostatniKatalog.set(deps.organizationId, { ...ostatni, ...(nalezny.stany ? { stany: now.getTime() } : {}), ...(nalezny.ceny ? { ceny: now.getTime() } : {}) })
      wynik.katalog = { zapisane: k.zapisane, suchy: k.suchy, zmian: { stany: k.stany.length, ceny: k.ceny.length }, pominiete: k.pominiete.length }
      if (k.pominiete.length) console.log(`[${FAKTUROWNIA_JOB}] firma ${deps.organizationId}: katalog pominięte ${JSON.stringify(k.pominiete.slice(0, 50))}`)
    } catch (e) {
      wynik.bledy.push(`katalog: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300))
    }
  }

  const obieg = obiegZkWlaczony(u) && u.dokumenty
  const zamowieniaZk: Prisma.OrderWhereInput = obieg ? {
    status: 'SPAKOWANE', OR: konta.filter(k => kanalObieguZk(k.channel)),
    events: { some: { kind: 'PRZYJETE', createdAt: { gte: new Date(u.rezerwacjeOd!) } } },
  } : { status: { not: 'ANULOWANE' } }
  if (u.dokumenty || proby) wynik.dokumenty = { wystawione: 0, ...(!obieg ? { blokada: FAKTUROWNIA_BRAK_NADANIA } : {}) }
  if (u.dokumenty && !u.suchyPrzebieg && wynik.dokumenty) {
    const magazynId = u.magazynId
    const paczki = await db.fakturowniaRezerwacja.findMany({
      where: { stan: 'AKTYWNA', providerAccountKey: { not: null }, order: {
        ...zamowieniaZk, fakturowniaDokument: { is: null },
        carrierShipments: { some: { state: 'UTWORZONA', extraNo: 0, labelFetchedAt: { not: null }, trackingNumber: { not: null } } },
      } },
      select: { orderId: true },
    })
    wynik.dokumenty.oczekujace = 0
    for (const { orderId } of paczki) {
      deps.signal?.throwIfAborted()
      try {
        if (await zapiszOczekiwanieNaDokument(db, api, orderId, magazynId, u.pelnyKatalog ? null : u.produkty, await towary())) {
          wynik.dokumenty.oczekujace++
          continue
        }
        if (!obieg) continue
      } catch {
        if (!obieg) {
          wynik.bledy.push(`dokument ${orderId}: nie udało się potwierdzić gotowości paczki`)
          continue
        }
      }
      const lastError = 'Wstrzymano dokument. Sprawdź kompletność paczki, etykietę z numerem i zgodność rezerwacji RES w Fakturowni.'
      wynik.bledy.push(`dokument ${orderId}: ${lastError}`)
      await db.fakturowniaRezerwacja.updateMany({ where: { orderId, stan: 'AKTYWNA', lastError: null }, data: { lastError } })
    }
  }
  if (obieg && wynik.dokumenty) {
    const zadania = await db.fakturowniaDokument.findMany({
      where: { completedAt: null, state: { in: ['OCZEKUJE_NA_WZ', 'UZGODNIONY'] }, order: zamowieniaZk },
      select: { id: true, orderId: true, state: true }, orderBy: { updatedAt: 'asc' }, take: 50,
    })
    for (const { id, orderId, state } of zadania) {
      deps.signal?.throwIfAborted()
      let powod = 'Sprawdź kompletność zamówienia, rezerwację i ustawienia konta.'
      try {
        const stan = state === 'UZGODNIONY' ? state : await sprzedaj(db, api, orderId, u, await towary(), now, fetchApi, deps.secrets)
        if (stan === 'CZEKA_KSEF') {
          await db.fakturowniaDokument.updateMany({
            where: { id, completedAt: null, OR: [{ deliveryError: null }, { deliveryError: { not: CZEKA_NA_KSEF } }] },
            data: { deliveryError: CZEKA_NA_KSEF },
          })
          continue
        }
        if (stan === 'UZGODNIONY') {
          if (state !== stan) wynik.dokumenty.wystawione++
          if (await zakonczDokument(db, api, id, deps, now)) continue
        }
        if (stan === 'CZEKA') powod = 'Oczekiwanie na potwierdzenie rezerwacji, sprzedaży lub WZ w Fakturowni.'
      } catch (e) {
        powod = e instanceof BladPrzekazania || e instanceof BladTresci ? e.message : 'Sprawdź dokument, WZ, dostęp do PDF i połączenie z operatorem.'
      }
      wynik.bledy.push(`dokument ${orderId}: ${powod}`)
      await db.fakturowniaDokument.updateMany({ where: { id, completedAt: null }, data: { deliveryError: powod } })
    }
  }
  if (proby && !u.suchyPrzebieg && wynik.dokumenty) {
    const budget = { left: 50, take() { deps.signal?.throwIfAborted(); return this.left-- > 0 } }
    try {
      const r = await resolveUnknownInvoices(db, new FakturyFakturowni(db, api), { now, budget })
      wynik.dokumenty.odzyskane = r.found
    } catch (e) {
      wynik.bledy.push(`dokumenty: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300))
    }
  }
  if (korekty) {
    try {
      wynik.korekty = await przebiegKorektFakturowni(db, api, now, deps.signal)
    } catch (e) {
      wynik.bledy.push(`korekty: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300))
    }
  }
  return wynik
}
