// Zwroty klientów zgłoszone w kanale: Allegro `customer-returns` → zwrot w statusie „Nowe”
// powiązany z zamówieniem. Tylko odczyt z kanału, bez zapisu do Allegro. Bez danych kupującego (adapter ich nie oddaje).
//
// Każdy zwrot osobno (try/catch per element): zły zwrot nie zatrzymuje reszty. Idempotentnie: numer zwrotu kanału jest
// unikalny w firmie (`Return.source` + `externalId`), a `createReturn` przy tym samym numerze oddaje istniejący zwrot.
// Bez kursora w bazie: każdy przebieg czyta zwroty z ostatnich `OKNO_DNI` dni (zwroty Allegro mieszczą się w tym oknie,
// powtórki odsiewa numer). Zwrot do zamówienia w Kompletorze, którego nie da się założyć (towar jeszcze nie wydany,
// oferta bez pozycji), dostaje alert z kluczem `zwrot-kanalu:<konto>:<numer>` (jeden na zwrot) na koncie w trybie
// Aktywny. Zwroty do zamówień, których w Kompletorze nie ma (np. sprzed przejścia), dają jeden zbiorczy alert na konto
// z liczbą i numerami zwrotów, aktualizowany co przebieg i zamykany, gdy takich zwrotów w oknie już nie ma. Zwrotów już
// zakończonych w kanale (statusy końcowe Allegro) nie zakładamy: towar i pieniądze rozliczono poza Kompletorem, a jako
// „Nowe” zaśmiecałyby listę magazynu; zwrot w toku zakłada się normalnie w pierwszym odczycie, który go widzi.
// Na koncie w podglądzie tylko licznik w logu (zwroty prowadzi tam dotychczasowy system).
import type { PrismaClient } from '@prisma/client'
import { createAccountAdapter, loadChannelAccounts, type ChannelAccountSettings } from '../adaptery/konta'
import { AdapterError, type ChannelReturn, hasReturnReader, type ReturnReader } from '../adaptery/kontrakt'
import { AdapterConfigError } from '../adaptery/rejestr'
import { wstrzymaneDo, zakonczBladTrwaly, zapiszBladTrwaly } from '../integracje/wstrzymanie-po-bledzie'
import type { AdapterRegistry } from '../adaptery/rejestr'
import type { SecretSource } from '../sekrety'
import { createReturn, ReturnError, type ReturnItem } from '../rdzen/zwroty'
import { alert } from '../rdzen/stan'
import { AKTOR_ZWROTOW_KANALU, powodZAllegro } from './statusy'

export const OKNO_DNI = 30
export const ALERT_ZWROTY_KANALU_BLAD = 'ZWROTY_KANALU_BLAD'
export const ALERT_ZWROTY_BEZ_ZAMOWIENIA = 'ZWROTY_KANALU_BEZ_ZAMOWIENIA'
/** Statusy zwrotu Allegro, w których sprawa jest zamknięta po stronie Allegro (specyfikacja `customer-returns`). */
export const STATUSY_KONCOWE_ALLEGRO: ReadonlySet<string> = new Set(['FINISHED', 'FINISHED_APT', 'REJECTED', 'COMMISSION_REFUND_CLAIMED', 'COMMISSION_REFUNDED'])
const kluczBledu = (konto: string) => `zwroty-kanalu-blad:${konto}`
const kluczBezZamowienia = (konto: string) => `zwroty-kanalu-bez-zamowienia:${konto}`
/** Najwyżej tyle numerów zwrotów w treści zbiorczego alertu (reszta jako liczba). */
const NUMERY_W_ALERCIE = 10
/** błąd, którego powtórka za kwadrans nic nie zmieni (uprawnienia, konto, odrzucony typ treści) */
const czyTrwaly = (e: unknown) => e instanceof AdapterConfigError || (e instanceof AdapterError && e.kind === 'TRWALY')
const MAKS_STRON = 20

