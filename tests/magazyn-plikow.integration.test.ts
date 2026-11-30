// Magazyn plików: zdjęcia produktów w zasobniku S3 (atrapa w pamięci), izolacja firm, limit miejsca i produktów w trybie
// hosted, usunięcie z plikami, przeniesienie zdjęć z bazy do S3 (na sucho, wykonanie, powtórzenie). Dane fikcyjne.
import sharp from 'sharp'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_WAREHOUSE } from '@/lib/rdzen/stan'
import { zalozProduktReczny } from '@/lib/produkty/karta'
import { dodajZdjecia, miniaturyDoWydruku, plikZdjecia, przeniesZdjeciaDoMagazynu, przetworz, sierotyZdjec, usunZdjecie } from '@/lib/produkty/zdjecia'
import { czytajPlik, magazyn, magazynWBazie, ustawObiektyS3DoTestow } from '@/lib/files/magazyn'
import { komunikatBrakuMiejsca, zajeteMiejsce, zajeteMiejsceFirmy } from '@/lib/files/miejsce'
import { BladS3, type ObiektyS3 } from '@/lib/files/s3'
import { ORG_A, ORG_B, testDb, testSystemDb, truncateAll } from './db'

const a = testDb()
const b = testDb({ organizationId: ORG_B })
const sys = testSystemDb()
const USER = 'uzytkownik-testowy-magazyn'
const S3 = { MAGAZYN_PLIKOW: 's3', S3_ENDPOINT: 'http://zasobnik.test:9000', S3_BUCKET: 'pliki-test', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' }

class Zasobnik implements ObiektyS3 {
  readonly obiekty = new Map<string, Buffer>()
  awariaPut = false
  async put(k: string, b: Buffer) {
    if (this.awariaPut) throw new Error('zasobnik nie odpowiada')
    this.obiekty.set(k, Buffer.from(b))
  }
  get = async (k: string): Promise<Buffer | null> => this.obiekty.get(k) ?? null
  async delete(k: string) {
    this.obiekty.delete(k)
  }
}
let zasobnik = new Zasobnik()

afterAll(async () => {
  await a.$disconnect()
  await b.$disconnect()
})
beforeEach(async () => {
  await truncateAll()
  await a.warehouse.create({ data: { id: DEFAULT_WAREHOUSE, name: 'Główny (test)' } })
  zasobnik = new Zasobnik()
  ustawObiektyS3DoTestow(zasobnik)
})
afterEach(() => ustawObiektyS3DoTestow(null))

const png = (color: string, w = 320) => sharp({ create: { width: w, height: 240, channels: 3, background: color } }).png().toBuffer()

async function produkt(sku = 'MAG-1', env: Record<string, string> = {}) {
  const prev = { ...process.env }
  Object.assign(process.env, env)
  try {
    const r = await zalozProduktReczny(a, { rodzaj: 'zwykly', sku, form: { nazwa: `Produkt ${sku}` } }, USER, { hasWfirma: false })
    return r
  } finally {
    for (const k of Object.keys(env)) if (prev[k] === undefined) delete process.env[k]
    else process.env[k] = prev[k]
  }
}
async function produktId(sku = 'MAG-1') {
  const r = await produkt(sku)
  if (!r.ok) throw new Error(r.error)
  return r.productId
}

describe('magazyn plików S3', () => {
  it('zdjęcie w zasobniku pod kluczem firmy, w bazie tylko rejestr; obca firma nie czyta ani przez wiersz, ani przez klucz', async () => {
    const id = await produktId()
    const r = await dodajZdjecia(a, id, [{ bytes: await png('#2a6'), nazwa: 'z.png' }], USER, S3)
    const img = r.dodane[0]!
    expect([...zasobnik.obiekty.keys()].sort()).toEqual([`${ORG_A}/zdjecia/${img}/m`, `${ORG_A}/zdjecia/${img}/o`, `${ORG_A}/zdjecia/${img}/p`])
    const rejestr = await a.storedFile.findMany({ select: { backend: true, data: true, size: true } })
    expect(rejestr).toHaveLength(3)
    expect(rejestr.every((f) => f.backend === 's3' && f.data === null && f.size > 0)).toBe(true)
    expect((await sharp((await plikZdjecia(a, img, 'o', S3))!.bytes).metadata()).format).toBe('webp')
    // odczyt po samej konfiguracji „baza” też idzie do S3 (magazyn z wiersza, nie z env)
    expect(await plikZdjecia(a, img, 'm', {})).not.toBeNull()

    // firma B: nie widzi wiersza (RLS), więc nie czyta obiektu, nawet podając klucz z firmą A
    expect(await plikZdjecia(b, img, 'o', S3)).toBeNull()
    expect(await czytajPlik(b, { organizationId: ORG_A, sciezka: `zdjecia/${img}/o` }, S3)).toBeNull()
    expect(await magazyn('s3', S3).czytaj(b, { organizationId: ORG_A, sciezka: `zdjecia/${img}/o` })).toBeNull()
    // zapis z kluczem cudzej firmy odrzuca Postgres (polityka RLS WITH CHECK)
    await expect(magazyn('baza').zapisz(b, { organizationId: ORG_A, sciezka: 'zdjecia/obce/o' }, Buffer.from('x'), 'image/webp')).rejects.toThrow()
  })

  it('usunięcie zdjęcia przenosi pliki do archiwum (obiekty i wiersze zostają, miejsce dalej zajęte)', async () => {
    for (const env of [S3, {}]) {
      await a.storedFile.deleteMany()
      zasobnik.obiekty.clear()
      const id = await produktId(`ARCH-${env === S3 ? 's3' : 'baza'}`)
      const r = await dodajZdjecia(a, id, [{ bytes: await png('#36c'), nazwa: 'a.png' }], USER, env)
      const img = r.dodane[0]!
      const przed = await zajeteMiejsce(a)
      expect(await usunZdjecie(a, img, USER, env)).toBe(id)
      expect(await a.productImage.count({ where: { id: img } })).toBe(0)
      expect(zasobnik.obiekty.size).toBe(env === S3 ? 3 : 0)
      const pliki = await a.storedFile.findMany({ select: { archivedAt: true } })
      expect(pliki).toHaveLength(3)
      expect(pliki.every((p) => p.archivedAt instanceof Date)).toBe(true)
      expect(await zajeteMiejsce(a)).toBe(przed)
      // zdjęcia nie ma na liście produktu, więc i odczytu (404), choć plik leży w archiwum
      expect(await plikZdjecia(a, img, 'o', env)).toBeNull()
    }
  })

  it('nieudany zapis do zasobnika nie zostawia zdjęcia bez pliku; błąd trafia do logu bez sekretu, użytkownik widzi stały komunikat', async () => {
    const id = await produktId()
    zasobnik.awariaPut = true
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const z = await dodajZdjecia(a, id, [{ bytes: await png('#c33'), nazwa: 'b.png' }], USER, S3)
      expect(z).toEqual({ dodane: [], bledy: [{ plik: 'b.png', komunikat: 'Nie udało się zapisać zdjęcia.' }] })
      const wpisy = log.mock.calls.map((c) => c.join(' '))
      expect(wpisy.some((w) => w.includes('zasobnik nie odpowiada'))).toBe(true)
      expect(wpisy.some((w) => /secret|authorization|AWS4-HMAC/i.test(w))).toBe(false)
    } finally {
      log.mockRestore()
    }
    expect(await a.productImage.count()).toBe(0)
    expect(await a.storedFile.count()).toBe(0)
  })

  it('magazyn w bazie: pliki w tej samej transakcji co zdjęcie, przerwany zapis nie zostawia sierot w rejestrze', async () => {
    const id = await produktId()
    // wiersz zdjęcia nie wchodzi (wyzwalacz), a sprzątanie po błędzie nie zdąży (proces przerwany)
    await sys.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_odmowa_zdjecia() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'przerwane'; END $$ LANGUAGE plpgsql`)
    await sys.$executeRawUnsafe(`CREATE TRIGGER test_odmowa_zdjecia BEFORE INSERT ON "ProductImage" FOR EACH ROW EXECUTE FUNCTION test_odmowa_zdjecia()`)
    const usun = vi.spyOn(magazynWBazie, 'usun').mockRejectedValue(new Error('proces przerwany'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const r = await dodajZdjecia(a, id, [{ bytes: await png('#c33'), nazwa: 'b.png' }], USER, {})
      expect(r.dodane).toEqual([])
    } finally {
      usun.mockRestore()
      log.mockRestore()
      await sys.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_odmowa_zdjecia ON "ProductImage"`)
      await sys.$executeRawUnsafe(`DROP FUNCTION IF EXISTS test_odmowa_zdjecia()`)
    }
    expect(await a.storedFile.count()).toBe(0)
  })

  it('sieroty w zasobniku: na sucho liczy, z wykonaniem usuwa tylko pliki bez zdjęcia starsze niż godzina', async () => {
    const id = await produktId()
    const ok = (await dodajZdjecia(a, id, [{ bytes: await png('#2a6'), nazwa: 'z.png' }], USER, S3)).dodane[0]!
    const arch = (await dodajZdjecia(a, id, [{ bytes: await png('#26a'), nazwa: 'y.png' }], USER, S3)).dodane[0]!
    await usunZdjecie(a, arch, USER, S3)
    const dawno = new Date(Date.now() - 2 * 3600_000)
    for (const [sciezka, createdAt] of [['zdjecia/sierota00000000000001/o', dawno], ['zdjecia/sierota00000000000001/m', dawno], ['zdjecia/swieze000000000000001/o', new Date()]] as const) {
      await magazyn('s3', S3).zapisz(a, { organizationId: ORG_A, sciezka }, Buffer.from('x'), 'image/webp')
      await a.storedFile.update({ where: { organizationId_key: { organizationId: ORG_A, key: sciezka } }, data: { createdAt } })
    }
    await a.storedFile.updateMany({ where: { key: { startsWith: `zdjecia/${ok}/` } }, data: { createdAt: dawno } })
    await a.storedFile.updateMany({ where: { key: { startsWith: `zdjecia/${arch}/` } }, data: { createdAt: dawno } })

    const sucho = await sierotyZdjec(a, { env: S3 })
    expect(sucho).toMatchObject({ pliki: 2, usuniete: 0, bledy: [] })
    expect(await a.storedFile.count()).toBe(9)
    expect(await sierotyZdjec(a, { env: S3, wykonaj: true })).toMatchObject({ pliki: 2, usuniete: 2, bledy: [] })
    expect(zasobnik.obiekty.has(`${ORG_A}/zdjecia/sierota00000000000001/o`)).toBe(false)
    expect(await a.storedFile.count()).toBe(7) // zdjęcie, archiwum i świeży plik zostają
    expect(await sierotyZdjec(b, { env: S3, wykonaj: true })).toMatchObject({ pliki: 0 })
  })

  it('miniatury do wydruku z zasobnika', async () => {
    const id = await produktId()
    await dodajZdjecia(a, id, [{ bytes: await png('#111'), nazwa: '1.png' }], USER, S3)
    const m = await miniaturyDoWydruku(a, [id], S3)
    expect(await sharp(m.get(id)!).metadata()).toMatchObject({ format: 'jpeg', width: 96, height: 96 })
  })

  it('zasobnik nie odpowiada: wydruk wychodzi bez miniatur po jednej próbie, nie po próbie na każdą pozycję', async () => {
    const ids: string[] = []
    for (const sku of ['DR-1', 'DR-2', 'DR-3']) {
      const id = await produktId(sku)
      await dodajZdjecia(a, id, [{ bytes: await png('#111'), nazwa: `${sku}.png` }], USER, S3)
      ids.push(id)
    }
    let proby = 0
    zasobnik.get = async () => {
      proby++
      throw new BladS3('zasobnik plików nie odpowiada (GET): timeout')
    }
    const m = await miniaturyDoWydruku(a, ids, S3)
    expect(m.size).toBe(0)
    expect(proby).toBe(1)
  })
})

