// „Towar uzupełniony” z karty zamówienia, ze stanowiska pakowania i z listy Braki towaru (rdzeń:
// lib/rdzen/towar-uzupelniony.ts, stanowisko: lib/stanowisko/towar-uzupelniony.ts). Jeden tor dla trzech miejsc:
//   • stan prowadzony w Kompletorze: sprawdzenie od razu w akcji (sam przydział z bazy),
//   • lustro wFirmy, a stan wszystkich brakujących produktów czytany przed chwilą (hamulec): od razu w akcji, bez
//     wywołania wFirmy,
//   • lustro wFirmy w pozostałych przypadkach: akcja tylko zleca zadanie workera (wywołanie wFirmy nigdy w akcji
//     serwera: limit klucza wspólny z fakturami, ponowienia), a strona sama odświeża się do wyniku.
// Jedno zlecenie na zamówienie (albo produkt) naraz: dedupeKey zadania.
import type { Prisma, PrismaClient } from '@prisma/client'
import { NonRetryableError } from '@/lib/bledy'
import { WfirmaStockReader } from '@/lib/cien/odczyt-stanow-wfirmy'
import { WFIRMA_KEYS } from '@/lib/konfiguracja'
import { odczytStanowNaZadanie, odczytZPamieci, type OdczytStanowWfirma } from '@/lib/rdzen/kolejka-wfirmy'
import {
  brakiZamowienia,
  etapZdarzenia,
  KolejkaZajetaError,
  kluczZadaniaProduktu,
  kluczZadaniaStanowiska,
  kluczZadaniaTowaru,
  sprawdzBrakiZamowienia,
  sprawdzProdukt,
  TOWAR_UZUPELNIONY,
  TOWAR_UZUPELNIONY_JOB,
  TOWAR_UZUPELNIONY_PRODUKT,
  TowarUzupelnionyError,
  wnioskiProduktu,
  wnioskiTowaru,
  type OdczytZrodla,
  type RodzajWyniku,
  type WynikProduktu,
  type WynikSprawdzenia,
  ZLECENIE_WAZNE_MS,
} from '@/lib/rdzen/towar-uzupelniony'
import { runTx, type Tx } from '@/lib/rdzen/stan'
import { zrodloStanu, type ZrodloStanu } from '@/lib/rdzen/zrodlo-stanu'
import { resolveSecrets, type SecretSource } from '@/lib/sekrety'
import { BladStanowiska, otwarteCwiczenie } from '@/lib/stanowisko/cwiczenie'
import { sprawdzNaStanowisku } from '@/lib/stanowisko/towar-uzupelniony'
import { enqueue } from '@/lib/worker/kolejka'
import { WfirmaReadOnly } from '@/lib/zrodla/wfirma'
import { ID_RE } from './bramka'

export type WynikZlecenia =
  | { typ: 'wynik'; wynik: WynikSprawdzenia }
  | { typ: 'zlecone' }
  | { typ: 'trwa' }
  | { typ: 'bez-brakow' }
  | { typ: 'blad'; komunikat: string }

/** Ile prób ma zadanie (zajęta kolejka wFirmy = ponowienie po 30 s, 60 s, 120 s). */
export const PROBY_ZADANIA = 4

type Cel = { cel: 'ZAMOWIENIE'; orderId: string } | { cel: 'STANOWISKO'; orderId: string; drillId: string } | { cel: 'PRODUKT'; productId: string }
type Odczyt = ((ids: string[]) => Promise<OdczytZrodla>) | null

const kluczCelu = (c: Cel) => (c.cel === 'PRODUKT' ? kluczZadaniaProduktu(c.productId) : c.cel === 'STANOWISKO' ? kluczZadaniaStanowiska(c.orderId) : kluczZadaniaTowaru(c.orderId))

/**
 * Wspólny początek zlecenia: Kompletor albo świeży odczyt (hamulec) = `odczyt` do użycia od razu w akcji; inaczej
 * `null` i zlecenie idzie do zadania workera (albo „trwa”, gdy zadanie tego celu już jest).
 */
async function torZlecenia(db: PrismaClient, produkty: string[], now?: Date): Promise<{ zrodlo: ZrodloStanu; odRazu: { odczyt: Odczyt } | null }> {
  const zrodlo = await zrodloStanu(db)
  if (zrodlo === 'KOMPLETOR') return { zrodlo, odRazu: { odczyt: null } }
  const pamiec = await odczytZPamieci(db, produkty, now ? { now } : {})
  return { zrodlo, odRazu: pamiec ? { odczyt: async () => pamiec } : null }
}