export interface StatystykiZwrotowKanalu {
  przeczytane: number
  nowe: number
  juzByly: number
  pominiete: number
  nieczytelne: number
  /** zakończone już w kanale, nie zakładane */
  zakonczoneWKanale: number
}

type Db = PrismaClient

/** Zwrot kanału → pozycje zwrotu u nas (sztuki oferty → jednostka bazowa pozycji zamówienia) albo powód odmowy. */
async function pozycjeZwrotu(db: Db, orderId: string, z: ChannelReturn): Promise<{ items: ReturnItem[] } | { blad: string }> {
  const lines = await db.orderLine.findMany({ where: { orderId, removed: false }, select: { id: true, offerId: true, qty: true, qtyChannel: true } })
  const items: ReturnItem[] = []
  for (const l of z.lines) {
    const ol = lines.find((x) => x.offerId === l.offerId)
    if (!ol) return { blad: `oferta ${l.offerId} nie ma pozycji w zamówieniu` }
    // ilość bazowa na sztukę oferty z pozycji zamówienia (paczka 3 szt. = 3; zestaw = liczba zestawów na sztukę)
    const naSztuke = ol.qtyChannel ? ol.qty / ol.qtyChannel : 1
    const qty = l.qty * naSztuke
    if (!Number.isInteger(qty) || qty <= 0) return { blad: `oferta ${l.offerId}: ilości ${l.qty} nie da się przeliczyć na pozycję zamówienia` }
    items.push({ orderLineId: ol.id, qty })
  }
  return { items }
}

/** Zwroty z jednej strony kanału: każdy osobno, bez przerywania reszty. */
export async function przyjmijZwrotyKanalu(db: Db, acc: Pick<ChannelAccountSettings, 'channel' | 'channelAccountId'>, zwroty: readonly ChannelReturn[], opts: { praca: boolean; now?: Date; bezZamowienia?: string[] }): Promise<StatystykiZwrotowKanalu> {
  const s: StatystykiZwrotowKanalu = { przeczytane: zwroty.length, nowe: 0, juzByly: 0, pominiete: 0, nieczytelne: 0, zakonczoneWKanale: 0 }
  for (const z of zwroty) {
    const klucz = `zwrot-kanalu:${acc.channelAccountId}:${z.externalId}`
    try {
      if (await db.return.findFirst({ where: { source: 'ALLEGRO', externalId: z.externalId }, select: { id: true } })) {
        s.juzByly++
        continue
      }
      if (z.status && STATUSY_KONCOWE_ALLEGRO.has(z.status)) {
        s.zakonczoneWKanale++
        continue
      }
      const o = await db.order.findFirst({ where: { channel: acc.channel, channelAccountId: acc.channelAccountId, externalId: z.orderExternalId, parentOrderId: null }, select: { id: true } })
      if (!o) {
        s.pominiete++
        opts.bezZamowienia?.push(z.externalId) // zbiorczy alert na konto po całym odczycie (wczytajZwroty)
        continue
      }
      const p = await pozycjeZwrotu(db, o.id, z)
      if ('blad' in p) {
        s.pominiete++
        if (opts.praca) await alert(db, 'ZWROT_KANALU', o.id, `Zwrot ${z.externalId} z kanału: ${p.blad}. Załóż zwrot ręcznie (Zwroty → Stwórz zwrot)`, klucz)
        continue
      }
      await createReturn(db, o.id, p.items, { reason: powodZAllegro(z.lines[0]?.reasonType), zrodlo: { source: 'ALLEGRO', externalId: z.externalId }, actorId: AKTOR_ZWROTOW_KANALU, ...(opts.now ? { now: opts.now } : {}) })
      s.nowe++
    } catch (e) {
      s.pominiete++
      if (!(e instanceof ReturnError)) console.error(`[zwroty-kanalu] konto ${acc.channelAccountId}, zwrot ${z.externalId}: ${e instanceof Error ? e.message : String(e)}`)
      if (opts.praca) await alert(db, 'ZWROT_KANALU', z.orderExternalId, `Zwrot ${z.externalId} z kanału nie został założony: ${e instanceof ReturnError ? e.message : 'błąd zapisu'}`.slice(0, 900), klucz).catch(() => {})
    }
  }
  return s
}

