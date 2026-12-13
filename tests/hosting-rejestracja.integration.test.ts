// publiczna rejestracja firmy (hosting) z okresem próbnym. Prawdziwa baza z RLS, poczta z atrapy.
//  1. bramka: bez REJESTRACJA_OTWARTA albo w self-hoście formularz i potwierdzenie nic nie robią;
//  2. odpowiedź identyczna dla nowego i istniejącego adresu; istniejący adres = mail „masz konto”, bez rejestracji;
//     formularz nie zbiera hasła, w tabeli rejestracji nie ma kolumny ze skrótem hasła;
//  3. limit prób per IP, per adres (godzina, doba) liczony przed każdym mailem, także „masz konto” i „NIP zajęty”;
//     pole-pułapka i zbyt szybkie wypełnienie = bez zapisu;
//  3a. cudza próba: ten sam adres = nowy link na skrzynkę właściciela, stary dalej ważny; sam NIP nie cofa cudzego
//      linku ani nie blokuje rejestracji (bez limitu na NIP); potwierdzenie jednego linku zamyka pozostałe;
//  3b. sufit instalacji: jawny komunikat „przeciążona”, bez maila do osoby, jeden mail do operatora na godzinę;
//      równoległe formularze z jednego adresu liczą się pod blokadą (najwyżej limit maili);
//  4. token: podrobiony, wygasły, użyty;
//  5. potwierdzenie: firma, właściciel, konto trial (+1 miesiąc, pakiet Start), akceptacje z IP, historia, sesja;
//  6. wyścig 10 równoległych potwierdzeń = jedna firma; okres próbny raz na NIP;
//  7. izolacja: rola aplikacji nie czyta rejestracji, firma z rejestracji nie widzi firmy A;
//  8. koniec okresu próbnego → active (zaległość tylko od operatora), tylko firmy z rejestracji, komunikat operatora zostaje;
//     firmy uśpione do pierwszego kanału.
// Dane fikcyjne (domeny .test, NIP-y z poprawną sumą kontrolną).
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifyPassword } from '@/lib/auth/hasla'
import { createUser } from '@/lib/auth/sesje'
import { SlidingLimiter } from '@/lib/auth/limiter'
import { createOrgClient } from '@/lib/db'
import type { TransportPoczty } from '@/lib/maile/transport'
import {
  firmyUspione,
  koniecOkresuProbnego,
  LIMIT_EMAIL_NA_DOBE,
  LIMIT_EMAIL_NA_GODZINE,
  LIMIT_INSTALACJI_NA_GODZINE,
  MSG_HASLO_ROZNE,
  MSG_HASLO_SLABE,
  MSG_NIEDOSTEPNA,
  MSG_PRZECIAZONA,
  MSG_WYSLANO,
  potwierdzRejestracje,
  przetworzRejestracje,
  rejestracjaDoPotwierdzenia,
  REJESTRACJA_PRZECHOWANIE_MS,
  sprzatajRejestracje,
  wyslijFormularz,
  zakonczOkresyProbne,
  znacznikFormularza,
  type FormularzRejestracji,
  type WynikPrzetwarzania,
} from '@/lib/hosting/rejestracja'
import { wierszZDanych } from '@/lib/hosting/konto'
import { ORG_A, testSystemDb, truncateAll } from './db'
import { testAppDbUrl, testDbUrl } from './global-setup'

vi.mock('server-only', () => ({}))
process.env.DATABASE_URL = testDbUrl()
process.env.APP_DATABASE_URL = testAppDbUrl()

const PANEL = 'https://panel.example.test'
const ENV = {
  APP_MODE: 'hosted',
  REJESTRACJA_OTWARTA: '1',
  PANEL_URL: PANEL,
  DOKUMENTY_AKCEPTACJA: '1',
  DOKUMENT_REGULAMIN_WERSJA: '1.0',
  DOKUMENT_REGULAMIN_URL: 'https://kompletor.example.test/regulamin',
  DOKUMENT_UMOWA_POWIERZENIA_WERSJA: '1.0',
  DOKUMENT_UMOWA_POWIERZENIA_URL: 'https://kompletor.example.test/umowa',
  RESET_SMTP_HOST: 'smtp.example.test',
  RESET_SMTP_NADAWCA: 'noreply@example.test',
  REJESTRACJA_POWIADOMIENIE: 'operator@example.test',
}
const T0 = new Date('2026-12-01T10:00:00.000Z')
const NIP1 = '5260250274'
const NIP2 = '2222222222'
const LINK_RE = /https:\/\/panel\.example\.test\/rejestracja\/potwierdz\?t=([A-Za-z0-9_-]{43})/

