import type { PreparedParcel } from '../adaptery/kontrakt'
import { isObj, tylkoTekst } from '../pomocniki/json'
import { dopasujWymiaryDoLimitu, parseDeliveryOptions, type AllegroDeliveryOption, type WymiaryPaczkiCm } from './allegro'
import { opcjePaczkiAllegro, rodzajPunktuAllegro } from './allegro-ochrona'

type WynikWymiarow = { ok: true; wymiary: WymiaryPaczkiCm } | { ok: false; blad: string }

export function rodzajPackety(metoda: string | null, krajNadania: string | null, krajOdbiorcy: string | null): 'automat' | 'punkt' | null {
  if (krajNadania !== 'PL' || krajOdbiorcy !== 'CZ' || !metoda || !/packeta|zásilkovna/i.test(metoda)) return null
  const rodzaj = rodzajPunktuAllegro(metoda)
  return rodzaj === 'APM' ? 'automat' : rodzaj === 'PUDO' ? 'punkt' : null
}

function wymiaryPaczki(p: PreparedParcel): WymiaryPaczkiCm | null {
  const { sideZCm: length, sideYCm: width, sideXCm: height } = p
  return length && width && height && [length, width, height].every((v) => Number.isFinite(v) && v > 0) ? { length, width, height } : null
}

export function sprawdzLimityPackety(p: PreparedParcel, rodzaj: 'automat' | 'punkt', opcje: readonly Record<string, unknown>[]): WynikWymiarow {
  let wymiary = wymiaryPaczki(p)
  if (!wymiary || !p.weightKg || !Number.isFinite(p.weightKg) || p.weightKg <= 0) return { ok: false, blad: 'Packeta wymaga rzeczywistych wymiarów i wagi paczki.' }
  if (p.weightKg > 15) return { ok: false, blad: 'Paczka przekracza limit wagi Packeta (15 kg).' }
  const boki = Object.values(wymiary).sort((a, b) => b - a)
  if (rodzaj === 'punkt') {
    if (boki[0]! > 120 || boki.reduce((suma, bok) => suma + bok, 0) > 150) return { ok: false, blad: 'Paczka przekracza limit punktu Packeta (najdłuższy bok 120 cm, suma boków 150 cm).' }
  } else {
    if (boki[0]! > 60 || boki[1]! > 45 || boki[2]! > 35) return { ok: false, blad: 'Paczka przekracza limit automatu Packeta (35 × 45 × 60 cm).' }
    wymiary = { length: boki[0]!, width: boki[1]!, height: boki[2]! }
  }
  return sprawdzLimityOpcji(p.weightKg, wymiary, opcje, false)
}

export function sprawdzPropozycjeProfilu(body: unknown, p: PreparedParcel, o: { orderId: string; metoda: string | null; kraj: string | null; punkt: string | null }): WynikWymiarow {
  if (!isObj(body) || !isObj(body.suggestedInput) || !Array.isArray(body.deliveryOptions)) return { ok: false, blad: 'Brak propozycji dostawy.' }
  if (body.orderId !== o.orderId || !o.metoda || !o.kraj || !isObj(body.suggestedInput.sender) || !isObj(body.suggestedInput.receiver)) return { ok: false, blad: 'Brak zgodnego zamówienia, metody, kraju lub nadawcy.' }
  const krajNadania = tylkoTekst(body.suggestedInput.sender.countryCode)
  if (!krajNadania) return { ok: false, blad: 'Brak kraju nadawcy w propozycji Allegro.' }
  const receiver = body.suggestedInput.receiver
  const punkt = tylkoTekst(receiver.point)
  if (punkt !== o.punkt) return { ok: false, blad: 'Punkt odbioru różni się od zamówienia.' }
  // Metody do drzwi mogą zawierać w nazwie markę, która obsługuje również punkty.
  if (rodzajPunktuAllegro(o.metoda) && !punkt) return { ok: false, blad: 'Brak punktu odbioru wybranego w zamówieniu.' }
  if (receiver.countryCode !== o.kraj) return { ok: false, blad: 'Kraj odbiorcy różni się od zamówienia.' }
  const raw = opcjePaczkiAllegro(body, { krajNadania, krajOdbiorcy: o.kraj, punkt, pobranie: p.codAmount !== null, metoda: o.metoda })
  if (!raw.length) return { ok: false, blad: 'Brak zgodnych opcji usługi dostawy z zamówienia.' }
  const packeta = rodzajPackety(o.metoda, krajNadania, o.kraj)
  if (packeta) return sprawdzLimityPackety(p, packeta, raw)

  const wymiary = wymiaryPaczki(p)
  if (!wymiary || !p.weightKg) return { ok: false, blad: 'Brak wymiarów lub wagi paczki.' }
  return sprawdzLimityOpcji(p.weightKg, wymiary, raw, true)
}

function sprawdzLimityOpcji(waga: number, wymiary: WymiaryPaczkiCm, raw: readonly Record<string, unknown>[], wymagajLimitow: boolean): WynikWymiarow {
  let opcje: AllegroDeliveryOption[]
  try { opcje = parseDeliveryOptions({ deliveryOptions: raw }) } catch { return { ok: false, blad: 'Nieczytelne limity usługi dostawy.' } }
  if (wymagajLimitow && !opcje.every(({ limits: l }) => l.dimensions?.lengthCm && l.dimensions.widthCm && l.dimensions.heightCm && l.weightKg)) return { ok: false, blad: 'Brak wymiarów, wagi lub limitów usługi.' }
  if (opcje.some(({ limits: l }) => l.weightKg !== null && waga > l.weightKg)) return { ok: false, blad: 'Paczka przekracza limit wagi usługi.' }
  const opcjeZWymiarami = opcje.map((opcja) => {
    const d = opcja.limits.dimensions
    if (!d || !(d.lengthCm || d.widthCm || d.heightCm)) return opcja
    const dimensions = { lengthCm: d.lengthCm || Infinity, widthCm: d.widthCm || Infinity, heightCm: d.heightCm || Infinity }
    return { ...opcja, limits: { ...opcja.limits, dimensions } }
  })
  const dop = dopasujWymiaryDoLimitu(wymiary, opcjeZWymiarami)
  if (dop.niejednoznaczny) {
    if (opcjeZWymiarami.every((opcja) => {
      const pojedyncza = dopasujWymiaryDoLimitu(wymiary, [opcja])
      const { length, width, height } = pojedyncza.wymiary
      return !pojedyncza.przyciete && length === wymiary.length && width === wymiary.width && height === wymiary.height
    })) return { ok: true, wymiary }
    return { ok: false, blad: 'Brak jednoznacznego limitu wymiarów usługi.' }
  }
  if (dop.przyciete) return { ok: false, blad: 'Paczka przekracza limit wymiarów usługi.' }
  return { ok: true, wymiary: dop.wymiary }
}
