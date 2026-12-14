// Wiadomość do klienta z karty zamówienia. Wysyłka przez prawdziwy transport SMTP (nodemailer) do lokalnej atrapy
// serwera na 127.0.0.1 (tests/smtp-atrapa.ts): zero maili do prawdziwych adresów, wyłącznie dane fikcyjne (domeny
// example.com/example.test). Sprawdzamy: szablon ze zmiennymi, własną treść, brak e-maila, brak poczty firmy,
// podwójne kliknięcie, RLS, uprawnienia, tryb „Tylko podgląd”, wpis w historii, szyfr treści i usunięcie z retencją.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { OrderRecipient } from '@/lib/adaptery/kontrakt'
import { permissionsOf } from '@/lib/auth/uprawnienia'
import { createUserWithHash, grantMembership } from '@/lib/auth/sesje'
import { historiaZamowienia } from '@/lib/karta/historia'
import { rekordZOdbiorcy } from '@/lib/klienci/rekord'
import { usunDaneKlientow } from '@/lib/klienci/retencja'
import { trescWiadomosci } from '@/lib/klienci/wiadomosc'
import { zapiszRekordKlienta } from '@/lib/klienci/zapis'
import { zapiszUstawieniaPoczty, type WejscieUstawien } from '@/lib/poczta/ustawienia'
import { daneDoWiadomosci } from '@/lib/wiadomosci/dane'
import { wiadomosciZamowienia } from '@/lib/wiadomosci/lista'
import { BladSzablonuWiadomosci, POPRZEDNIE_STARTOWE, przesunSzablon, STARTOWE, szablonyWiadomosci, ustawWlaczenie, zapiszSzablonWiadomosci } from '@/lib/wiadomosci/szablony'
import { nowyKluczFormularza, wyslijWiadomosc, type ZlecenieWiadomosci } from '@/lib/wiadomosci/wysylka'
import { wypelnijSzablon } from '@/lib/wiadomosci/zmienne'
import { ingestOrder } from '@/lib/rdzen/zamowienia'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'
import { order, product, seedBase } from './rdzen-fixtures'
import { rozloz, uruchomAtrape, type Atrapa } from './smtp-atrapa'

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()

const ENV = {
  POCZTA_WYSYLKA: '1',
  EKRANY_PRACA: '1',
  APP_ENCRYPTION_KEY: 'c'.repeat(64),
  CUSTOMER_DATA_KEYS: `1:${'1'.repeat(64)}`,
  CUSTOMER_LOOKUP_KEY: 'a'.repeat(64),
  PANEL_URL: 'https://panel.example.com',
}
const EMAIL = 'anna.nowak@example.test'
const ODBIORCA: OrderRecipient = {
  dostawa: { imieNazwisko: 'Anna Nowak', firma: null, ulica: 'ul. Fikcyjna', numerDomu: '5', numerLokalu: null, kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL', telefon: '+48 500 600 789', email: EMAIL },
  punktOdbioru: null,
  faktura: null,
  problemy: [],
}

let atrapa: Atrapa
let biuro: { id: string; prawa: Set<string> }
let magazyn: { id: string; prawa: Set<string> }

beforeAll(async () => {
  atrapa = await uruchomAtrape({ login: 'kompletor', haslo: 'tajne-haslo-smtp' })
})
afterAll(async () => {
  await atrapa.zamknij()
  await a.$disconnect()
  await b.$disconnect()
})
beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
  await seedBase(b)
  atrapa.maile.length = 0
  atrapa.opcje.odrzuc = []
  atrapa.opcje.chwilowaOdmowa = false
  atrapa.opcje.zerwijPoDanych = false
  await a.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, channel: 'WOO', channelAccountId: 'sd' } }, data: { statusMode: 'PRACA' } })
  const osoba = async (email: string, role: 'BIURO' | 'MAGAZYN') => {
    const u = await createUserWithHash(sys, { email, name: role === 'BIURO' ? 'Basia' : 'Marek', passwordHash: 'x' })
    await grantMembership(sys, { email, organizationId: ORG_A, role })
    return { id: u.id, prawa: permissionsOf({ role, permissions: [], deniedPermissions: [] }) as Set<string> }
  }
  biuro = await osoba(`wiad-biuro-${Math.random().toString(36).slice(2, 8)}@example.test`, 'BIURO')
  magazyn = await osoba(`wiad-mag-${Math.random().toString(36).slice(2, 8)}@example.test`, 'MAGAZYN')
})

function wejscie(over: Partial<WejscieUstawien> = {}): WejscieUstawien {
  return {
    enabled: true,
    host: '127.0.0.1',
    port: String(atrapa.port),
    bezpieczenstwo: 'BRAK',
    login: 'kompletor',
    haslo: 'tajne-haslo-smtp',
    usunHaslo: false,
    fromEmail: 'poczta@example.com',
    fromName: 'Firma Testowa',
    officeEmail: 'biuro@example.com',
    nadawcy: { 'WOO:sd': { nazwaSklepu: 'Pracownia Żółwik', email: 'sklep@example.com', odpowiedzDo: 'kontakt@example.com', kolor: '#2f6b3a' } },
    ...over,
  }
}
const skonfiguruj = (over: Partial<WejscieUstawien> = {}) => zapiszUstawieniaPoczty(a, wejscie(over), 'osoba-testowa', ENV, new Date(Date.now() - 60_000))

