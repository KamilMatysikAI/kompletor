// Hosting, część bez bazy: treść POST /firmy, poczta instancji z env, wyłącznik akceptacji dokumentów i kogo dotyczy,
// pozycja „Rozliczenia” w nawigacji (tylko w hostingu i z uprawnieniem ustawień), limit treści żądania operatora bez
// Content-Length oraz ekran Rozliczenia = 404 poza hostingiem i dla firmy bez konta hostingu. Regresja: w self-hoście nawigacja jak dotąd.
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/panel/kontekst', () => ({ requirePermission: vi.fn(async () => ({ db: {}, user: { id: 'u' }, organization: { organizationId: 'org' } })) }))

const { akceptacjaDotyczy, dokumentyZEnv, dokumentyZFormularza, podzielDoAkceptacji } = await import('@/lib/hosting/dokumenty')
const { pocztaInstancjiZEnv, zaproszeniaPocztaInstancji } = await import('@/lib/hosting/poczta-instancji')
const { parseNowaFirma } = await import('@/lib/operator/zakladanie')
const { MAX_TRESC, trescJson, TrescError } = await import('@/lib/operator/dostep')
const { dzialyUstawien, zbudujMenu } = await import('@/lib/panel/nawigacja')
const { ALL_PERMISSIONS } = await import('@/lib/auth/uprawnienia')
const { maKontoHostingu } = await import('@/lib/panel/uzytkownicy')

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('treść POST /firmy', () => {
  it('poprawna treść, normalizacja adresu i nazwy; slug wymagany', () => {
    expect(parseNowaFirma({ nazwa: '  Sklep\u0007 Nowy ', slug: 'sklep-nowy', wlasciciel: { email: ' Ktos@Firma.test ' } })).toEqual({ nazwa: 'Sklep  Nowy', slug: 'sklep-nowy', wlasciciel: { email: 'ktos@firma.test' }, hosting: null })
    expect(parseNowaFirma({ nazwa: 'X', slug: 'firma-x', wlasciciel: { email: 'a@b.test' }, hosting: { stan: 'trial' } })).toMatchObject({ slug: 'firma-x', hosting: { stan: 'trial' } })
  })
  it('odrzuca: nieznane pola (także rolę i uprawnienia), zły adres, zarezerwowany slug, za długą nazwę', () => {
    for (const zle of [
      null,
      [],
      { nazwa: 'X', wlasciciel: { email: 'a@b.test' } },
      { nazwa: 'X', slug: '', wlasciciel: { email: 'a@b.test' } },
      { nazwa: 'X', slug: 'x', wlasciciel: { email: 'a@b.test' }, rola: 'BIURO' },
      { nazwa: 'X', slug: 'x', wlasciciel: { email: 'a@b.test', uprawnienia: ['ustawienia'] } },
      { nazwa: 'X', slug: 'x', wlasciciel: { email: 'a@' } },
      { nazwa: 'X', slug: 'x', wlasciciel: 'a@b.test' },
      { nazwa: 'X', slug: 'demo', wlasciciel: { email: 'a@b.test' } },
      { nazwa: 'X', slug: '../a', wlasciciel: { email: 'a@b.test' } },
      { nazwa: 'x'.repeat(121), slug: 'x', wlasciciel: { email: 'a@b.test' } },
    ])
      expect(() => parseNowaFirma(zle), JSON.stringify(zle)).toThrow()
  })
})