const zadanieTrwa = async (db: PrismaClient, c: Cel) => !!(await db.job.findFirst({ where: { kind: TOWAR_UZUPELNIONY_JOB, dedupeKey: kluczCelu(c) }, select: { id: true } }))

/** Zadanie workera dla celu; wpis „zlecone” i zadanie w jednej transakcji (wpis tylko, gdy zadanie powstało). */
class JuzTrwa extends Error {}
async function zlecZadanie(db: PrismaClient, c: Cel, userId: string, wpis: (tx: Tx) => Promise<unknown>): Promise<'zlecone' | 'trwa'> {
  try {
    await runTx(db, async (tx) => {
      // wpis przed zadaniem: worker może skończyć tuż po zatwierdzeniu, a wynik musi być nowszy od zlecenia
      await wpis(tx)
      // zadanie tego celu już jest (dwa kliknięcia naraz): wycofanie także wpisu
      if (!(await enqueue(tx as unknown as PrismaClient, TOWAR_UZUPELNIONY_JOB, { ...c, userId }, { dedupeKey: kluczCelu(c), maxAttempts: PROBY_ZADANIA }))) throw new JuzTrwa()
    })
    return 'zlecone'
  } catch (e) {
    if (e instanceof JuzTrwa) return 'trwa'
    throw e
  }
}

/**
 * Kliknięcie „Towar uzupełniony” na karcie. Uprawnienie sprawdza akcja serwera (`braki.decyzje`); tu tylko klient
 * firmy (RLS), więc zamówienie innej firmy = „nie ma takiego zamówienia”.
 */
export async function zlecTowarUzupelniony(db: PrismaClient, a: { orderId: string; userId: string; now?: Date }): Promise<WynikZlecenia> {
  if (!ID_RE.test(a.orderId)) return { typ: 'blad', komunikat: 'Nie ma takiego zamówienia.' }
  const order = await db.order.findUnique({ where: { id: a.orderId }, select: { id: true } })
  if (!order) return { typ: 'blad', komunikat: 'Nie ma takiego zamówienia.' }
  const braki = await brakiZamowienia(db, a.orderId)
  if (!braki.size) return { typ: 'bez-brakow' }
  const actorId = `user:${a.userId}`
  const c: Cel = { cel: 'ZAMOWIENIE', orderId: a.orderId }
  if (await zadanieTrwa(db, c)) return { typ: 'trwa' }
  const { zrodlo, odRazu } = await torZlecenia(db, [...braki.keys()], a.now)
  if (odRazu) {
    try {
      return { typ: 'wynik', wynik: await sprawdzBrakiZamowienia(db, a.orderId, { actorId, zrodlo, odczyt: odRazu.odczyt, ...(a.now ? { now: a.now } : {}) }) }
    } catch (e) {
      if (e instanceof TowarUzupelnionyError) return { typ: 'blad', komunikat: e.message }
      throw e
    }
  }
  const r = await zlecZadanie(db, c, a.userId, (tx) => tx.orderEvent.create({ data: { orderId: a.orderId, kind: TOWAR_UZUPELNIONY, actorId, data: { etap: 'ZLECONE', zrodlo } } }))
  return { typ: r }
}

export type WynikZleceniaStanowiska =
  | { typ: 'wynik'; wynik: WynikSprawdzenia }
  | { typ: 'zlecone'; od: string }
  | { typ: 'trwa'; od: string }
  | { typ: 'blad'; komunikat: string }