const sys = testSystemDb()
let maile: { do: string; temat: string; tekst: string }[] = []
const transport = (): TransportPoczty => ({
  async wyslij(mail, koperta) {
    maile.push({ do: koperta.do, temat: mail.temat, tekst: mail.tekst })
    return { kind: 'SENT', messageId: null }
  },
})
const szybkiHash = async (h: string) => `atrapa:${h.length}`
const ciche = () => {}

function formularz(p: Partial<FormularzRejestracji> = {}): FormularzRejestracji {
  return {
    nazwa: 'Pracownia Testowa',
    nip: NIP1,
    email: 'wlasciciel@firma.example.test',
    zgodaRegulamin: true,
    zgodaPowierzenie: true,
    zgodaMarketing: false,
    wersje: { regulamin: '1.0', 'umowa-powierzenia': '1.0' },
    znacznik: znacznikFormularza(ENV, new Date(T0.getTime() - 60_000)),
    pulapka: '',
    ...p,
  }
}

async function wyslij(
  f: FormularzRejestracji,
  opts: { env?: Record<string, string>; ip?: string; now?: Date; limiter?: SlidingLimiter; alarm?: { ostatni: number }; log?: (m: string) => void } = {},
) {
  let w: WynikPrzetwarzania | null = null
  const prace: Promise<void>[] = []
  const r = await wyslijFormularz(
    sys,
    f,
    { ip: opts.ip ?? '203.0.113.5' },
    {
      env: opts.env ?? ENV,
      now: opts.now ?? T0,
      ipLimiter: opts.limiter ?? new SlidingLimiter(100, 60_000),
      log: opts.log ?? ciche,
      transport,
      poOdpowiedzi: (fn) => void prace.push(fn()),
      alarmSufitu: opts.alarm ?? { ostatni: 0 },
    },
    (x) => (w = x),
  )
  await Promise.all(prace)
  return { r, w: w as WynikPrzetwarzania | null }
}

const tokenZMaila = () => {
  const m = [...maile].reverse().find((x) => LINK_RE.test(x.tekst))
  return m ? LINK_RE.exec(m.tekst)![1]! : ''
}
const potwierdzDeps = (now = T0) => ({ env: ENV, now, ipLimiter: new SlidingLimiter(1000, 60_000), log: ciche, transport, hash: szybkiHash, poOdpowiedzi: (fn: () => Promise<void>) => void fn() })
const HASLO = { haslo: 'bardzo-dlugie-haslo-1', powtorz: 'bardzo-dlugie-haslo-1' }
const IP = { ip: '203.0.113.5' }
const potwierdz = (t: string, now = T0, haslo = HASLO) => potwierdzRejestracje(sys, t, haslo, IP, potwierdzDeps(now))
const linki = () => maile.filter((m) => LINK_RE.test(m.tekst)).map((m) => LINK_RE.exec(m.tekst)![1]!)

beforeEach(async () => {
  await truncateAll()
  maile = []
})
afterAll(async () => {
  await sys.$disconnect()
})

describe('bramka', () => {
  it('bez REJESTRACJA_OTWARTA i w self-hoście: komunikat, bez zapisu i bez maila; potwierdzenie też', async () => {
    for (const env of [{ ...ENV, REJESTRACJA_OTWARTA: '' }, { ...ENV, APP_MODE: 'self-host' }]) {
      const { r } = await wyslij(formularz(), { env })
      expect(r).toEqual({ ok: false, message: MSG_NIEDOSTEPNA })
      const p = await potwierdzRejestracje(sys, 'x'.repeat(43), HASLO, IP, { ...potwierdzDeps(), env })
      expect(p.ok).toBe(false)
    }
    expect(await sys.registration.count()).toBe(0)
    expect(maile).toEqual([])
  })

  it('bez poczty platformy: czytelny komunikat zamiast błędu, bez zapisu', async () => {
    const { r } = await wyslij(formularz(), { env: { ...ENV, RESET_SMTP_HOST: '' } })
    expect(r).toEqual({ ok: false, message: MSG_NIEDOSTEPNA })
    expect(await sys.registration.count()).toBe(0)
  })

  it('błędy pól: zły NIP, zły adres, brak zgód; błędy pól nie zjadają limitu IP', async () => {
    const lim = new SlidingLimiter(1, 60_000)
    for (let i = 0; i < 3; i++) {
      const { r } = await wyslij(formularz({ nip: '1234567890', email: 'zly-adres', zgodaRegulamin: false, zgodaPowierzenie: false }), { limiter: lim })
      expect(r.ok).toBe(false)
      if (r.ok) return
      expect(Object.keys(r.bledy ?? {}).sort()).toEqual(['email', 'nip', 'zgodaPowierzenie', 'zgodaRegulamin'])
    }
    expect((await wyslij(formularz(), { limiter: lim })).w).toBe('link')
  })
})