describe('limit miejsca i produktów (tryb hosted)', () => {
  it('wgranie ponad limit: odmowa z komunikatem, mieszczące się pliki przechodzą; self-host bez limitu', async () => {
    const id = await produktId()
    const pierwsze = await dodajZdjecia(a, id, [{ bytes: await png('#2a6'), nazwa: 'z.png' }], USER, {})
    const zajete = await zajeteMiejsce(a)
    expect(zajete).toBeGreaterThan(0)
    expect(zajete).toBe((await a.storedFile.aggregate({ _sum: { size: true } }))._sum.size)
    // limit 1 MB, zajęte kilka KB: małe zdjęcie się zmieści, duże (szum, słabo się kompresuje) nie
    const HOSTED = { APP_MODE: 'hosted', LIMIT_MIEJSCA_FIRMY_MB: '1' }
    const szum = await sharp(Buffer.from(Array.from({ length: 1600 * 1600 * 3 }, () => Math.floor(Math.random() * 256))), { raw: { width: 1600, height: 1600, channels: 3 } }).png().toBuffer()
    const r = await dodajZdjecia(a, id, [{ bytes: await png('#c33'), nazwa: 'male.png' }, { bytes: szum, nazwa: 'duze.png' }], USER, HOSTED)
    expect(r.dodane).toHaveLength(1)
    expect(r.bledy).toEqual([{ plik: 'duze.png', komunikat: expect.stringMatching(/^Brak miejsca na pliki firmy: zajęte .* MB z 1 MB w pakiecie \(zdjęcia w użyciu /) }])
    expect(await a.productImage.count()).toBe(2)
    // firma B ma swój licznik (pusty)
    expect(await zajeteMiejsce(b)).toBe(0)
    // ten sam plik bez trybu hosted przechodzi
    expect((await dodajZdjecia(a, id, [{ bytes: szum, nazwa: 'duze.png' }], USER, { LIMIT_MIEJSCA_FIRMY_MB: '1' })).dodane).toHaveLength(1)
    void pierwsze
  })

  it('archiwum liczy się do limitu, a komunikat mówi, ile zajmuje, i nie obiecuje zwolnienia miejsca usuwaniem', async () => {
    const id = await produktId()
    const r = await dodajZdjecia(a, id, [{ bytes: await png('#2a6'), nazwa: 'z.png' }, { bytes: await png('#a62'), nazwa: 'y.png' }], USER, {})
    await usunZdjecie(a, r.dodane[1]!, USER, {})
    const z = await zajeteMiejsceFirmy(a)
    expect(z.archiwum).toBeGreaterThan(0)
    expect(z.aktywne).toBeGreaterThan(0)
    expect(await zajeteMiejsce(a)).toBe(z.aktywne + z.archiwum)
    const k = komunikatBrakuMiejsca(z, 1024 * 1024)
    expect(k).toMatch(/^Brak miejsca na pliki firmy: zajęte .* MB z 1 MB w pakiecie/)
    expect(k).toContain('zdjęcia w użyciu')
    expect(k).toContain('archiwum usuniętych zdjęć')
    expect(k).not.toMatch(/Usuń niepotrzebne/)
  })

  it('suma rozmiarów plików firmy ponad 2 GB liczy się bez błędu zakresu', async () => {
    for (const n of [1, 2])
      await a.storedFile.create({ data: { organizationId: ORG_A, key: `zdjecia/duzy00000000000000${n}/o`, backend: 's3', size: 1_500_000_000, mime: 'image/webp' } })
    expect(await zajeteMiejsce(a)).toBe(3_000_000_000)
  })

  it('stare zdjęcia (ProductImageData) wchodzą do licznika', async () => {
    const id = await produktId()
    const p = await przetworz(await png('#963'))
    await a.productImage.create({ data: { id: 'stare000000000000001', productId: id, position: 0, width: p.width, height: p.height, bytes: p.full.length, actorId: USER } })
    await a.productImageData.create({ data: { imageId: 'stare000000000000001', productId: id, full: new Uint8Array(p.full), mini: new Uint8Array(p.mini), druk: new Uint8Array(p.druk) } })
    expect(await zajeteMiejsce(a)).toBeGreaterThanOrEqual(p.full.length + p.mini.length + p.druk.length)
  })

  it('ręczne dodanie produktu ponad limit pakietu: odmowa; poniżej limitu i w self-host: dodaje', async () => {
    const HOSTED = { APP_MODE: 'hosted', LIMIT_PRODUKTOW_FIRMY: '2' }
    expect(await produkt('MAG-1', HOSTED)).toMatchObject({ ok: true })
    expect(await produkt('MAG-2', HOSTED)).toMatchObject({ ok: true })
    expect(await produkt('MAG-3', HOSTED)).toEqual({ ok: false, error: 'Katalog ma już 2 produktów, tyle obejmuje pakiet. Zmień pakiet na większy, żeby dodać kolejny produkt.' })
    expect(await produkt('MAG-3', { LIMIT_PRODUKTOW_FIRMY: '2' })).toMatchObject({ ok: true })
  })
})

describe('przeniesienie zdjęć z bazy do S3', () => {
  async function stare(productId: string, id: string, opts: { archiwum?: boolean } = {}) {
    const p = await przetworz(await png('#963'))
    await a.productImage.create({ data: { id, productId, position: await a.productImage.count({ where: { productId } }), width: p.width, height: p.height, bytes: p.full.length, actorId: USER } })
    await a.productImageData.create({ data: { imageId: id, productId, full: new Uint8Array(p.full), mini: new Uint8Array(p.mini), druk: new Uint8Array(p.druk), ...(opts.archiwum ? { archivedAt: new Date() } : {}) } })
    return p
  }

  it('na sucho liczy i nic nie zmienia; wykonanie przenosi z kontrolą, archiwum zostaje; powtórzenie nic nie robi', async () => {
    const id = await produktId()
    const p1 = await stare(id, 'stare000000000000001')
    await stare(id, 'stare000000000000002')
    await stare(id, 'stare000000000000003', { archiwum: true })

    await expect(przeniesZdjeciaDoMagazynu(a, { env: {} })).rejects.toThrow(/MAGAZYN_PLIKOW=s3/)
    const sucho = await przeniesZdjeciaDoMagazynu(a, { env: S3, partia: 1 })
    expect(sucho).toMatchObject({ zdjecia: 2, przeniesione: 0, bledy: [], przerwane: false })
    expect(sucho.bajty).toBeGreaterThan(0)
    expect(zasobnik.obiekty.size).toBe(0)
    expect(await a.productImageData.count()).toBe(3)

    expect(await przeniesZdjeciaDoMagazynu(a, { env: S3, partia: 1, wykonaj: true })).toMatchObject({ zdjecia: 2, przeniesione: 2, bledy: [] })
    expect(zasobnik.obiekty.get(`${ORG_A}/zdjecia/stare000000000000001/o`)!.equals(p1.full)).toBe(true)
    expect(await a.productImageData.findMany({ select: { imageId: true } })).toEqual([{ imageId: 'stare000000000000003' }])
    expect((await plikZdjecia(a, 'stare000000000000001', 'o', S3))!.bytes.equals(p1.full)).toBe(true)

    expect(await przeniesZdjeciaDoMagazynu(a, { env: S3, wykonaj: true })).toMatchObject({ zdjecia: 0, przeniesione: 0 })
    // firma B: swoje przeniesienie nie widzi zdjęć firmy A
    expect(await przeniesZdjeciaDoMagazynu(b, { env: S3, wykonaj: true })).toMatchObject({ zdjecia: 0, przeniesione: 0 })
  })

  it('awaria zasobnika: zdjęcie zostaje w bazie i da się je przeczytać, błąd w wyniku, następny przebieg dokańcza', async () => {
    const id = await produktId()
    const p = await stare(id, 'stare000000000000004')
    zasobnik.awariaPut = true
    expect(await przeniesZdjeciaDoMagazynu(a, { env: S3, wykonaj: true })).toMatchObject({ przeniesione: 0, bledy: [{ imageId: 'stare000000000000004', komunikat: 'zasobnik nie odpowiada' }] })
    expect(await a.productImageData.count()).toBe(1)
    expect((await plikZdjecia(a, 'stare000000000000004', 'o', S3))!.bytes.equals(p.full)).toBe(true)
    zasobnik.awariaPut = false
    expect(await przeniesZdjeciaDoMagazynu(a, { env: S3, wykonaj: true })).toMatchObject({ przeniesione: 1, bledy: [] })
    expect(await a.productImageData.count()).toBe(0)
  })
})