/** Kliknięcie na stanowisku pakowania (uprawnienie `pakowanie.stanowisko` sprawdza akcja). */
export async function zlecTowarNaStanowisku(db: PrismaClient, a: { drillId: string; userId: string; now?: Date }): Promise<WynikZleceniaStanowiska> {
  const now = a.now ?? new Date()
  let orderId: string
  try {
    const { d, z } = await otwarteCwiczenie(db, a.drillId)
    if (z.tryb !== 'PRACA') return { typ: 'blad', komunikat: 'Konto sklepu jest w podglądzie: braki prowadzi BaseLinker' }
    if (!z.brakujace.length) return { typ: 'blad', komunikat: 'Ramka „Brakuje” jest pusta: nic do sprawdzenia.' }
    orderId = d.orderId
  } catch (e) {
    if (e instanceof BladStanowiska) return { typ: 'blad', komunikat: e.message }
    throw e
  }
  const c: Cel = { cel: 'STANOWISKO', orderId, drillId: a.drillId }
  const od = now.toISOString()
  if (await zadanieTrwa(db, c)) return { typ: 'trwa', od }
  const { zrodlo, odRazu } = await torZlecenia(db, [...(await brakiZamowienia(db, orderId)).keys()], now)
  if (odRazu) {
    try {
      return { typ: 'wynik', wynik: await sprawdzNaStanowisku(db, { drillId: a.drillId, userId: a.userId }, { zrodlo, odczyt: odRazu.odczyt, now }) }
    } catch (e) {
      if (e instanceof BladStanowiska) return { typ: 'blad', komunikat: e.message }
      throw e
    }
  }
  const actorId = `user:${a.userId}`
  const r = await zlecZadanie(db, c, a.userId, (tx) => tx.orderEvent.create({ data: { orderId, kind: TOWAR_UZUPELNIONY, actorId, data: { etap: 'ZLECONE', zrodlo, miejsce: 'STANOWISKO' } } }))
  return { typ: r, od }
}

/**
 * Stanowisko pyta o wynik zlecenia z chwili `od`: ostatni wynik ze stanowiska nowszy od zlecenia albo `null` (dalej
 * trwa). `koniec` = zadania już nie ma, a wyniku też nie (worker padł): stanowisko przestaje czekać.
 */
export async function wynikNaStanowisku(db: PrismaClient, a: { drillId: string; od: string; now?: Date }): Promise<{ wynik: WynikSprawdzenia | null; koniec: boolean }> {
  const od = new Date(a.od)
  if (!ID_RE.test(a.drillId) || Number.isNaN(od.getTime())) return { wynik: null, koniec: true }
  const okno = await db.packDrill.findUnique({ where: { id: a.drillId }, select: { orderId: true } })
  if (!okno) return { wynik: null, koniec: true }
  // sekunda zapasu: zlecenie i wynik z tej samej chwili (szybka ścieżka w akcji)
  const e = await db.orderEvent.findFirst({
    where: { orderId: okno.orderId, kind: TOWAR_UZUPELNIONY, createdAt: { gte: new Date(od.getTime() - 1000) } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { data: true },
  })
  const d = e?.data && typeof e.data === 'object' && !Array.isArray(e.data) ? (e.data as Record<string, unknown>) : null
  if (d && etapZdarzenia(d) === 'WYNIK' && d['miejsce'] === 'STANOWISKO') return { wynik: d as unknown as WynikSprawdzenia, koniec: true }
  const trwa = await zadanieTrwa(db, { cel: 'STANOWISKO', orderId: okno.orderId, drillId: a.drillId })
  const zaDlugo = (a.now ?? new Date()).getTime() - od.getTime() > ZLECENIE_WAZNE_MS
  return { wynik: null, koniec: !trwa || zaDlugo }
}

export type WynikZleceniaProduktu = { typ: 'wynik'; wynik: WynikProduktu } | { typ: 'zlecone' } | { typ: 'trwa' } | { typ: 'blad'; komunikat: string }

/** Kliknięcie przy produkcie na liście Braki towaru (uprawnienie `braki.decyzje` sprawdza akcja). */
export async function zlecTowarDlaProduktu(db: PrismaClient, a: { productId: string; userId: string; now?: Date }): Promise<WynikZleceniaProduktu> {
  if (!ID_RE.test(a.productId)) return { typ: 'blad', komunikat: 'Nie ma takiego produktu.' }
  const p = await db.product.findUnique({ where: { id: a.productId }, select: { id: true } })
  if (!p) return { typ: 'blad', komunikat: 'Nie ma takiego produktu.' }
  const actorId = `user:${a.userId}`
  const c: Cel = { cel: 'PRODUKT', productId: a.productId }
  if (await zadanieTrwa(db, c)) return { typ: 'trwa' }
  const { zrodlo, odRazu } = await torZlecenia(db, [a.productId], a.now)
  if (odRazu) {
    try {
      return { typ: 'wynik', wynik: await sprawdzProdukt(db, a.productId, { actorId, zrodlo, odczyt: odRazu.odczyt, ...(a.now ? { now: a.now } : {}) }) }
    } catch (e) {
      if (e instanceof TowarUzupelnionyError) return { typ: 'blad', komunikat: e.message }
      throw e
    }
  }
  const r = await zlecZadanie(db, c, a.userId, (tx) => tx.auditLog.create({ data: { entity: TOWAR_UZUPELNIONY_PRODUKT, entityId: a.productId, actorId, after: { etap: 'ZLECONE', zrodlo } } }))
  return { typ: r }
}

function celZadania(payload: Prisma.JsonValue): Cel & { userId: string } {
  const p = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {}
  const s = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : '')
  const userId = s('userId')
  const zle = () => new NonRetryableError(`${TOWAR_UZUPELNIONY_JOB}: złe dane zadania`)
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(userId)) throw zle()
  const cel = s('cel') || 'ZAMOWIENIE' // zadania sprzed stanowiska i listy Braki nie miały pola `cel`
  if (cel === 'PRODUKT') {
    if (!ID_RE.test(s('productId'))) throw zle()
    return { cel, productId: s('productId'), userId }
  }
  if (!ID_RE.test(s('orderId'))) throw zle()
  if (cel === 'STANOWISKO') {
    if (!ID_RE.test(s('drillId'))) throw zle()
    return { cel, orderId: s('orderId'), drillId: s('drillId'), userId }
  }
  if (cel !== 'ZAMOWIENIE') throw zle()
  return { cel, orderId: s('orderId'), userId }
}