describe('poczta instancji', () => {
  const pelna = { APP_MODE: 'hosted', POCZTA_WYSYLKA: '1', POCZTA_INSTANCJI_HOST: 'smtp.example.test', POCZTA_INSTANCJI_NADAWCA: 'konta@example.test' }
  it('konfiguracja tylko w hostingu i przy włączonej wysyłce; domyślnie port 587 i STARTTLS', () => {
    expect(pocztaInstancjiZEnv(pelna)).toMatchObject({ ok: true, poczta: { smtp: { host: 'smtp.example.test', port: 587, bezpieczenstwo: 'STARTTLS', login: null }, nadawca: { email: 'konta@example.test', nazwa: 'Kompletor' } } })
    expect(pocztaInstancjiZEnv({ ...pelna, APP_MODE: 'self-host' }).ok).toBe(false)
    expect(pocztaInstancjiZEnv({ ...pelna, POCZTA_WYSYLKA: '0' }).ok).toBe(false)
    expect(pocztaInstancjiZEnv({ ...pelna, POCZTA_INSTANCJI_NADAWCA: 'nie-adres' }).ok).toBe(false)
    expect(pocztaInstancjiZEnv({ ...pelna, POCZTA_INSTANCJI_PORT: '70000' }).ok).toBe(false)
    expect(pocztaInstancjiZEnv({ ...pelna, POCZTA_INSTANCJI_BEZPIECZENSTWO: 'ssl' }).ok).toBe(false)
  })
  it('wysyłka: SENT = doręczone; odmowa serwera = link wraca operatorowi, w logu bez linku i bez pełnego adresu', async () => {
    const logi: string[] = []
    const msg = { id: 'inv1', email: 'wlasciciel@firma.test', organizationName: 'Firma', role: 'WLASCICIEL' as const, link: 'https://panel.example.test/zaproszenie?t=' + 'x'.repeat(43), expiresAt: new Date('2026-11-20T00:00:00Z') }
    const ok = zaproszeniaPocztaInstancji({ ...pelna }, { transport: () => ({ wyslij: async () => ({ kind: 'SENT', messageId: null }) }), log: (m) => logi.push(m) })
    expect(await ok.send(msg)).toEqual({ delivered: true })
    const zle = zaproszeniaPocztaInstancji({ ...pelna }, { transport: () => ({ wyslij: async () => ({ kind: 'REJECTED', error: `550 ${msg.link} ${msg.email}` }) }), log: (m) => logi.push(m) })
    expect(await zle.send(msg)).toEqual({ delivered: false })
    const brak = zaproszeniaPocztaInstancji({ APP_MODE: 'hosted' }, { log: (m) => logi.push(m) })
    expect(await brak.send(msg)).toEqual({ delivered: false })
    expect(logi).toHaveLength(2)
    expect(logi.join('\n')).not.toContain('x'.repeat(43))
    expect(logi.join('\n')).not.toContain('wlasciciel@firma.test')
    expect(logi[0]).toContain('REJECTED: 550)')
  })
  it('błąd poczty w logu: sam kod SMTP, bez cytowanej treści (także quoted-printable i base64)', async () => {
    const token = 'Ab3_-'.repeat(9).slice(0, 43)
    const link = `https://panel.example.test/zaproszenie?t=${token}`
    const b64 = Buffer.from(link).toString('base64')
    const przypadki: [string, string][] = [
      [`554 5.6.0 Message rejected: <a href=3D"https://panel.example.test/zaproszenie?t=3D${token.slice(0, 20)}=\r\n${token.slice(20)}">`, '554 5.6.0'],
      [`552-5.7.0 content: ${b64}`, '552 5.7.0'],
      [`550 bad link https://panel.example.test/zaproszenie?a=1&amp;t=${token}`, '550'],
      ['Connection timeout', 'bez kodu SMTP'],
    ]
    for (const [blad, kod] of przypadki) {
      const logi: string[] = []
      const msg = { id: 'inv1', email: 'wlasciciel@firma.test', organizationName: 'Firma', role: 'WLASCICIEL' as const, link, expiresAt: new Date('2026-11-20T00:00:00Z') }
      const s = zaproszeniaPocztaInstancji({ ...pelna }, { transport: () => ({ wyslij: async () => ({ kind: 'REJECTED', error: blad }) }), log: (m) => logi.push(m) })
      expect(await s.send(msg)).toEqual({ delivered: false })
      expect(logi).toHaveLength(1)
      expect(logi[0]).toContain(`REJECTED: ${kod})`)
      for (const ciag of [token.slice(0, 20), token.slice(20), b64.slice(0, 30), 'zaproszenie?']) expect(logi[0]).not.toContain(ciag)
    }
  })
})

describe('akceptacja dokumentów: kogo dotyczy', () => {
  const k = { aktywne: true as const, dokumenty: [] }
  it('tylko właściciel, nie przy koncie zawieszonym ani zamkniętym, nie przy wyłączonym wyłączniku', () => {
    expect(akceptacjaDotyczy(k, { rola: 'WLASCICIEL', hosting: 'active' })).toBe(true)
    expect(akceptacjaDotyczy(k, { rola: 'WLASCICIEL', hosting: null })).toBe(true)
    expect(akceptacjaDotyczy(k, { rola: 'BIURO', hosting: 'active' })).toBe(false)
    expect(akceptacjaDotyczy(k, { rola: 'MAGAZYN', hosting: 'trial' })).toBe(false)
    expect(akceptacjaDotyczy(k, { rola: 'WLASCICIEL', hosting: 'suspended' })).toBe(false)
    expect(akceptacjaDotyczy(k, { rola: 'WLASCICIEL', hosting: 'closed' })).toBe(false)
    expect(akceptacjaDotyczy({ aktywne: false, powod: null }, { rola: 'WLASCICIEL', hosting: 'active' })).toBe(false)
  })
})

