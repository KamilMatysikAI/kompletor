// Kraj odbiorcy a moduł przewoźnika: który moduł nadaje za granicę i co powiedzieć człowiekowi, gdy nie nadaje.
// Jedno miejsce dla podglądu przesyłki (karta zamówienia i stanowisko pokazują powód przed „Utwórz przesyłkę”) i dla
// odmowy adaptera przy nadaniu, żeby oba mówiły to samo.
//
// Zasięg modułów (źródła w docs/integracje/):
//   dpd (DPD Polska bezpośrednio, DPDServices) — Unia Europejska pod adres: `receiver.countryCode` ISO-2, bez osobnej
//       usługi. Pobranie za granicą wymaga osobnej umowy z DPD (specyfikacja, „Note 1”), punkt DPD Pickup za granicą
//       przyjmuje tylko wybrane kody punktów: oba dziś odmowa z powodem. Poza Unią (cło, dokumenty) odmowa.
//   allegro (Wysyłam z Allegro) — kraj rozstrzyga Allegro (adapter przekazuje `countryCode`), tu bez sprawdzenia.
//   pozostałe (Base Courier, InPost, GLS, Orlen Paczka, Poczta Polska) — tylko Polska.
import type { ShipmentProblem } from '../adaptery/kontrakt'

/** Państwa Unii Europejskiej (ISO 3166-1 alpha-2). Grecja w ISO to „GR” (nie „EL” z nomenklatury unijnej). */
export const KRAJE_UE: ReadonlySet<string> = new Set([
  'AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK',
])

/**
 * Terytoria państw Unii poza obszarem celnym albo podatkowym (VAT) Unii: paczka tam wymaga zgłoszenia celnego jak
 * do kraju spoza Unii, choć kod kraju w adresie jest unijny. Rozpoznajemy je po początku kodu pocztowego (po
 * oczyszczeniu ze spacji i myślników, wielkimi literami).
 * Źródło: dyrektywa Rady 2006/112/WE, art. 6 (terytoria wyłączone z VAT) i art. 4 unijnego kodeksu celnego
 * (rozporządzenie 952/2013); zestawienie Komisji Europejskiej:
 * https://taxation-customs.ec.europa.eu/taxation/vat/vat-directive/how-does-vat-work/territorial-scope_en
 * Kody pocztowe: oficjalne numeracje operatorów pocztowych danego kraju. Monako (FR 980xx) jest w obszarze celnym
 * i VAT Unii (traktowane jak Francja), więc go tu nie ma. Wody jeziora Lugano i Cypr Północny nie mają własnych kodów.
 */
export const TERYTORIA_POZA_OBSZAREM_UE: Readonly<Record<string, readonly { nazwa: string; prefiksy: readonly string[] }[]>> = {
  ES: [
    { nazwa: 'Wyspy Kanaryjskie', prefiksy: ['35', '38'] },
    { nazwa: 'Ceuta', prefiksy: ['51'] },
    { nazwa: 'Melilla', prefiksy: ['52'] },
  ],
  FR: [
    // departamenty zamorskie (Gwadelupa 971, Martynika 972, Gujana 973, Reunion 974, Majotta 976) i wspólnoty
    // zamorskie (Saint-Pierre i Miquelon 975, Saint-Barthélemy 977, Saint-Martin 978)
    { nazwa: 'francuskie departamenty i terytoria zamorskie', prefiksy: ['97'] },
    // Francuskie Terytoria Południowe 984, Wallis i Futuna 986, Polinezja Francuska 987, Nowa Kaledonia 988
    { nazwa: 'francuskie terytoria zamorskie', prefiksy: ['984', '986', '987', '988'] },
  ],
  FI: [{ nazwa: 'Wyspy Alandzkie', prefiksy: ['22', 'AX'] }],
  IT: [
    { nazwa: 'Livigno', prefiksy: ['23041'] },
    { nazwa: "Campione d'Italia", prefiksy: ['22061'] },
  ],
  DE: [
    { nazwa: 'Helgoland', prefiksy: ['27498'] },
    { nazwa: 'Büsingen am Hochrhein', prefiksy: ['78266'] },
  ],
  GR: [{ nazwa: 'Góra Athos', prefiksy: ['63086'] }],
  DK: [
    { nazwa: 'Grenlandia', prefiksy: ['39', 'GL'] },
    { nazwa: 'Wyspy Owcze', prefiksy: ['FO'] },
  ],
}

/** Nazwa terytorium poza obszarem celnym albo VAT Unii dla kraju i kodu pocztowego, albo null. */
export function terytoriumPozaObszaremUe(kraj: string | null | undefined, kodPocztowy: string | null | undefined): string | null {
  const k = kodKraju(kraj)
  const lista = k ? TERYTORIA_POZA_OBSZAREM_UE[k] : undefined
  if (!lista || typeof kodPocztowy !== 'string') return null
  const kod = kodPocztowy.replace(/[^0-9A-Za-z]/g, '').toUpperCase()
  if (!kod) return null
  return lista.find((t) => t.prefiksy.some((p) => kod.startsWith(p)))?.nazwa ?? null
}

export type ZasiegModulu = 'UE' | 'PL' | 'KANAL'

const ZASIEG: Readonly<Record<string, ZasiegModulu>> = {
  dpd: 'UE',
  allegro: 'KANAL',
}

const NAZWA_MODULU: Readonly<Record<string, string>> = {
  basecourier: 'Base Courier',
  inpost: 'InPost',
  gls: 'GLS',
  orlenpaczka: 'Orlen Paczka',
  pocztapolska: 'Poczta Polska',
  dpd: 'DPD',
}