async function zamowienie(o: { rekord?: OrderRecipient | null; stan?: number; qty?: number; konto?: string } = {}) {
  const p = await product(a, `P-${Math.random().toString(36).slice(2, 7)}`, o.stan ?? 10)
  const r = await ingestOrder(a, order([{ productId: p, qty: o.qty ?? 2 }], o.konto ? { channelAccountId: o.konto } : {}))
  const rekord = o.rekord === undefined ? ODBIORCA : o.rekord
  if (rekord) await zapiszRekordKlienta(a, r.orderId!, rekordZOdbiorcy(rekord), { source: 'KANAL', fetchedAt: new Date(), env: ENV })
  return r.orderId!
}

const zlecenie = (orderId: string, over: Partial<ZlecenieWiadomosci> = {}): ZlecenieWiadomosci => ({
  orderId,
  klucz: nowyKluczFormularza(),
  szablonId: '',
  temat: 'Pytanie o zamówienie',
  tresc: 'Dzień dobry,\n\nczy możemy wysłać paczkę jutro?\n\nPozdrawiamy\nPracownia Żółwik',
  userId: biuro.id,
  uprawnienia: biuro.prawa,
  ...over,
})

describe('szablony wiadomości firmy', () => {
  it('szablony startowe dochodzą raz, wyłączony nie wraca, kolejność, nieznana zmienna = błąd zapisu', async () => {
    const s = await szablonyWiadomosci(a)
    // A-572: trzeci startowy „Prośba o dopłatę”; lista z STARTOWE, żeby kolejny startowy nie łamał testu
    expect(s.map((x) => x.nazwa)).toEqual(STARTOWE.map((x) => x.nazwa))
    expect(s.map((x) => x.nazwa).slice(0, 3)).toEqual(['Błędny numer telefonu', 'Brak towaru, wysyłamy bez niego', 'Prośba o dopłatę'])
    expect(await szablonyWiadomosci(a)).toHaveLength(STARTOWE.length)
    expect(await ustawWlaczenie(a, s[0]!.id, false, biuro.id)).toBe(true)
    expect((await szablonyWiadomosci(a, { tylkoWlaczone: true })).map((x) => x.nazwa)).toEqual(STARTOWE.slice(1).map((x) => x.nazwa))
    expect(await szablonyWiadomosci(a)).toHaveLength(STARTOWE.length)
    await przesunSzablon(a, s[1]!.id, 'gora', biuro.id)
    expect((await szablonyWiadomosci(a)).map((x) => x.nazwa)[0]).toBe('Brak towaru, wysyłamy bez niego')
    await expect(zapiszSzablonWiadomosci(a, { nazwa: 'Zły', temat: 'Zamówienie {{numer}}', tresc: 'x' }, biuro.id)).rejects.toThrow(BladSzablonuWiadomosci)
    const id = await zapiszSzablonWiadomosci(a, { nazwa: 'Opóźnienie', temat: 'Zamówienie {{numerZamowienia}}: opóźnienie', tresc: 'Dzień dobry {{imieKlienta}},\n\nwysyłka się opóźni.' }, biuro.id)
    expect((await szablonyWiadomosci(a)).at(-1)).toMatchObject({ id, nazwa: 'Opóźnienie', wlaczony: true })
    expect(await a.auditLog.count({ where: { entity: 'OrderMessageTemplate' } })).toBeGreaterThanOrEqual(3)
  })

  it('niezmieniony startowy w poprzedniej wersji dostaje nową treść (raz, także przy równoległych odczytach); zmieniony przez firmę zostaje', async () => {
    const stary = POPRZEDNIE_STARTOWE['bledny-telefon']![0]!
    const staryBrak = POPRZEDNIE_STARTOWE['brak-towaru']![0]!
    const zmieniona = `${staryBrak.tresc}\n\nDopisek firmy.`
    await a.orderMessageTemplate.create({ data: { key: 'bledny-telefon', name: 'Błędny numer telefonu', subject: stary.temat, body: stary.tresc, sortOrder: 10, enabled: false } })
    await a.orderMessageTemplate.create({ data: { key: 'brak-towaru', name: 'Brak towaru (nasz)', subject: staryBrak.temat, body: zmieniona, sortOrder: 20 } })
    // firma B ma starą treść, firma A jej nie podmienia (RLS)
    await b.orderMessageTemplate.create({ data: { key: 'bledny-telefon', name: 'Błędny numer telefonu', subject: stary.temat, body: stary.tresc, sortOrder: 10 } })

    await Promise.all([szablonyWiadomosci(a), szablonyWiadomosci(a), szablonyWiadomosci(a)])
    const s = await szablonyWiadomosci(a)
    const bledny = STARTOWE.find((x) => x.key === 'bledny-telefon')!
    expect(s.find((x) => x.key === 'bledny-telefon')).toMatchObject({ temat: bledny.temat, tresc: bledny.tresc, wlaczony: false, kolejnosc: 10, nazwa: 'Błędny numer telefonu' })
    expect(s.find((x) => x.key === 'brak-towaru')).toMatchObject({ nazwa: 'Brak towaru (nasz)', tresc: zmieniona })
    expect(await a.auditLog.count({ where: { entity: 'OrderMessageTemplate', actorId: 'system:szablony' } })).toBe(1)
    expect((await sys.orderMessageTemplate.findFirstOrThrow({ where: { organizationId: ORG_B, key: 'bledny-telefon' } })).body).toBe(stary.tresc)
    // bieżąca treść: kolejne odczyty nic nie zmieniają
    await szablonyWiadomosci(a)
    expect(await a.auditLog.count({ where: { entity: 'OrderMessageTemplate', actorId: 'system:szablony' } })).toBe(1)
  })

  it('RLS: firma B ma własne startowe i nie widzi szablonów firmy A', async () => {
    await zapiszSzablonWiadomosci(a, { nazwa: 'Tylko A', temat: 'Temat', tresc: 'Treść' }, biuro.id)
    expect((await szablonyWiadomosci(b)).map((x) => x.nazwa)).not.toContain('Tylko A')
    expect(await sys.orderMessageTemplate.count({ where: { organizationId: ORG_B } })).toBe(STARTOWE.length)
  })
})

