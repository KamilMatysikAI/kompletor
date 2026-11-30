// „Spakowano” czyta pozycje pod blokadą pakowania: gdy zamówienie zmieni się między odczytem sprzed blokady a jej
// wzięciem (punkt zatrzymania `przedBlokada`), zapis odmawia bez śladu w rezerwacjach, stanie, ruchach i fakturze.
// „Nie spakowano” w tej samej sytuacji przechodzi z pozycjami spod blokady. Dane wyłącznie testowe.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import { markMissingInTx } from '@/lib/rdzen/brakuje'
import { checkInvariants } from '@/lib/rdzen/niezmienniki'
import { advisoryLock, orderLockKey } from '@/lib/rdzen/stan'
import { beginInvoice } from '@/lib/rdzen/rozchod'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { dolozBrakDoPaczki, naPolceNieBylo, rozpoznajSkan, ZamowienieZmienione, ZMIANA_W_TRAKCIE, zakonczCwiczenie, type WynikSkanu } from '@/lib/stanowisko/cwiczenie'
import { drukujKarty } from '@/lib/stanowisko/karty'
import { gabarytyDla } from '@/lib/stanowisko/gabaryty'
import { testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'

const a = testDb()
const KTO = { userId: 'uzytkownik-testowy', nazwa: 'Magazyn Testowy' }
const gabaryt = gabarytyDla('ALLEGRO')[0]!

beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
})
afterEach(async () => {
  expect(await checkInvariants(a)).toEqual([])
})
afterAll(async () => {
  await a.$disconnect()
})

function ok(w: WynikSkanu): Extract<WynikSkanu, { typ: 'ok' }> {
  if (w.typ !== 'ok') throw new Error(`oczekiwane ok, jest: ${w.blokada.rodzaj} — ${w.blokada.komunikat}`)
  return w
}
type Linie = Parameters<typeof order>[0]
async function zamowienie(db: PrismaClient, externalId: string, lines: Linie) {
  return (await ingestOrder(db, order(lines, { externalId, createdAtChannel: new Date(), channel: 'ALLEGRO' }))).orderId!
}
const praca = () => a.channelConfig.updateMany({ where: { channel: 'ALLEGRO' }, data: { statusMode: 'PRACA' } })

/**
 * Zamówienie w PRACY: towar A × 2 przy stanie 1 (otwarty brak 1 szt. z przydziału, ramka „Brakuje”) i towar B × 1,
 * otwarte na stanowisku po wydruku.
 */
async function zBrakiem() {
  await praca()
  const p1 = await product(a, 'HERB-1', 1)
  const p2 = await product(a, 'KUBEK', 5)
  const id = await zamowienie(a, '9401', [{ productId: p1, qty: 2 }, { productId: p2, qty: 1 }])
  const { wydruki } = await drukujKarty(a, [id], KTO)
  const w = ok(await rozpoznajSkan(a, wydruki[0]!.kod, KTO))
  const kl = (p: string) => w.zamowienie.pozycje.find((x) => x.productId === p)!.klucz
  const linia = w.zamowienie.brakujace.find((b) => b.klucz.endsWith(`:${p1}`))!.orderLineId
  expect(w.zamowienie.pozycje.find((x) => x.productId === p1)!.ilosc).toBe(1)
  return { id, p1, p2, drillId: w.cwiczenie.drillId, kl1: kl(p1), kl2: kl(p2), linia }
}

/** Dostawa jednej sztuki i dołożenie braku do paczki tak, jak robi to w tle „Towar uzupełniony” (worker). */
async function dolozenieWTle(p1: string, drillId: string, linia: string) {
  await a.stock.updateMany({ where: { productId: p1 }, data: { physical: { increment: 1 }, wfirmaCount: { increment: 1 } } })
  const r = await dolozBrakDoPaczki(a, { drillId, orderLineId: linia, userId: 'worker-testowy' })
  expect(r.units).toBe(1)
}

/** Ślad zapisu „Spakowano”: wynik okna, status, rezerwacje, stan, ruchy, zdarzenia do wysłania (faktura), alerty. */
async function slad(id: string, drillId: string) {
  const [okno, o, rez, stany, ruchy, oczekujace, outbox, alerty] = await Promise.all([
    a.packDrill.findUniqueOrThrow({ where: { id: drillId }, select: { outcome: true, lines: true } }),
    a.order.findUniqueOrThrow({ where: { id }, select: { status: true } }),
    a.reservation.findMany({ where: { orderId: id }, select: { productId: true, state: true, qtyBase: true }, orderBy: [{ productId: 'asc' }, { state: 'asc' }] }),
    a.stock.findMany({ select: { productId: true, physical: true, reserved: true }, orderBy: { productId: 'asc' } }),
    a.stockMovement.count(),
    a.pendingMovement.count(),
    a.outboxEvent.count(),
    a.alert.count(),
  ])
  return { okno, status: o.status, rez, stany, ruchy, oczekujace, outbox, alerty }
}

