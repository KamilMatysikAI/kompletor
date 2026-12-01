import { describe, expect, it } from 'vitest'
import { isNonRetryable } from '../bledy'
import type { BaseLinkerReadOnly } from '../zrodla/baselinker'
import { SourceError } from '../zrodla/http'
import { collectSources } from './katalog'
import { BlOdmowaKatalogu, LIMIT_PRZYCZYNY, liniaProblemu, przytnijPrzyczyne, raportPrzebiegu } from './problemy'

const zrodla = (bl: BaseLinkerReadOnly) => ({
  bl,
  wfirma: null,
  empik: null,
  inventoryId: '1',
  salesDays: 0,
  wfirmaWarehouseId: null,
  shopStorages: ['shop_1'],
  channels: { shopAccounts: [], empikAccountId: null },
})

/** Atrapa BL: katalog odpowiada, wybrane metody odmawiają kodem błędu API (np. koniec subskrypcji). */
function atrapaBl(odmawia: (method: string) => boolean, retryable = false): BaseLinkerReadOnly {
  return {
    async call(method: string) {
      if (odmawia(method)) throw new SourceError(`BL ${method}: ERROR_USER_ACCOUNT_BLOCKED Konto nieaktywne`, retryable)
      if (method === 'getInventories') return { inventories: [{ inventory_id: 1, default_price_group: 1 }] }
      if (method === 'getInventoryProductsList') return { products: {} }
      if (method === 'getInventoryExternalStorageProductsList' || method.startsWith('getExternalStorage')) return { products: {} }
      return { products: {} }
    },
  } as unknown as BaseLinkerReadOnly
}

describe('odmowa BaseLinkera', () => {
  it('BL odmawia katalogu → BlOdmowaKatalogu: wprost BaseLinker, przyczyna, co zrobić, bez ponawiania', async () => {
    const e = await collectSources(zrodla(atrapaBl((m) => m === 'getInventories'))).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(BlOdmowaKatalogu)
    expect(isNonRetryable(e)).toBe(true)
    const msg = (e as Error).message
    expect(msg).toContain('BaseLinker odmówił katalogu')
    expect(msg).toContain('ERROR_USER_ACCOUNT_BLOCKED')
    expect(msg).toContain('Nic nie zostało zapisane ani wyłączone')
    expect(msg).toContain('KATALOG_IMPORT_CO_GODZIN')
  })

  it('błąd sieci albo serwera BL przy katalogu zostaje ponawialnym błędem źródła', async () => {
    const e = await collectSources(zrodla(atrapaBl((m) => m === 'getInventories', true))).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(SourceError)
    expect(e).not.toBeInstanceOf(BlOdmowaKatalogu)
  })

  it('błąd parsera przy katalogu BL (odpowiedź bez listy magazynów) zostaje sobą, bez rady o tokenie', async () => {
    const bl = { async call() { return {} } } as unknown as BaseLinkerReadOnly
    const e = await collectSources(zrodla(bl)).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(TypeError)
    expect(e).not.toBeInstanceOf(BlOdmowaKatalogu)
    expect((e as Error).message).not.toContain('BaseLinker odmówił')
  })

  it('brak magazynu w BL to odmowa katalogu', async () => {
    const bl = { async call() { return { inventories: [{ inventory_id: 2, default_price_group: 1 }] } } } as unknown as BaseLinkerReadOnly
    const e = await collectSources(zrodla(bl)).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(BlOdmowaKatalogu)
    expect((e as Error).message).toContain('BL: brak magazynu 1')
  })
})

describe('raport przebiegu', () => {
  const issues = [
    { kind: 'bl-sklep', ref: 'shop_1', message: 'BL getInventoryExternalStorageProductsList: ERROR_USER_ACCOUNT_BLOCKED Konto nieaktywne' },
    { kind: 'wfirma', ref: 'goods/find', message: 'HTTP 503' },
    { kind: 'brak-kluczy', ref: 'empik', message: 'brak klucza Empiku — lista ofert OF21 nie pobrana' },
  ]

  it('każdy problem ze źródłem i przyczyną, wskazówka dla BL raz na źródło, liczby przebiegu', () => {
    const md = raportPrzebiegu(issues, { status: 'PARTIAL', productsUpserted: 3, nested: { a: 1 } }, ['nadpisanie-oferty X: zła linia'])
    expect(md).toContain('- status: PARTIAL')
    expect(md).toContain('- productsUpserted: 3')
    expect(md).not.toContain('nested')
    expect(md).toContain('### BaseLinker (1)')
    expect(md).toContain('oferty sklepu (magazyn zewnętrzny) (shop_1): BL getInventoryExternalStorageProductsList: ERROR_USER_ACCOUNT_BLOCKED')
    expect(md).toContain('Co zrobić: Jeśli firma zakończyła BaseLinkera')
    expect(md).toContain('### wFirma (1)')
    expect(md).toContain('towary i stany (goods/find): HTTP 503')
    expect(md).toContain('### Empik (1)')
    expect(md).toContain('## Inne problemy przebiegu (1)')
    expect(raportPrzebiegu([], { status: 'OK' })).toContain('Brak: wszystkie źródła pobrane.')
  })

  it('przy setkach problemów treść najwyżej LIMIT_TRESCI pozycji, reszta liczbą', () => {
    const wiele = Array.from({ length: 120 }, (_, i) => ({ kind: 'bl-produkt', ref: String(i), message: 'x' }))
    const md = raportPrzebiegu(wiele, {})
    expect(md.match(/^- produkt katalogu/gm)).toHaveLength(50)
    expect(md).toContain('…i 70 kolejnych')
  })

  it('linia problemu do wyjścia polecenia i logu workera', () => {
    expect(liniaProblemu(issues[0]!)).toBe('BaseLinker: oferty sklepu (magazyn zewnętrzny) (shop_1): BL getInventoryExternalStorageProductsList: ERROR_USER_ACCOUNT_BLOCKED Konto nieaktywne')
    expect(liniaProblemu({ kind: 'pobieranie:wfirma', ref: 'goods/find', message: 'HTTP 503' })).toBe('wFirma: towary i stany (goods/find): HTTP 503')
  })

  it('przyczyna w jednej linii, bez znaków sterujących, przycięta do LIMIT_PRZYCZYNY', () => {
    const dluga = 'BL getOrders: ERROR ' + 'a'.repeat(5000) + '\nlinia 2\r\n\u0007koniec'
    const linia = liniaProblemu({ kind: 'bl-zamowienie', ref: '7', message: dluga })
    expect(linia).not.toMatch(/[\u0000-\u001f]/)
    expect(linia.slice(linia.indexOf('(7): ') + 5).length).toBeLessThanOrEqual(LIMIT_PRZYCZYNY)
    expect(przytnijPrzyczyne('a\nb\r\n\tc')).toBe('a b c')
    const md = raportPrzebiegu([{ kind: 'bl-zamowienie', ref: '7', message: 'pierwsza\n- udawana pozycja' }], {})
    expect(md).toContain('- zamówienie (okno sprzedaży) (7): pierwsza - udawana pozycja')
    const odmowa = new BlOdmowaKatalogu(dluga)
    expect(odmowa.message).not.toContain('\n')
    expect(odmowa.message.length).toBeLessThan(LIMIT_PRZYCZYNY + 400)
  })
})