describe('wysyłka z karty', () => {
  it('szablon „Brak towaru”: zmienne z zamówienia, mail przez pocztę firmy z „Odpowiedz do” sklepu, wpis w historii, treść zaszyfrowana', async () => {
    await skonfiguruj()
    const orderId = await zamowienie({ stan: 1, qty: 3 })
    // decyzja „Wyślij resztę” ze zwrotem: brak wchodzi do listy „wysyłamy bez” i do kwoty
    await a.shortage.updateMany({ where: { orderId }, data: { state: 'REFUND_PENDING' } })
    const dane = await daneDoWiadomosci(a, orderId, { imie: 'Anna', telefon: '+48 500 600 789' })
    expect(dane?.wartosci.brakujacePozycje).toMatch(/: 2 szt\.$/)
    expect(dane?.sklep).toEqual({ nazwa: 'Pracownia Żółwik', odpowiedzDo: 'kontakt@example.com' })
    const szablon = (await szablonyWiadomosci(a)).find((s) => s.key === 'brak-towaru')!
    const w = wypelnijSzablon(szablon, dane!.wartosci)
    expect(w.braki).toEqual([])
    const r = await wyslijWiadomosc(a, zlecenie(orderId, { szablonId: szablon.id, temat: w.temat, tresc: w.tresc }), { env: ENV })
    expect(r).toEqual({ ok: true, stan: 'SENT', maska: 'a***@example.test' })
    expect(atrapa.maile).toHaveLength(1)
    const m = atrapa.maile[0]!
    expect(m.do).toEqual([EMAIL])
    expect(m.od).toBe('sklep@example.com')
    const x = rozloz(m.surowy)
    expect(x.temat).toBe(w.temat)
    expect(x.naglowki['reply-to']).toContain('kontakt@example.com')
    expect(x.naglowki['x-kompletor-id']).toMatch(/^wiadomosc:/)
    expect(x.tekst).toContain('zabrakło części towaru')
    expect(x.tekst).toContain('numerem konta do zwrotu')
    expect(x.html).toContain('Pracownia Żółwik')

    const [msg] = await a.orderMessage.findMany()
    expect(msg).toMatchObject({ state: 'SENT', channel: 'EMAIL', templateName: 'Brak towaru, wysyłamy bez niego', subject: w.temat, recipient: 'a***@example.test', actorId: `user:${biuro.id}` })
    // treść tylko szyfrogramem: ani treści, ani pełnego adresu w wierszu
    expect(Buffer.from(msg!.bodyCiphertext!).toString('utf8')).not.toContain('zabrakło')
    expect(JSON.stringify(await a.orderMessage.findMany())).not.toContain(EMAIL)
    expect(await a.mailDelivery.findFirst({ where: { kind: 'wiadomosc' } })).toMatchObject({ state: 'SENT', recipient: 'a***@example.test', nextAttemptAt: null })

    const h = await historiaZamowienia(a, orderId, { sys: () => sys })
    expect(h.find((e) => e.opis.startsWith('Wiadomość do klienta'))).toMatchObject({ kto: 'Basia', czlowiek: true, opis: expect.stringContaining('szablon „Brak towaru, wysyłamy bez niego”') })

    // treść: osoba z klienci.dane widzi (ze śladem), magazyn nie
    expect(await trescWiadomosci(a, { orderId, messageId: msg!.id, userId: biuro.id, env: ENV })).toEqual({ stan: 'OK', tresc: w.tresc })
    expect(await trescWiadomosci(a, { orderId, messageId: msg!.id, userId: magazyn.id, env: ENV })).toEqual({ stan: 'BEZ_UPRAWNIEN' })
    expect(await a.auditLog.count({ where: { entity: 'KLIENT_PODGLAD', entityId: orderId, after: { path: ['zakres'], equals: 'WIADOMOSC' } } })).toBe(2)
  })

  it('własna treść bez szablonu; podwójne kliknięcie (ten sam klucz, także naraz) = jeden mail', async () => {
    await skonfiguruj()
    const orderId = await zamowienie()
    const z = zlecenie(orderId)
    const [r1, r2] = await Promise.all([wyslijWiadomosc(a, z, { env: ENV }), wyslijWiadomosc(a, z, { env: ENV })])
    // drugie naraz trafia na pierwsze w toku („wysyłka trwa”) albo już wysłane („już wyszła”), nigdy na drugą wysyłkę
    const stany = [r1.stan, r2.stan].sort()
    expect([['JUZ', 'SENT'], ['SENT', 'W_TOKU']]).toContainEqual(stany)
    expect(await wyslijWiadomosc(a, z, { env: ENV })).toMatchObject({ ok: true, stan: 'JUZ' })
    expect(atrapa.maile).toHaveLength(1)
    expect(await a.orderMessage.findMany()).toEqual([expect.objectContaining({ templateName: null, state: 'SENT' })])
    expect((await wiadomosciZamowienia(a, orderId))[0]).toMatchObject({ szablon: null, stan: 'SENT' })
  })

  it('odmowy bez wysyłki: brak e-maila, brak poczty, poczta wyłączona na instalacji, luka „[uzupełnij”, brak klucza', async () => {
    const orderId = await zamowienie()
    expect(await wyslijWiadomosc(a, zlecenie(orderId), { env: ENV })).toMatchObject({ ok: false, stan: 'ODMOWA', blad: expect.stringMatching(/Poczta nie jest skonfigurowana/) })
    await skonfiguruj()
    expect(await wyslijWiadomosc(a, zlecenie(orderId), { env: { ...ENV, POCZTA_WYSYLKA: '' } })).toMatchObject({ blad: expect.stringMatching(/wyłączona/) })
    await skonfiguruj({ enabled: false })
    expect(await wyslijWiadomosc(a, zlecenie(orderId), { env: ENV })).toMatchObject({ blad: expect.stringMatching(/Wysyłka maili firmy jest wyłączona/) })
    await skonfiguruj()
    const bezMaila = await zamowienie({ rekord: { ...ODBIORCA, dostawa: { ...ODBIORCA.dostawa!, email: null } } })
    expect(await wyslijWiadomosc(a, zlecenie(bezMaila), { env: ENV })).toMatchObject({ blad: expect.stringMatching(/nie ma adresu e-mail/) })
    // adres zastępczy Allegro: serwer poczty by go przyjął, Allegro odrzuca, więc odmowa przed wysyłką
    const zastepczy = await zamowienie({ rekord: { ...ODBIORCA, dostawa: { ...ODBIORCA.dostawa!, email: 'a1b2c3+abc@AllegroMail.pl' } } })
    expect(await wyslijWiadomosc(a, zlecenie(zastepczy), { env: ENV })).toMatchObject({ ok: false, stan: 'ODMOWA', blad: expect.stringMatching(/adres zastępczy.*wiadomość Allegro/) })
    expect(await wyslijWiadomosc(a, zlecenie(orderId, { tresc: 'Dzień dobry [uzupełnij: imię klienta]' }), { env: ENV })).toMatchObject({ blad: expect.stringMatching(/uzupełnij/) })
    expect(await wyslijWiadomosc(a, zlecenie(orderId), { env: { ...ENV, CUSTOMER_DATA_KEYS: '' } })).toMatchObject({ blad: expect.stringMatching(/klucza szyfrowania/) })
    expect(atrapa.maile).toHaveLength(0)
    expect(await a.orderMessage.count()).toBe(0)
  })

  it('uprawnienie, tryb „Tylko podgląd” i RLS: bez wysyłki', async () => {
    await skonfiguruj()
    const orderId = await zamowienie()
    // osoba z rolą Magazyn i odebranym uprawnieniem wysyłki nie wyśle
    const bezWiadomosci = permissionsOf({ role: 'MAGAZYN', permissions: [], deniedPermissions: ['zamowienia.wiadomosci'] }) as Set<string>
    expect(bezWiadomosci.has('zamowienia.wiadomosci')).toBe(false)
    expect(await wyslijWiadomosc(a, zlecenie(orderId, { userId: magazyn.id, uprawnienia: bezWiadomosci }), { env: ENV })).toMatchObject({ ok: false, stan: 'ODMOWA', blad: expect.stringMatching(/Brak uprawnienia/) })
    expect(atrapa.maile).toHaveLength(0)
    await a.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, channel: 'WOO', channelAccountId: 'sd' } }, data: { statusMode: 'CIEN' } })
    expect(await wyslijWiadomosc(a, zlecenie(orderId), { env: ENV })).toMatchObject({ blad: expect.stringMatching(/trybie PRACA/) })
    await a.channelConfig.update({ where: { organizationId_channel_channelAccountId: { organizationId: ORG_A, channel: 'WOO', channelAccountId: 'sd' } }, data: { statusMode: 'PRACA' } })
    // zamówienie firmy A z klienta firmy B wygląda jak brak zamówienia
    expect(await wyslijWiadomosc(b, zlecenie(orderId), { env: ENV })).toMatchObject({ blad: 'Nie ma takiego zamówienia.' })
    expect(await wyslijWiadomosc(a, zlecenie(orderId), { env: ENV })).toMatchObject({ ok: true, stan: 'SENT' })
    expect(await b.orderMessage.count()).toBe(0)
    expect(await sys.orderMessage.count({ where: { organizationId: ORG_A } })).toBe(1)
    expect(atrapa.maile).toHaveLength(1)
  })

  it('„Błędny numer telefonu”: pełny numer tylko przy pełnym odczycie; bez niego maska albo gałąź bez numeru; treść z numerem tylko dla klienci.dane', async () => {
    await skonfiguruj()
    const orderId = await zamowienie()
    const szablon = (await szablonyWiadomosci(a)).find((s) => s.key === 'bledny-telefon')!
    const pelne = (await daneDoWiadomosci(a, orderId, { imie: 'Anna', telefon: '+48 500 600 789', pelnyTelefon: true }))!.wartosci
    expect(pelne.telefon).toBe('+48 500 600 789')
    const w = wypelnijSzablon(szablon, pelne)
    expect(w.tresc).toContain('Numer telefonu podany w zamówieniu (+48 500 600 789) jest niepoprawny')
    expect(w.temat).not.toContain('789')
    // bez potwierdzenia pełnego odczytu: maska, nigdy pełny numer
    expect((await daneDoWiadomosci(a, orderId, { imie: 'Anna', telefon: '+48 500 600 789' }))!.wartosci.telefon).toBe('+48 ••• ••• 789')
    // widok skrócony (karta nie ma wtedy telefonu): gałąź bez numeru, bez luki
    const skrot = wypelnijSzablon(szablon, (await daneDoWiadomosci(a, orderId, { imie: 'Anna', telefon: null }))!.wartosci)
    expect(skrot.tresc).toContain('jest niepoprawny albo go brakuje')
    expect(skrot.braki).toEqual([])

    expect(await wyslijWiadomosc(a, zlecenie(orderId, { szablonId: szablon.id, temat: w.temat, tresc: w.tresc }), { env: ENV })).toMatchObject({ ok: true, stan: 'SENT' })
    const [msg] = await a.orderMessage.findMany()
    // numer tylko w zaszyfrowanej treści: ani w temacie, ani w historii
    expect(JSON.stringify(await a.orderMessage.findMany())).not.toContain('500 600 789')
    const h = await historiaZamowienia(a, orderId, { sys: () => sys })
    expect(JSON.stringify(h)).not.toContain('500 600 789')
    expect(await trescWiadomosci(a, { orderId, messageId: msg!.id, userId: biuro.id, env: ENV })).toMatchObject({ stan: 'OK', tresc: expect.stringContaining('+48 500 600 789') })
    expect(await trescWiadomosci(a, { orderId, messageId: msg!.id, userId: magazyn.id, env: ENV })).toEqual({ stan: 'BEZ_UPRAWNIEN' })
  })

  it('rola Magazyn z zestawu wysyła wiadomość, ale wysłanej treści nie odczyta (brak pełnych danych klienta)', async () => {
    await skonfiguruj()
    const orderId = await zamowienie()
    expect(magazyn.prawa.has('zamowienia.wiadomosci')).toBe(true)
    expect(magazyn.prawa.has('klienci.dane')).toBe(false)
    expect(await wyslijWiadomosc(a, zlecenie(orderId, { userId: magazyn.id, uprawnienia: magazyn.prawa }), { env: ENV })).toMatchObject({ ok: true, stan: 'SENT' })
    expect(atrapa.maile).toHaveLength(1)
    const [msg] = await a.orderMessage.findMany()
    expect(msg).toMatchObject({ state: 'SENT', recipient: 'a***@example.test', actorId: `user:${magazyn.id}` })
    expect(JSON.stringify(await a.orderMessage.findMany())).not.toContain(EMAIL)
    expect(await trescWiadomosci(a, { orderId, messageId: msg!.id, userId: magazyn.id, env: ENV })).toEqual({ stan: 'BEZ_UPRAWNIEN' })
  })

  it('odmowa serwera: wiadomość „nie wyszła”, bez ponowienia przez worker; usunięcie danych klienta czyści temat i treść', async () => {
    await skonfiguruj()
    const orderId = await zamowienie()
    atrapa.opcje.odrzuc = [EMAIL]
    const r = await wyslijWiadomosc(a, zlecenie(orderId), { env: ENV })
    expect(r).toMatchObject({ ok: false, stan: 'FAILED', blad: expect.stringMatching(/odrzucił/) })
    expect(await a.orderMessage.findFirst()).toMatchObject({ state: 'FAILED' })
    expect(await a.mailDelivery.findFirst({ where: { kind: 'wiadomosc' } })).toMatchObject({ state: 'FAILED', nextAttemptAt: null })
    atrapa.opcje.odrzuc = []
    expect(await wyslijWiadomosc(a, zlecenie(orderId), { env: ENV })).toMatchObject({ ok: true, stan: 'SENT' })

    const u = await usunDaneKlientow(a, ENV, { where: { purgedAt: null, orderId }, now: new Date() })
    expect(u.usuniete).toBe(1)
    const po = await a.orderMessage.findMany()
    expect(po).toHaveLength(2)
    for (const m of po) expect(m).toMatchObject({ subject: null, bodyCiphertext: null, purgedAt: expect.any(Date) })
    const [pierwsza] = await wiadomosciZamowienia(a, orderId)
    expect(await trescWiadomosci(a, { orderId, messageId: pierwsza!.id, userId: biuro.id, env: ENV })).toMatchObject({ stan: 'USUNIETE' })
    expect((await historiaZamowienia(a, orderId, { sys: () => sys })).filter((e) => e.opis.includes('temat usunięty razem z danymi klienta'))).toHaveLength(2)
  })
})

