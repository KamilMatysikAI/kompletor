// Strażnik: ustawienie konta „Zamawiaj kuriera automatycznie” istnieje tylko w modułach, które umieją zamówić kuriera
// (zdolność `shipment.pickup`); automat działa po zdolności, nie po nazwie modułu. Moduły zamawiające podjazd na dzień
// (DPD) i po przesyłkach (`pickupPerShipment`, Wysyłam z Allegro) mają osobne reguły automatu, oba z tym samym polem.
import { describe, expect, it } from 'vitest'
import { defaultRegistry } from '../adaptery/domyslne'
import { POLE_AUTOMATU } from './zamowienie-kuriera'

describe('pole automatu kuriera tylko przy zdolności shipment.pickup', () => {
  it('każdy manifest z polem ma zdolność, a pole jest tak/nie i nie jest wymagane', () => {
    const z = defaultRegistry()
      .list()
      .filter((m) => m.config.some((f) => f.key === POLE_AUTOMATU))
    expect(z.length).toBeGreaterThan(0)
    for (const m of z) {
      expect(m.capabilities, m.adapterKey).toContain('shipment.pickup')
      expect(m.readOnly, m.adapterKey).not.toBe(true)
      expect(m.config.find((f) => f.key === POLE_AUTOMATU), m.adapterKey).toMatchObject({ type: 'boolean', required: false })
    }
  })

  it('każdy moduł zapisu ze zdolnością shipment.pickup ma pole automatu (podjazd na dzień i po przesyłkach)', () => {
    const zZdolnoscia = defaultRegistry()
      .list()
      .filter((m) => m.capabilities.includes('shipment.pickup') && !m.readOnly)
    expect(zZdolnoscia.some((m) => m.pickupPerShipment === true)).toBe(true)
    for (const m of zZdolnoscia) expect(m.config.some((f) => f.key === POLE_AUTOMATU), m.adapterKey).toBe(true)
  })
})
