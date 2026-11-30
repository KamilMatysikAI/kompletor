// Licznik poleceń SQL wysłanych przez sterownik `pg` (wszystkie klienty procesu testu: Prisma z adapterem pg
// i zapytania wprost). Liczy każde wywołanie `Client.query`, łącznie z BEGIN/COMMIT i sprawdzeniem izolacji
// nowego połączenia, więc wynik to realna liczba poleceń do bazy, a nie liczba operacji Prismy.
import pg from 'pg'

export async function policzZapytania<T>(f: () => Promise<T>): Promise<{ wynik: T; zapytan: number }> {
  const proto = pg.Client.prototype as unknown as { query: (...a: unknown[]) => unknown }
  const oryginal = proto.query
  let zapytan = 0
  proto.query = function (this: unknown, ...a: unknown[]) {
    zapytan++
    return oryginal.apply(this, a)
  }
  try {
    const wynik = await f()
    return { wynik, zapytan }
  } finally {
    proto.query = oryginal
  }
}
