import { describe, expect, it } from 'vitest'
import { pozycjePelnejPaczki } from './pelna-paczka'

const produkt = { id: 'bombka', sku: 'BOMBKA-1', kind: 'STOCKED', unit: 'SZT' }
const produktKg = { id: 'kawa', sku: 'KAWA-1', kind: 'STOCKED', unit: 'KG' }
const linia = { id: 'linia-1', productId: 'bombka', qty: 2, qtyRejected: 0, removed: false }
const liniaKg = { id: 'linia-2', productId: 'kawa', qty: 1500, qtyRejected: 0, removed: false }
const rezerwacja = { orderLineId: 'linia-1', productId: 'bombka', warehouseId: 'magazyn', qtyBase: 2, state: 'ACTIVE' }
const rezerwacjaKg = { orderLineId: 'linia-2', productId: 'kawa', warehouseId: 'magazyn', qtyBase: 1500, state: 'ACTIVE' }
const paczka = {
  parentOrderId: null, packageNo: 1, dzieci: 0, braki: 0, lokalnyMagazynId: 'magazyn', linie: [linia, liniaKg],
  rezerwacje: [rezerwacja, rezerwacjaKg], produkty: [produkt, produktKg], dopuszczoneSku: ['BOMBKA-1', 'KAWA-1'],
  towary: new Map([['bombka-1', 114], ['kawa-1', 219]]),
}

describe('Pełna paczka dla rezerwacji Fakturowni (KOMP-18)', () => {
  it('mapuje każdą fizyczną pozycję i jej pełną ilość, zachowując jednostki', () => {
    expect(pozycjePelnejPaczki(paczka)).toEqual({ '114': 2, '219': 1.5 })
    expect(pozycjePelnejPaczki({ ...paczka, rezerwacje: [rezerwacja] })).toBeNull()
    expect(pozycjePelnejPaczki({ ...paczka, rezerwacje: [{ ...rezerwacja, qtyBase: 1 }, rezerwacjaKg] })).toBeNull()
    expect(pozycjePelnejPaczki({ ...paczka, rezerwacje: [{ ...rezerwacja, warehouseId: 'inny' }, rezerwacjaKg] })).toBeNull()
    expect(pozycjePelnejPaczki({ ...paczka, rezerwacje: [rezerwacja, rezerwacjaKg, { ...rezerwacja, state: 'CONSUMING' }] })).toBeNull()
    expect(pozycjePelnejPaczki({ ...paczka, rezerwacje: [rezerwacja, rezerwacjaKg, { ...rezerwacja, state: 'CONSUMED' }] })).toBeNull()
    expect(pozycjePelnejPaczki({ ...paczka, dopuszczoneSku: ['BOMBKA-1'] })).toBeNull()
    expect(pozycjePelnejPaczki({ ...paczka, dopuszczoneSku: null })).toEqual({ '114': 2, '219': 1.5 })
    expect(pozycjePelnejPaczki({ ...paczka, towary: new Map([['bombka-1', 114]]) })).toBeNull()
    expect(pozycjePelnejPaczki({ ...paczka, towary: new Map([['bombka-1', 114], ['kawa-1', 114]]) })).toBeNull()
    expect(pozycjePelnejPaczki({ ...paczka, dzieci: 1 })).toBeNull()
    expect(pozycjePelnejPaczki({ ...paczka, braki: 1 })).toBeNull()
    expect(pozycjePelnejPaczki({ ...paczka, linie: [{ ...linia, qtyRejected: 1 }, liniaKg] })).toBeNull()
    expect(pozycjePelnejPaczki({ ...paczka, produkty: [{ ...produkt, kind: 'BUNDLE' }, produktKg] })).toBeNull()
  })

  it('sumuje części rezerwacji w gramach bez błędu ułamkowego', () => {
    expect(pozycjePelnejPaczki({
      ...paczka,
      linie: [linia, { ...liniaKg, qty: 300 }],
      rezerwacje: [rezerwacja, { ...rezerwacjaKg, qtyBase: 100 }, { ...rezerwacjaKg, qtyBase: 200 }],
    })).toEqual({ '114': 2, '219': 0.3 })
  })
})
