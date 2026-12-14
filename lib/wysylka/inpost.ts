// Parametry przesyłki InPost ShipX w trybie „przygotuj, nie wysyłaj”. Czyste funkcje, bez bazy i sieci:
// przewoźnik → usługa ShipX (`courierCode`), gabaryt paczkomatu → szablon, kurier → wymiary i waga z ustawień firmy,
// płatność → pobranie z limitem z konfiguracji. Wynik nie ma danych odbiorcy. Braki są problemem na liście, nigdy cichą
// wartością (te same kody co Base Courier: panel po nich pokazuje wartości robocze).
import type { PreparedParcel, ShipmentInput, ShipmentProblem } from '../adaptery/kontrakt'
import { rodzajInpostAllegro } from '../rdzen/inpost-allegro'
import { GABARYTY, isGabaryt, type Gabaryt } from '../stanowisko/gabaryty'
import { kwotaPobrania, LIMIT_WAGI_G, ustawieniaPrzesylki, waga, WBUDOWANE_USTAWIENIA, WYMIARY_INPOST, type UstawieniaPrzesylki } from './przesylka'

/** Kody usług ShipX (`service`), potwierdzone w dokumentacji InPost. */
export const USLUGI_SHIPX = ['inpost_locker_standard', 'inpost_courier_standard', 'inpost_locker_allegro', 'inpost_letter_allegro', 'inpost_courier_allegro'] as const
export type UslugaShipx = (typeof USLUGI_SHIPX)[number]

export const LIMIT_MINIKURIER_WAGI_G = 10_000
export const LIMIT_KURIER_ALLEGRO_WAGI_G = 30_000
export const LIMIT_KURIER_ALLEGRO_BOK_CM = 80
export const LIMIT_KURIER_ALLEGRO_SUMY_CM = 160
const LIMIT_POBRANIA_ALLEGRO = 5000

export function czyPunktShipx(kod: string | null): boolean {
  return kod === 'inpost_locker_standard' || kod === 'inpost_locker_allegro'
}

export function czyWielePaczekShipx(kod: string | null): boolean {
  return kod === 'inpost_courier_standard' || kod === 'inpost_courier_allegro'
}

export function czyKurierShipx(kod: string | null): boolean {
  return czyWielePaczekShipx(kod) || kod === 'inpost_letter_allegro'
}

export function czyAllegroShipx(kod: string | null): boolean {
  return kod === 'inpost_locker_allegro' || kod === 'inpost_letter_allegro' || kod === 'inpost_courier_allegro'
}

/** Szablon paczki paczkomatowej (`parcels.template`) z gabarytu A/B/C. */
export const SZABLON_INPOST: Partial<Record<Gabaryt, 'small' | 'medium' | 'large'>> = { INPOST_A: 'small', INPOST_B: 'medium', INPOST_C: 'large' }

export interface UstawieniaInpost extends UstawieniaPrzesylki {
  /** Najwyższa kwota pobrania z konfiguracji firmy (limit InPost do potwierdzenia); null = nieustawiony. */
  codLimit: number | null
}

const blad = (kod: string, tekst: string): ShipmentProblem => ({ kod, poziom: 'BLAD', tekst })
const ostrzezenie = (kod: string, tekst: string): ShipmentProblem => ({ kod, poziom: 'OSTRZEZENIE', tekst })

/** Ustawienia z konfiguracji adaptera albo reguły przewoźnika; zła wartość limitu to problem, nie cichy brak limitu. */
export function ustawieniaInpost(config: Readonly<Record<string, unknown>>): UstawieniaInpost {
  const u = ustawieniaPrzesylki(config)
  const v = config['codLimit']
  let codLimit: number | null = null
  if (v !== undefined && v !== null && v !== '') {
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : Number.NaN
    if (Number.isFinite(n) && n > 0) codLimit = n
    else u.problemy.push(blad('ustawienie', 'Zła wartość ustawienia codLimit: popraw konfigurację przewoźnika.'))
  }
  return { ...u, codLimit }
}

