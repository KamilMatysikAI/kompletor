// Automat „dosyłka przedsprzedaży”: w trybie „SPLIT” pozycje czekające na towar z przedsprzedaży przechodzą
// do jednej paczki dosyłki, a reszta zamówienia może iść do pakowania. Tryb konta (praca/cień) sprawdza wywołujący.
import type { Order } from '@prisma/client'
import { kosztWysylkiZamowienia, pozycjeZamowienia, rabatLiczonyNaDokumencie } from '../dokumenty/pozycje'
import { rabatMaksProcent } from '../dokumenty/ustawienia'
import { slowniki } from '../ksef/szkice'
import { lockOrderById, ShortageActionError, shipLaterInTx } from './brakuje'
import { dokumentSprzedazy } from './dokument-sprzedazy'
import { fakturaZBl } from './faktura-bl'
import { flagsOf, trybPrzedsprzedazy, trybPrzedsprzedazyFirmy, type Flags, type TrybPrzedsprzedazy } from './rezerwacja'
import { runTx, type Db, type Tx } from './stan'
import { czyZamiennik } from './zamiana'
import type { Ctx } from './zamowienia'

export type WynikDosylkiPrzedsprzedazy =
  | { wynik: 'PODZIELONE'; childOrderId: string; units: number }
  | { wynik: 'CZEKA'; powod: string }
  | { wynik: 'BEZ_ZMIAN' }

export const AKTOR_PRZEDSPRZEDAZY = 'system:przedsprzedaz'

const BEZ_ZMIAN = { wynik: 'BEZ_ZMIAN' } as const

/** Odmowa „Dośle później” zamieniona na powód czekania (wycofuje transakcję podziału). */
class OdmowaDosylki extends Error {}

/** Zapis powodu we flagach tylko przy zmianie; `null` usuwa pole. */
async function ustawPowod(tx: Tx, order: Pick<Order, 'id' | 'flags'>, powod: string | null): Promise<void> {
  const { przedsprzedazPowod: obecny, ...reszta } = flagsOf(order)
  if ((obecny ?? null) === powod) return
  const flags: Flags = powod === null ? reszta : { ...reszta, przedsprzedazPowod: powod }
  await tx.order.update({ where: { id: order.id }, data: { flags: flags as object } })
}

export const RABAT_NA_DOKUMENCIE = 'Zamówienie z rabatem na całość liczonym na fakturze czeka w całości: po podziale obie faktury trzeba by wystawić ręcznie.'

/** Ta sama reguła co faktura (`rabatLiczonyNaDokumencie`, sufit rabatu firmy): ceny pozycji sprzed rabatu na całość. */
async function rabatNaDokumencie(tx: Tx, orderId: string): Promise<boolean> {
  const o = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true } })
  const sl = await slowniki(tx, [o])
  const org = await tx.organization.findFirst({ select: { settings: true } })
  return rabatLiczonyNaDokumencie({ totalGross: Number(o.totalGross), kosztWysylki: kosztWysylkiZamowienia(o), pozycje: pozycjeZamowienia(o, sl.products, sl.offers), rabatMaksProcent: rabatMaksProcent(org?.settings) })
}