describe('formularz bez wycieku', () => {
  it('nowy i istniejący adres: ta sama odpowiedź; istniejący dostaje mail „masz konto” i nie ma rejestracji', async () => {
    await createUser(sys, { email: 'jest@firma.example.test', name: 'Jest', password: 'bardzo-dlugie-haslo-2' })
    const nowy = await wyslij(formularz())
    const stary = await wyslij(formularz({ email: 'jest@firma.example.test', nip: NIP2 }))
    expect(nowy.r).toEqual({ ok: true, message: MSG_WYSLANO('wlasciciel@firma.example.test') })
    expect(stary.r).toEqual({ ok: true, message: MSG_WYSLANO('jest@firma.example.test') })
    expect([nowy.w, stary.w]).toEqual(['link', 'konto-istnieje'])
    expect(await sys.registration.count({ where: { rodzaj: 'link' } })).toBe(1)
    // próba „masz konto” zostaje tylko jako wiersz licznika: cofnięta, bez nazwy i dokumentów
    expect(await sys.registration.findFirstOrThrow({ where: { rodzaj: 'konto' } })).toMatchObject({ email: 'jest@firma.example.test', nazwa: '', revokedAt: T0, dokumenty: [] })
    expect(maile.map((m) => m.temat)).toEqual(['Potwierdź adres i załóż firmę w Kompletorze', 'Masz już konto w Kompletorze'])
    // przed potwierdzeniem żadnego skrótu hasła: tabela nie ma takiej kolumny
    const kol = await sys.$queryRaw<{ c: string }[]>`SELECT column_name AS c FROM information_schema.columns WHERE table_name = 'Registration'`
    expect(kol.map((k) => k.c).filter((c) => /pass|hasl/i.test(c))).toEqual([])
  })

  it('limit maili „masz konto” i „NIP zajęty” na adres (godzina i doba), niezależnie od wyniku', async () => {
    await createUser(sys, { email: 'jest@firma.example.test', name: 'Jest', password: 'bardzo-dlugie-haslo-2' })
    const wyniki: (WynikPrzetwarzania | null)[] = []
    for (let i = 0; i <= LIMIT_EMAIL_NA_GODZINE; i++) wyniki.push((await wyslij(formularz({ email: 'jest@firma.example.test', nip: NIP2 }))).w)
    expect(wyniki).toEqual([...Array(LIMIT_EMAIL_NA_GODZINE).fill('konto-istnieje'), 'limit'])
    expect(maile).toHaveLength(LIMIT_EMAIL_NA_GODZINE)
    // NIP zajęty (firma od operatora z tym NIP-em): mail na dowolny adres też liczony per adres
    await sys.organization.update({ where: { id: ORG_A }, data: { settings: { firma: { nazwa: 'Firma A', nip: NIP1 } } } })
    maile = []
    const nip: (WynikPrzetwarzania | null)[] = []
    for (let i = 0; i <= LIMIT_EMAIL_NA_GODZINE; i++) nip.push((await wyslij(formularz({ email: 'ofiara@inna.example.test' }))).w)
    expect(nip).toEqual([...Array(LIMIT_EMAIL_NA_GODZINE).fill('nip-zajety'), 'limit'])
    expect(maile).toHaveLength(LIMIT_EMAIL_NA_GODZINE)
    // sufit dobowy: w kolejnych godzinach po LIMIT na godzinę, razem najwyżej LIMIT na dobę
    maile = []
    let wyslane = 0
    for (let h = 1; h <= 4; h++)
      for (let i = 0; i < LIMIT_EMAIL_NA_GODZINE; i++)
        if ((await wyslij(formularz({ email: 'ofiara@inna.example.test' }), { now: new Date(T0.getTime() + h * 3600_000 + i * 1000) })).w === 'nip-zajety') wyslane++
    expect(wyslane + LIMIT_EMAIL_NA_GODZINE).toBe(LIMIT_EMAIL_NA_DOBE)
    expect(maile).toHaveLength(LIMIT_EMAIL_NA_DOBE - LIMIT_EMAIL_NA_GODZINE)
  })

  it('cudza próba: ten sam adres dostaje nowy link na swoją skrzynkę; sam NIP nie cofa cudzego linku, a firma powstaje raz', async () => {
    await wyslij(formularz())
    const wlasciciel = tokenZMaila()
    // obca osoba z tym samym NIP-em i własnym adresem: link właściciela zostaje ważny
    await wyslij(formularz({ email: 'obcy@inny.example.test', nazwa: 'Obca' }), { now: new Date(T0.getTime() + 60_000) })
    const obcy = tokenZMaila()
    expect(await rejestracjaDoPotwierdzenia(sys, wlasciciel, T0)).toEqual({ nazwa: 'Pracownia Testowa' })
    // obie próby z jednym NIP-em potwierdzane równolegle: jedna firma
    const [a, b] = await Promise.all([potwierdz(wlasciciel), potwierdz(obcy)])
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1)
    expect(await sys.hostingAccount.count()).toBe(1)
    await truncateAll()
    maile = []
    // obca osoba z tym samym adresem: nowy link idzie na skrzynkę właściciela, hasło ustawia ten, kto ma skrzynkę;
    // link właściciela NIE jest cofany (obcy nie zepsuje go nową próbą), a potwierdzenie jednego zamyka drugi
    await wyslij(formularz())
    await wyslij(formularz({ nazwa: 'Podmiana' }), { now: new Date(T0.getTime() + 60_000) })
    expect(maile.filter((m) => LINK_RE.test(m.tekst)).map((m) => m.do)).toEqual(['wlasciciel@firma.example.test', 'wlasciciel@firma.example.test'])
    const [stary, nowy] = linki()
    expect(await rejestracjaDoPotwierdzenia(sys, stary!, T0)).toEqual({ nazwa: 'Pracownia Testowa' })
    expect(await rejestracjaDoPotwierdzenia(sys, nowy!, T0)).toEqual({ nazwa: 'Podmiana' })
    const ok = await potwierdz(stary!)
    expect(ok.ok).toBe(true)
    expect(await rejestracjaDoPotwierdzenia(sys, nowy!, T0)).toBeNull()
    expect(await potwierdz(nowy!)).toMatchObject({ ok: false, powod: 'niewazny' })
    expect(await sys.organization.count({ where: { id: { notIn: [ORG_A, 'test_b'] } } })).toBe(1)
  })

  it('W4: 6 formularzy z NIP-em ofiary i różnymi adresami nie blokują jej rejestracji; druga firma na NIP nie powstanie', async () => {
    for (let i = 0; i < 6; i++) {
      const { w } = await wyslij(formularz({ email: `obcy${i}@inny.example.test`, nazwa: `Obca ${i}` }), { now: new Date(T0.getTime() + i * 1000), ip: `198.51.100.${10 + i}` })
      expect(w).toBe('link')
    }
    maile = []
    const wl = await wyslij(formularz(), { now: new Date(T0.getTime() + 10_000) })
    expect(wl.w).toBe('link')
    expect(maile.map((m) => m.do)).toEqual(['wlasciciel@firma.example.test'])
    expect((await potwierdz(tokenZMaila(), new Date(T0.getTime() + 20_000))).ok).toBe(true)
    // pozostałe linki z tym NIP-em zamknięte; żaden nie założy drugiej firmy
    expect(await sys.registration.count({ where: { nip: NIP1, confirmedAt: null, revokedAt: null } })).toBe(0)
    expect(await sys.hostingAccount.count()).toBe(1)
  })

  it('D10: dwa ważne linki jednego adresu, równoległe potwierdzenie obu = jedna firma i jedno konto', async () => {
    await wyslij(formularz())
    await wyslij(formularz({ nazwa: 'Pracownia Druga' }), { now: new Date(T0.getTime() + 60_000) })
    const [a, b] = linki()
    const wyniki = await Promise.all([potwierdz(a!), potwierdz(b!)])
    expect(wyniki.filter((w) => w.ok)).toHaveLength(1)
    expect(await sys.hostingAccount.count()).toBe(1)
    expect(await sys.user.count({ where: { email: 'wlasciciel@firma.example.test' } })).toBe(1)
  })

  it('D17: 10 równoległych formularzy z jednego adresu = najwyżej limit maili na godzinę', async () => {
    const wyniki = await Promise.all(Array.from({ length: 10 }, (_, i) => wyslij(formularz({ nazwa: `Równoległa ${i}` }))))
    expect(wyniki.filter((x) => x.w === 'link')).toHaveLength(LIMIT_EMAIL_NA_GODZINE)
    expect(wyniki.filter((x) => x.w === 'limit')).toHaveLength(10 - LIMIT_EMAIL_NA_GODZINE)
    expect(maile).toHaveLength(LIMIT_EMAIL_NA_GODZINE)
    expect(await sys.registration.count()).toBe(LIMIT_EMAIL_NA_GODZINE)
  })

  it('D11: sufit instalacji = jawny komunikat, bez maila do osoby, operator raz na godzinę', async () => {
    const wczesniej = new Date(T0.getTime() - 30 * 60_000)
    await sys.registration.createMany({
      data: Array.from({ length: LIMIT_INSTALACJI_NA_GODZINE }, (_, i) => ({
        email: `fala${i}@spam.example.test`,
        nip: NIP2,
        nazwa: '',
        rodzaj: 'konto',
        dokumenty: [],
        ip: '192.0.2.1',
        tokenHash: `fala-${String(i).padStart(4, '0')}`.padEnd(64, 'x'),
        expiresAt: new Date(wczesniej.getTime() + 24 * 3600_000),
        revokedAt: wczesniej,
        createdAt: wczesniej,
      })),
    })
    const alarm = { ostatni: 0 }
    const logi: string[] = []
    const pierwszy = await wyslij(formularz(), { alarm, log: (m) => logi.push(m) })
    expect(pierwszy.r).toEqual({ ok: false, message: MSG_PRZECIAZONA })
    expect(pierwszy.w).toBeNull()
    const drugi = await wyslij(formularz({ email: 'inny@firma.example.test' }), { alarm, now: new Date(T0.getTime() + 10 * 60_000) })
    expect(drugi.r).toEqual({ ok: false, message: MSG_PRZECIAZONA })
    expect(maile.map((m) => [m.do, m.temat])).toEqual([['operator@example.test', 'Kompletor: rejestracja chwilowo przeciążona']])
    expect(logi.some((l) => l.includes('sufit'))).toBe(true)
    // ścieżka po odpowiedzi (wyścig z odczytem przed odpowiedzią): `limit`, bez maila do osoby; po godzinie kolejny alarm
    const w = await przetworzRejestracje(sys, { nazwa: 'X', nip: NIP1, email: 'x@firma.example.test', zgodaMarketing: false, dokumenty: [] }, IP, {
      env: ENV,
      now: new Date(T0.getTime() + 20 * 60_000),
      log: ciche,
      transport,
      alarmSufitu: alarm,
    })
    expect(w).toBe('limit')
    expect(maile).toHaveLength(1)
    // ten sam stan alarmu po godzinie od pierwszego maila: kolejny mail do operatora
    await przetworzRejestracje(sys, { nazwa: 'X', nip: NIP1, email: 'y@firma.example.test', zgodaMarketing: false, dokumenty: [] }, IP, {
      env: ENV,
      now: new Date(T0.getTime() + 29 * 60_000),
      log: ciche,
      transport,
      alarmSufitu: { ostatni: alarm.ostatni - 3600_000 },
    })
    expect(maile.filter((m) => m.do === 'operator@example.test')).toHaveLength(2)
    expect(await sys.registration.count({ where: { rodzaj: 'link' } })).toBe(0)
  })

  it('limit per IP, per adres; pułapka i zbyt szybkie wypełnienie = bez zapisu', async () => {
    const lim = new SlidingLimiter(2, 60_000)
    expect((await wyslij(formularz(), { limiter: lim })).r.ok).toBe(true)
    expect((await wyslij(formularz({ nip: NIP2 }), { limiter: lim })).r.ok).toBe(true)
    expect((await wyslij(formularz(), { limiter: lim })).r.ok).toBe(false)
    // limit per adres: trzecia rejestracja w godzinie przechodzi, czwarta już nie (ta sama odpowiedź, bez linku)
    expect((await wyslij(formularz())).w).toBe('link')
    expect((await wyslij(formularz())).w).toBe('limit')
    expect(await sys.registration.count()).toBe(3)
    await truncateAll()
    expect((await wyslij(formularz({ pulapka: 'http://spam.example.test' }))).w).toBe('bot')
    expect((await wyslij(formularz({ znacznik: znacznikFormularza(ENV, new Date(T0.getTime() - 500)) }))).w).toBe('bot')
    expect((await wyslij(formularz({ znacznik: '1700000000000.podrobiony' }))).w).toBe('bot')
    expect(await sys.registration.count()).toBe(0)
  })
})