export function uslugaShipx({ carrier, channel, metodaDostawy }: Pick<ShipmentInput, 'carrier' | 'channel' | 'metodaDostawy'>): UslugaShipx | null {
  if (channel === 'ALLEGRO') {
    const rodzaj = rodzajInpostAllegro(metodaDostawy)
    if (carrier === 'PACZKOMATY' && rodzaj === 'locker') return 'inpost_locker_allegro'
    if (carrier === 'INPOST_KURIER' && rodzaj === 'mini') return 'inpost_letter_allegro'
    if (carrier === 'INPOST_KURIER' && rodzaj === 'courier') return 'inpost_courier_allegro'
    return null
  }
  if (carrier === 'PACZKOMATY') return 'inpost_locker_standard'
  if (carrier === 'INPOST_KURIER') return 'inpost_courier_standard'
  return null
}

function wymiary(input: ShipmentInput, u: UstawieniaPrzesylki, usluga: UslugaShipx | null): { sides: readonly [number, number, number] | null; problemy: ShipmentProblem[] } {
  if (czyPunktShipx(usluga)) {
    const sides = isGabaryt(input.gabaryt) ? WYMIARY_INPOST[input.gabaryt] : undefined
    if (sides) return { sides: input.rzeczywisteWymiaryCm ?? sides, problemy: [] }
    const jest = isGabaryt(input.gabaryt) ? ` (jest ${GABARYTY[input.gabaryt]})` : ''
    return { sides: null, problemy: [blad('gabaryt', `Paczkomat wymaga gabarytu A, B albo C${jest}.`)] }
  }
  if (input.rzeczywisteWymiaryCm) return { sides: input.rzeczywisteWymiaryCm, problemy: [] }
  if (u.sideXCm !== null && u.sideYCm !== null && u.sideZCm !== null) return { sides: [u.sideXCm, u.sideYCm, u.sideZCm], problemy: [] }
  const w = WBUDOWANE_USTAWIENIA
  return { sides: [w.sideXCm, w.sideYCm, w.sideZCm], problemy: [ostrzezenie('wymiary_domyslne', `Wymiary robocze ${w.sideXCm}×${w.sideYCm}×${w.sideZCm} cm: firma nie ustawiła domyślnych wymiarów paczki kurierskiej InPost.`)] }
}

export function ograniczeniaPaczkiAllegroShipx(kod: string | null, gabaryt: string | null, boki: readonly number[] | null, wagaG: number): ShipmentProblem[] {
  if (!czyAllegroShipx(kod)) return []
  const problemy: ShipmentProblem[] = []
  const limitWagi = kod === 'inpost_letter_allegro' ? LIMIT_MINIKURIER_WAGI_G : kod === 'inpost_courier_allegro' ? LIMIT_KURIER_ALLEGRO_WAGI_G : LIMIT_WAGI_G
  if (wagaG > limitWagi) problemy.push(blad('waga_limit', `Paczka waży ${wagaG / 1000} kg, limit to ${limitWagi / 1000} kg.`))
  if (boki && czyKurierShipx(kod) && (Math.max(...boki) > LIMIT_KURIER_ALLEGRO_BOK_CM || boki.reduce((suma, bok) => suma + bok, 0) > LIMIT_KURIER_ALLEGRO_SUMY_CM)) {
    problemy.push(blad('wymiary_limit', `Przesyłka kurierska InPost dla Allegro wymaga boku do ${LIMIT_KURIER_ALLEGRO_BOK_CM} cm i sumy boków do ${LIMIT_KURIER_ALLEGRO_SUMY_CM} cm.`))
  }
  if (boki && kod === 'inpost_locker_allegro' && isGabaryt(gabaryt)) {
    const limit = WYMIARY_INPOST[gabaryt]
    if (limit) {
      const rosnaco = (a: number, b: number) => a - b
      const limity = [...limit].sort(rosnaco)
      if ([...boki].sort(rosnaco).some((bok, i) => bok > limity[i]!)) {
        problemy.push(blad('wymiary_limit', `Paczka przekracza wymiary gabarytu ${GABARYTY[gabaryt]}.`))
      }
    }
  }
  return problemy
}

