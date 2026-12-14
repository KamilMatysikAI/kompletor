// Ponowna wysyłka zwróconej paczki (A-572, łączenie części 2b i 2c): maile i wiadomości do klienta dla zamówienia bez
// produktów. Dane do maila znają numer źródła, automat maili używa aktywnego linku WYSYLKA zamiast zakładać drugi,
// a „Prośba o dopłatę” z karty takiego zamówienia wypełnia się bez luk. PayU wyłącznie z kluczami testowymi, bez sieci.
import { randomBytes } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { createUserWithHash, grantMembership } from '@/lib/auth/sesje'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { renderujMail } from '@/lib/maile/mail'
import { KONTEKST_PRZYKLADOWY } from '@/lib/maile/przyklady'
import { zapiszUstawieniaPayu } from '@/lib/platnosci-online/konfiguracja'
import { linkDoMailaOPlatnosci, utworzLink } from '@/lib/platnosci-online/link'
import { zamowienieDoMaila } from '@/lib/poczta/wysylka'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { daneDoWiadomosci } from '@/lib/wiadomosci/dane'
import { STARTOWE } from '@/lib/wiadomosci/szablony'
import { wypelnijSzablon } from '@/lib/wiadomosci/zmienne'
import { utworzPonownaWysylke } from '@/lib/zamowienia/ponowna-wysylka'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase, T0 } from './rdzen-fixtures'

vi.mock('server-only', () => ({}))

const db = testDb()
const sys = testSystemDb()
afterAll(async () => {
  await db.$disconnect()
})

const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Ewa Fikcyjna', firma: null, ulica: 'ul. Przykładowa', numerDomu: '7', numerLokalu: '2', kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL', telefon: '+48 500 100 200', email: 'ewa@example.test' },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}
const ENV = {
  EKRANY_PRACA: '1',
  APP_MODE: 'self-host',
  APP_PUBLIC_URL: 'https://panel.example.com',
  APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  CUSTOMER_DATA_KEYS: `1:${'4'.repeat(64)}`,
  CUSTOMER_LOOKUP_KEY: 'd'.repeat(64),
}
const WLASCICIEL = permissionsOf({ role: 'WLASCICIEL', permissions: [], deniedPermissions: [] })
const AKTOR = 'user:u-test'
let userId = ''

async function ponowna(): Promise<{ src: string; id: string; numer: string; numerZrodla: string }> {
  const pid = await product(db, `PWM-${Math.random().toString(36).slice(2, 8)}`, 20)
  const r = await ingestOrder(db, order([{ productId: pid, qty: 2, unitPriceGross: 30 }], { deliveryMethod: 'Kurier DPD', paymentState: 'PAID', paymentMethod: 'Przelew', totalGross: 75, shippingCostGross: 15 }), { now: T0 })
  await zapiszRekordKlienta(db, r.orderId!, rekordZOdbiorcy(ODBIORCA), { source: 'RECZNE', fetchedAt: T0, env: ENV })
  await db.order.update({ where: { id: r.orderId! }, data: { status: 'WYSLANE' } })
  const w = await utworzPonownaWysylke(db, { zrodloId: r.orderId!, kosztGr: 1899, klucz: 'okno-testowe-maile-01', userId, uprawnienia: WLASCICIEL, now: T0 }, ENV)
  if (!w.ok) throw new Error(w.blad)
  const n = await db.order.findUniqueOrThrow({ where: { id: w.orderId } })
  const numerZrodla = String((n.flags as Record<string, unknown>).ponownaWysylkaNumer ?? '')
  return { src: r.orderId!, id: w.orderId, numer: w.numer, numerZrodla }
}

