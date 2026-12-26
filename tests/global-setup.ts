// Testy integracyjne: osobna baza TEST_DATABASE_URL (nazwa musi kończyć się na „_test”, żeby nigdy nie
// wyczyścić bazy deweloperskiej), schemat od zera + migracje przed przebiegiem. Klient firmy w testach loguje się
// rolą LOGIN `logistyka_app` — hasło ustawia ten sam krok instalacji co w obrazie (ensureAppRoleLogin).
import 'dotenv/config'
import { execSync } from 'node:child_process'
import pg from 'pg'
import { APP_ROLE, ensureAppRoleLogin, isLoopbackUrl } from '../lib/db'

export function testDbUrl(): string {
  const url = process.env.TEST_DATABASE_URL ?? ''
  if (!url) throw new Error('Brak TEST_DATABASE_URL (patrz .env.example); uruchom bazę: npm run db:up')
  if (!/\/[A-Za-z0-9_]+_test(\?|$)/.test(url)) throw new Error('TEST_DATABASE_URL musi wskazywać bazę *_test')
  return zSufiksem(url)
}

/**
 * TEST_DB_SUFIKS (np. id zadania `a022`): przebieg dostaje własną bazę `<nazwa>_<sufiks>_test` na tym samym serwerze,
 * więc `DROP SCHEMA` z global-setup innego, równoległego przebiegu jej nie czyści.
 * Puste = baza z TEST_DATABASE_URL bez zmian. Bazę zakłada `setup()`, gdy jej nie ma.
 * Sufiks oddziela schemat i dane, NIE stan serwera: rola `logistyka_app` (hasło) i rola-wabik są wspólne dla serwera,
 * więc testy ról (`organizacje-izolacja`) równoległych przebiegów puszcza się seryjnie albo na osobnym serwerze.
 */
export function zSufiksem(url: string): string {
  const sufiks = (process.env.TEST_DB_SUFIKS ?? '').trim().toLowerCase()
  if (!sufiks) return url
  if (!/^[a-z0-9_]{1,30}$/.test(sufiks)) throw new Error('TEST_DB_SUFIKS: tylko litery, cyfry i _ (do 30 znaków), np. a022')
  const u = new URL(url)
  const nazwa = decodeURIComponent(u.pathname.slice(1))
  if (nazwa.endsWith(`_${sufiks}_test`)) return url
  u.pathname = `/${nazwa.slice(0, -'_test'.length)}_${sufiks}_test`
  return u.toString()
}

/** Zakłada bazę testów z sufiksem, gdy jej nie ma (połączenie przez bazę `postgres` tego samego serwera). */
async function zalozBazeGdyBrak(url: string): Promise<void> {
  const nazwa = decodeURIComponent(new URL(url).pathname.slice(1))
  const admin = new URL(url)
  admin.pathname = '/postgres'
  const c = new pg.Client({ connectionString: admin.toString() })
  await c.connect()
  try {
    const r = await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [nazwa])
    if (r.rowCount === 0) {
      try {
        await c.query(`CREATE DATABASE "${nazwa}"`)
      } catch (e) {
        // 42P04: równoległy przebieg z tym samym sufiksem założył ją przed nami
        if ((e as { code?: string }).code !== '42P04') throw e
      }
    }
  } finally {
    await c.end()
  }
}

/** Rola-wabik z testu członkostwa (organizacje-izolacja); przerwany przebieg mógł ją zostawić z grantem. */
export const TEST_FOREIGN_ROLE = 'logistyka_test_obca'

/**
 * Adres roli aplikacji dla testów: TEST_APP_DATABASE_URL albo adres bazy testów z rolą `logistyka_app`. Rola i jej
 * hasło to stan całego serwera Postgres (nie bazy `*_test`), a testy je ustawiają i rotują — dlatego domyślny adres
 * tylko dla serwera na 127.0.0.1 / localhost /::1. Hasło: z lokalnego APP_DATABASE_URL,
 * gdy wskazuje ten sam host i port (testy nie przestawiają hasła `npm run dev`), inaczej lokalne z .env.example.
 */
export function testAppDbUrl(): string {
  const own = process.env.TEST_APP_DATABASE_URL
  if (own) {
    if (!/\/[A-Za-z0-9_]+_test(\?|$)/.test(own)) throw new Error('TEST_APP_DATABASE_URL musi wskazywać bazę *_test')
    return zSufiksem(own)
  }
  const base = testDbUrl()
  if (!isLoopbackUrl(base))
    throw new Error('Testy integracyjne ustawiają i zmieniają hasło roli logistyka_app na całym serwerze Postgres — przy TEST_DATABASE_URL spoza 127.0.0.1/localhost podaj świadomie TEST_APP_DATABASE_URL')
  const u = new URL(base)
  let password = 'logistyka_app_local'
  const dev = process.env.APP_DATABASE_URL
  if (dev) {
    try {
      const d = new URL(dev)
      if (d.hostname === u.hostname && (d.port || '5432') === (u.port || '5432') && decodeURIComponent(d.username) === APP_ROLE && d.password) password = decodeURIComponent(d.password)
    } catch {
      // niepoprawny APP_DATABASE_URL: zostaje hasło lokalne
    }
  }
  u.username = APP_ROLE
  u.password = encodeURIComponent(password)
  return u.toString()
}

/** Sprzątanie po przerwanym teście członkostwa: zostawiona rola z grantem odcina każde połączenie klienta firmy. */
export async function dropStaleTestRoles(client: pg.Client): Promise<void> {
  await client.query(`DROP ROLE IF EXISTS ${TEST_FOREIGN_ROLE}`)
}

export default async function setup(): Promise<void> {
  const url = testDbUrl()
  if (process.env.TEST_DB_SUFIKS?.trim()) await zalozBazeGdyBrak(url)
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    await client.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;')
    await dropStaleTestRoles(client)
  } finally {
    await client.end()
  }
  execSync('npx prisma migrate deploy', { stdio: 'pipe', env: { ...process.env, DATABASE_URL: url } })
  await ensureAppRoleLogin({ ownerUrl: url, appUrl: testAppDbUrl() })
}
