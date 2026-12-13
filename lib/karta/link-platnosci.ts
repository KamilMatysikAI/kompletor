// „Link do płatności” w sekcji „Płatność” karty zamówienia (A-572 cz. 2a): kiedy przycisk jest widoczny, kwoty trzech
// wyborów okna („Do dopłaty”, „Cała kwota”, „Ponowna wysyłka”) i utworzenie linku z karty. Link, token, rozliczenie
// wpłaty i strona dla klienta są w lib/platnosci-online/link.ts (cz. 1); tu tylko warunki karty i kroki z karty.
//
// „Ponowna wysyłka” (A-572 cz. 2c): zwrócona paczka dotyczy zamówienia wysłanego i zwykle zafakturowanego, więc kosztu nie
// doliczamy do niego (zmiana kosztu dostawy odmawia po zbieraniu i po dokumencie sprzedaży). Kompletor zakłada osobne,
// powiązane zamówienie ręczne bez pozycji, z samym kosztem wysyłki (lib/zamowienia/ponowna-wysylka.ts), i tworzy link
// „Cała kwota” NA NOWYM zamówieniu. Dwa kroki, dwie transakcje: gdy link się nie uda, nowe zamówienie zostaje, a komunikat
// mówi, że link trzeba utworzyć na jego karcie. Klucz okna (`klucz`) chroni przed drugim zamówieniem przy podwójnym kliknięciu,
// a krok 2 pod blokadą nowego zamówienia zwraca link już utworzony tym kluczem (dwa równoległe żądania = jeden link).
// Zamówienie źródłowe przechodzi bramkę trybu PRACA przed obu krokami: konto w podglądzie nie dostaje zamówienia PW-…
// ani zdarzenia w historii.
//
// Kanał Allegro: przycisk ukryty do czasu sprawdzenia regulaminu Allegro (granica zadania A-572). Waluta inna niż PLN:
// ukryty (punkt płatności PayU firmy przyjmuje złotówki; inne waluty wymagają osobnej umowy z operatorem).
import type { PrismaClient } from '@prisma/client'
import { modulPayuGotowy } from '@/lib/platnosci-online/konfiguracja'
import { KWOTA_MAX_GR, linkPonownejWysylki, tytulLinku, utworzLink } from '@/lib/platnosci-online/link'
import { money } from '@/lib/panel/format'
import { cenaZTekstu } from '@/lib/rdzen/edycja'
import { walutaZamowienia } from '@/lib/rdzen/waluta'
import { utworzPonownaWysylke } from '@/lib/zamowienia/ponowna-wysylka'
import { bramkaKarty } from './bramka'
import { kwotyLinku, powodBezLinku, powodBezPonownejWysylki, powodTylkoWysylka, WYBORY_LINKU, type WynikLinkuKarty } from './link-platnosci-widok'
import { rozliczenie } from './platnosci'
import { BEZ_UPRAWNIENIA } from './pozycje'

// część bez bazy (warunki, kwoty wyborów, tytuł) jest w link-platnosci-widok.ts, bo używa jej też okno w przeglądarce
export * from './link-platnosci-widok'

type Db = PrismaClient
type Env = Record<string, string | undefined>

export interface ZlecenieLinkuKarty {
  orderId: unknown
  wybor: unknown
  /** „Ponowna wysyłka”: koszt wysyłki z pola okna (tekst, przecinek albo kropka). */
  kwota?: unknown
  /** „Ponowna wysyłka”: klucz okna (losowy przy otwarciu); to samo kliknięcie dwa razy = to samo nowe zamówienie. */
  klucz?: unknown
  /** „Do dopłaty” i „Cała kwota”: kwota widziana w oknie (grosze, tekst); inna niż teraz = odmowa, karta mogła być nieświeża. */
  kwotaBylo?: unknown
  tytul: unknown
  userId: string
  uprawnienia: ReadonlySet<string>
}

/**
 * Utworzenie linku z okna karty. Uprawnienie `zamowienia.oznacz_oplacone` (jak zapis dopłaty); „Ponowna wysyłka”
 * dodatkowo potrzebuje uprawnień do dodawania zamówień i do pełnych danych klientów (adres przepisany do nowego zamówienia).
 * Kwotę „Do dopłaty” i „Cała kwota” liczy serwer z rozliczenia, nie bierze jej z formularza.
 */