describe('potwierdzenie', () => {
  it('podrobiony, wygasły i cofnięty token: odmowa; GET niczego nie zakłada', async () => {
    expect((await potwierdz('A'.repeat(43))).ok).toBe(false)
    await wyslij(formularz())
    const stary = tokenZMaila()
    expect(await rejestracjaDoPotwierdzenia(sys, stary, T0)).toEqual({ nazwa: 'Pracownia Testowa' })
    const wygasly = await potwierdz(stary, new Date(T0.getTime() + 25 * 3600_000))
    expect(wygasly).toMatchObject({ ok: false, powod: 'niewazny' })
    // nowsza próba z tym samym adresem nie cofa starszego linku (obcy nie zepsuje linku właściciela)
    await wyslij(formularz({ nazwa: 'Pracownia Druga' }), { now: new Date(T0.getTime() + 60_000) })
    expect(await rejestracjaDoPotwierdzenia(sys, stary, T0)).toEqual({ nazwa: 'Pracownia Testowa' })
    expect(await sys.organization.count({ where: { id: { notIn: [ORG_A, 'test_b'] } } })).toBe(0)
  })

  it('hasło przy potwierdzeniu: za krótkie albo różne = odmowa bez firmy, link dalej ważny', async () => {
    await wyslij(formularz())
    const t = tokenZMaila()
    expect(await potwierdz(t, T0, { haslo: 'krotkie', powtorz: 'krotkie' })).toMatchObject({ ok: false, powod: 'haslo', message: MSG_HASLO_SLABE })
    expect(await potwierdz(t, T0, { haslo: 'bardzo-dlugie-haslo-1', powtorz: 'bardzo-dlugie-haslo-2' })).toMatchObject({ ok: false, powod: 'haslo', message: MSG_HASLO_ROZNE })
    expect(await sys.hostingAccount.count()).toBe(0)
    expect(await rejestracjaDoPotwierdzenia(sys, t, T0)).toEqual({ nazwa: 'Pracownia Testowa' })
  })

  it('zakłada firmę z kontem trial, akceptacjami z IP i historią; drugi klik = „już użyty”', async () => {
    await wyslij(formularz({ zgodaMarketing: true }), { ip: '198.51.100.7' })
    const t = tokenZMaila()
    // prawdziwy skrót argon2: właściciel loguje się hasłem ustawionym przy potwierdzeniu
    const r = await potwierdzRejestracje(sys, t, HASLO, { ip: '198.51.100.8' }, { ...potwierdzDeps(), hash: undefined })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const org = await sys.organization.findUniqueOrThrow({ where: { id: r.organizationId } })
    expect(org.name).toBe('Pracownia Testowa')
    expect((org.settings as { firma?: { nip?: string } }).firma?.nip).toBe(NIP1)
    const konto = await sys.hostingAccount.findUniqueOrThrow({ where: { organizationId: r.organizationId } })
    expect(konto).toMatchObject({ stan: 'trial', pakiet: 'Start', limitZamowienMiesiac: 300, limitUzytkownikow: null, limitKontKanalow: null })
    expect(konto.koniecProby?.toISOString()).toBe('2027-01-01T10:00:00.000Z')
    const czl = await sys.membership.findMany({ where: { organizationId: r.organizationId } })
    expect(czl.map((m) => m.role)).toEqual(['WLASCICIEL'])
    const akc = await sys.documentAcceptance.findMany({ where: { organizationId: r.organizationId }, orderBy: { dokument: 'asc' } })
    expect(akc.map((a) => [a.dokument, a.wersja, a.ip])).toEqual([
      ['regulamin', '1.0', '198.51.100.7'],
      ['umowa-powierzenia', '1.0', '198.51.100.7'],
    ])
    const hist = await sys.auditLog.findMany({ where: { organizationId: r.organizationId }, select: { entity: true } })
    expect(hist.map((h) => h.entity).sort()).toEqual(['DocumentAcceptance', 'HostingAccount', 'Organization'])
    expect(await sys.session.count({ where: { userId: r.userId } })).toBe(1)
    const user = await sys.user.findUniqueOrThrow({ where: { id: r.userId } })
    expect(await verifyPassword(user.passwordHash, HASLO.haslo)).toBe(true)
    // zgoda na nowości z datą
    expect(await sys.registration.findFirstOrThrow({ where: { organizationId: r.organizationId } })).toMatchObject({ zgodaMarketing: true, zgodaMarketingAt: T0 })
    // powiadomienie operatora: nazwa, NIP i e-mail właściciela
    expect(maile.find((m) => m.do === 'operator@example.test')?.tekst).toContain(NIP1)
    const drugi = await potwierdz(t)
    expect(drugi).toMatchObject({ ok: false, powod: 'uzyty' })
    // okres próbny raz na NIP: kolejny formularz z tym NIP-em dostaje mail, nie link
    expect((await wyslij(formularz({ email: 'inny@firma.example.test' }))).w).toBe('nip-zajety')
  })

  it('10 równoległych potwierdzeń tego samego linku = jedna firma', async () => {
    await wyslij(formularz())
    const t = tokenZMaila()
    const wyniki = await Promise.all(Array.from({ length: 10 }, () => potwierdz(t)))
    expect(wyniki.filter((w) => w.ok)).toHaveLength(1)
    expect(wyniki.filter((w) => !w.ok).map((w) => (w.ok ? '' : w.powod))).toEqual(Array(9).fill('uzyty'))
    expect(await sys.hostingAccount.count()).toBe(1)
    expect(await sys.user.count({ where: { email: 'wlasciciel@firma.example.test' } })).toBe(1)
  })
})