/**
 * Handler zadania workera: odczyt stanu ze źródła (dzierżawa, pauza i hamulec kolejki wFirmy), dalej jak w miejscu
 * zlecenia (przydział zamówieniu, przydział produktu, „Jednak jest w paczce” na stanowisku), wynik w historii. Zajęta
 * kolejka → ponowienie; przy ostatniej próbie wynik BLAD zamiast cichego końca, żeby strona przestała czekać. Brak
 * kluczy wFirmy = wynik BLAD bez wywołania.
 */
export async function zadanieTowarUzupelniony(
  db: PrismaClient,
  payload: Prisma.JsonValue,
  ctx: { secrets: SecretSource; job?: { attempts: number; maxAttempts: number }; czytnik?: (db: PrismaClient) => Promise<OdczytStanowWfirma | null>; now?: Date },
): Promise<void> {
  const c = celZadania(payload)
  const actorId = `user:${c.userId}`
  const zrodlo = await zrodloStanu(db)
  let odczyt: Odczyt = null
  if (zrodlo === 'WFIRMA') {
    const reader = await (ctx.czytnik ?? ((d) => czytnikWfirmy(d, ctx.secrets)))(db)
    odczyt = reader
      ? (ids) => odczytStanowNaZadanie(db, reader, ids, { actorId, ...(ctx.now ? { now: ctx.now } : {}) })
      : async () => ({ ok: false, powod: 'KONFIGURACJA', komunikat: 'Firma nie ma kluczy wFirmy: stanu nie da się odczytać.' })
  }
  const opts = { actorId, zrodlo, odczyt, ...(ctx.now ? { now: ctx.now } : {}) }
  const bladWyniku = async (komunikat: string) => {
    if (c.cel === 'PRODUKT') {
      await db.auditLog.create({ data: { entity: TOWAR_UZUPELNIONY_PRODUKT, entityId: c.productId, actorId, after: { etap: 'WYNIK', wynik: 'BLAD', zrodlo, productId: c.productId, komunikat } } })
    } else {
      const miejsce = c.cel === 'STANOWISKO' ? { miejsce: 'STANOWISKO' } : {}
      await db.orderEvent.create({ data: { orderId: c.orderId, kind: TOWAR_UZUPELNIONY, actorId, data: { etap: 'WYNIK', wynik: 'BLAD', zrodlo, pozycje: [], komunikat, ...miejsce } } })
    }
  }
  try {
    if (c.cel === 'PRODUKT') await sprawdzProdukt(db, c.productId, opts)
    else if (c.cel === 'STANOWISKO') await sprawdzNaStanowisku(db, { drillId: c.drillId, userId: c.userId }, opts)
    else await sprawdzBrakiZamowienia(db, c.orderId, opts)
  } catch (e) {
    if (e instanceof TowarUzupelnionyError) throw new NonRetryableError(`${TOWAR_UZUPELNIONY_JOB}: ${e.message}`)
    if (e instanceof BladStanowiska) {
      // okno pakowania zamknięte w międzyczasie (spakowane, przejęte): wynik dla stanowiska, bez ponawiania
      await bladWyniku(`${e.message}. Otwórz zamówienie jeszcze raz.`)
      return
    }
    if (e instanceof KolejkaZajetaError) {
      const ostatnia = !ctx.job || ctx.job.attempts >= ctx.job.maxAttempts
      if (!ostatnia) throw e
      await bladWyniku('Kolejka wFirmy była cały czas zajęta. Kliknij jeszcze raz za kilka minut.')
      return
    }
    // nieoczekiwany błąd: wynik dla strony (bez szczegółów technicznych), szczegół w Job.lastError
    await bladWyniku('Sprawdzenie przerwał błąd systemu. Spróbuj jeszcze raz; jeśli się powtórzy, zgłoś to.')
    throw new NonRetryableError(`${TOWAR_UZUPELNIONY_JOB}: ${e instanceof Error ? e.message : String(e)}`)
  }
}