/** Wszystkie strony zwrotów jednego czytnika od `od`; na koncie Aktywnym zbiorczy alert o zwrotach spoza Kompletora. */
export async function wczytajZwroty(db: Db, acc: Pick<ChannelAccountSettings, 'channel' | 'channelAccountId'>, reader: ReturnReader, opts: { praca: boolean; od: Date; now?: Date }): Promise<StatystykiZwrotowKanalu> {
  const suma: StatystykiZwrotowKanalu = { przeczytane: 0, nowe: 0, juzByly: 0, pominiete: 0, nieczytelne: 0, zakonczoneWKanale: 0 }
  const bezZamowienia: string[] = []
  let kursor: string | null = null
  let calosc = false
  for (let i = 0; i < MAKS_STRON; i++) {
    const strona = await reader.listCustomerReturns(opts.od, kursor)
    const s = await przyjmijZwrotyKanalu(db, acc, strona.items, { ...opts, bezZamowienia })
    for (const k of Object.keys(suma) as (keyof StatystykiZwrotowKanalu)[]) suma[k] += s[k]
    suma.nieczytelne += strona.unreadable.length
    kursor = strona.nextCursor
    if (!kursor) {
      calosc = true
      break
    }
  }
  if (opts.praca) {
    try {
      await alertBezZamowienia(db, acc, bezZamowienia, { calosc, now: opts.now ?? new Date() })
    } catch (e) {
      console.error(`[zwroty-kanalu] konto ${acc.channelAccountId}: zbiorczy alert nieudany (${e instanceof Error ? e.message : String(e)})`)
    }
  }
  return suma
}

/**
 * Jeden alert na konto o zwrotach do zamówień spoza Kompletora: liczba i numery zwrotów (bez danych kupujących). Treść
 * aktualizowana co przebieg; zero takich zwrotów po pełnym odczycie zamyka alert i zwalnia klucz (kolejne takie zwroty =
 * nowy alert z powiadomieniem). Odczyt ucięty limitem stron nie zamyka, bo część zwrotów mogła zostać nieprzeczytana.
 */
async function alertBezZamowienia(db: Db, acc: Pick<ChannelAccountSettings, 'channel' | 'channelAccountId'>, numery: string[], o: { calosc: boolean; now: Date }): Promise<void> {
  const konto = `${acc.channel}:${acc.channelAccountId}`
  const klucz = kluczBezZamowienia(konto)
  if (!numery.length) {
    if (o.calosc) await db.alert.updateMany({ where: { dedupeKey: klucz, closedAt: null }, data: { closedAt: o.now, dedupeKey: null } })
    return
  }
  const lista = numery.slice(0, NUMERY_W_ALERCIE).join(', ') + (numery.length > NUMERY_W_ALERCIE ? ` i ${numery.length - NUMERY_W_ALERCIE} więcej` : '')
  const tresc = `Zwroty klientów z ${acc.channel} (konto ${acc.channelAccountId}) do zamówień, których nie ma w Kompletorze (np. sprzed przejścia): ${numery.length}. Kompletor ich nie zakłada; jeśli towar wraca do magazynu, przyjmij zwrot ręcznie (Zwroty → Stwórz zwrot). Numery zwrotów: ${lista}.`
  if (!(await alert(db, ALERT_ZWROTY_BEZ_ZAMOWIENIA, konto, tresc, klucz))) {
    await db.alert.updateMany({ where: { dedupeKey: klucz, closedAt: null }, data: { message: tresc.slice(0, 2000) } })
  }
}

/**
 * Zdarzenie naprawcze (ponowne połączenie konta w panelu): zamyka wstrzymanie odczytu zwrotów tego konta, więc
 * najbliższy przebieg czyta od razu, bez czekania na koniec przerwy.
 */