beforeEach(async () => {
  await truncateAll(db)
  await seedBase(db)
  await db.channelConfig.updateMany({ data: { statusMode: 'PRACA' } })
  // odczyt aktywnego linku do wiadomości bierze klucz i adres publiczny z env procesu
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v)
  const email = `wlasciciel-${Math.random().toString(36).slice(2, 8)}@firma-a.test`
  const u = await createUserWithHash(sys, { email, name: 'Właściciel testowy', passwordHash: 'x' })
  await grantMembership(sys, { email, organizationId: ORG_A, role: 'WLASCICIEL' })
  userId = u.id
  const z = await zapiszUstawieniaPayu(db, { wlaczone: 'on', posId: '300746', sandbox: 'on', waznoscDni: '14', secondKey: 'drugi_klucz_a', clientId: '300746', clientSecret: 'sekret_testowy' }, AKTOR, ENV)
  expect(z).toMatchObject({ ok: true })
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('ponowna wysyłka: maile i wiadomości do klienta', () => {
  it('dane do maila: bez produktów, z numerem zamówienia źródłowego; mail „Brak płatności” bez listy produktów', async () => {
    const p = await ponowna()
    expect(p.numerZrodla).not.toBe('')
    const o = await zamowienieDoMaila(db, p.id)
    expect(o).toMatchObject({ pozycje: [], ponownaWysylkaZ: p.numerZrodla })
    expect((await zamowienieDoMaila(db, p.src))?.ponownaWysylkaZ).toBeNull()
    const m = renderujMail('brak-platnosci', KONTEKST_PRZYKLADOWY, { numerZamowienia: p.numer, kwotaGr: 1899, dniDoAnulowania: 5, terminAnulowania: new Date(T0.getTime() + 5 * 86_400_000), pozycje: o!.pozycje, ponownaWysylkaZ: o!.ponownaWysylkaZ })
    expect(m.tekst).toContain(`koszt ponownej wysyłki zamówienia ${p.numerZrodla}: przesyłka wróciła do nas`)
    expect(m.tekst).not.toContain('Zamówione produkty')
  })

  it('automat maili używa aktywnego linku WYSYLKA zamiast zakładać drugi', async () => {
    const p = await ponowna()
    const l = await utworzLink(db, { orderId: p.id, kwotaGr: 1899, tytul: `Ponowna wysyłka zamówienia ${p.numerZrodla}`, powod: 'WYSYLKA', actorId: AKTOR }, ENV)
    expect(l).toMatchObject({ ok: true })
    if (!l.ok) return
    const w = await linkDoMailaOPlatnosci(db, { orderId: p.id, tytul: `Płatność za zamówienie ${p.numer}`, actorId: 'system:poczta' }, ENV)
    expect(w).toMatchObject({ ok: true, nowy: false, link: { id: l.link.id, powod: 'WYSYLKA' } })
    expect(await db.paymentLink.count({ where: { orderId: p.id } })).toBe(1)
  })

  it('„Prośba o dopłatę” z karty zamówienia ponownej wysyłki: link, kwota i powód bez luk; lista pozycji mówi o ponownej wysyłce', async () => {
    const p = await ponowna()
    const l = await utworzLink(db, { orderId: p.id, kwotaGr: 1899, tytul: `Ponowna wysyłka zamówienia ${p.numerZrodla}`, powod: 'WYSYLKA', actorId: AKTOR }, ENV)
    if (!l.ok) throw new Error(l.blad)
    const d = await daneDoWiadomosci(db, p.id, { imie: 'Ewa', telefon: null })
    expect(d?.wartosci.pozycje).toContain(`Ponowna wysyłka zamówienia ${p.numerZrodla}`)
    const szablon = STARTOWE.find((s) => s.key === 'prosba-o-doplate')!
    const w = wypelnijSzablon(szablon, d!.wartosci)
    expect(w.braki).toEqual([])
    expect(w.tresc).toContain(l.link.adres!)
    expect(w.tresc).toContain('18,99')
    expect(w.tresc).toContain(`Powód: Ponowna wysyłka zamówienia ${p.numerZrodla}`)
    // wiadomość firmy z listą pozycji (np. potwierdzenie przyjęcia) nie ma luki ani pustej listy
    const potw = wypelnijSzablon({ temat: 'Zamówienie {{numerZamowienia}}', tresc: 'Dzień dobry,\n\n{{pozycje}}' }, d!.wartosci)
    expect(potw.braki).toEqual([])
    expect(potw.tresc).toContain('Ponowna wysyłka zamówienia')
  })
})