describe('drugie przesłanie tego samego formularza: wynik wg stanu pierwszej próby, nigdy druga wysyłka', () => {
  it('pierwsza nieudana: błąd pierwszej próby, bez wysyłki; nowy formularz = świadoma nowa próba', async () => {
    await skonfiguruj()
    const orderId = await zamowienie()
    atrapa.opcje.odrzuc = [EMAIL]
    const z = zlecenie(orderId)
    expect(await wyslijWiadomosc(a, z, { env: ENV })).toMatchObject({ ok: false, stan: 'FAILED' })
    atrapa.opcje.odrzuc = []
    const r = await wyslijWiadomosc(a, z, { env: ENV })
    expect(r).toMatchObject({ ok: false, stan: 'FAILED', blad: expect.stringMatching(/nie wyszła przy pierwszej próbie.*drugie kliknięcie nic nie wysłało.*nowa próba/s) })
    // błąd serwera na karcie bez pełnego adresu adresata
    expect(JSON.stringify(r)).not.toContain(EMAIL)
    expect(atrapa.maile).toHaveLength(0)
    expect(await a.orderMessage.count()).toBe(1)
    expect(await wyslijWiadomosc(a, zlecenie(orderId), { env: ENV })).toMatchObject({ ok: true, stan: 'SENT' })
    expect(atrapa.maile).toHaveLength(1)
  })

  it('pierwsza niepewna (połączenie zerwane po treści): „mogła dojść”, bez zielonego sukcesu i bez drugiej wysyłki', async () => {
    await skonfiguruj()
    const orderId = await zamowienie()
    atrapa.opcje.zerwijPoDanych = true
    const z = zlecenie(orderId)
    expect(await wyslijWiadomosc(a, z, { env: ENV })).toMatchObject({ ok: false, stan: 'UNCERTAIN', blad: expect.stringMatching(/mogła dojść/) })
    expect(await a.orderMessage.findFirst()).toMatchObject({ state: 'UNCERTAIN' })
    expect(await a.mailDelivery.findFirst({ where: { kind: 'wiadomosc' } })).toMatchObject({ state: 'UNCERTAIN', nextAttemptAt: null })
    atrapa.opcje.zerwijPoDanych = false
    const przed = atrapa.maile.length
    expect(await wyslijWiadomosc(a, z, { env: ENV })).toMatchObject({ ok: false, stan: 'UNCERTAIN', blad: expect.stringMatching(/mogła dojść.*skrzynce nadawczej.*nic nie wysłało/s) })
    expect(atrapa.maile).toHaveLength(przed)
    expect(await a.orderMessage.count()).toBe(1)
  })

  it('pierwsza w toku: „wysyłka trwa”; porzucona po 10 minutach: „mogła dojść” (karta i ekran wiadomości tak samo)', async () => {
    await skonfiguruj()
    const orderId = await zamowienie()
    const z = zlecenie(orderId)
    const w = await a.orderMessage.create({ data: { orderId, channel: 'EMAIL', formKey: String(z.klucz), subject: 'Pytanie o zamówienie', recipient: 'a***@example.test', state: 'SENDING', actorId: `user:${biuro.id}` } })
    expect(await wyslijWiadomosc(a, z, { env: ENV })).toMatchObject({ ok: false, stan: 'W_TOKU', blad: expect.stringMatching(/właśnie wysyłana.*odśwież/s) })
    await a.orderMessage.update({ where: { id: w.id }, data: { createdAt: new Date(Date.now() - 11 * 60_000) } })
    expect(await wyslijWiadomosc(a, z, { env: ENV })).toMatchObject({ ok: false, stan: 'UNCERTAIN', blad: expect.stringMatching(/mogła dojść/) })
    expect((await wiadomosciZamowienia(a, orderId))[0]).toMatchObject({ stan: 'UNCERTAIN' })
    expect(atrapa.maile).toHaveLength(0)
    expect(await a.orderMessage.count()).toBe(1)
  })

  it('wyłączony szablon wskazany w formularzu nie trafia do historii jako użyty', async () => {
    await skonfiguruj()
    const orderId = await zamowienie()
    const s = (await szablonyWiadomosci(a))[0]!
    await ustawWlaczenie(a, s.id, false, biuro.id)
    expect(await wyslijWiadomosc(a, zlecenie(orderId, { szablonId: s.id }), { env: ENV })).toMatchObject({ ok: true, stan: 'SENT' })
    expect(await a.orderMessage.findFirst()).toMatchObject({ templateId: null, templateName: null })
  })

  it('własny temat z nową linią: jedna linia w nagłówku, bez wstrzykniętego nagłówka', async () => {
    await skonfiguruj()
    const orderId = await zamowienie()
    expect(await wyslijWiadomosc(a, zlecenie(orderId, { temat: 'Pytanie\r\nBcc: obcy@example.test' }), { env: ENV })).toMatchObject({ ok: true, stan: 'SENT' })
    const x = rozloz(atrapa.maile[0]!.surowy)
    expect(x.temat).toBe('Pytanie Bcc: obcy@example.test')
    expect(x.naglowki['bcc']).toBeUndefined()
    expect(atrapa.maile[0]!.do).toEqual([EMAIL])
  })
})