describe('nowa wersja dokumentu: data wejścia w życie', () => {
  const env = {
    APP_MODE: 'hosted',
    DOKUMENTY_AKCEPTACJA: '1',
    DOKUMENT_REGULAMIN_WERSJA: '2.0',
    DOKUMENT_REGULAMIN_URL: 'https://example.com/regulamin',
    DOKUMENT_UMOWA_POWIERZENIA_WERSJA: '1.0',
    DOKUMENT_UMOWA_POWIERZENIA_URL: 'https://example.com/umowa',
  }
  const konf = (extra: Record<string, string> = {}) => {
    const k = dokumentyZEnv({ ...env, ...extra })
    if (!k.aktywne) throw new Error(`nieaktywne: ${k.powod}`)
    return k.dokumenty
  }
  const stare = [
    { dokument: 'regulamin', wersja: '1.0' },
    { dokument: 'umowa-powierzenia', wersja: '1.0' },
  ]
  const nazwy = (d: { rodzaj: string }[]) => d.map((x) => x.rodzaj)

  it('data z env = początek dnia w Polsce; bez daty = od razu; zły format albo dzień = konfiguracja nieaktywna z powodem', () => {
    const [reg, umowa] = konf({ DOKUMENT_REGULAMIN_OD: '2026-12-15' })
    expect(reg!.od?.toISOString()).toBe('2026-12-14T23:00:00.000Z')
    expect(umowa!.od).toBeNull()
    for (const zla of ['15.12.2026', '2026-02-30', '2026-12-15T10:00']) {
      const k = dokumentyZEnv({ ...env, DOKUMENT_REGULAMIN_OD: zla })
      expect(k).toEqual({ aktywne: false, powod: expect.stringContaining('DOKUMENT_REGULAMIN_OD') })
    }
  })

  it('przed dniem wejścia: firma po wcześniejszej akceptacji dostaje pasek, nie ekran blokujący', () => {
    const d = konf({ DOKUMENT_REGULAMIN_OD: '2026-12-15' })
    const s = podzielDoAkceptacji(d, stare, new Date('2026-12-14T22:59:59Z'))
    expect(nazwy(s.blokujace)).toEqual([])
    expect(nazwy(s.przedTerminem)).toEqual(['regulamin'])
  })

  it('od dnia wejścia (północ w Polsce): ekran blokujący jak dotąd', () => {
    const d = konf({ DOKUMENT_REGULAMIN_OD: '2026-12-15' })
    for (const now of ['2026-12-14T23:00:00Z', '2027-01-10T12:00:00Z']) {
      const s = podzielDoAkceptacji(d, stare, new Date(now))
      expect(nazwy(s.blokujace)).toEqual(['regulamin'])
      expect(nazwy(s.przedTerminem)).toEqual([])
    }
  })

  it('pierwsza akceptacja (żadnej wersji danego dokumentu) blokuje od razu, także przed datą', () => {
    const d = konf({ DOKUMENT_REGULAMIN_OD: '2026-12-15', DOKUMENT_UMOWA_POWIERZENIA_OD: '2026-12-15' })
    const s = podzielDoAkceptacji(d, [], new Date('2026-12-01T12:00:00Z'))
    expect(nazwy(s.blokujace)).toEqual(['regulamin', 'umowa-powierzenia'])
    expect(nazwy(podzielDoAkceptacji(d, [{ dokument: 'regulamin', wersja: '1.0' }], new Date('2026-12-01T12:00:00Z')).blokujace)).toEqual(['umowa-powierzenia'])
  })

  it('bieżąca wersja zaakceptowana: nic; nowa wersja bez daty: ekran od razu', () => {
    const d = konf()
    expect(podzielDoAkceptacji(d, [...stare, { dokument: 'regulamin', wersja: '2.0' }], new Date('2026-12-01T12:00:00Z'))).toEqual({ blokujace: [], przedTerminem: [] })
    expect(nazwy(podzielDoAkceptacji(d, stare, new Date('2026-12-01T12:00:00Z')).blokujace)).toEqual(['regulamin'])
  })

  it('zapis z paska obejmuje tylko dokumenty widziane w formularzu', () => {
    const d = konf()
    const f = new FormData()
    f.set('wersja-regulamin', '2.0')
    expect(nazwy(dokumentyZFormularza(d, f))).toEqual(['regulamin'])
  })
})