export async function utworzLinkKarta(db: Db, z: ZlecenieLinkuKarty, env: Env = process.env, now = new Date()): Promise<WynikLinkuKarty> {
  if (!z.uprawnienia.has('zamowienia.oznacz_oplacone')) return { ok: false, blad: BEZ_UPRAWNIENIA }
  const wybor = WYBORY_LINKU.find((w) => w === z.wybor)
  if (!wybor) return { ok: false, blad: 'Wybierz, za co klient ma zapłacić.' }
  // tryb PRACA zamówienia źródłowego dla wszystkich trzech wyborów, zanim „Ponowna wysyłka” cokolwiek założy
  const b = await bramkaKarty(
    db,
    z.orderId,
    (id) => db.order.findUnique({ where: { id }, select: { id: true, channel: true, channelAccountId: true, status: true, statusBeforeClarify: true, carrier: true, paymentState: true, totalGross: true, flags: true, currency: true } }),
    env,
  )
  if (!b.ok) return { ok: false, blad: b.blad }
  const o = b.o
  if (!(await modulPayuGotowy(db))) return { ok: false, blad: 'Płatności online są wyłączone albo nie mają kompletu kluczy PayU (Ustawienia → Integracje i agenci AI → Integracje → Płatności online (PayU)).' }
  const powod = powodBezLinku(o, await walutaZamowienia(db, o))
  if (powod) return { ok: false, blad: powod }
  if (!tytulLinku(z.tytul)) return { ok: false, blad: 'Tytuł płatności: od 1 do 200 znaków.' }
  const actorId = `user:${z.userId}`

  if (wybor !== 'WYSYLKA') {
    const tylko = powodTylkoWysylka(o)
    if (tylko) return { ok: false, blad: `${tylko} Link utworzysz tylko na ponowną wysyłkę.` }
    const wpisy = await db.orderPayment.findMany({ where: { orderId: o.id }, select: { kind: true, amount: true } })
    const k = kwotyLinku(o.paymentState, rozliczenie(o, wpisy))
    const gr = wybor === 'DOPLATA' ? k.doplataGr : k.caloscGr
    if (gr <= 0) return { ok: false, blad: wybor === 'DOPLATA' ? 'Zamówienie nie ma kwoty do dopłaty.' : 'Zamówienie nie ma kwoty do zapłaty.' }
    const bylo = Number(String(z.kwotaBylo ?? ''))
    if (!Number.isInteger(bylo) || bylo !== gr) return { ok: false, blad: `Kwota do zapłaty zmieniła się w międzyczasie (teraz ${money(gr / 100)}). Otwórz okno jeszcze raz i sprawdź kwotę.` }
    const w = await utworzLink(db, { orderId: o.id, kwotaGr: gr, tytul: z.tytul, powod: wybor, actorId }, env, now)
    return w.ok ? { ok: true, adres: w.link.adres, kwotaGr: gr } : { ok: false, blad: w.blad }
  }

  // ponowna wysyłka, krok 1: osobne zamówienie ręczne z kosztem wysyłki (albo to samo, gdy klucz okna już je założył)
  const bezWysylki = powodBezPonownejWysylki(o)
  if (bezWysylki) return { ok: false, blad: bezWysylki }
  const kosztGr = cenaZTekstu(z.kwota)
  if (kosztGr === null || kosztGr <= 0) return { ok: false, blad: 'Koszt ponownej wysyłki: kwota większa od zera, najwyżej 2 miejsca po przecinku.' }
  if (kosztGr > KWOTA_MAX_GR) return { ok: false, blad: 'Koszt ponownej wysyłki: najwyżej 999 999,99.' }
  const pw = await utworzPonownaWysylke(db, { zrodloId: o.id, kosztGr, klucz: typeof z.klucz === 'string' ? z.klucz : '', userId: z.userId, uprawnienia: z.uprawnienia, now }, env)
  if (!pw.ok) return { ok: false, blad: pw.blad }
  const ponowna = { orderId: pw.orderId, numer: pw.numer }

  // krok 2: link „Cała kwota” na nowym zamówieniu; aktywny link na tę kwotę (powtórka tym samym kluczem albo równoległe
  // żądanie) wraca bez anulowania, sprawdzenie i utworzenie pod blokadą nowego zamówienia
  const nowe = await db.order.findUnique({ where: { id: pw.orderId }, select: { totalGross: true } })
  const kwotaGr = nowe ? Math.round(Number(nowe.totalGross) * 100) : kosztGr
  const w = await linkPonownejWysylki(db, { orderId: pw.orderId, kwotaGr, tytul: z.tytul, powod: 'WYSYLKA', actorId }, env, now)
  if (!w.ok)
    return {
      ok: false,
      ponowna,
      blad: `Zamówienie ponownej wysyłki ${pw.numer} założone, ale link nie powstał: ${w.blad.replace(/\.$/, '')}. Utwórz link na karcie tego zamówienia: „Link do płatności” → „Cała kwota”.`,
    }
  return { ok: true, adres: w.link.adres, kwotaGr, ponowna }
}
