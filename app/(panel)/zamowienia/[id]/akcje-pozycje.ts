'use server'
// Akcje pozycji karty zamówienia: dodaj, zmień ilość, usuń, podziel. Każda zaczyna od requirePermission
// (sesja + uprawnienie, klient bazy firmy z sesji, RLS); bramkę trybu PRACA, ustawienie firmy i rdzeń sprawdza
// lib/karta/pozycje.ts, także przy ręcznym wywołaniu. Komunikat wraca parametrem adresu na tę samą kartę.
// Nic nie idzie do kanału: zmiana jest tylko w Kompletorze.
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { ID_RE } from '@/lib/karta/bramka'
import { dodajPozycje, podzielZamowienie, type WynikKarty } from '@/lib/karta/pozycje'
import { requirePermission } from '@/lib/panel/kontekst'
import { sposobZPol } from '@/lib/karta/sposob-paczki'
import { naKarte } from '@/lib/karta/komunikaty-serwer'
import { kosztZFormularza, zapiszPozycje, zmianyZFormularza } from '@/lib/karta/zapis-pozycji'
import { BladStanowiska } from '@/lib/stanowisko/cwiczenie'
import { jednakJestZBiura, wyszedlKomplet } from '@/lib/stanowisko/decyzje'
import { zlecTowarUzupelniony } from '@/lib/karta/towar-uzupelniony'

async function wroc(id: string, w: WynikKarty): Promise<never> {
  if (!ID_RE.test(id)) redirect('/zamowienia')
  revalidatePath(`/zamowienia/${id}`)
  revalidatePath('/zamowienia')
  // sukces i informacja kluczem słownika, błąd kodem (treść w ciasteczku szczegółów)
  redirect(await naKarte(id, w.blad ? { blad: w.blad } : w.zmiana ? { ok: w.info ?? 'zapisano', n: w.n } : { info: w.info, n: w.n }))
}

export async function dodajPozycjeKarta(form: FormData): Promise<void> {
  const ctx = await requirePermission('zamowienia.edycja_pozycji')
  const id = String(form.get('zamowienie') ?? '')
  await wroc(id, await dodajPozycje(ctx.db, { orderId: id, userId: ctx.user.id, uprawnienia: ctx.permissions, sku: form.get('sku'), ilosc: form.get('ilosc'), cena: form.get('cena') }))
}

// pojedyncze „Zmień ilość” i „Usuń pozycję” zastąpił jeden zapis sekcji (zapiszPozycjeKarta);
// funkcje lib/karta/pozycje.ts (zmienIlosc, usunPozycje) zostają i z nich korzysta zapis sekcji.

export async function podzielKarta(form: FormData): Promise<void> {
  const ctx = await requirePermission('zamowienia.podzial')
  const id = String(form.get('zamowienie') ?? '')
  const wybor: Record<string, unknown> = {}
  for (const [k, v] of form.entries()) if (k.startsWith('ile_')) wybor[k.slice(4)] = v
  const sposob = sposobZPol((n) => form.get(n), 'paczka_')
  const w = await podzielZamowienie(ctx.db, { orderId: id, userId: ctx.user.id, uprawnienia: ctx.permissions, wybor, sposob })
  await wroc(id, w)
}

// jeden zapis sekcji „Pozycje” (ilości, ceny, usunięcie, koszt dostawy, decyzje o brakach). Osoba z edycją pozycji zapisuje
// wszystko (decyzje tylko z uprawnieniem do braków, sprawdza lib/karta/zapis-pozycji.ts); osoba z samym
// uprawnieniem do braków zapisuje tylko decyzje.
export async function zapiszPozycjeKarta(form: FormData): Promise<void> {
  const ctx = await requirePermission('zamowienia.edycja_pozycji')
  const id = String(form.get('zamowienie') ?? '')
  await wroc(id, await zapiszPozycje(ctx.db, { orderId: id, userId: ctx.user.id, uprawnienia: ctx.permissions, zmiany: zmianyZFormularza(form), koszt: kosztZFormularza(form) }))
}