/** Powód, dla którego zamówienie w trybie „SPLIT” czeka w całości; null = można wydzielić dosyłkę. */
async function powodCzekania(tx: Tx, order: Order, liniePresale: string[]): Promise<string | null> {
  if (order.status !== 'NOWE' && order.status !== 'DO_REALIZACJI') return 'Zamówienie jest już w zbieraniu albo pakowaniu.'
  if (order.paymentState !== 'PAID') return order.paymentState === 'COD' ? 'Zamówienie za pobraniem czeka w całości.' : 'Zamówienie nie jest jeszcze opłacone.'
  if (order.channel === 'EMPIK') return 'Zamówienia z Empiku czekają w całości.'
  // paczka dodatkowa nie idzie przez Wysyłam z Allegro (lib/wysylka/zmiana-sposobu.ts)
  if (order.carrier === 'ALLEGRO' || order.shippingModule === 'WYSYLAM_Z_ALLEGRO') return 'Zamówienie z wysyłką Allegro czeka w całości: drugiej paczki nie da się nadać przez Wysyłam z Allegro.'
  // dokument sprzedaży (wystawiony albo w toku) obejmuje całe zamówienie: dosyłka dostałaby drugi dokument na ten sam
  // towar. Ta sama blokada co ręczny podział (`splitOrder`), pod blokadą szkiców KSeF
  const dok = await dokumentSprzedazy(tx, [order.id], { podBlokada: true })
  if (dok && dok !== 'BL') return 'Zamówienie ma już dokument sprzedaży: dosyłki nie da się zafakturować osobno.'
  if (dok === 'BL' || (await fakturaZBl(tx, order))) return 'Zamówienie ma fakturę spoza systemu, dosyłki nie da się zafakturować osobno.'
  if ((await tx.reservation.count({ where: { orderId: order.id, state: 'ACTIVE' } })) === 0) return 'Nie ma czego wysłać od razu: całe zamówienie czeka na towar.'
  // zwykły brak tylko na pozycjach spoza dosyłki: zestaw ze składnikiem w przedsprzedaży idzie do dosyłki w całości,
  // także z brakiem zwykłego składnika
  if ((await tx.shortage.count({ where: { orderId: order.id, presale: false, state: 'OPEN', orderLineId: { notIn: liniePresale } } })) > 0)
    return 'Zamówienie ma też zwykły brak towaru: najpierw decyzja o braku.'
  const linie = await tx.orderLine.findMany({ where: { id: { in: liniePresale } }, select: { externalLineId: true } })
  if (linie.some((l) => czyZamiennik(l.externalLineId))) return 'Pozycja z zamiany nie może iść dosyłką.'
  // rabat na całe zamówienie liczony dopiero na dokumencie (na końcu, najdroższe sprawdzenie): po podziale faktura
  // głównego (`paczkiDodatkowe`) i dosyłki (`rabatMatkiNaDokumencie`) staje z `rabat-niepewny-podzial`, a bez podziału
  // faktura idzie sama
  if (await rabatNaDokumencie(tx, order.id)) return RABAT_NA_DOKUMENCIE
  return null
}

/**
 * Wydziela dosyłkę towaru z przedsprzedaży (tryb „SPLIT”): jedno podzamówienie dla wszystkich pozycji z otwartym
 * brakiem przedsprzedaży. Idempotentne: po podziale braki są już „Dośle później”, więc kolejne wywołanie nic nie zmienia.
 */
export async function dosylkaPrzedsprzedazy(db: Db, orderId: string, ctx: Ctx = {}): Promise<WynikDosylkiPrzedsprzedazy> {
  let odmowa: string
  try {
    return await runTx(db, async (tx): Promise<WynikDosylkiPrzedsprzedazy> => {
      const order = await lockOrderById(tx, orderId)
      if (order.parentOrderId !== null) return BEZ_ZMIAN
      if (order.status === 'ANULOWANE' || order.status === 'WYSLANE' || order.status === 'ODEBRANE') return BEZ_ZMIAN
      const braki = await tx.shortage.findMany({ where: { orderId, presale: true, state: 'OPEN' }, select: { orderLineId: true } })
      if (!braki.length || (await trybPrzedsprzedazy(tx, order)) !== 'SPLIT') {
        await ustawPowod(tx, order, null) // nieaktualny powód nie wisi na zamówieniu
        return BEZ_ZMIAN
      }
      const liniePresale = [...new Set(braki.map((b) => b.orderLineId))]
      // decyzje obsługi wygrywają z automatem: „wyślij resztę” = pozycja nie idzie do dosyłki, „poczekaj” = całość czeka
      const decyzje = await tx.shortageDecision.findMany({ where: { orderLineId: { in: liniePresale }, dryRun: false }, select: { orderLineId: true, action: true } })
      const wyslijReszte = new Set(decyzje.filter((d) => d.action === 'WYSLIJ_RESZTE').map((d) => d.orderLineId))
      const linie = liniePresale.filter((l) => !wyslijReszte.has(l))
      if (!linie.length) {
        await ustawPowod(tx, order, null)
        return BEZ_ZMIAN
      }
      if (decyzje.some((d) => d.action === 'POCZEKAJ' && linie.includes(d.orderLineId))) {
        const powod = 'Na pozycji jest decyzja „poczekaj”: zamówienie czeka w całości.'
        await ustawPowod(tx, order, powod)
        return { wynik: 'CZEKA', powod }
      }
      const powod = await powodCzekania(tx, order, liniePresale)
      if (powod) {
        await ustawPowod(tx, order, powod)
        return { wynik: 'CZEKA', powod }
      }
      let r: Awaited<ReturnType<typeof shipLaterInTx>>
      try {
        r = await shipLaterInTx(tx, linie, { ...ctx, actorId: AKTOR_PRZEDSPRZEDAZY }, { actorId: AKTOR_PRZEDSPRZEDAZY })
      } catch (e) {
        // tylko odmowy z „Dośle później” (komunikat dla obsługi); błędy bazy idą dalej
        if (e instanceof ShortageActionError || (e instanceof Error && e.constructor === Error)) throw new OdmowaDosylki(e.message)
        throw e
      }
      await ustawPowod(tx, await tx.order.findUniqueOrThrow({ where: { id: orderId } }), null)
      await tx.orderEvent.create({ data: { orderId, kind: 'PRZEDSPRZEDAZ_DOSYLKA', actorId: AKTOR_PRZEDSPRZEDAZY, data: { childOrderId: r.childOrderId, units: r.units } } })
      return { wynik: 'PODZIELONE', childOrderId: r.childOrderId, units: r.units }
    })
  } catch (e) {
    if (!(e instanceof OdmowaDosylki)) throw e
    odmowa = e.message
  }
  // transakcja podziału wycofana: powód zapisujemy osobno, ale tylko gdy stan się w międzyczasie nie zmienił
  // (dalej otwarty brak z przedsprzedaży i tryb „SPLIT”)
  const zapisany = await runTx(db, async (tx): Promise<boolean> => {
    const order = await lockOrderById(tx, orderId)
    if ((await tx.shortage.count({ where: { orderId, presale: true, state: 'OPEN' } })) === 0) return false
    if ((await trybPrzedsprzedazy(tx, order)) !== 'SPLIT') return false
    await ustawPowod(tx, order, odmowa)
    return true
  })
  return zapisany ? { wynik: 'CZEKA', powod: odmowa } : BEZ_ZMIAN
}