describe('izolacja, koniec próby, uśpienie', () => {
  it('rola aplikacji nie czyta rejestracji; nowa firma nie widzi firmy A', async () => {
    await wyslij(formularz())
    const r = await potwierdz(tokenZMaila())
    if (!r.ok) throw new Error('brak firmy')
    const db = createOrgClient(r.organizationId, { appConnectionString: testAppDbUrl() })
    try {
      await expect(db.registration.count()).rejects.toThrow()
      expect(await db.hostingAccount.count()).toBe(1)
      expect(await db.warehouse.count({ where: { organizationId: ORG_A } })).toBe(0)
    } finally {
      await db.$disconnect()
    }
  })

  it('po końcu próby trial → active bez komunikatu (zaległość ustawia tylko operator); firma bez kanału i zamówień uśpiona, firma A nie', async () => {
    await wyslij(formularz())
    const r = await potwierdz(tokenZMaila())
    if (!r.ok) throw new Error('brak firmy')
    expect(await firmyUspione(sys)).toEqual(new Set([r.organizationId]))
    expect(await zakonczOkresyProbne(sys, new Date(T0.getTime() + 20 * 24 * 3600_000), ciche)).toBe(0)
    expect(await zakonczOkresyProbne(sys, new Date(koniecOkresuProbnego(T0).getTime() + 1000), ciche)).toBe(1)
    const konto = await sys.hostingAccount.findUniqueOrThrow({ where: { organizationId: r.organizationId } })
    expect(konto.stan).toBe('active')
    expect(konto.terminPlatnosci).toBeNull()
    expect(konto.komunikat ?? '').toBe('')
    const wpis = await sys.auditLog.findFirstOrThrow({ where: { organizationId: r.organizationId, actorId: 'system:koniec-proby' } })
    expect(wpis.after).toMatchObject({ stan: 'active' })
    // powtórka niczego nie zmienia (idempotentnie), także po ręcznym past_due operatora
    expect(await zakonczOkresyProbne(sys, new Date(koniecOkresuProbnego(T0).getTime() + 5000), ciche)).toBe(0)
    await sys.hostingAccount.update({ where: { organizationId: r.organizationId }, data: { stan: 'past_due', terminPlatnosci: new Date(T0.getTime() + 40 * 24 * 3600_000) } })
    expect(await zakonczOkresyProbne(sys, new Date(koniecOkresuProbnego(T0).getTime() + 9000), ciche)).toBe(0)
    expect((await sys.hostingAccount.findUniqueOrThrow({ where: { organizationId: r.organizationId } })).stan).toBe('past_due')
  })

  it('koniec próby: firma od operatora z kontem trial po dacie nietknięta; komunikat operatora zostaje', async () => {
    const poDacie = new Date(T0.getTime() - 24 * 3600_000).toISOString()
    await sys.hostingAccount.create({
      data: { organizationId: ORG_A, ...wierszZDanych({ stan: 'trial', pakiet: 'Pilot', limity: { zamowieniaNaMiesiac: null, uzytkownicy: null, kontaKanalow: null }, koniecProby: poDacie, terminPlatnosci: null, komunikat: 'Pilot do końca roku.' }) },
    })
    await wyslij(formularz())
    const r = await potwierdz(tokenZMaila())
    if (!r.ok) throw new Error('brak firmy')
    await sys.hostingAccount.update({ where: { organizationId: r.organizationId }, data: { komunikat: 'Faktura wyjdzie 05.01.' } })
    expect(await zakonczOkresyProbne(sys, new Date(koniecOkresuProbnego(T0).getTime() + 1000), ciche)).toBe(1)
    expect(await sys.hostingAccount.findUniqueOrThrow({ where: { organizationId: ORG_A } })).toMatchObject({ stan: 'trial', komunikat: 'Pilot do końca roku.' })
    expect(await sys.hostingAccount.findUniqueOrThrow({ where: { organizationId: r.organizationId } })).toMatchObject({ stan: 'active', komunikat: 'Faktura wyjdzie 05.01.' })
  })
})