describe('„Spakowano” przy zmianie zamówienia w trakcie zapisu', () => {
  it('dołożenie pozycji między odczytem a blokadą: odmowa bez zapisu, potem spakowanie z pełną ilością', async () => {
    const { id, p1, drillId, kl1, kl2, linia } = await zBrakiem()
    let przed: Awaited<ReturnType<typeof slad>> | null = null
    const zapis = zakonczCwiczenie(a, { drillId, wynik: 'SPAKOWANE', gabaryt, zebrane: { [kl1]: 1, [kl2]: 1 }, userId: KTO.userId }, new Date(), {
      przedBlokada: async () => {
        await dolozenieWTle(p1, drillId, linia)
        przed = await slad(id, drillId)
      },
    })
    await expect(zapis).rejects.toBeInstanceOf(ZamowienieZmienione)
    await expect(zapis).rejects.toThrow(ZMIANA_W_TRAKCIE)
    const po = await slad(id, drillId)
    expect(po).toEqual(przed)
    expect(po.okno.outcome).toBeNull()
    expect(po.status).toBe('ZBIERANIE')
    expect(po.rez.filter((r) => r.state !== 'ACTIVE')).toEqual([])

    // pakujący dozbiera dołożoną sztukę i potwierdza jeszcze raz: paczka i faktura na całość
    await zakonczCwiczenie(a, { drillId, wynik: 'SPAKOWANE', gabaryt, zebrane: { [kl1]: 2, [kl2]: 1 }, userId: KTO.userId })
    expect((await a.order.findUniqueOrThrow({ where: { id } })).status).toBe('SPAKOWANE')
    const fv = await beginInvoice(a, id)
    if (fv.outcome !== 'START') throw new Error('oczekiwana faktura')
    expect(fv.lines.find((l) => l.productId === p1)?.qty).toBe(2)
  })

  it('pozycja zniknęła między odczytem a blokadą (brak zgłoszony z drugiej karty): odmowa bez zapisu', async () => {
    const { id, drillId, kl1, kl2 } = await zBrakiem()
    let przed: Awaited<ReturnType<typeof slad>> | null = null
    const zapis = zakonczCwiczenie(a, { drillId, wynik: 'SPAKOWANE', gabaryt, zebrane: { [kl1]: 1, [kl2]: 1 }, userId: KTO.userId }, new Date(), {
      przedBlokada: async () => {
        await naPolceNieBylo(a, { drillId, klucz: kl2, ilosc: 1, userId: KTO.userId })
        przed = await slad(id, drillId)
      },
    })
    await expect(zapis).rejects.toThrow(ZMIANA_W_TRAKCIE)
    expect(await slad(id, drillId)).toEqual(przed)
    expect((await a.packDrill.findUniqueOrThrow({ where: { id: drillId } })).outcome).toBeNull()
  })

  it('zmiana z rdzenia pod blokadą zamówienia (bez blokady pakowania): zapis czeka na blokadę i odmawia bez zapisu', async () => {
    const { id, p2, drillId, kl1, kl2 } = await zBrakiem()
    const linia2 = (await a.orderLine.findFirstOrThrow({ where: { orderId: id, productId: p2 }, select: { id: true } })).id
    const przed = await slad(id, drillId)
    // drugie połączenie: blokada zamówienia, jak każda zmiana rdzenia; zmiana i zatwierdzenie dopiero, gdy zapis czeka
    let mam: () => void = () => {}
    let zwolnij: () => void = () => {}
    const zablokowane = new Promise<void>((r) => (mam = r))
    const trzyma = a.$transaction(
      async (tx) => {
        const o = await tx.order.findUniqueOrThrow({ where: { id }, select: { organizationId: true, channel: true, channelAccountId: true, externalId: true } })
        await advisoryLock(tx, orderLockKey(o))
        mam()
        await new Promise<void>((r) => (zwolnij = r))
        await markMissingInTx(tx, linia2, p2, 1, { actorId: 'biuro-testowe' })
      },
      { timeout: 60_000 },
    )
    await zablokowane
    const zapis = zakonczCwiczenie(a, { drillId, wynik: 'SPAKOWANE', gabaryt, zebrane: { [kl1]: 1, [kl2]: 1 }, userId: KTO.userId })
    zapis.catch(() => {})
    const sys = testSystemDb()
    let czeka = false
    for (let i = 0; i < 400 && !czeka; i++) {
      const [w] = await sys.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`
      czeka = Number(w!.n) > 0
      if (!czeka) await new Promise((r) => setTimeout(r, 25))
    }
    expect(czeka).toBe(true)
    zwolnij()
    await trzyma
    await expect(zapis).rejects.toBeInstanceOf(ZamowienieZmienione)
    const po = await slad(id, drillId)
    expect(po.okno).toEqual(przed.okno)
    expect(po.okno.outcome).toBeNull()
    expect(po.status).toBe('ZBIERANIE')
    expect({ ruchy: po.ruchy, outbox: po.outbox }).toEqual({ ruchy: przed.ruchy, outbox: przed.outbox })
    expect(await a.reservation.count({ where: { orderId: id, state: { in: ['CONSUMING', 'CONSUMED'] } } })).toBe(0)
  })

  it('okno ze starszym stanem (zebrane więcej, niż jest do zebrania): odmowa „zmieniło się” bez zapisu', async () => {
    const { id, drillId, kl1, kl2 } = await zBrakiem()
    const przed = await slad(id, drillId)
    await expect(zakonczCwiczenie(a, { drillId, wynik: 'SPAKOWANE', gabaryt, zebrane: { [kl1]: 2, [kl2]: 1 }, userId: KTO.userId })).rejects.toThrow(ZMIANA_W_TRAKCIE)
    await expect(zakonczCwiczenie(a, { drillId, wynik: 'SPAKOWANE', gabaryt, zebrane: { [kl1]: 1, [kl2]: 1, 'linia-spoza:produkt': 1 }, userId: KTO.userId })).rejects.toThrow(ZMIANA_W_TRAKCIE)
    expect(await slad(id, drillId)).toEqual(przed)
  })

  it('bez zmiany: zamknięcie częściowe (z brakiem) przechodzi jak dotąd, punkt zatrzymania niczego nie psuje', async () => {
    const { id, p1, drillId, kl1, kl2 } = await zBrakiem()
    await zakonczCwiczenie(a, { drillId, wynik: 'SPAKOWANE', gabaryt, zebrane: { [kl1]: 1, [kl2]: 1 }, userId: KTO.userId }, new Date(), { przedBlokada: async () => {} })
    expect((await a.order.findUniqueOrThrow({ where: { id } })).status).toBe('SPAKOWANE')
    const fv = await beginInvoice(a, id)
    if (fv.outcome !== 'START') throw new Error('oczekiwana faktura')
    expect(fv.lines.find((l) => l.productId === p1)?.qty).toBe(1)
  })

  it('„Nie spakowano” przy dołożeniu w trakcie: zapis przechodzi, rejestr okna z pozycji spod blokady', async () => {
    const { id, p1, drillId, kl1, kl2, linia } = await zBrakiem()
    await zakonczCwiczenie(a, { drillId, wynik: 'NIE_SPAKOWANO', zebrane: { [kl1]: 1, [kl2]: 1 }, userId: KTO.userId }, new Date(), {
      przedBlokada: () => dolozenieWTle(p1, drillId, linia),
    })
    const okno = await a.packDrill.findUniqueOrThrow({ where: { id: drillId } })
    expect(okno.outcome).toBe('NIE_SPAKOWANO')
    const linie = okno.lines as { p: string; q: number; zebrane: number }[]
    expect(linie.find((l) => l.p === p1)).toMatchObject({ q: 2, zebrane: 1 })
    expect((await a.order.findUniqueOrThrow({ where: { id } })).status).toBe('DO_REALIZACJI')
    expect(await a.reservation.count({ where: { orderId: id, state: { not: 'ACTIVE' } } })).toBe(0)
  })

  it('„Nie spakowano” po zniknięciu pozycji: zebrane przycięte do tego, co jest pod blokadą, bez odmowy', async () => {
    const { drillId, kl1, kl2 } = await zBrakiem()
    await zakonczCwiczenie(a, { drillId, wynik: 'NIE_SPAKOWANO', zebrane: { [kl1]: 1, [kl2]: 1 }, userId: KTO.userId }, new Date(), {
      przedBlokada: async () => {
        await naPolceNieBylo(a, { drillId, klucz: kl2, ilosc: 1, userId: KTO.userId })
      },
    })
    const okno = await a.packDrill.findUniqueOrThrow({ where: { id: drillId } })
    expect(okno.outcome).toBe('NIE_SPAKOWANO')
    expect((okno.lines as { zebrane: number }[]).every((l) => l.zebrane <= 1)).toBe(true)
  })
})
