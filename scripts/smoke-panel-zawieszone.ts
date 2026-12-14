// r2: przejście po ekranach panelu firmy z zawieszonym kontem hostingu. Każdy adres z drzewa nawigacji
// (lib/panel/nawigacja.ts, adresyWDrzewie) ma odpowiedzieć 200 dla zalogowanego właściciela, kiedy panel czyta klientem
// tylko do odczytu: żaden ekran nie może zapisywać przy samym wyświetleniu. Drugi przebieg (konto aktywne) jest kontrolą:
// ekran, który pada w obu stanach, nie pada przez zawieszenie.
//
// Poza drzewem nawigacji także ekrany z danymi klienta, które zapisują wpis dziennika podglądów: karta
// zamówienia, szukanie po kliencie (`qz` z polem „także w danych klientów”) i PDF dokumentu KSeF (gdy firma ma
// przyjęty dokument; inaczej pominięte z opisem). Karta zamówienia i „Ustawienia → Poczta → Wiadomości do klienta”
// (z drzewa) sprawdzają też odczyt szablonów wiadomości bez zapisu, ale tylko na firmie bez szablonów startowych
// (skrypt mówi, czy tak było).
//
// Tylko lokalna baza deweloperska. Self-host: skrypt zakłada firmę demo (gdy jej nie ma; dane fikcyjne), ustawia stan
// konta hostingu firmy demo, zdejmuje wymóg zmiany hasła konta demo i zakłada sesję wprost w bazie (bez hasła).
// Tryb hosted (`APP_MODE=hosted`; demo w nim nie powstaje, a tylko w nim jest „Ustawienia → Rozliczenia”): podaj
// istniejącą lokalną firmę `--firma <id>`; sesja na jej pierwszego aktywnego właściciela, a stan konta hostingu po
// przebiegu wraca do stanu sprzed skryptu (konto, którego nie było, jest usuwane).
//   npm run dev  (osobno, ta sama baza i ten sam APP_MODE)
//   npx tsx scripts/smoke-panel-zawieszone.ts --tak http://127.0.0.1:3100
//   APP_MODE=hosted npx tsx scripts/smoke-panel-zawieszone.ts --tak --firma <id> http://127.0.0.1:3100
// Kod wyjścia: 0 = każdy ekran 200 przy zawieszeniu, 1 = lista ekranów z błędem.
import 'dotenv/config'
import type { PrismaClient } from '@prisma/client'
import { appModeOf, createOrgClient, createSystemClient } from '../lib/db'
import { SESSION_COOKIE, startSession } from '../lib/auth/sesje'
import { DEMO_EMAIL, DEMO_ORG, zalozDemo } from '../lib/instalacja/demo'
import { zapieczetujFraze } from '../lib/klienci/fraza-token'
import { adresyWDrzewie, wezelDla } from '../lib/panel/nawigacja'
import { STARTOWE } from '../lib/wiadomosci/szablony'

const LOKALNE = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

function bazaLokalna(url: string | undefined): boolean {
  if (!url) return false
  try {
    return LOKALNE.has(new URL(url).hostname)
  } catch {
    return false
  }
}

type Stan = 'suspended' | 'active'
type Wynik = { adres: string; status: number; uwaga?: string }

/** Adres spoza drzewa nawigacji: ekran (HTML z banerem) albo plik (PDF, bez banera). */
interface Dodatkowy {
  adres: string
  plik?: boolean
}

