// Karta konta przewoźnika: pole tekstowe wpisane w panelu (np. „ubezpieczenie = pobranie” w Base Courier) trafia do
// ustawień konta i wraca w karcie po odświeżeniu; formularz wysyła wszystkie pola karty naraz (jak przeglądarka).
// Dane fikcyjne, zero połączeń z przewoźnikiem.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import { KontoPrzewoznikaError, kontaPrzewoznikow, zapiszKontaPrzewoznikow, type KontoPrzewoznika } from '@/lib/wysylka/konta'
import { ustawieniaKont } from '@/lib/wysylka/ustawienia-konta'
import { ORG_A, testDb, testSystemDb, truncateAll } from './db'
import { seedBase } from './rdzen-fixtures'

const a = testDb()
const sys = testSystemDb()
const registry = defaultRegistry()
afterAll(async () => {
  await a.$disconnect()
})

const KLUCZ = { APP_ENCRYPTION_KEY: 'b'.repeat(64), APP_MODE: 'self-host' }
const karta = async (id: string) => (await kontaPrzewoznikow(a, registry, undefined, { zWysylamZAllegro: true })).find((k) => k.id === id)!
/** Pola karty tak, jak wysyła je formularz: wartość z karty, pola tak/nie jako „tak”/„nie”/puste. */
const zFormularza = (k: KontoPrzewoznika, wpisane: Record<string, string>) =>
  Object.fromEntries(k.pola.map((p) => [p.key, p.key in wpisane ? wpisane[p.key]! : p.typ === 'boolean' ? (p.wartosc === 'true' ? 'tak' : p.wartosc === 'false' ? 'nie' : '') : p.wartosc]))
const zapisz = (id: string, pola: Record<string, string>) => zapiszKontaPrzewoznikow(a, registry, [{ id, sekrety: {}, pola, nadawanie: {} }], { actorId: 'u-a', env: KLUCZ })
const ustawienia = async () => ustawieniaKont((await sys.organization.findUniqueOrThrow({ where: { id: ORG_A } })).settings)

beforeEach(async () => {
  await truncateAll()
  await seedBase(a)
  const bc = await a.carrierRule.findMany({ where: { shippingModule: 'BASE_COURIER' }, orderBy: { priority: 'asc' } })
  for (const [i, r] of bc.entries())
    await a.carrierRule.update({
      where: { id: r.id },
      data: { adapterKey: 'basecourier.zapis.v1', config: { baseUrl: 'https://api.blpaczka.com/api', courierCode: i === 0 ? 'paczkomaty' : 'dpd', zapisWlaczony: true, platnosc: 'bank', kontoPobran: '12 3456 7890 1234 5678 9012 3456' } },
    })
})

describe('karta konta Base Courier: pole „ubezpieczenie”', () => {
  it('wpisane „pobranie” zapisuje się przy koncie i wraca w karcie', async () => {
    const k = await karta('basecourier')
    expect(k.pola.find((p) => p.key === 'ubezpieczenie')?.wartosc).toBe('')
    await zapisz('basecourier', zFormularza(k, { ubezpieczenie: 'pobranie' }))
    expect((await ustawienia())['basecourier']?.['ubezpieczenie']).toBe('pobranie')
    expect((await karta('basecourier')).pola.find((p) => p.key === 'ubezpieczenie')?.wartosc).toBe('pobranie')
  })

  it('stara wartość innego pola spoza dzisiejszego wzorca (z reguły, nietknięta w karcie) nie blokuje zapisu', async () => {
    // wartość wpisana kiedyś do reguły innym torem, której dzisiejsza walidacja nie przepuszcza
    const bc = await a.carrierRule.findMany({ where: { shippingModule: 'BASE_COURIER' }, orderBy: { priority: 'asc' } })
    for (const r of bc) await a.carrierRule.update({ where: { id: r.id }, data: { config: { ...(r.config as object), oknoPodjazdu: 'rano', kontoPobran: '12-3456-7890' } } })
    const k = await karta('basecourier')
    expect(k.pola.find((p) => p.key === 'oknoPodjazdu')?.wartosc).toBe('rano')
    await zapisz('basecourier', zFormularza(k, { ubezpieczenie: 'pobranie' }))
    const u = (await ustawienia())['basecourier'] ?? {}
    expect(u['ubezpieczenie']).toBe('pobranie')
    // nietknięte pola zostają w regułach, nie trafiają do konta
    expect(Object.hasOwn(u, 'oknoPodjazdu')).toBe(false)
    expect(Object.hasOwn(u, 'kontoPobran')).toBe(false)
    expect((await a.carrierRule.findUniqueOrThrow({ where: { id: bc[0]!.id } })).config).toMatchObject({ oknoPodjazdu: 'rano' })
  })

  it('zła wartość wpisana w karcie: błąd wskazuje pole formularza, nic się nie zapisuje', async () => {
    const k = await karta('basecourier')
    const blad = await zapisz('basecourier', zFormularza(k, { ubezpieczenie: 'całość' })).catch((e: unknown) => e)
    expect(blad).toBeInstanceOf(KontoPrzewoznikaError)
    expect((blad as KontoPrzewoznikaError).pole).toBe('k-basecourier-p-ubezpieczenie')
    expect((blad as KontoPrzewoznikaError).message).toMatch(/zły format/)
    expect((await ustawienia())['basecourier']).toBeUndefined()
  })

  it('pola tak/nie i lista bez zmian nie liczą się jako zmiana', async () => {
    // reguły zgodne we wszystkich polach (karta pokazuje ich wartości, nie puste pola z podpowiedzią)
    for (const r of await a.carrierRule.findMany({ where: { shippingModule: 'BASE_COURIER' } }))
      await a.carrierRule.update({ where: { id: r.id }, data: { config: { baseUrl: 'https://api.blpaczka.com/api', zapisWlaczony: true, platnosc: 'bank', zamawiajPodjazd: false } } })
    const k = await karta('basecourier')
    expect(await zapisz('basecourier', zFormularza(k, {}))).toEqual({ klucze: 0, reguly: 0, konta: 0 })
  })
})