describe('nawigacja: Rozliczenia', () => {
  const wszystkie = new Set<string>(ALL_PERMISSIONS)
  const hrefy = (p: { uprawnienia: ReadonlySet<string>; hosting?: boolean }) => dzialyUstawien({ maBl: false, ...p }).flatMap((d) => d.zakladki.map((z) => z.href))
  const wMenu = (p: { uprawnienia: ReadonlySet<string>; hosting?: boolean }) =>
    JSON.stringify(zbudujMenu({ maBl: false, liczniki: { zamowienia: 0, braki: 0 }, ...p }))
  it('tylko w hostingu i tylko z uprawnieniem ustawień', () => {
    expect(hrefy({ uprawnienia: wszystkie, hosting: true })).toContain('/ustawienia/rozliczenia')
    expect(hrefy({ uprawnienia: new Set(['zamowienia']), hosting: true })).not.toContain('/ustawienia/rozliczenia')
  })
  it('regresja self-host: bez Rozliczeń, reszta ustawień i menu jak bez flagi hostingu', () => {
    expect(hrefy({ uprawnienia: wszystkie, hosting: false })).not.toContain('/ustawienia/rozliczenia')
    expect(hrefy({ uprawnienia: wszystkie })).toEqual(hrefy({ uprawnienia: wszystkie, hosting: false }))
    expect(hrefy({ uprawnienia: wszystkie, hosting: true }).filter((h) => h !== '/ustawienia/rozliczenia')).toEqual(hrefy({ uprawnienia: wszystkie }))
    expect(wMenu({ uprawnienia: wszystkie })).toEqual(wMenu({ uprawnienia: wszystkie, hosting: false }))
    expect(wMenu({ uprawnienia: wszystkie })).not.toContain('/ustawienia/rozliczenia')
  })
})

describe('limit treści żądania operatora', () => {
  const zadanie = (chunks: Uint8Array[], headers: Record<string, string> = {}) =>
    new Request('http://localhost/api/operator/v1/firmy', {
      method: 'POST',
      headers,
      body: new ReadableStream({
        start(c) {
          for (const ch of chunks) c.enqueue(ch)
          c.close()
        },
      }),
      duplex: 'half',
    } as RequestInit)
  it('bez Content-Length i z zaniżonym: ponad limit = 413, w limicie = JSON', async () => {
    const duzo = new TextEncoder().encode('"' + 'a'.repeat(MAX_TRESC) + '"')
    await expect(trescJson(zadanie([duzo]))).rejects.toBeInstanceOf(TrescError)
    await expect(trescJson(zadanie([duzo], { 'content-length': '10' }))).rejects.toMatchObject({ status: 413 })
    expect(await trescJson(zadanie([new TextEncoder().encode('{"a":'), new TextEncoder().encode('1}')]))).toEqual({ a: 1 })
  })
})

/**
 * Pierwszy import strony panelu ciągnie cały graf modułów; w pełnym przebiegu (300 plików naraz) potrafi przekroczyć
 * domyślne 5 s vitest. Jawny limit chroni przed fałszywą czerwienią, nie mierzy szybkości.
 */
const IMPORT_STRONY_MS = 60_000

describe('ekran Rozliczenia', () => {
  it('poza hostingiem 404 (także z uprawnieniem ustawień)', async () => {
    vi.stubEnv('APP_MODE', 'self-host')
    const strona = await import('@/app/(panel)/ustawienia/rozliczenia/page')
    await expect(strona.default()).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/)
  }, IMPORT_STRONY_MS)
  it('w hostingu firma bez konta hostingu (np. założona przed hostingiem): 404, zakładki brak', async () => {
    vi.stubEnv('APP_MODE', 'hosted')
    const strona = await import('@/app/(panel)/ustawienia/rozliczenia/page')
    // kontekst z atrapy: firma bez pola `hosting`
    await expect(strona.default()).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/)
    expect(maKontoHostingu(null, { appMode: 'hosted' })).toBe(false)
    expect(maKontoHostingu(undefined, { appMode: 'hosted' })).toBe(false)
    expect(maKontoHostingu('active', { appMode: 'hosted' })).toBe(true)
    expect(maKontoHostingu('suspended', { appMode: 'hosted' })).toBe(true)
    expect(maKontoHostingu('active', { appMode: 'self-host' })).toBe(false)
    const zakladki = dzialyUstawien({ uprawnienia: new Set<string>(ALL_PERMISSIONS), maBl: false, hosting: maKontoHostingu(null, { appMode: 'hosted' }) }).flatMap((d) => d.zakladki.map((z) => z.href))
    expect(zakladki).not.toContain('/ustawienia/rozliczenia')
  }, IMPORT_STRONY_MS)
})