const rodzina = (adapterKey: string | null | undefined): string => (adapterKey ?? '').split('.')[0] ?? ''

/** Zasięg modułu po kluczu adaptera (`dpd.services.zapis.v1` → UE); nieznana rodzina = tylko Polska. */
export function zasiegModulu(adapterKey: string | null | undefined): ZasiegModulu {
  return ZASIEG[rodzina(adapterKey)] ?? 'PL'
}

/** Kod kraju w postaci ISO-2 wielkimi literami; null = brak kraju (kanały bez kraju to Polska). */
export function kodKraju(kraj: string | null | undefined): string | null {
  const k = typeof kraj === 'string' ? kraj.trim().toUpperCase() : ''
  return k || null
}

/** Kraj inny niż Polska (brak kraju = Polska). */
export const zagraniczny = (kraj: string | null | undefined): boolean => {
  const k = kodKraju(kraj)
  return k !== null && k !== 'PL'
}

export const KOD_PROBLEMU_KRAJU = 'kraj_odbiorcy'

/** Co zrobić z paczką za granicę, której ten moduł nie nada (bez danych klienta, sam kod kraju). */
export const WYJSCIE_ZAGRANICA =
  'Zmień sposób wysyłki na kuriera DPD z modułem „DPD Polska (bezpośrednio, zapis za wyłącznikiem)” (Unia Europejska, pod adres, bez pobrania) albo nadaj paczkę poza Kompletorem i po „Do wysyłki” kliknij „Wysłane” z numerem nadania: numer pójdzie do sklepu i do maila klienta.'

const WYJSCIE_CLO = 'Nadaj ją poza Kompletorem (panel przewoźnika z dokumentami celnymi) i po „Do wysyłki” kliknij „Wysłane” z numerem nadania.'

export interface ParametryKraju {
  /** Przesyłka do punktu odbioru (paczkomat, DPD Pickup, salon). */
  punkt: boolean
  /** Przesyłka za pobraniem. */
  pobranie: boolean
  /** Kod pocztowy odbiorcy (terytoria poza obszarem celnym Unii); brak = bez tego sprawdzenia (podgląd z bazy). */
  kodPocztowy?: string | null
}

/**
 * Powód, dla którego moduł nie nada paczki do tego kraju, albo null (Polska, brak kraju, moduł obsługuje). Tekst
 * mówi, co zrobić. Sam kod kraju w tekście: nie wskazuje osoby.
 */
export function powodKraju(adapterKey: string | null | undefined, kraj: string | null | undefined, p: ParametryKraju): string | null {
  const k = kodKraju(kraj)
  if (!k || k === 'PL') return null
  const zasieg = zasiegModulu(adapterKey)
  if (zasieg === 'KANAL') return null
  if (!/^[A-Z]{2}$/.test(k)) return `Kraj odbiorcy „${k}” nie jest dwuliterowym kodem kraju (np. DE): popraw kraj w „Popraw adres albo punkt odbioru przed nadaniem” na karcie zamówienia.`
  const nazwa = NAZWA_MODULU[rodzina(adapterKey)] ?? 'Ten moduł'
  if (zasieg === 'PL') return `Odbiorca za granicą (${k}): ${nazwa} w Kompletorze nadaje tylko w Polsce. ${WYJSCIE_ZAGRANICA}`
  if (!KRAJE_UE.has(k)) return `Odbiorca poza Unią Europejską (${k}): taka paczka wymaga zgłoszenia celnego, którego Kompletor nie przygotowuje. ${WYJSCIE_CLO}`
  const terytorium = terytoriumPozaObszaremUe(k, p.kodPocztowy)
  if (terytorium) return `Odbiorca poza obszarem celnym albo podatkowym Unii (${terytorium}, ${k}): taka paczka wymaga zgłoszenia celnego, którego Kompletor nie przygotowuje. ${WYJSCIE_CLO}`
  if (p.punkt) return `Punkt odbioru za granicą (${k}): DPD w Kompletorze nadaje za granicę tylko pod adres. Zmień sposób dostawy na kuriera pod adres albo nadaj paczkę poza Kompletorem i po „Do wysyłki” kliknij „Wysłane” z numerem nadania.`
  if (p.pobranie) return `Pobranie za granicą (${k}): DPD przyjmuje je dopiero po osobnej umowie z opiekunem DPD, a Kompletor go nie nadaje. Poproś klienta o przedpłatę albo nadaj paczkę poza Kompletorem i po „Do wysyłki” kliknij „Wysłane” z numerem nadania.`
  return null
}

/** Problem przesyłki (BLAD) z `powodKraju`, do podglądu na karcie i na stanowisku; null = kraj w porządku. */
export function problemKraju(adapterKey: string | null | undefined, kraj: string | null | undefined, p: ParametryKraju): ShipmentProblem | null {
  const powod = powodKraju(adapterKey, kraj, p)
  return powod ? { kod: KOD_PROBLEMU_KRAJU, poziom: 'BLAD', tekst: powod } : null
}

/**
 * Kod pocztowy za granicą: litery, cyfry, spacja i myślnik, po oczyszczeniu od 4 do 10 znaków (limit `postalCode`
 * w DPDServices). Formatów poszczególnych krajów nie sprawdzamy: rozstrzyga przewoźnik (`INCORRECT_RECEIVER_POSTAL_CODE`).
 */
export function kodPocztowyZagraniczny(v: string | null | undefined): string | null {
  if (typeof v !== 'string' || !/^[0-9A-Za-z][0-9A-Za-z \-]*$/.test(v.trim())) return null
  const k = v.replace(/[^0-9A-Za-z]/g, '').toUpperCase()
  return k.length >= 4 && k.length <= 10 ? k : null
}
