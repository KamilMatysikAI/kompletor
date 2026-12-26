// TEST_DB_SUFIKS: własna baza testów przebiegu: równoległy global-setup innego przebiegu nie czyści cudzej bazy.
import { afterEach, describe, expect, it } from 'vitest'
import { testAppDbUrl, testDbUrl } from './global-setup'

const zapis = { t: process.env.TEST_DATABASE_URL, a: process.env.TEST_APP_DATABASE_URL, s: process.env.TEST_DB_SUFIKS }
function przywroc(k: string, v: string | undefined) {
  if (v === undefined) delete process.env[k]
  else process.env[k] = v
}

describe('testDbUrl z TEST_DB_SUFIKS', () => {
  afterEach(() => {
    przywroc('TEST_DATABASE_URL', zapis.t)
    przywroc('TEST_APP_DATABASE_URL', zapis.a)
    przywroc('TEST_DB_SUFIKS', zapis.s)
  })

  it('bez sufiksu adres bez zmian', () => {
    process.env.TEST_DATABASE_URL = 'postgresql://u:p@127.0.0.1:55433/logistyka_test'
    delete process.env.TEST_DB_SUFIKS
    expect(testDbUrl()).toBe('postgresql://u:p@127.0.0.1:55433/logistyka_test')
  })

  it('sufiks wstawia id przed _test, zostawia parametry i jest idempotentny', () => {
    process.env.TEST_DATABASE_URL = 'postgresql://u:p@127.0.0.1:55433/logistyka_test?sslmode=disable'
    process.env.TEST_DB_SUFIKS = 'A022'
    const url = testDbUrl()
    expect(url).toBe('postgresql://u:p@127.0.0.1:55433/logistyka_a022_test?sslmode=disable')
    process.env.TEST_DATABASE_URL = url
    expect(testDbUrl()).toBe(url)
  })

  it('rola aplikacji idzie do tej samej bazy z sufiksem', () => {
    process.env.TEST_DATABASE_URL = 'postgresql://u:p@127.0.0.1:55433/logistyka_test'
    delete process.env.TEST_APP_DATABASE_URL
    process.env.TEST_DB_SUFIKS = 'naprawy_3f'
    expect(new URL(testAppDbUrl()).pathname).toBe('/logistyka_naprawy_3f_test')
    process.env.TEST_APP_DATABASE_URL = 'postgresql://logistyka_app:x@127.0.0.1:55433/logistyka_test'
    expect(new URL(testAppDbUrl()).pathname).toBe('/logistyka_naprawy_3f_test')
  })

  it('odrzuca sufiks ze znakami spoza [a-z0-9_]', () => {
    process.env.TEST_DATABASE_URL = 'postgresql://u:p@127.0.0.1:55433/logistyka_test'
    process.env.TEST_DB_SUFIKS = 'a-022; DROP'
    expect(() => testDbUrl()).toThrow(/TEST_DB_SUFIKS/)
  })
})
