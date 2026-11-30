// Cena oczekiwana oferty w kanale i status wiersza raportu „Ceny w kanałach” (docs/ceny.md). Czyste funkcje na
// groszach całkowitych, bez bazy: ta sama logika liczy ekran, eksport XLSX i (w kolejnym etapie) zapis cen.
//
// Kolejność: konto „nie ruszaj” → brak ceny oczekiwanej; cena ręczna oferty → ta cena; dalej cena produktu
// z cennika konta × liczba jednostek w ofercie, a przy regule NARZUT × (1 + p/100), zaokrąglenie do grosza połówkami
// w górę. Promocja w kanale (cena promocyjna obok regularnej) nie jest różnicą do poprawienia: raport oznacza ją
// osobnym oznaczeniem, a porównuje cenę regularną.

export type TrybCeny = 'NIE_RUSZAJ' | 'CENNIK'
export type RegulaCeny = 'BEZ_ZMIANY' | 'NARZUT'

export interface RegulaKonta {
  tryb: TrybCeny
  regula: RegulaCeny
  /** narzut w procentach (może być ujemny); null przy BEZ_ZMIANY */
  narzutProc: number | null
}

export const REGULA_DOMYSLNA: RegulaKonta = { tryb: 'NIE_RUSZAJ', regula: 'BEZ_ZMIANY', narzutProc: null }

export interface WejscieCeny {
  regula: RegulaKonta
  /** cena ręczna oferty (grosze), null = brak */
  cenaRecznaGr: number | null
  /** cena jednostki produktu w cenniku konta (grosze, brutto), null = brak wpisu */
  cenaCennikaGr: number | null
  /** ile jednostek bazowych produktu sprzedaje oferta (`qtyBasePerOffer`) */
  jednostekWOfercie: number
  /** jednostka produktu: przy KG jednostka bazowa to gram, a cena w cenniku jest za kilogram */
  jednostka: 'SZT' | 'KG'
  /**
   * false = wpis cennika nie został odświeżony w ostatnim pełnym odczycie źródła (towar stracił cenę w grupie albo
   * zniknął z odczytu): ceny nie liczymy jako aktualnej. Domyślnie true (cennik wpisywany w Kompletorze).
   */
  cenaAktualna?: boolean
}

export type ZrodloOczekiwanej = 'RECZNA' | 'CENNIK' | 'NARZUT'

export type CenaOczekiwana =
  | { jest: true; gr: number; zrodlo: ZrodloOczekiwanej }
  | { jest: false; powod: 'WLASNE_CENY' | 'BRAK_CENY_KOMPLETORA' | 'CENA_NIEAKTUALNA' }

/** Zaokrąglenie ilorazu liczb całkowitych do najbliższej całości, połówki w górę (dla wartości nieujemnych). */
function dzielZaokr(licznik: bigint, mianownik: bigint): number {
  return Number((licznik * 2n + mianownik) / (mianownik * 2n))
}

/** Narzut zapisany do dwóch miejsc po przecinku → setne części procenta (np. 12,5% → 1250). */
export function narzutSetne(p: number): number {
  return Math.round(p * 100)
}

export function cenaOczekiwana(w: WejscieCeny): CenaOczekiwana {
  if (w.regula.tryb === 'NIE_RUSZAJ') return { jest: false, powod: 'WLASNE_CENY' }
  // cena 0 (albo ujemna) nie jest ceną: ani ręczna, ani z cennika nigdy nie daje ceny oczekiwanej 0,00 zł
  if (w.cenaRecznaGr !== null && w.cenaRecznaGr > 0) return { jest: true, gr: w.cenaRecznaGr, zrodlo: 'RECZNA' }
  if (w.cenaCennikaGr === null || w.cenaCennikaGr <= 0) return { jest: false, powod: 'BRAK_CENY_KOMPLETORA' }
  if (w.cenaAktualna === false) return { jest: false, powod: 'CENA_NIEAKTUALNA' }
  const n = BigInt(Math.max(1, Math.trunc(w.jednostekWOfercie)))
  // cena jednostki × liczba jednostek; przy KG cena jest za kg, a jednostki to gramy
  const dzielnikJedn = w.jednostka === 'KG' ? 1000n : 1n
  const narzut = w.regula.regula === 'NARZUT' && w.regula.narzutProc !== null ? BigInt(narzutSetne(w.regula.narzutProc)) : 0n
  // grosze × n × (10000 + narzut w setnych procenta) / (dzielnik × 10000)
  const licznik = BigInt(w.cenaCennikaGr) * n * (10_000n + narzut)
  const mianownik = dzielnikJedn * 10_000n
  const gr = licznik > 0n ? dzielZaokr(licznik, mianownik) : 0
  if (gr <= 0) return { jest: false, powod: 'BRAK_CENY_KOMPLETORA' } // narzut −100% i niżej albo kwota poniżej grosza
  return { jest: true, gr, zrodlo: narzut !== 0n ? 'NARZUT' : 'CENNIK' }
}