export async function wznowOdczytZwrotow(db: Pick<PrismaClient, 'alert'>, konto: Pick<ChannelAccountSettings, 'channel' | 'channelAccountId'>, now: Date): Promise<boolean> {
  return zakonczBladTrwaly(db, kluczBledu(`${konto.channel}:${konto.channelAccountId}`), now)
}

/**
 * Zadanie workera: każde aktywne konto z adapterem `returns.read`; błąd konta = log, następne konto idzie dalej.
 * Błąd trwały (brak uprawnienia, odrzucone konto, HTTP 4xx) = jeden alert i wstrzymanie odczytu tego konta z rosnącym
 * odstępem (lib/integracje/wstrzymanie-po-bledzie.ts) zamiast tego samego błędu co przebieg; udany odczyt zamyka alert.
 */
export async function odczytZwrotowKanalow(db: Db, deps: { registry: AdapterRegistry; secrets: SecretSource; now?: () => Date }): Promise<Record<string, StatystykiZwrotowKanalu | { blad: string } | { wstrzymaneDo: string }>> {
  const now = deps.now ? deps.now() : new Date()
  const od = new Date(now.getTime() - OKNO_DNI * 24 * 3600_000)
  const out: Record<string, StatystykiZwrotowKanalu | { blad: string } | { wstrzymaneDo: string }> = {}
  const tryby = new Map((await db.channelConfig.findMany({ select: { channel: true, channelAccountId: true, statusMode: true } })).map((c) => [`${c.channel}:${c.channelAccountId}`, c.statusMode]))
  for (const acc of await loadChannelAccounts(db)) {
    // dziś tylko Allegro (źródło zwrotu ALLEGRO); kolejny kanał = nowe źródło w Return.source i w CHECK migracji
    if (acc.channel !== 'ALLEGRO' || !deps.registry.get(acc.adapterKey)?.manifest.capabilities.includes('returns.read')) continue
    const klucz = `${acc.channel}:${acc.channelAccountId}`
    const pauza = await wstrzymaneDo(db, kluczBledu(klucz), now)
    if (pauza) {
      out[klucz] = { wstrzymaneDo: pauza.toISOString() }
      continue
    }
    try {
      const a = await createAccountAdapter(db, deps.registry, acc, deps.secrets, deps.now ? { now: deps.now } : {})
      if (!hasReturnReader(a)) continue
      out[klucz] = await wczytajZwroty(db, acc, a, { praca: tryby.get(klucz) === 'PRACA', od, now })
      await zakonczBladTrwaly(db, kluczBledu(klucz), now)
    } catch (e) {
      const blad = e instanceof Error ? e.message.slice(0, 300) : String(e)
      out[klucz] = { blad }
      if (czyTrwaly(e)) {
        try {
          const w = await zapiszBladTrwaly(db, {
            kind: ALERT_ZWROTY_KANALU_BLAD,
            ref: klucz,
            klucz: kluczBledu(klucz),
            wiadomosc: `Zwroty klientów z ${acc.channel} (konto ${acc.channelAccountId}) nie są pobierane: ${blad}. Kompletor sam ponawia odczyt coraz rzadziej (najwyżej raz na dobę). Jeśli chodzi o uprawnienia albo połączenie, połącz konto ponownie (Ustawienia → Sprzedaż i kanały → Kanały sprzedaży → konto Allegro → „Połącz ponownie z Allegro”): odczyt wznowi się sam przy najbliższym przebiegu, a alert zamknie się po udanym odczycie.`,
            now,
          })
          out[klucz] = { blad: `${blad} (próba ${w.proba}, następna ${w.nastepnaProba.toISOString()})` }
        } catch {
          // zapis wstrzymania padł (baza): zostaje zwykły błąd w logu, następny przebieg spróbuje normalnie
        }
      }
    }
  }
  return out
}
