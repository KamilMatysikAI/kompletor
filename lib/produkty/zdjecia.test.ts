// pobranie zdjęcia z oferty przypina adres — lookup przy łączeniu sprawdza każdy adres,
// więc nazwa „publiczna” przy sprawdzeniu i wewnętrzna przy połączeniu (DNS rebinding) nie przejdzie.
import { describe, expect, it } from 'vitest'
import { pobierzPrzypiete, przypietyLookup } from './zdjecia'

const wynik = (lookup: ReturnType<typeof przypietyLookup>, all: boolean) =>
  new Promise<{ err: Error | null; addr: unknown; fam?: number }>((res) => lookup('sklep.example', { all }, (err, addr, fam) => res({ err, addr, fam })))

describe('przypięty lookup', () => {
  it('adres publiczny przechodzi (pojedynczy i lista), wewnętrzny albo mieszany = błąd', async () => {
    expect(await wynik(przypietyLookup(async () => ['93.184.216.34']), false)).toMatchObject({ err: null, addr: '93.184.216.34', fam: 4 })
    expect(await wynik(przypietyLookup(async () => ['93.184.216.34', '2606:4700::1111']), true)).toMatchObject({ err: null, addr: [{ address: '93.184.216.34', family: 4 }, { address: '2606:4700::1111', family: 6 }] })
    expect((await wynik(przypietyLookup(async () => ['93.184.216.34', '10.0.0.5']), true)).err?.message).toMatch(/sieć wewnętrzną/)
    expect((await wynik(przypietyLookup(async () => []), false)).err).not.toBeNull()
  })

  it('pobierzPrzypiete: nazwa rozwiązana przy łączeniu na 127.0.0.1 = odmowa bez połączenia', async () => {
    let calls = 0
    const rebinding = async (_host: string) => (calls++ === 0 ? ['93.184.216.34'] : ['127.0.0.1'])
    await rebinding('sklep.example') // „sprawdzenie” przed pobraniem widzi adres publiczny
    await expect(pobierzPrzypiete(new URL('https://sklep.example/a.jpg'), rebinding, 5_000)).rejects.toThrow(/sieć wewnętrzną/)
    expect(calls).toBe(2)
  })
})

describe('wspólna lista adresów zablokowanych', () => {
  it('adresWewnetrzny obejmuje to samo co lista adaptera kanałów (TEST-NET, 198.18/15, fec0, ff00, 100::/64, 2001:db8, ::a.b.c.d)', async () => {
    const { adresWewnetrzny } = await import('./zdjecia')
    for (const ip of ['192.0.0.8', '192.0.2.1', '198.18.0.1', '198.51.100.2', '203.0.113.9', 'fec0::1', 'ff02::1', '100::1', '2001:db8::1', '::10.0.0.1']) expect(adresWewnetrzny(ip), ip).toBe(true)
  })

  it('surowy błąd sieci (np. odmowa połączenia) zamieniony na stały tekst', async () => {
    // błąd systemowy z adresem i portem w treści (tak wygląda odmowa połączenia z gniazda)
    const err = Object.assign(new Error('connect ECONNREFUSED 93.184.216.34:443'), { code: 'ECONNREFUSED' })
    const lookupZBledem = async () => {
      throw err
    }
    await expect(pobierzPrzypiete(new URL('https://sklep.example/a.jpg'), lookupZBledem, 5_000)).rejects.toThrow(/^nie udało się połączyć z serwerem zdjęcia$/)
  })
})