/** Karta zamówienia, szukanie po kliencie i PDF dokumentu firmy `org` (każdy zapisuje wpis dziennika podglądów). */
async function adresyDodatkowe(sys: PrismaClient, org: string, userId: string): Promise<{ adresy: Dodatkowy[]; pominiete: string[] }> {
  const adresy: Dodatkowy[] = []
  const pominiete: string[] = []
  const z = await sys.order.findFirst({ where: { organizationId: org }, orderBy: { createdAt: 'desc' }, select: { id: true } })
  if (z) adresy.push({ adres: `/zamowienia/${z.id}` })
  else pominiete.push('karta zamówienia (firma bez zamówień)')
  // fraza fikcyjna; `klienci: true` = także fragment w danych klientów. Bez klucza danych klientów w .env pieczętowanie
  // frazy odmawia: szukanie pominięte (dane klienta odszyfrowuje tylko lib/klienci, strażnik tests/klienci-straznik.test.ts)
  let qz: string | null = null
  try {
    qz = zapieczetujFraze(process.env, org, userId, 'smoke@example.test', new Date(), { klienci: true })
  } catch {
    pominiete.push('szukanie po kliencie (brak klucza danych klientów w .env)')
  }
  if (qz) adresy.push({ adres: `/zamowienia?qz=${encodeURIComponent(qz)}` })
  const d = await sys.ksefInvoiceDraft.findFirst({ where: { organizationId: org, status: 'PRZYJETA' }, select: { id: true } })
  if (d) adresy.push({ adres: `/api/faktury/pdf?d=${d.id}`, plik: true })
  else pominiete.push('PDF dokumentu (firma bez dokumentu przyjętego w KSeF; PDF przy zawieszeniu pokrywa tests/faktury-ksef.integration.test.ts)')
  return { adresy, pominiete }
}

function uwagaOdpowiedzi(r: Response, tresc: string, stan: Stan, plik: boolean): string | undefined {
  if (r.status >= 300 && r.status < 400) return `przekierowanie na ${r.headers.get('location')}`
  if (plik && r.status === 200 && !(r.headers.get('content-type') ?? '').includes('application/pdf')) return 'odpowiedź nie jest PDF-em'
  if (/ZapisWstrzymany|read-only transaction/.test(tresc)) return 'błąd zapisu w treści'
  if (!plik && stan === 'suspended' && r.status === 200 && !tresc.includes('Konto zawieszone: tylko odczyt')) return 'brak banera zawieszenia'
  return undefined
}

async function przejdz(base: string, token: string, stan: Stan, dodatkowe: Dodatkowy[]): Promise<Wynik[]> {
  const wyniki: Wynik[] = []
  const headers = { cookie: `${SESSION_COOKIE}=${token}` }
  for (const { adres, plik = false } of dodatkowe) {
    const r = await fetch(base + adres, { redirect: 'manual', headers })
    // PDF: treści nie przeszukujemy (binarna); błąd zapisu i tak daje status inny niż 200
    const tresc = plik && r.status === 200 ? (await r.arrayBuffer(), '') : await r.text()
    const uwaga = uwagaOdpowiedzi(r, tresc, stan, plik)
    // token frazy nie trafia do logu
    wyniki.push({ adres: adres.replace(/qz=[^&]+/, 'qz=…'), status: r.status, ...(uwaga ? { uwaga } : {}) })
  }
  const drzewo = new Set(adresyWDrzewie())
  for (const adres of drzewo) {
    const r = await fetch(base + adres, { redirect: 'manual', headers })
    const tresc = await r.text()
    const loc = r.headers.get('location')
    // spis (np. /ustawienia) przekierowuje na pierwszą zakładkę: to ekran z drzewa, sprawdzany osobno w tej samej pętli
    const cel = loc ? new URL(loc, base).pathname : null
    if (r.status >= 300 && r.status < 400 && cel && drzewo.has(cel)) {
      wyniki.push({ adres, status: 200, uwaga: undefined })
      console.log(`[zawieszone] (${adres} → ${cel}, ekran z drzewa)`)
      continue
    }
    const uwaga = uwagaOdpowiedzi(r, tresc, stan, false)
    wyniki.push({ adres, status: r.status, ...(uwaga ? { uwaga } : {}) })
  }
  return wyniki
}