/** Zamówienia czekające z zapisanym powodem sprawdzamy ponownie co tyle minut (nowe: przy każdym przebiegu). */
const PONOWNE_SPRAWDZENIE_MIN = 10

/**
 * Najwyżej tyle wywołań `dosylkaPrzedsprzedazy` (każde to osobna transakcja) w jednym przebiegu workera, żeby przy
 * setkach czekających zamówień przebieg nie dławił przydziału; reszta czeka na następny przebieg.
 */
const LIMIT_NA_PRZEBIEG = 200

/**
 * Przebieg workera: zamówienia główne przed zbieraniem z otwartym brakiem z przedsprzedaży, w trybie „SPLIT”, z konta
 * w PRACY → `dosylkaPrzedsprzedazy`. Wyzwalaczem jest stan w bazie, nie zdarzenie: przyjęcie zamówienia, wpłata i zmiana
 * trybu na karcie nie muszą niczego zgłaszać, a pominięty przebieg nadrabia następny. Firma bez przedsprzedaży: jedno
 * zapytanie bez wyników. Zamówienie, które już ma powód czekania (pobranie, brak wpłaty), wraca do sprawdzenia co
 * `PONOWNE_SPRAWDZENIE_MIN` minut (`ctx.wszystkie` = od razu). Błąd jednego zamówienia nie zatrzymuje pozostałych.
 */