describe('pomocnicze', () => {
  it('sprzątanie: niepotwierdzone po 30 dniach znikają, potwierdzone zostają', async () => {
    await wyslij(formularz())
    const stary = tokenZMaila()
    await wyslij(formularz({ nazwa: 'Pracownia Druga' }), { now: new Date(T0.getTime() + 60_000) })
    await wyslij(formularz({ email: 'trzeci@firma.example.test', nip: NIP2 }), { now: new Date(T0.getTime() + 120_000) })
    const t3 = tokenZMaila()
    expect((await potwierdz(t3)).ok).toBe(true)
    expect(stary).not.toBe(t3)
    // dzień później nic nie usunięte
    expect(await sprzatajRejestracje(sys, new Date(T0.getTime() + 25 * 3600_000))).toBe(0)
    // po 30 dniach: obie niepotwierdzone usunięte, potwierdzona zostaje
    expect(await sprzatajRejestracje(sys, new Date(T0.getTime() + REJESTRACJA_PRZECHOWANIE_MS + 3 * 60_000))).toBe(2)
    expect(await sys.registration.count({ where: { confirmedAt: { not: null } } })).toBe(1)
    expect(await sys.registration.count()).toBe(1)
  })

  it('koniec okresu próbnego: miesiąc kalendarzowy, koniec miesiąca przycięty', () => {
    expect(koniecOkresuProbnego(new Date('2027-01-31T08:00:00Z')).toISOString()).toBe('2027-02-28T08:00:00.000Z')
    expect(koniecOkresuProbnego(new Date('2026-12-15T08:00:00Z')).toISOString()).toBe('2027-01-15T08:00:00.000Z')
  })

  it('przetworzRejestracje bez PANEL_URL: błąd w logu, bez zapisu', async () => {
    const w = await przetworzRejestracje(
      sys,
      { nazwa: 'X', nip: NIP1, email: 'x@firma.example.test', zgodaMarketing: false, dokumenty: [] },
      IP,
      { env: { ...ENV, PANEL_URL: '' }, now: T0, log: ciche, transport },
    )
    expect(w).toBe('blad')
    expect(await sys.registration.count()).toBe(0)
  })
})