describe('paczka dodatkowa i usunięcie danych klienta', () => {
  it('wiadomość wysłana z karty paczki dodatkowej znika razem z danymi klienta zamówienia głównego', async () => {
    await skonfiguruj()
    const glowne = await zamowienie()
    // paczka dodatkowa: osobne zamówienie bez własnych danych klienta, adresat z zamówienia głównego
    const paczka = await zamowienie({ rekord: null })
    await a.order.update({ where: { id: paczka }, data: { parentOrderId: glowne } })
    expect(await wyslijWiadomosc(a, zlecenie(paczka, { temat: 'Dosyłamy brakującą pozycję' }), { env: ENV })).toMatchObject({ ok: true, stan: 'SENT' })
    expect(atrapa.maile[0]!.do).toEqual([EMAIL])
    expect(await wyslijWiadomosc(a, zlecenie(glowne), { env: ENV })).toMatchObject({ ok: true, stan: 'SENT' })
    // wiadomość innego zamówienia (bez związku z rodziną) zostaje
    const obce = await zamowienie()
    expect(await wyslijWiadomosc(a, zlecenie(obce), { env: ENV })).toMatchObject({ ok: true, stan: 'SENT' })

    const u = await usunDaneKlientow(a, ENV, { where: { purgedAt: null, orderId: glowne }, now: new Date() })
    expect(u.usuniete).toBe(1)
    const [zPaczki] = await a.orderMessage.findMany({ where: { orderId: paczka } })
    expect(zPaczki).toMatchObject({ subject: null, bodyCiphertext: null, purgedAt: expect.any(Date) })
    expect(await a.orderMessage.findFirst({ where: { orderId: glowne } })).toMatchObject({ subject: null, purgedAt: expect.any(Date) })
    expect(await trescWiadomosci(a, { orderId: paczka, messageId: zPaczki!.id, userId: biuro.id, env: ENV })).toMatchObject({ stan: 'USUNIETE' })
    expect(await a.orderMessage.findFirst({ where: { orderId: obce } })).toMatchObject({ subject: 'Pytanie o zamówienie', purgedAt: null })
  })
})