export async function przebiegDosylekPrzedsprzedazy(
  db: Db,
  ctx: Ctx & { wszystkie?: boolean } = {},
): Promise<{ sprawdzone: number; podzielone: number; czeka: number; bledy: number }> {
  const now = ctx.now ?? new Date()
  const wynik = { sprawdzone: 0, podzielone: 0, czeka: 0, bledy: 0 }
  const braki = await db.shortage.findMany({
    where: { presale: true, state: 'OPEN', order: { parentOrderId: null, status: { in: ['NOWE', 'DO_REALIZACJI'] } } },
    distinct: ['orderId'],
    select: { orderId: true, order: { select: { flags: true, channel: true, channelAccountId: true } } },
    orderBy: { orderId: 'asc' },
  })
  if (!braki.length) return wynik
  const trybFirmy = await trybPrzedsprzedazyFirmy(db)
  const wPracy = new Set(
    (await db.channelConfig.findMany({ where: { statusMode: 'PRACA' }, select: { channel: true, channelAccountId: true } })).map((k) => `${k.channel}/${k.channelAccountId}`),
  )
  const ponowne = ctx.wszystkie || now.getUTCMinutes() % PONOWNE_SPRAWDZENIE_MIN === 0
  // najpierw zamówienia bez powodu (nowe, po zmianie), potem (tylko w oknie) te, które już czekają z powodem
  // Obie grupy przesuwane o limit z każdym przebiegiem (bez powodu) i z każdym oknem (z powodem): przy ponad
  // `LIMIT_NA_PRZEBIEG` czekających kolejne przebiegi biorą kolejne zamówienia, a nie w kółko te same z początku listy.
  const obrot = <T>(lista: T[], krok: number): T[] => {
    if (lista.length <= LIMIT_NA_PRZEBIEG) return lista
    const start = (krok * LIMIT_NA_PRZEBIEG) % lista.length
    return [...lista.slice(start), ...lista.slice(0, start)]
  }
  const bezPowodu = obrot(braki.filter((b) => !flagsOf(b.order).przedsprzedazPowod), Math.floor(now.getTime() / 30_000))
  const zPowodem = ponowne ? obrot(braki.filter((b) => flagsOf(b.order).przedsprzedazPowod), Math.floor(now.getTime() / (PONOWNE_SPRAWDZENIE_MIN * 60_000))) : []
  const kolejka = [...bezPowodu, ...zPowodem]
  for (const b of kolejka) {
    if (wynik.sprawdzone >= LIMIT_NA_PRZEBIEG) break // reszta w następnym przebiegu
    if (!wPracy.has(`${b.order.channel}/${b.order.channelAccountId}`)) continue
    if ((await trybPrzedsprzedazy(db, b.order, trybFirmy)) !== 'SPLIT') continue
    wynik.sprawdzone++
    try {
      const r = await dosylkaPrzedsprzedazy(db, b.orderId, { now })
      if (r.wynik === 'PODZIELONE') wynik.podzielone++
      if (r.wynik === 'CZEKA') wynik.czeka++
    } catch (e) {
      wynik.bledy++
      console.error(`[przedsprzedaz-dosylka] ${b.orderId}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return wynik
}

/** Rodzaj zdarzenia w historii: osoba zmieniła tryb przedsprzedaży zamówienia na karcie. */
export const PRZEDSPRZEDAZ_TRYB = 'PRZEDSPRZEDAZ_TRYB'

export type WynikZmianyTrybu = WynikDosylkiPrzedsprzedazy & { zmiana: boolean; tryb: TrybPrzedsprzedazy }

/**
 * Zmiana trybu przedsprzedaży jednego zamówienia (karta zamówienia): flaga `przedsprzedazTryb` wygrywa z ustawieniem
 * firmy. Tylko zamówienie główne przed zbieraniem z otwartym brakiem z przedsprzedaży; inaczej `ShortageActionError`.
 * Ten sam tryb zapisany już na zamówieniu = bez zmian (bez zdarzenia). Przy „SPLIT” od razu próba wydzielenia dosyłki
 * (osobna transakcja `dosylkaPrzedsprzedazy`; gdy się nie da, powód czekania trafia do flag). Tryb konta (praca/cień)
 * sprawdza wywołujący.
 */
export async function ustawTrybPrzedsprzedazy(db: Db, orderId: string, tryb: TrybPrzedsprzedazy, ctx: Ctx & { actorId: string }): Promise<WynikZmianyTrybu> {
  if (tryb !== 'WAIT_ALL' && tryb !== 'SPLIT') throw new ShortageActionError('Nieznany tryb przedsprzedaży.')
  const zmiana = await runTx(db, async (tx): Promise<boolean> => {
    const order = await lockOrderById(tx, orderId)
    if (order.parentOrderId !== null) throw new ShortageActionError('To jest dosyłka: tryb przedsprzedaży ustawia się na zamówieniu głównym.')
    if (order.status !== 'NOWE' && order.status !== 'DO_REALIZACJI') throw new ShortageActionError('Zamówienie jest już w zbieraniu albo dalej: trybu przedsprzedaży nie można zmienić.')
    if ((await tx.shortage.count({ where: { orderId, presale: true, state: 'OPEN' } })) === 0) throw new ShortageActionError('Zamówienie nie czeka na towar z przedsprzedaży.')
    const obecne = flagsOf(order)
    if (obecne.przedsprzedazTryb === tryb) return false
    const flags: Flags = { ...obecne, przedsprzedazTryb: tryb }
    if (tryb === 'WAIT_ALL') delete flags.przedsprzedazPowod // całe zamówienie czeka: powód z trybu „SPLIT” już nie dotyczy
    await tx.order.update({ where: { id: orderId }, data: { flags: flags as object } })
    await tx.orderEvent.create({ data: { orderId, kind: PRZEDSPRZEDAZ_TRYB, actorId: ctx.actorId, ...(ctx.now ? { createdAt: ctx.now } : {}), data: { tryb } } })
    return true
  })
  if (!zmiana) return { ...BEZ_ZMIAN, zmiana: false, tryb }
  if (tryb === 'WAIT_ALL') return { ...BEZ_ZMIAN, zmiana: true, tryb }
  return { ...(await dosylkaPrzedsprzedazy(db, orderId, ctx)), zmiana: true, tryb }
}