async function czytnikWfirmy(db: PrismaClient, secrets: SecretSource): Promise<WfirmaStockReader | null> {
  const wf = await resolveSecrets(db, WFIRMA_KEYS, secrets)
  if (!WFIRMA_KEYS.every((k) => wf[k])) return null
  return new WfirmaStockReader(
    new WfirmaReadOnly({ accessKey: wf['WFIRMA_ACCESS_KEY']!, secretKey: wf['WFIRMA_SECRET_KEY']!, appKey: wf['WFIRMA_APP_KEY']!, companyId: wf['WFIRMA_COMPANY_ID']! }),
  )
}

/** Wynik sprawdzenia widoczny w ramce braków (i przy produkcie na liście Braki) tyle czasu; potem tylko w historii. */
export const WYNIK_NA_KARCIE_MS = 12 * 3600_000

export interface StanSprawdzenia {
  /** zlecone i jeszcze bez wyniku (strona odświeża się sama) */
  trwa: boolean
  kiedy: Date
  wynik: RodzajWyniku | null
  wnioski: string[]
}

const NIE_DALO_WYNIKU = 'Sprawdzenie nie dało wyniku w ciągu 5 minut. Kliknij jeszcze raz.'

/** Ostatnie „Towar uzupełniony” zamówienia dla ramki braków na karcie (null = nikt jeszcze nie klikał). */
export async function stanSprawdzenia(db: PrismaClient, orderId: string, now = new Date()): Promise<StanSprawdzenia | null> {
  const e = await db.orderEvent.findFirst({ where: { orderId, kind: TOWAR_UZUPELNIONY }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { createdAt: true, data: true } })
  if (!e || now.getTime() - e.createdAt.getTime() > WYNIK_NA_KARCIE_MS) return null
  if (etapZdarzenia(e.data) === 'ZLECONE') {
    const trwa = now.getTime() - e.createdAt.getTime() < ZLECENIE_WAZNE_MS
    return { trwa, kiedy: e.createdAt, wynik: null, wnioski: trwa ? [] : [NIE_DALO_WYNIKU] }
  }
  // starszy wynik (stan od tamtej pory mógł się zmienić) zostaje tylko w historii (warunek wyżej)
  const d = (e.data ?? {}) as { wynik?: RodzajWyniku }
  return { trwa: false, kiedy: e.createdAt, wynik: d.wynik ?? null, wnioski: wnioskiTowaru(e.data) }
}

/** Ostatnie „Towar uzupełniony” produktów z listy Braki (productId → stan); produkty bez kliknięcia pominięte. */
export async function stanSprawdzeniaProduktow(db: PrismaClient, productIds: string[], now = new Date()): Promise<Map<string, StanSprawdzenia>> {
  const out = new Map<string, StanSprawdzenia>()
  if (!productIds.length) return out
  const rows = await db.auditLog.findMany({
    where: { entity: TOWAR_UZUPELNIONY_PRODUKT, entityId: { in: productIds.slice(0, 200) }, createdAt: { gt: new Date(now.getTime() - WYNIK_NA_KARCIE_MS) } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { entityId: true, createdAt: true, after: true },
  })
  for (const r of rows) {
    if (out.has(r.entityId)) continue
    if (etapZdarzenia(r.after) === 'ZLECONE') {
      const trwa = now.getTime() - r.createdAt.getTime() < ZLECENIE_WAZNE_MS
      out.set(r.entityId, { trwa, kiedy: r.createdAt, wynik: null, wnioski: trwa ? [] : [NIE_DALO_WYNIKU] })
    } else out.set(r.entityId, { trwa: false, kiedy: r.createdAt, wynik: null, wnioski: wnioskiProduktu(r.after) })
  }
  return out
}
