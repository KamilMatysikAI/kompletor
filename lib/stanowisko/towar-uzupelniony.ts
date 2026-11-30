// „Towar uzupełniony” na stanowisku pakowania, w ramce „Brakuje, nie pakuj”: odczyt stanu brakujących pozycji
// pakowanego zamówienia ze źródła stanów (ten sam tor i hamulec co na karcie, lib/rdzen/towar-uzupelniony.ts), potem
// dla każdej brakującej pozycji to samo co „Jednak jest w paczce” (`dolozBrakDoPaczki`, rezerwacja tylko gdy stan
// pozwala). Stanu nie tworzy: gdy źródło nadal pokazuje za mało, pozycja zostaje w ramce, a wynik mówi, ile brakuje.
import type { PrismaClient } from '@prisma/client'
import { brakiZamowienia, odczytajZrodlo, pozycjeSprawdzenia, zapiszWynik, type OdczytZrodla, type RodzajWyniku, type WynikSprawdzenia } from '@/lib/rdzen/towar-uzupelniony'
import { DEFAULT_WAREHOUSE } from '@/lib/rdzen/stan'
import { type ZrodloStanu, zrodloStanu } from '@/lib/rdzen/zrodlo-stanu'
import { BladStanowiska, dolozBrakDoPaczki, otwarteCwiczenie } from './cwiczenie'

/** Odmowa rdzenia przy za małym stanie: opis bierzemy z wyniku sprawdzenia (ile wg źródła), nie z tego tekstu. */
const ZA_MALO = /^W systemie nie ma tego towaru na stanie/

export async function sprawdzNaStanowisku(
  db: PrismaClient,
  a: { drillId: string; userId: string },
  opts: { zrodlo?: ZrodloStanu; odczyt?: ((productIds: string[]) => Promise<OdczytZrodla>) | null; now?: Date } = {},
): Promise<WynikSprawdzenia & { orderId: string }> {
  const now = opts.now ?? new Date()
  const { d, z } = await otwarteCwiczenie(db, a.drillId)
  if (z.tryb !== 'PRACA') throw new BladStanowiska('Konto sklepu jest w podglądzie: braki prowadzi BaseLinker')
  const actorId = `user:${a.userId}`
  const zrodlo = opts.zrodlo ?? (await zrodloStanu(db))
  const linie = [...new Set(z.brakujace.map((b) => b.orderLineId))]
  const przed = await brakiZamowienia(db, d.orderId, linie)
  const zapisz = async (w: WynikSprawdzenia) => {
    await zapiszWynik(db, d.orderId, actorId, w)
    return { ...w, orderId: d.orderId }
  }
  if (!przed.size || !z.brakujace.length) return zapisz({ wynik: 'BEZ_BRAKOW', zrodlo, pozycje: [], miejsce: 'STANOWISKO' })
  const odczyt = await odczytajZrodlo([...przed.keys()], opts.odczyt)
  if ('blad' in odczyt) {
    return zapisz({
      wynik: 'BLAD',
      zrodlo,
      miejsce: 'STANOWISKO',
      pozycje: await pozycjeSprawdzenia(db, DEFAULT_WAREHOUSE, przed, przed, null),
      komunikat: odczyt.blad,
      ...(odczyt.zapisane ? { zapisane: odczyt.zapisane } : {}),
    })
  }
  const odmowy: string[] = []
  for (const linia of linie) {
    try {
      await dolozBrakDoPaczki(db, { drillId: a.drillId, orderLineId: linia, userId: a.userId }, now)
    } catch (e) {
      if (!(e instanceof BladStanowiska)) throw e
      if (!ZA_MALO.test(e.message)) odmowy.push(`${z.brakujace.find((b) => b.orderLineId === linia)?.nazwa ?? 'Pozycja'}: ${e.message}`)
    }
  }
  const po = await brakiZamowienia(db, d.orderId, linie)
  const pozycje = await pozycjeSprawdzenia(db, DEFAULT_WAREHOUSE, przed, po, { z: odczyt })
  const sumaPrzed = pozycje.reduce((s, x) => s + x.brakPrzed, 0)
  const sumaPo = pozycje.reduce((s, x) => s + x.brakPo, 0)
  const wynik: RodzajWyniku = sumaPo === 0 ? 'ZAMKNIETY' : sumaPo < sumaPrzed ? 'CZESCIOWO' : 'BEZ_ZMIAN'
  return zapisz({ wynik, zrodlo, pozycje, miejsce: 'STANOWISKO', ...(odmowy.length ? { odmowy } : {}), ...(odczyt.czytanoO ? { czytanoO: odczyt.czytanoO.toISOString() } : {}) })
}