export function problemPobraniaAllegroShipx(kod: string | null, kwota: number): ShipmentProblem | null {
  if (czyAllegroShipx(kod) && (!Number.isFinite(kwota) || kwota < 1 || kwota > LIMIT_POBRANIA_ALLEGRO)) {
    return blad('pobranie_limit', `Kwota pobrania InPost dla Allegro musi wynosić od 1 do ${LIMIT_POBRANIA_ALLEGRO} zł.`)
  }
  return null
}

/** Parametry przesyłki ShipX z danych zamówienia. Bez efektów ubocznych; problem z poziomem BLAD = nie do nadania. */
export function wyliczPrzesylkeInpost(input: ShipmentInput, u: UstawieniaInpost): PreparedParcel {
  const problems: ShipmentProblem[] = [...u.problemy]
  const usluga = uslugaShipx(input)
  const allegro = czyAllegroShipx(usluga)
  const paczkomat = czyPunktShipx(usluga)
  const kurier = czyKurierShipx(usluga)
  if (!usluga) problems.push(blad('kod_kuriera', input.channel === 'ALLEGRO'
    ? 'Nie można dopasować metody dostawy Allegro do usługi InPost ShipX: sprawdź metodę dostawy i regułę przewoźnika.'
    : 'Moduł InPost ShipX obsługuje tylko paczkomaty i kuriera InPost: sprawdź regułę przewoźnika.'))
  const wym = wymiary(input, u, usluga)
  problems.push(...wym.problemy)
  // Kurier jedzie pod adres: punkt odbioru nie dotyczy. Paczkomat bez punktu = przesyłki nie da się utworzyć.
  const pickupPoint = kurier ? null : input.pickupPoint?.trim() || null
  if ((paczkomat || (!usluga && input.channel !== 'ALLEGRO')) && !pickupPoint) problems.push(blad('punkt', 'Brak punktu odbioru (paczkomatu) w danych zamówienia.'))
  const w = waga(input, u)
  problems.push(...w.problemy)
  if (allegro) problems.push(...ograniczeniaPaczkiAllegroShipx(usluga, input.gabaryt, wym.sides, w.gramy))
  else if (w.gramy > LIMIT_WAGI_G) problems.push(blad('waga_limit', `Paczka waży ${w.gramy / 1000} kg, limit to ${LIMIT_WAGI_G / 1000} kg.`))
  const pob = kwotaPobrania({ paymentState: input.paymentState, paymentMethod: input.paymentMethod, totalGross: input.totalGross, kwotaNiepewna: input.codAmountUncertain, waluta: input.currency })
  problems.push(...pob.problemy)
  if (pob.kwota !== null) {
    const problem = problemPobraniaAllegroShipx(usluga, pob.kwota)
    if (problem) problems.push(problem)
    else if (u.codLimit === null && !allegro) problems.push(ostrzezenie('pobranie_limit_nieznany', 'Limit kwoty pobrania InPost nie jest ustawiony w konfiguracji: sprawdź go w umowie przed nadaniem.'))
    else if (u.codLimit !== null && pob.kwota > u.codLimit) problems.push(blad('pobranie_limit', `Kwota pobrania ${pob.kwota} zł przekracza limit ${u.codLimit} zł z konfiguracji.`))
    // nie każdy paczkomat przyjmuje pobranie (`payment_available` punktu); bez sieci tego nie wiemy
    if (paczkomat) problems.push(ostrzezenie('pobranie_punkt', 'Pobranie do paczkomatu: sprawdź, czy wybrany paczkomat przyjmuje pobranie (sprawdzenie punktu), zanim potwierdzisz przesyłkę.'))
    if (!allegro) problems.push(ostrzezenie('pobranie_ubezpieczenie', 'Pobranie: przesyłka dostanie ubezpieczenie równe kwocie pobrania (wymóg InPost do potwierdzenia na sandboxie).'))
  }
  return {
    courierCode: usluga,
    gabaryt: input.gabaryt,
    sideXCm: wym.sides?.[0] ?? null,
    sideYCm: wym.sides?.[1] ?? null,
    sideZCm: wym.sides?.[2] ?? null,
    weightKg: w.gramy / 1000,
    codAmount: pob.kwota,
    pickupPoint,
    problems,
  }
}