describe('szablon „Brak towaru”: braki wg decyzji', () => {
  async function zamowienieZBrakami() {
    const pz = await product(a, `P-${Math.random().toString(36).slice(2, 7)}`, 0)
    const pd = await product(a, `P-${Math.random().toString(36).slice(2, 7)}`, 0)
    const po = await product(a, `P-${Math.random().toString(36).slice(2, 7)}`, 0)
    const r = await ingestOrder(a, order([{ productId: pz, qty: 1 }, { productId: pd, qty: 2 }, { productId: po, qty: 3 }]))
    const orderId = r.orderId!
    await zapiszRekordKlienta(a, orderId, rekordZOdbiorcy(ODBIORCA), { source: 'KANAL', fetchedAt: new Date(), env: ENV })
    const braki = await a.shortage.findMany({ where: { orderId } })
    expect(braki).toHaveLength(3)
    const stan = { [pz]: 'REFUND_PENDING', [pd]: 'SHIP_LATER', [po]: 'OPEN' } as const
    for (const b of braki) await a.shortage.update({ where: { id: b.id }, data: { state: stan[b.productId as keyof typeof stan] } })
    return { orderId, pz, pd, po }
  }

  it('„wysyłamy bez” = braki do zwrotu i bez decyzji; „dośle” osobno; przy brakach bez decyzji szablon startowy wychodzi bez kwoty', async () => {
    await skonfiguruj()
    const { orderId, pz, pd, po } = await zamowienieZBrakami()
    const nazwa = async (id: string) => (await a.product.findUniqueOrThrow({ where: { id } })).nameAccounting
    const dane = (await daneDoWiadomosci(a, orderId, null))!.wartosci
    // `brakujacePozycje` jak dotąd: tylko braki z decyzją o zwrocie (szablony firm bez zmiany zachowania)
    expect(dane.brakujacePozycje).toBe(`• ${await nazwa(pz)}: 1 szt.`)
    expect(dane.pozycjeBezKtorychWysylamy).toContain(await nazwa(pz))
    expect(dane.pozycjeBezKtorychWysylamy).toContain(`${await nazwa(po)}: 3 szt.`)
    expect(dane.pozycjeBezKtorychWysylamy).not.toContain(await nazwa(pd))
    expect(dane.brakiBezDecyzji).toBe(`• ${await nazwa(po)}: 3 szt.`)
    expect(dane.pozycjeDoslane).toContain(`${await nazwa(pd)}: 2 szt.`)
    // kwota dalej luką: szablon, który wstawia ją wprost, nie obieca kwoty przed decyzją
    expect(dane.kwotaDoZwrotu).toEqual({ luka: expect.stringContaining('dla 1 pozycji nie ma jeszcze decyzji o braku') })
    expect(wypelnijSzablon({ temat: 't', tresc: 'Zwrócimy {{kwotaDoZwrotu}}.' }, dane).braki).toEqual([expect.stringContaining('wybierz ją na karcie albo popraw treść')])

    const szablon = (await szablonyWiadomosci(a)).find((s) => s.key === 'brak-towaru')!
    const w = wypelnijSzablon(szablon, dane)
    expect(w.braki).toEqual([])
    expect(w.tresc).toContain('Resztę zamówienia wysyłamy już teraz, bez tych pozycji.')
    expect(w.tresc).toContain('napiszemy w osobnej wiadomości')
    expect(w.tresc).not.toContain('zwrócimy pieniądze')
    expect(w.tresc).not.toContain('numerem konta')
    expect(await wyslijWiadomosc(a, zlecenie(orderId, { szablonId: szablon.id, temat: w.temat, tresc: w.tresc }), { env: ENV })).toMatchObject({ ok: true, stan: 'SENT' })
    expect(atrapa.maile).toHaveLength(1)

    // decyzja „dośle” dla ostatniego braku: kwota liczy się tylko z braku do zwrotu, wraca zdanie o zwrocie i koncie
    await a.shortage.updateMany({ where: { orderId, productId: po }, data: { state: 'SHIP_LATER' } })
    const po2 = (await daneDoWiadomosci(a, orderId, null))!.wartosci
    expect(po2.pozycjeDoslane).toContain(await nazwa(po))
    expect(po2.brakujacePozycje).toBe(`• ${await nazwa(pz)}: 1 szt.`)
    expect(po2.pozycjeBezKtorychWysylamy).toBe(`• ${await nazwa(pz)}: 1 szt.`)
    expect(po2.brakiBezDecyzji).toBeNull()
    expect(typeof po2.kwotaDoZwrotu === 'string' || po2.kwotaDoZwrotu === null).toBe(true)
    const w2 = wypelnijSzablon(szablon, po2)
    expect(w2.braki).toEqual([])
    expect(w2.tresc).toContain('numerem konta do zwrotu')
  })

  it('same braki bez decyzji (zaraz po oznaczeniu braku): lista od razu w treści, bez „[uzupełnij”', async () => {
    await skonfiguruj()
    const { orderId, pz, pd, po } = await zamowienieZBrakami()
    await a.shortage.updateMany({ where: { orderId }, data: { state: 'OPEN' } })
    const dane = (await daneDoWiadomosci(a, orderId, null))!.wartosci
    for (const p of [pz, pd, po]) expect(dane.pozycjeBezKtorychWysylamy).toContain((await a.product.findUniqueOrThrow({ where: { id: p } })).nameAccounting)
    // bez decyzji o zwrocie `brakujacePozycje` zostaje puste (szablon firmy na tej zmiennej pokaże lukę, jak dotąd)
    expect(dane.brakujacePozycje).toBeNull()
    const w = wypelnijSzablon((await szablonyWiadomosci(a)).find((s) => s.key === 'brak-towaru')!, dane)
    expect(w.braki).toEqual([])
    expect(w.tresc).not.toContain('[uzupełnij')
  })

  it('same braki „dośle”: lista „wysyłamy bez” pusta, więc szablon nie wyjdzie bez poprawki', async () => {
    await skonfiguruj()
    const { orderId } = await zamowienieZBrakami()
    await a.shortage.updateMany({ where: { orderId }, data: { state: 'SHIP_LATER' } })
    const dane = (await daneDoWiadomosci(a, orderId, null))!.wartosci
    expect(dane.brakujacePozycje).toBeNull()
    expect(dane.pozycjeBezKtorychWysylamy).toBeNull()
    expect(dane.kwotaDoZwrotu).toBeNull()
    const w = wypelnijSzablon((await szablonyWiadomosci(a)).find((s) => s.key === 'brak-towaru')!, dane)
    expect(w.braki.length).toBeGreaterThan(0)
  })
})
