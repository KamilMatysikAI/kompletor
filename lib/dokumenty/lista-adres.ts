// Filtry listy faktur z adresu: jedno miejsce dla ekranu (app/(panel)/faktury), zbiorczego PDF za filtr
// (/api/faktury/pdf?zakres=1) i eksportu CSV dla księgowej (/api/faktury/csv), żeby plik obejmował dokładnie to, co
// osoba widzi na liście. Parametry: `z` (korekty), `seria`, `numer`, `rok` (liczba albo „wszystkie”), `mies`, `stan`
// (lib/dokumenty/lista.ts FILTRY_STANU; stary `blad=tak` = błąd wystawienia), `nz` (token frazy nabywcy, nigdy jawnie).
// Bez `rok` i `mies`: bieżący miesiąc. Filtr nabywcy wymaga uprawnienia `klienci.dane` (sprawdza je wywołujący) i zostawia
// wpis wyszukiwania w dzienniku podglądów (lib/dokumenty/lista-nabywca.ts).
import type { PrismaClient } from '@prisma/client'
import type { Env } from '../sekrety'
import { biezacyOkres, filtrStanu, type FiltryFaktur, type ZakladkaFaktur } from './lista'
import { frazaNabywcy, NABYWCA_BEZ_UPRAWNIEN, NABYWCA_WYGASLO, zamowieniaNabywcy } from './lista-nabywca'

export type ParametryAdresu = Record<string, string | string[] | undefined>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

/** Parametry adresu jako obiekt (z `URLSearchParams` trasy API). */
export function parametryZUrl(u: URLSearchParams): ParametryAdresu {
  const out: ParametryAdresu = {}
  for (const k of new Set(u.keys())) out[k] = u.get(k) ?? undefined
  return out
}

export interface FiltryZAdresu {
  /** Filtry listy bez strony (`ile`, `pomin` dokłada wywołujący). */
  f: FiltryFaktur
  /** Surowa wartość roku z adresu (do pól formularza i licznika aktywnych filtrów). */
  rokTxt: string | undefined
  /** Fraza nabywcy odczytana z tokenu (tylko do pola formularza; nie trafia do logów). */
  nabywca: string
  komunikatNabywcy: string | null
}

/**
 * Filtry z adresu. `mozeKlient` = osoba ma `klienci.dane`: bez niego token nabywcy jest pomijany (komunikat zamiast
 * filtra). Token nieczytelny, cudzy albo przeterminowany = komunikat, lista bez filtra nabywcy.
 */
export async function filtryZAdresu(db: PrismaClient, sp: ParametryAdresu, k: { env: Env; organizationId: string; userId: string; mozeKlient: boolean; now?: Date }): Promise<FiltryZAdresu> {
  const zakladka: ZakladkaFaktur = one(sp.z) === 'korekty' ? 'korekty' : 'faktury'
  const teraz = biezacyOkres(k.now)
  const rokTxt = one(sp.rok)
  const rok = rokTxt === 'wszystkie' ? undefined : Number(rokTxt) || teraz.rok
  const mies = Number(one(sp.mies))
  const miesiac = one(sp.mies) ? (Number.isInteger(mies) && mies >= 1 && mies <= 12 ? mies : undefined) : rokTxt ? undefined : teraz.miesiac
  const nz = one(sp.nz) ?? ''
  const nabywca = nz && k.mozeKlient ? (frazaNabywcy(k.env, k.organizationId, k.userId, nz) ?? '') : ''
  let zamowienia: string[] | null = null
  let komunikatNabywcy: string | null = nz && !nabywca ? (k.mozeKlient ? NABYWCA_WYGASLO : NABYWCA_BEZ_UPRAWNIEN) : null
  if (nabywca) {
    const w = await zamowieniaNabywcy(db, nabywca, { actorId: k.userId })
    zamowienia = w.zamowienia
    komunikatNabywcy = w.komunikat
  }
  const stan = filtrStanu(one(sp.stan)) ?? (one(sp.blad) === 'tak' ? 'blad' : null)
  return {
    f: { zakladka, seria: one(sp.seria), numer: one(sp.numer), rok, miesiac, zamowieniaNabywcy: zamowienia, stan },
    rokTxt,
    nabywca,
    komunikatNabywcy,
  }
}

/** Ten sam filtr jako parametry adresu (link do PDF za filtr i do CSV); bez strony i bez jawnej frazy nabywcy. */
export function adresFiltrow(sp: ParametryAdresu): URLSearchParams {
  const p = new URLSearchParams()
  for (const k of ['z', 'seria', 'numer', 'rok', 'mies', 'stan', 'blad', 'nz']) {
    const v = one(sp[k])
    if (v) p.set(k, v)
  }
  return p
}
