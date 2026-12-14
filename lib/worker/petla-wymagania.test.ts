// Warunek harmonogramu „import-stanow”: decyduje zdolność `stock.import.status` w manifeście adaptera konta.
import { describe, expect, it } from 'vitest'
import { defaultRegistry } from '../adaptery/domyslne'
import { kontoZWynikiemImportu } from './petla'

const r = defaultRegistry()

describe('kontoZWynikiemImportu', () => {
  it('konto z wersją z zapisem, która podaje wynik importu → tak, niezależnie od kanału', () => {
    expect(kontoZWynikiemImportu([{ channel: 'INPOST_BUY', adapterKey: 'inpost.buy.zapis.v1' }], r)).toBe(true)
    expect(kontoZWynikiemImportu([{ channel: 'EMPIK', adapterKey: 'mirakl.empik.zapis.v1' }], r)).toBe(true)
  })

  it('wersja tylko do odczytu, pusty klucz (domyślny adapter kanału), nieznany klucz, brak kont → nie', () => {
    expect(kontoZWynikiemImportu([{ channel: 'INPOST_BUY', adapterKey: 'inpost.buy.v1' }], r)).toBe(false)
    expect(kontoZWynikiemImportu([{ channel: 'EMPIK', adapterKey: '' }], r)).toBe(false)
    expect(kontoZWynikiemImportu([{ channel: 'WOO', adapterKey: 'nieznany.v9' }], r)).toBe(false)
    expect(kontoZWynikiemImportu([], r)).toBe(false)
  })

  it('jedno pasujące konto wśród innych wystarcza', () => {
    expect(kontoZWynikiemImportu([{ channel: 'WOO', adapterKey: 'woo.rest.v1' }, { channel: 'INPOST_BUY', adapterKey: 'inpost.buy.zapis.v1' }], r)).toBe(true)
  })
})