export type StatusCeny = 'ZGODNA' | 'ROZNICA' | 'BRAK_CENY_KANALU' | 'BRAK_CENY_KOMPLETORA' | 'WLASNE_CENY' | 'CENA_NIEAKTUALNA' | 'INNA_WALUTA'

/** Kolejność statusów w podsumowaniu i filtrze. */
export const STATUSY: StatusCeny[] = ['ROZNICA', 'ZGODNA', 'BRAK_CENY_KOMPLETORA', 'CENA_NIEAKTUALNA', 'INNA_WALUTA', 'BRAK_CENY_KANALU', 'WLASNE_CENY']

export const STATUS_OPIS: Record<StatusCeny, string> = {
  ZGODNA: 'zgodna',
  ROZNICA: 'różnica',
  BRAK_CENY_KANALU: 'kanał nie podał ceny',
  BRAK_CENY_KOMPLETORA: 'brak ceny w cenniku',
  WLASNE_CENY: 'kanał ma własne ceny',
  CENA_NIEAKTUALNA: 'cena nieaktualna',
  INNA_WALUTA: 'inna waluta',
}

export interface WierszCeny {
  status: StatusCeny
  /** cena regularna w kanale − cena oczekiwana (grosze), null gdy nie da się porównać */
  roznicaGr: number | null
  /** różnica w procentach ceny oczekiwanej (jedno miejsce po przecinku) */
  roznicaProc: number | null
  /** w kanale trwa promocja (cena promocyjna niższa od regularnej): oznaczenie obok statusu, nie różnica */
  promocja: boolean
}

/**
 * Status wiersza. Porównujemy zawsze cenę REGULARNĄ kanału (Woo `regular_price`, Empik cena sprzed rabatu) z ceną
 * oczekiwaną; cena promocyjna nigdy nie jest różnicą, tylko oznaczeniem `promocja` przy wierszu.
 */
export function statusCeny(
  oczekiwana: CenaOczekiwana,
  cenaKanaluGr: number | null,
  promocjaKanaluGr: number | null,
  waluty: { cennika: string; kanalu: string | null } | null = null,
): WierszCeny {
  const promocja = promocjaKanaluGr !== null && (cenaKanaluGr === null || promocjaKanaluGr < cenaKanaluGr)
  if (!oczekiwana.jest) return { status: oczekiwana.powod, roznicaGr: null, roznicaProc: null, promocja }
  // kwoty w różnych walutach nie są porównywalne (bez przeliczania kursem): osobny status, nigdy różnica
  if (waluty && waluty.kanalu !== null && waluty.kanalu.toUpperCase() !== waluty.cennika.toUpperCase()) return { status: 'INNA_WALUTA', roznicaGr: null, roznicaProc: null, promocja }
  if (cenaKanaluGr === null) return { status: 'BRAK_CENY_KANALU', roznicaGr: null, roznicaProc: null, promocja }
  const roznicaGr = cenaKanaluGr - oczekiwana.gr
  const roznicaProc = oczekiwana.gr > 0 ? Math.round((roznicaGr / oczekiwana.gr) * 1000) / 10 : null
  return { status: roznicaGr === 0 ? 'ZGODNA' : 'ROZNICA', roznicaGr, roznicaProc, promocja }
}

/** Kwota (Decimal z Prisma, liczba albo tekst) → grosze; null bez zmian. */
export function naGrosze(v: { toString(): string } | number | string | null | undefined): number | null {
  if (v === null || v === undefined) return null
  const n = Number(typeof v === 'number' ? v : v.toString())
  return Number.isFinite(n) ? Math.round(n * 100) : null
}