export async function zapiszDecyzjeKarta(form: FormData): Promise<void> {
  const ctx = await requirePermission('braki.decyzje')
  const id = String(form.get('zamowienie') ?? '')
  await wroc(id, await zapiszPozycje(ctx.db, { orderId: id, userId: ctx.user.id, uprawnienia: ctx.permissions, zmiany: zmianyZFormularza(form), tylkoDecyzje: true }))
}

/**
 * „Jednak jest na półce” — biuro cofa brak zgłoszony na stanowisku albo „nie ma na półce”, póki paczka nie
 * wyszła i stan w wFirmie nie jest poprawiony (lib/stanowisko/decyzje.ts `jednakJestZBiura`, rdzeń
 * `cofnijBrakNaPolceInTx`). Uprawnienie jak decyzje o brakach.
 */
export async function jednakJestKarta(form: FormData): Promise<void> {
  const ctx = await requirePermission('braki.decyzje')
  const id = String(form.get('zamowienie') ?? '')
  let w: WynikKarty
  try {
    const r = await jednakJestZBiura(ctx.db, { orderLineId: String(form.get('pozycja') ?? ''), productId: String(form.get('produkt') ?? ''), userId: ctx.user.id })
    w = { zmiana: true, blad: null, info: r.units > 0 ? 'brak.cofniety' : 'brak.cofniety-bez-paczki' }
  } catch (e) {
    if (!(e instanceof BladStanowiska)) throw e
    w = { zmiana: false, blad: e.message }
  }
  await wroc(id, w)
}

/**
 * „Wyszedł komplet” — magazyn spakował całość mimo ramki „Brakuje, nie pakuj” (towar był na półce, jeszcze
 * nieprzyjęty na stan). Brak bez zwrotu, paczka na pełną ilość, gdy stan pozwala (lib/stanowisko/decyzje.ts
 * `wyszedlKomplet`, rdzeń `brakJednakWPaczceInTx`). Uprawnienie jak decyzje o brakach.
 */
export async function wyszedlKompletKarta(form: FormData): Promise<void> {
  const ctx = await requirePermission('braki.decyzje')
  const id = String(form.get('zamowienie') ?? '')
  let w: WynikKarty
  try {
    const r = await wyszedlKomplet(ctx.db, { orderLineId: String(form.get('pozycja') ?? ''), userId: ctx.user.id })
    w = r.units > 0 ? { zmiana: true, blad: null, info: r.poFakturze ? 'brak.komplet-faktura' : 'brak.komplet' } : { zmiana: false, blad: null, info: 'brak.komplet-juz' }
  } catch (e) {
    if (!(e instanceof BladStanowiska)) throw e
    w = { zmiana: false, blad: e.message }
  }
  await wroc(id, w)
}

// Powiadomienie tylko wtedy, gdy ramki „Brakuje towaru” po wyniku już nie ma (wszystko zamknięte, nic do sprawdzenia).
// Pozostałe wyniki i „Sprawdzam…” stoją w ramce przy przycisku; pływające powiadomienie zasłaniałoby je na telefonie.
const INFO_WYNIKU = { ZAMKNIETY: 'towar.zamkniety', BEZ_BRAKOW: 'towar.bez-brakow' } as const

/**
 * „Towar uzupełniony” w ramce „Brakuje towaru”: stan brakujących produktów odświeżony ze źródła stanów firmy i zwykły
 * przydział (lib/karta/towar-uzupelniony.ts). Stanu nie tworzy. Uprawnienie jak decyzje o brakach.
 */
export async function towarUzupelnionyKarta(form: FormData): Promise<void> {
  const ctx = await requirePermission('braki.decyzje')
  const id = String(form.get('zamowienie') ?? '')
  const r = await zlecTowarUzupelniony(ctx.db, { orderId: id, userId: ctx.user.id })
  const rodzaj = r.typ === 'bez-brakow' ? 'BEZ_BRAKOW' : r.typ === 'wynik' ? r.wynik.wynik : null
  const info = rodzaj === 'ZAMKNIETY' || rodzaj === 'BEZ_BRAKOW' ? INFO_WYNIKU[rodzaj] : undefined
  const w: WynikKarty = r.typ === 'blad' ? { zmiana: false, blad: r.komunikat } : info ? { zmiana: info === INFO_WYNIKU.ZAMKNIETY, blad: null, info } : { zmiana: false, blad: null }
  await wroc(id, w)
}
