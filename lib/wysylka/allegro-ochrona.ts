import type { ShipmentCreateRequest } from '../adaptery/kontrakt'
import { isObj, obiekt, tylkoTekst } from '../pomocniki/json'
import { parseDeliveryOptions, type AllegroKwota } from './allegro'
import { odczytajRegulyAllegro, type RegulaAllegro } from './reguly-allegro'
import { limitDarmowegoUbezpieczenia } from './ubezpieczenie'

export function obowiazkowaOchrona(metoda: string): boolean {
  return /(?:^|[^\p{L}])(?:packeta|zásilkovna|we\|?do)(?:$|[^\p{L}])/iu.test(metoda)
}

export function regulaDlaMetody(config: Record<string, unknown>, id: string | null, nazwa: string | null, waluta: string | null): RegulaAllegro | undefined {
  const reguly = odczytajRegulyAllegro(config['regulyAllegro']).filter((r) => r.waluta === waluta)
  return reguly.find((r) => r.metoda === id) ?? reguly.find((r) => r.metoda === nazwa)
}

export function rodzajPunktuAllegro(metoda: string | null): 'APM' | 'PUDO' | null {
  const nazwa = metoda ?? ''
  const automat = /automat|paczkomat|locker|výdejní box|\bz-box\b/i.test(nazwa)
  const odbiorWPunkcie = /odbiór w punkcie|do punktu|pick[- ]?up point|výdejní místo/i.test(nazwa)
  if (automat === odbiorWPunkcie) return null
  return automat ? 'APM' : 'PUDO'
}

export function opcjePaczkiAllegro(body: unknown, { krajNadania, krajOdbiorcy, punkt, pobranie, metoda }: {
  krajNadania: string | null
  krajOdbiorcy: string | null
  punkt: string | null
  pobranie: boolean
  metoda?: string | null
}): Record<string, unknown>[] {
  if (!krajNadania || !krajOdbiorcy || !isObj(body) || !Array.isArray(body.deliveryOptions)) return []
  const rodzajPunktu = rodzajPunktuAllegro(metoda ?? null)
  return body.deliveryOptions.filter((opcja): opcja is Record<string, unknown> => {
    if (!isObj(opcja) || opcja.packageType !== 'PACKAGE' || opcja.originCountry !== krajNadania || opcja.destinationCountry !== krajOdbiorcy) return false
    if (opcja.paymentType !== (pobranie ? 'POSTPAID' : 'PREPAID')) return false
    if (punkt === null) return opcja.deliveryType === 'DOOR' || opcja.deliveryType === 'TO-DOOR'
    if (rodzajPunktu !== null) return opcja.deliveryType === rodzajPunktu
    return opcja.deliveryType === 'PUDO' || opcja.deliveryType === 'APM'
  })
}

function dodatniaKwota(raw: unknown): number | null {
  const tekst = typeof raw === 'number' ? String(raw) : tylkoTekst(raw)
  if (!tekst || !/^\d+([.,]\d{1,2})?$/.test(tekst)) return null
  const liczba = Number(tekst.replace(',', '.'))
  return Number.isFinite(liczba) && liczba > 0 ? liczba : null
}

export function decyzjaOchrony(req: ShipmentCreateRequest, body: unknown, config: Record<string, unknown>): { blad: string } | { insurance: AllegroKwota | null } {
  const propozycja = obiekt(body)
  const input = obiekt(propozycja.suggestedInput)
  const id = tylkoTekst(input.deliveryMethodId)
  const nazwa = tylkoTekst(req.metodaDostawy)
  const wymagana = obowiazkowaOchrona(nazwa ?? '')
  const brakOchrony = (powod: string) => wymagana ? { blad: `Ta metoda dostawy wymaga ubezpieczenia. ${powod}` } : { insurance: null }
  const waluta = tylkoTekst(req.waluta)
  if (!waluta) return brakOchrony('Brak potwierdzonej waluty zamówienia.')
  const pobranie = req.parcel.codAmount !== null
  const regula = regulaDlaMetody(config, id, nazwa, waluta)
  if (regula && !wymagana && !(pobranie ? regula.pobranie : regula.przedplata)) return { insurance: null }
  const darmowyLimit = regula?.limit ?? limitDarmowegoUbezpieczenia(config['bezplatneUbezpieczenie'], nazwa, waluta)
  if (!darmowyLimit) return brakOchrony('Uzupełnij potwierdzony limit bezpłatnego ubezpieczenia dla tej metody i waluty w ustawieniach wysyłki.')

  const receiver = obiekt(input.receiver)
  const sender = obiekt(input.sender)
  const krajOdbiorcy = tylkoTekst(receiver.countryCode)
  const punkt = tylkoTekst(receiver.point)
  if (!req.orderExternalId || propozycja.orderId !== req.orderExternalId || krajOdbiorcy !== req.recipient.kraj || (req.punktOdbioru !== undefined && punkt !== req.punktOdbioru)) {
    return brakOchrony('Propozycja Allegro nie zgadza się z zamówieniem, krajem lub punktem odbioru.')
  }
  const opcje = opcjePaczkiAllegro(body, { krajNadania: tylkoTekst(sender.countryCode), krajOdbiorcy, punkt, pobranie, metoda: nazwa })
  let limity
  try {
    limity = parseDeliveryOptions({ deliveryOptions: opcje }).map((o) => o.limits)
  } catch {
    return brakOchrony('Allegro zwróciło nieczytelne limity usługi dostawy.')
  }
  const limit = limity[0]?.insurance
  if (!limit || limit.currency !== waluta || limity.some((l) => l.insurance?.currency !== waluta || l.insurance.amount !== limit.amount)) {
    return brakOchrony('Brak jednoznacznego limitu ubezpieczenia w tej walucie w propozycji Allegro.')
  }

  const sugerowanaOchrona = obiekt(input.insurance)
  if (input.insurance != null && sugerowanaOchrona.currency !== waluta) return brakOchrony('Waluta ubezpieczenia w propozycji Allegro różni się od waluty zamówienia.')
  const kwota = dodatniaKwota(pobranie ? req.parcel.codAmount : sugerowanaOchrona.amount)
  if (kwota === null) return brakOchrony(pobranie ? 'Brak potwierdzonej kwoty pobrania.' : 'Brak wartości towaru bez dostawy w propozycji Allegro.')
  if (pobranie) {
    const cod = obiekt(input.cashOnDelivery)
    if (cod.currency !== waluta || dodatniaKwota(cod.amount) !== kwota) return brakOchrony('Kwota lub waluta pobrania w propozycji Allegro różni się od zamówienia.')
    if (limity.some((l) => l.cashOnDelivery?.currency !== waluta || l.cashOnDelivery.amount < kwota)) return brakOchrony('Brak zgodnego limitu pobrania w propozycji Allegro.')
  } else {
    const wartosc = dodatniaKwota(req.wartoscZamowienia)
    if (wartosc === null) return brakOchrony('Brak potwierdzonej wartości pełnego zamówienia.')
    if (input.cashOnDelivery != null || kwota > wartosc) return brakOchrony('Kwota lub rodzaj płatności w propozycji Allegro różni się od zamówienia.')
  }
  if (kwota > darmowyLimit) return brakOchrony(`Kwota ${kwota} ${waluta} przekracza potwierdzony limit bezpłatnego ubezpieczenia ${darmowyLimit} ${waluta}.`)
  if (kwota > limit.amount) return brakOchrony(`Kwota ${kwota} ${waluta} przekracza limit ubezpieczenia Allegro ${limit.amount} ${waluta}.`)
  return { insurance: { amount: kwota, currency: waluta } }
}