async function main(): Promise<number> {
  if (!process.argv.includes('--tak')) throw new Error('Skrypt zmienia lokalną bazę (firma demo, stan konta, sesja) — uruchom z --tak')
  if (!bazaLokalna(process.env.DATABASE_URL)) throw new Error('DATABASE_URL nie wskazuje na lokalną bazę — przerwane')
  const base = (process.argv.find((a) => /^https?:\/\//.test(a)) ?? 'http://127.0.0.1:3100').replace(/\/$/, '')
  if (!LOKALNE.has(new URL(base).hostname)) throw new Error('Adres panelu nie jest lokalny — przerwane')
  const iFirma = process.argv.indexOf('--firma')
  const firmaArg = iFirma > 0 ? process.argv[iFirma + 1] : undefined
  const hosted = appModeOf(process.env) === 'hosted'
  if (hosted && !firmaArg) throw new Error('Tryb hosted: demo w nim nie powstaje, podaj istniejącą lokalną firmę --firma <id>')

  const sys = createSystemClient({ poolMax: 1 })
  try {
    let org: string
    let userId: string
    if (firmaArg) {
      org = firmaArg
      const m = await sys.membership.findFirst({ where: { organizationId: org, role: 'WLASCICIEL', active: true }, orderBy: { createdAt: 'asc' }, select: { userId: true } })
      if (!m) throw new Error(`Firma ${org}: brak aktywnego właściciela`)
      userId = m.userId
    } else {
      org = DEMO_ORG
      await zalozDemo(sys, (id) => createOrgClient(id, { poolMax: 2 }))
      userId = (await sys.user.update({ where: { email: DEMO_EMAIL }, data: { mustChangePassword: false }, select: { id: true } })).id
    }
    const przed = await sys.hostingAccount.findUnique({ where: { organizationId: org }, select: { stan: true } })
    const ustaw = (stan: Stan) => sys.hostingAccount.upsert({ where: { organizationId: org }, create: { organizationId: org, stan }, update: { stan } })
    const { adresy: dodatkowe, pominiete } = await adresyDodatkowe(sys, org, userId)
    console.log(`[zawieszone] firma ${org}, tryb ${hosted ? 'hosted' : 'self-host'}`)
    for (const p of pominiete) console.log(`[zawieszone] pominięte: ${p}`)
    // Karta zamówienia (sekcja „Wiadomości do klienta”) i Ustawienia → Poczta → Wiadomości do klienta
    // dokładały szablony startowe przy pierwszym odczycie; zapis przy zawieszeniu widać tylko na firmie bez nich
    const startowe = await sys.orderMessageTemplate.count({ where: { organizationId: org, key: { in: STARTOWE.map((s) => s.key) } } })
    console.log(
      startowe
        ? `[zawieszone] uwaga: firma ma ${startowe} szablon(y) startowe, więc karta i ekran szablonów nie sprawdzają odczytu bez nich (pokrywa tests/podglad-zawieszonej-a442.integration.test.ts)`
        : '[zawieszone] firma bez szablonów startowych: karta zamówienia i ekran szablonów sprawdzają odczyt bez zapisu',
    )

    const przebiegi: Record<Stan, Wynik[]> = { suspended: [], active: [] }
    try {
      for (const stan of ['suspended', 'active'] as const) {
        await ustaw(stan)
        const { token } = await startSession(sys, { userId, organizationId: org, now: new Date() })
        przebiegi[stan] = await przejdz(base, token, stan, dodatkowe)
      }
    } finally {
      // demo zostaje zawieszone (jak dotąd); wskazana firma wraca do stanu sprzed skryptu
      if (!firmaArg) await ustaw('suspended')
      else if (przed) await sys.hostingAccount.update({ where: { organizationId: org }, data: { stan: przed.stan } })
      else await sys.hostingAccount.deleteMany({ where: { organizationId: org } })
    }

    const bledy: string[] = []
    for (const z of przebiegi.suspended) {
      const k = przebiegi.active.find((x) => x.adres === z.adres)!
      const tylkoBl = wezelDla(z.adres)?.w.tylkoZBl ? ' (pozycja tylko dla firmy z BaseLinkerem)' : ''
      console.log(`[zawieszone] ${z.status} ${z.adres}${z.uwaga ? ` — ${z.uwaga}` : ''} | aktywne: ${k.status}${tylkoBl}`)
      if (z.status !== 200 || z.uwaga) bledy.push(`${z.adres}: zawieszone ${z.status}${z.uwaga ? ` (${z.uwaga})` : ''}, aktywne ${k.status}${tylkoBl}`)
    }
    for (const b of bledy) console.error('[zawieszone] BŁĄD', b)
    console.log(`[zawieszone] ekranów: ${przebiegi.suspended.length}, 200 przy zawieszeniu: ${przebiegi.suspended.length - bledy.length}, z błędem: ${bledy.length}`)
    return bledy.length ? 1 : 0
  } finally {
    await sys.$disconnect()
  }
}

main().then(
  (c) => process.exit(c),
  (e: unknown) => {
    console.error('[zawieszone] błąd:', e instanceof Error ? e.message : e)
    process.exit(1)
  },
)
