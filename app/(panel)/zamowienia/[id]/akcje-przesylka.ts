'use server'
// Akcje przesyłki: „Utwórz przesyłkę” z gabarytem, „Sprawdź u przewoźnika”, „Pobierz etykietę”, poprawka
// adresu i punktu odbioru przed nadaniem. Używają ich karta zamówienia i stanowisko pakowania. Każda zaczyna od
// requirePermission (sesja + uprawnienie, klient bazy firmy z sesji, RLS). Komunikaty bez danych klienta.
import { revalidatePath } from 'next/cache'
import { czyOdbiorOsobisty } from '@/lib/druk/etykieta-odbioru'
import { zlecZPanelu } from '@/lib/druk/panel'
import { kluczAutomatycznejEtykiety, NIE_ZLECONO_ETYKIETY } from '@/lib/druk/klucz-etykiety'
import { BladDruku } from '@/lib/druk/zlecenia'
import { powodBrakuAsystentaAdresu, propozycjaPodzialu, zatwierdzPodzial, type PropozycjaWidok } from '@/lib/klienci/adres-ai'
import { BladPoprawki, daneDoPoprawki, poprawDostawe, poprawkaZFormularza, type PoprawkaDostawy } from '@/lib/klienci/poprawka'
import { bramkaKarty } from '@/lib/karta/bramka'
import { requirePermission } from '@/lib/panel/kontekst'
import { RODZAJE_DODATKOWEJ } from '@/lib/wysylka/dodatkowa'
import { powodBlokadyEtykiety } from '@/lib/wysylka/etykiety-zbiorcze'
import { powodEtykietyPrzesylki } from '@/lib/wysylka/masowo-progi'
import { anulujPrzesylke, bramkaDodatkowej, CZEKANIE_NA_NADANIE_MS, KOMUNIKAT_NADANIA_W_TLE, utworzDodatkowa, bramkaNadania, moznaPoprawicAdres, pobierzEtykiete, przesylkaZamowienia, rozstrzygnijRecznie, sprawdzPrzesylke, utworzPrzesylke, widokPrzesylki, type RozstrzygniecieReczne, type WidokPrzesylki } from '@/lib/wysylka/nadanie'
import { stanowiskaNadaniaPoPakowaniu } from '@/lib/wysylka/nadanie-po-pakowaniu'
import { ostrzezeniaDoPotwierdzenia, przeliczPodgladPoPoprawceOdbiorcy } from '@/lib/wysylka/podglad'
import { podpowiedzGabarytu } from '@/lib/wysylka/podpowiedz-gabarytu'
import { poprzedniaPrzesylka, type PoprzedniaPrzesylka } from '@/lib/wysylka/poprzednia'
import { poprawNumerRecznie, stanRecznej, wpiszNumerRecznie, wycofajReczna, type StanRecznej } from '@/lib/wysylka/reczna'
import { szukajPunktow, wolnoSzukacPunktow, type PunktZWyszukiwarki } from '@/lib/wysylka/punkt-inpost'
import { InpostPunktyError, pobierzPunkty } from '@/lib/zrodla/inpost-punkty'
import type { RecznaPaczka } from '@/lib/wysylka/profil-paczki'
import { uslugiDoNadania, rodzajOpcji, zmienSposobWysylki } from '@/lib/wysylka/zmiana-sposobu'
import type { Carrier, ShippingModule } from '@prisma/client'

const ID_RE = /^[a-z0-9]{1,40}$/i
const KOD_RE = /^[a-z0-9_]{1,40}$/

export interface StanNadania {
  powod: string | null
  nieDotyczy: boolean
  gabaryty: { kod: string; nazwa: string }[]
  recznaDostepna?: boolean
  wielopaczka?: boolean
  gabarytZHistorii?: string | null
  modul: string | null
  przesylka: WidokPrzesylki | null
  moznaPoprawic: boolean
  /** Osoba ma `przesylki.rozstrzyganie` (przycisk „Rozstrzygnij ręcznie” przy przesyłce do sprawdzenia). */
  mozeRozstrzygnac: boolean
  /** poprzednia przesyłka tej paczki anulowana albo oznaczona jako niepowstała (kto, kiedy). */
  poprzednia: PoprzedniaPrzesylka | null
  /**
   * „Podpowiedz podział adresu” na stanowisku przy nieudanej przesyłce; null = nie dotyczy (brak `klienci.dane`,
   * przesyłka utworzona albo bez nieudanej próby). `powod` = przycisk nieaktywny (tryb konta, brak asystenta AI, limit).
   */
  podzialAdresu: { powod: string | null } | null
  /** ostrzeżenia z podglądu do zaznaczenia przed „Utwórz przesyłkę” (bez przesyłki aktywnej: puste). */
  doPotwierdzenia?: { kod: string; tekst: string }[]
  /** paczka nadana poza Kompletorem: formularz numeru i numer wpisany przy „Wysłane” bez przesyłki (lib/wysylka/reczna.ts). */
  reczna?: StanRecznej
  autoStanowiska?: string[]
}

export async function uslugiNadaniaAkcja(orderId: string) {
  const ctx = await requirePermission('pakowanie.stanowisko')
  return ID_RE.test(orderId) ? uslugiDoNadania(ctx.db, orderId) : null
}

export async function wybierzUslugeAkcja(orderId: string, klucz: string): Promise<WynikPrzyciskuPrzesylki> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  if (!ID_RE.test(orderId) || !KLUCZ_SPOSOBU_RE.test(klucz)) return { blad: 'Nieprawidłowe zamówienie lub usługa.', info: null }
  const w = await zmienSposobWysylki(ctx.db, orderId, { klucz, zachowajDostawe: true }, { actorId: ctx.user.id })
  if (w.wynik === 'ODMOWA') return { blad: w.powod, info: null }
  revalidatePath(`/zamowienia/${orderId}`)
  return { blad: null, info: 'Zapisano usługę. Paczka czeka na nadanie.' }
}

/** Stan bloku przesyłki (karta i stanowisko); null = brak zamówienia. */
export async function stanNadania(orderId: string): Promise<StanNadania | null> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  const id = String(orderId ?? '')
  if (!ID_RE.test(id)) return null
  const b = await bramkaNadania(ctx.db, id)
  if (!b) return null
  const przesylka = await widokPrzesylki(ctx.db, id)
  const moznaPoprawic = await moznaPoprawicAdres(ctx.db, id)
  // powód liczony tylko przy nieudanej przesyłce i dla osób z pełnymi danymi klientów (bez pytania modelu)
  const podzialAdresu = przesylka?.stan === 'BLAD' && moznaPoprawic && ctx.permissions.has('klienci.dane') ? { powod: (await trybKarty(ctx.db, id)) ?? (await powodBrakuAsystentaAdresu(ctx.db)) } : null
  // poprzednią przesyłkę komponent pokazuje tylko bez bieżącej, więc tylko wtedy ją liczymy
  const aktywna = !!przesylka && przesylka.stan !== 'BLAD' && przesylka.stan !== 'ANULOWANA'
  const doPotwierdzenia = aktywna || b.nieDotyczy ? [] : await ostrzezeniaDoPotwierdzenia(ctx.db, id)
  const autoStanowiska = b.regula && !aktywna && !b.powod ? await stanowiskaNadaniaPoPakowaniu(ctx.db, b.regula.id) : []
  const gabarytZHistorii = aktywna || b.nieDotyczy ? null : await podpowiedzGabarytu(ctx.db, id, b.gabaryty)
  return { powod: b.powod, nieDotyczy: b.nieDotyczy, gabaryty: b.gabaryty, recznaDostepna: b.recznaDostepna, wielopaczka: b.carrier === 'INPOST_KURIER', gabarytZHistorii, modul: b.modul, przesylka, moznaPoprawic, mozeRozstrzygnac: ctx.permissions.has('przesylki.rozstrzyganie'), poprzednia: przesylka ? null : await poprzedniaPrzesylka(ctx.db, id), podzialAdresu, doPotwierdzenia, reczna: await stanRecznej(ctx.db, id), autoStanowiska }
}

/**
 * Paczka nadana poza Kompletorem: numer nadania wpisany w bloku „Przesyłka” (od „Spakowane” do „Do wysłania”) zapisuje
 * przesyłkę zamówienia; zamówienie nie idzie do „Wysłane”, a ze „Spakowane” z dokumentem sprzedaży automat przenosi je
 * do „Do wysłania”, jak przy przesyłce z modułu. Uprawnienie jak „Utwórz przesyłkę”.
 */
export async function wpiszNumerRecznieAkcja(orderId: string, form: FormData): Promise<WynikPrzyciskuPrzesylki> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  const id = String(orderId ?? '')
  if (!ID_RE.test(id)) return { blad: 'Nie ma takiego zamówienia.', info: null }
  const w = await wpiszNumerRecznie(ctx.db, { orderId: id, numer: form.get('numer'), przewoznik: form.get('przewoznik'), userId: ctx.user.id, wspolnaPaczka: form.get('wspolnaPaczka') })
  revalidatePath(`/zamowienia/${id}`)
  if (w.wynik === 'ODMOWA') return { blad: w.powod, info: null }
  if (w.wynik === 'POTWIERDZ') return { blad: w.powod, info: null, wspolnaPaczka: true }
  return { blad: null, info: w.istniala ? 'Ten numer był już zapisany.' : `Zapisane: numer nadania ${w.przesylka.trackingNumber}. Zamówienie nie przechodzi do „Wysłane”: czeka na kuriera w „Do wysłania” (ze „Spakowane” przejdzie tam samo, gdy ma dokument sprzedaży). Numer pójdzie do sklepu, a klient dostanie go w mailu przy „Wysłane”.` }
}

/** „Popraw numer” przesyłki nadanej poza Kompletorem (pomyłka w numerze albo przewoźniku), przed „Wysłane”. */
export async function poprawNumerRecznieAkcja(orderId: string, shipmentId: string, form: FormData): Promise<WynikPrzyciskuPrzesylki> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  const id = String(orderId ?? '')
  const sid = String(shipmentId ?? '')
  if (!ID_RE.test(id) || !ID_RE.test(sid)) return { blad: 'Nie ma takiej przesyłki.', info: null }
  const w = await poprawNumerRecznie(ctx.db, { orderId: id, shipmentId: sid, numer: form.get('numer'), przewoznik: form.get('przewoznik'), userId: ctx.user.id, wspolnaPaczka: form.get('wspolnaPaczka') })
  revalidatePath(`/zamowienia/${id}`)
  if (w.wynik === 'ODMOWA') return { blad: w.powod, info: null }
  if (w.wynik === 'POTWIERDZ') return { blad: w.powod, info: null, wspolnaPaczka: true }
  return { blad: null, info: w.istniala ? 'Bez zmian: ten sam numer i przewoźnik.' : `Poprawione: numer nadania ${w.przesylka.trackingNumber}.` }
}

/** „Wycofaj” przesyłkę nadaną poza Kompletorem (numer wpisany przez pomyłkę), przed „Wysłane”. */
export async function wycofajReczneAkcja(orderId: string, shipmentId: string): Promise<WynikPrzyciskuPrzesylki> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  const id = String(orderId ?? '')
  const sid = String(shipmentId ?? '')
  if (!ID_RE.test(id) || !ID_RE.test(sid)) return { blad: 'Nie ma takiej przesyłki.', info: null }
  const w = await wycofajReczna(ctx.db, { orderId: id, shipmentId: sid, userId: ctx.user.id })
  revalidatePath(`/zamowienia/${id}`)
  return w.wynik === 'ODMOWA' ? { blad: w.komunikat, info: null } : { blad: null, info: w.komunikat }
}

export interface WynikPrzyciskuPrzesylki {
  blad: string | null
  info: string | null
  /** Ten sam numer nadania ma inne zamówienie: formularz pokazuje „Wspólna paczka” i czeka na ponowny zapis. */
  wspolnaPaczka?: boolean
  /** Ostrzeżenia do świadomego potwierdzenia (wartości robocze wymiarów i wagi), gdy przesyłka na nie czeka. */
  doPotwierdzenia?: { kod: string; tekst: string }[]
  /** Zlecenie druku etykiety, gdy podano stanowisko. */
  druk?: { id: string; stanowisko: string } | null
  /**
   * Utworzona dodatkowa przesyłka („Dodaj przesyłkę”): okno pokazuje przy komunikacie „Drukuj etykietę” tej przesyłki
   * (nie głównej). `powod` = przycisk nieaktywny (np. etykieta jeszcze niepobrana).
   */
  dodatkowa?: { id: string; powod: string | null }
  /** poprawka adresu — pole formularza, przy którym stoi błąd (`blad`); null = błąd całego formularza. */
  pole?: string | null
  /** poprawka adresu — wartości po udanym zapisie (formularz pokazuje je bez odświeżania karty). */
  zapisane?: PoprawkaDostawy
}

export async function nadajPoSpakowaniuAkcja(orderId: string, drillId: string, stationId: string): Promise<WynikPrzyciskuPrzesylki> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  if (!ID_RE.test(orderId) || !ID_RE.test(drillId) || !ID_RE.test(stationId)) return { blad: 'Nieprawidłowe dane stanowiska lub paczki.', info: null }
  const w = await utworzPrzesylke(ctx.db, { orderId, poPakowaniu: { drillId, stationId }, userId: ctx.user.id }, { interaktywne: true, wTle: { czekajMs: CZEKANIE_NA_NADANIE_MS } })
  revalidatePath(`/zamowienia/${orderId}`)
  return informacjaNadania(w)
}

function informacjaNadania(w: Awaited<ReturnType<typeof utworzPrzesylke>>): WynikPrzyciskuPrzesylki {
  if (w.wynik === 'ODMOWA') return { blad: w.powod, info: null, ...(w.doPotwierdzenia ? { doPotwierdzenia: w.doPotwierdzenia } : {}) }
  if (w.wynik === 'BLAD') return { blad: `Przewoźnik nie utworzył przesyłki: ${w.powod}`, info: null }
  if (w.wynik === 'W_TOKU') return { blad: null, info: w.wTle ? KOMUNIKAT_NADANIA_W_TLE : 'Przesyłka właśnie powstaje: odśwież za chwilę.' }
  if (w.wynik === 'NIEJEDNOZNACZNA') return { blad: 'Nie wiadomo, czy przesyłka powstała u przewoźnika. Nie twórz jej drugi raz: kliknij „Sprawdź u przewoźnika”.', info: null }
  const info = w.istniala ? 'Przesyłka już była utworzona: nic nie wysłano drugi raz.' : `Przesyłka utworzona${w.przesylka.trackingNumber ? `, numer ${w.przesylka.trackingNumber}` : ''}.`
  return { blad: null, info: w.info ? `${info} ${w.info}` : info }
}
/** Wartości po zapisie tak, jak je odda `daneDoPoprawki`: bez ulicy, kodu i miasta poprawka czyści adres (`rekordPoPoprawce`). */
function poZapisie(p: PoprawkaDostawy): PoprawkaDostawy {
  return p.ulica || p.kodPocztowy || p.miasto ? p : { ...p, ulica: null, numerDomu: null, numerLokalu: null, kodPocztowy: null, miasto: null }
}

/**
 * „Utwórz przesyłkę”: host przesyłek (bramki, jedna przesyłka na paczkę), potem — gdy podano stanowisko — druk etykiety
 * na nim (klucz zlecenia od przesyłki: podwójne kliknięcie = jedno zlecenie).
 */
// `teksty` to zaznaczone ostrzeżenia z tekstem, który człowiek widział; kod liczy się tylko przy
// tym samym tekście w świeżym liczeniu. Bez listy (automat stanowiska) same kody, jak dotąd.
export async function utworzPrzesylkeAkcja(orderId: string, gabaryt: string | null, potwierdzone: string[], stanowisko: string | null, teksty?: { kod: string; tekst: string }[], dodatkoweGabaryty?: string[], recznaPaczka?: RecznaPaczka): Promise<WynikPrzyciskuPrzesylki> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  const id = String(orderId ?? '')
  if (!ID_RE.test(id)) return { blad: 'Nie ma takiego zamówienia.', info: null }
  const g = gabaryt && KOD_RE.test(String(gabaryt)) ? String(gabaryt) : null
  const pot = Array.isArray(potwierdzone) ? potwierdzone.filter((k) => typeof k === 'string' && KOD_RE.test(k)).slice(0, 20) : []
  const tek = Array.isArray(teksty)
    ? Object.fromEntries(teksty.filter((t) => !!t && typeof t.kod === 'string' && KOD_RE.test(t.kod) && typeof t.tekst === 'string' && t.tekst.length <= 2000).slice(0, 20).map((t) => [t.kod, t.tekst]))
    : undefined
  // magazynier czeka na wynik: przy wyczerpanym limicie tempa przewoźnika zapis chwilę czeka na żeton (bez drugiej paczki).
  // Przewoźnik z długim sprawdzaniem (GLS, Poczta Polska) nadaje w workerze; żądanie czeka na wynik tylko chwilę.
  const w = await utworzPrzesylke(ctx.db, { orderId: id, gabaryt: g, dodatkoweGabaryty, recznaPaczka, potwierdzoneOstrzezenia: pot, ...(tek ? { potwierdzoneTeksty: tek } : {}), userId: ctx.user.id }, { interaktywne: true, wTle: { czekajMs: CZEKANIE_NA_NADANIE_MS } })
  revalidatePath(`/zamowienia/${id}`)
  const wynik = informacjaNadania(w)
  if (w.wynik !== 'UTWORZONA') return wynik
  let druk: WynikPrzyciskuPrzesylki['druk'] = null
  let info = wynik.info ?? ''
  if (stanowisko && ID_RE.test(stanowisko) && w.przesylka.labelCiphertext) {
    try {
      const z = await zlecZPanelu(ctx.db, { userId: ctx.user.id, nazwa: ctx.user.name }, { typ: 'etykieta', ids: [id], stationId: stanowisko, klucz: kluczAutomatycznejEtykiety(w.przesylka.id) })
      druk = { id: z.zlecenie.id, stanowisko: z.zlecenie.cel } // komputer z drukarką i drukarka
    } catch (e) {
      if (!(e instanceof BladDruku)) throw e
      info += ` Druk: ${e.message}`
      await ctx.db.orderEvent.create({ data: { orderId: id, kind: NIE_ZLECONO_ETYKIETY, actorId: ctx.user.id, data: { shipmentId: w.przesylka.id } } })
    }
  }
  return { blad: null, info, druk }
}

/**
 * po „Spakowano” przy odbiorze osobistym etykieta odbioru (do naklejenia na paczkę) na stanowisku, tym samym
 * zleceniem druku co etykieta kuriera. Klucz od zamówienia: podwójne wywołanie = jedno zlecenie (ponowny druk: przycisk
 * na karcie zamówienia). Null = zamówienie bez odbioru osobistego (stanowisko nic nie pokazuje).
 */
export async function etykietaOdbioruPoSpakowaniu(orderId: string, stanowisko: string | null): Promise<WynikPrzyciskuPrzesylki | null> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  const id = String(orderId ?? '')
  if (!ID_RE.test(id) || !(await czyOdbiorOsobisty(ctx.db, id))) return null
  if (!stanowisko || !ID_RE.test(String(stanowisko))) return { blad: 'nie wybrano stanowiska druku', info: null }
  try {
    const z = await zlecZPanelu(ctx.db, { userId: ctx.user.id, nazwa: ctx.user.name }, { typ: 'etykieta', ids: [id], stationId: String(stanowisko), klucz: `odbior-${id}-auto` })
    return { blad: null, info: null, druk: { id: z.zlecenie.id, stanowisko: z.zlecenie.cel } }
  } catch (e) {
    if (e instanceof BladDruku) return { blad: e.message, info: null }
    throw e
  }
}

export async function sprawdzPrzesylkeAkcja(orderId: string, shipmentId: string): Promise<WynikPrzyciskuPrzesylki> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  const id = String(orderId ?? '')
  const sid = String(shipmentId ?? '')
  if (!ID_RE.test(id) || !ID_RE.test(sid) || !(await przesylkaZamowienia(ctx.db, sid, id))) return { blad: 'Nie ma takiej przesyłki.', info: null }
  const r = await sprawdzPrzesylke(ctx.db, sid, { userId: ctx.user.id })
  revalidatePath(`/zamowienia/${id}`)
  return r.wynik === 'NADAL_NIEJASNE' ? { blad: r.komunikat, info: null } : { blad: null, info: r.komunikat }
}

/**
 * „Rozstrzygnij ręcznie”: po sprawdzeniu w panelu przewoźnika człowiek z `przesylki.rozstrzyganie`
 * zapisuje „istnieje, numer …” albo „nie powstała”. Wpis AuditLog i zamknięcie alertu robi host.
 */
export async function rozstrzygnijPrzesylkeAkcja(orderId: string, shipmentId: string, wariant: string, numer: string | null): Promise<WynikPrzyciskuPrzesylki> {
  const ctx = await requirePermission('przesylki.rozstrzyganie')
  const id = String(orderId ?? '')
  const sid = String(shipmentId ?? '')
  if (!ID_RE.test(id) || !ID_RE.test(sid) || !(await przesylkaZamowienia(ctx.db, sid, id))) return { blad: 'Nie ma takiej przesyłki.', info: null }
  const r: RozstrzygniecieReczne | null = wariant === 'NIE_POWSTALA' ? { wariant: 'NIE_POWSTALA' } : wariant === 'ISTNIEJE' ? { wariant: 'ISTNIEJE', numer: String(numer ?? '').slice(0, 80) } : null
  if (!r) return { blad: 'Wybierz, czy przesyłka istnieje u przewoźnika.', info: null }
  const w = await rozstrzygnijRecznie(ctx.db, sid, r, { userId: ctx.user.id })
  revalidatePath(`/zamowienia/${id}`)
  return w.wynik === 'ODMOWA' ? { blad: w.komunikat, info: null } : { blad: null, info: w.komunikat }
}

export async function pobierzEtykieteAkcja(orderId: string, shipmentId: string): Promise<WynikPrzyciskuPrzesylki> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  const id = String(orderId ?? '')
  const sid = String(shipmentId ?? '')
  if (!ID_RE.test(id) || !ID_RE.test(sid) || !(await przesylkaZamowienia(ctx.db, sid, id))) return { blad: 'Nie ma takiej przesyłki.', info: null }
  const r = await pobierzEtykiete(ctx.db, sid, { actorId: `user:${ctx.user.id}`, interaktywne: true })
  revalidatePath(`/zamowienia/${id}`)
  return r.blad ? { blad: r.blad, info: null } : { blad: null, info: 'Etykieta pobrana od przewoźnika.' }
}

/** Wartości do formularza „Popraw adres i punkt” (otwarcie formularza = wpis w dzienniku podglądów, cel POPRAWKA). */
export async function daneDoPoprawkiAkcja(orderId: string): Promise<PoprawkaDostawy | null> {
  const ctx = await requirePermission('klienci.dane')
  const id = String(orderId ?? '')
  if (!ID_RE.test(id)) return null
  return daneDoPoprawki(ctx.db, id, { actorId: ctx.user.id })
}

/** Odmowa bramki karty (zamówienie firmy, tryb pracy konta) albo null. */
async function trybKarty(db: Parameters<typeof bramkaKarty>[0], id: string): Promise<string | null> {
  const b = await bramkaKarty(db, id, (x) => db.order.findUnique({ where: { id: x }, select: { channel: true, channelAccountId: true } }))
  return b.ok ? null : b.blad
}

/** „Popraw adres i punkt”: tylko przed nadaniem i w trybie pracy; zapis RECZNE z wpisem w dzienniku podglądów (nazwy pól, bez wartości). */
export async function poprawAdresAkcja(orderId: string, form: FormData): Promise<WynikPrzyciskuPrzesylki> {
  const ctx = await requirePermission('klienci.dane')
  const id = String(orderId ?? '')
  if (!ID_RE.test(id)) return { blad: 'Nie ma takiego zamówienia.', info: null }
  // tryb pracy jak przy nadaniu i zmianie sposobu wysyłki: w „Tylko podgląd” adres poprawia się tam, gdzie prowadzisz zamówienia dziś
  const b = await trybKarty(ctx.db, id)
  if (b) return { blad: b, info: null }
  if (!(await moznaPoprawicAdres(ctx.db, id))) return { blad: 'Przesyłka już jest utworzona: adres zmienia się w panelu przewoźnika, nie tutaj.', info: null }
  try {
    const p = poprawkaZFormularza(form)
    const w = await poprawDostawe(ctx.db, id, p, { actorId: ctx.user.id, zrodloPunktu: form.get('punkt_z_wyszukiwarki') === 'tak' ? 'WYSZUKIWARKA' : 'FORMULARZ' })
    // po skróceniu pola ostrzeżenie „pole … za długie” w „Sprawdź przed nadaniem” nie może zostać ze starego podglądu
    if (w.wynik === 'ZAPISANO') await przeliczPodgladPoPoprawceOdbiorcy(ctx.db, id)
    revalidatePath(`/zamowienia/${id}`)
    if (w.wynik === 'ODMOWA') return { blad: w.powod, info: null }
    // formularz po zapisie pokazuje zapisane wartości (bez drugiego odczytu = bez drugiego wpisu w dzienniku podglądów)
    if (w.wynik === 'BEZ_ZMIAN') return { blad: null, info: 'Zapisano: adres i punkt były już takie same.', zapisane: poZapisie(p) }
    return { blad: null, info: 'Zapisano. Adres i punkt odbioru poprawione, zmiana jest w dzienniku podglądów danych klientów.', zapisane: poZapisie(p) }
  } catch (e) {
    if (e instanceof BladPoprawki) return { blad: e.message, info: null, pole: e.pole }
    if (e instanceof Error && e.name === 'BrakKluczaSkrotow') return { blad: 'Dane klienta niedostępne: brak klucza skrótów (CUSTOMER_LOOKUP_KEY)', info: null }
    if (e instanceof Error && /BladSzyfruKlienta|BrakKluczaKlientow/.test(e.name)) return { blad: 'Dane klienta niedostępne: brak klucza szyfrowania', info: null }
    throw e
  }
}

/** wynik „Podpowiedz podział adresu” i „Zatwierdź” dla ekranu (karta zamówienia, stanowisko pakowania). */
export type WynikPodzialuAdresu =
  | { stan: 'PROPOZYCJA'; linia: string; propozycja: PropozycjaWidok }
  | { stan: 'ZAPISANO'; komunikat: string }
  | { stan: 'ODRZUCONA' | 'NIEDOSTEPNE' | 'NIE_DOTYCZY' | 'BLAD'; komunikat: string }

const NIE_DOTYCZY_PODZIAL = 'Ten adres nie wymaga podziału: numer domu jest już w osobnym polu, linia rozdziela się sama albo przesyłka idzie do punktu odbioru.'

/** Bramki jak przy poprawce adresu: zamówienie, tryb pracy konta, przesyłka jeszcze nieutworzona; null = można. */
async function bramkaPodzialu(db: Parameters<typeof bramkaKarty>[0], id: string): Promise<string | null> {
  if (!ID_RE.test(id)) return 'Nie ma takiego zamówienia.'
  const b = await trybKarty(db, id)
  if (b) return b
  if (!(await moznaPoprawicAdres(db, id))) return 'Przesyłka już jest utworzona: adres zmienia się w panelu przewoźnika, nie tutaj.'
  return null
}

/**
 * „Podpowiedź podział adresu” — linia ulicy z numerem idzie do asystenta AI firmy (lib/klienci/adres-ai.ts),
 * wynik raz na linię adresu; nic nie zapisuje w danych klienta. Odczyt linii = wpis w dzienniku podglądów (cel POPRAWKA).
 */
export async function podpowiedzPodzialAkcja(orderId: string): Promise<WynikPodzialuAdresu> {
  const ctx = await requirePermission('klienci.dane')
  const id = String(orderId ?? '')
  const b = await bramkaPodzialu(ctx.db, id)
  if (b) return { stan: 'BLAD', komunikat: b }
  const w = await propozycjaPodzialu(ctx.db, id, { actorId: ctx.user.id })
  if (w.stan === 'PROPOZYCJA') return { stan: 'PROPOZYCJA', linia: w.linia, propozycja: w.propozycja }
  if (w.stan === 'ODRZUCONA') return { stan: 'ODRZUCONA', komunikat: `Asystent nie podał pewnego podziału (${w.powod}). Popraw adres ręcznie w „Popraw adres albo punkt odbioru”.` }
  if (w.stan === 'NIEDOSTEPNE') return { stan: 'NIEDOSTEPNE', komunikat: w.powod }
  return { stan: 'NIE_DOTYCZY', komunikat: NIE_DOTYCZY_PODZIAL }
}

/** „Zatwierdź” podział z propozycji — zwykła poprawka adresu z wpisem w historii zamówienia (jedna transakcja). */
export async function zatwierdzPodzialAkcja(orderId: string): Promise<WynikPodzialuAdresu> {
  const ctx = await requirePermission('klienci.dane')
  const id = String(orderId ?? '')
  const b = await bramkaPodzialu(ctx.db, id)
  if (b) return { stan: 'BLAD', komunikat: b }
  const w = await zatwierdzPodzial(ctx.db, id, { actorId: ctx.user.id })
  revalidatePath(`/zamowienia/${id}`)
  if (w.wynik === 'ODMOWA') return { stan: 'BLAD', komunikat: w.powod }
  const p = w.propozycja
  const opis = p ? `ulica „${p.ulica}”, numer domu ${p.numerDomu}${p.numerLokalu ? `, lokal ${p.numerLokalu}` : ''}` : 'podział adresu'
  return { stan: 'ZAPISANO', komunikat: `Zapisano: ${opis}. Zmiana jest w historii zamówienia i w dzienniku podglądów danych klientów. Możesz utworzyć przesyłkę.` }
}

/**
 * „Anuluj przesyłkę” u przewoźnika, który to umie (Wysyłam z Allegro). Pytanie przed kliknięciem robi ekran
 * (PrzyciskPotwierdz); host wysyła jedną komendę anulowania także przy podwójnym kliknięciu.
 */
export async function anulujPrzesylkeAkcja(orderId: string, shipmentId: string): Promise<WynikPrzyciskuPrzesylki> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  const id = String(orderId ?? '')
  const sid = String(shipmentId ?? '')
  if (!ID_RE.test(id) || !ID_RE.test(sid) || !(await przesylkaZamowienia(ctx.db, sid, id))) return { blad: 'Nie ma takiej przesyłki.', info: null }
  const r = await anulujPrzesylke(ctx.db, sid, { userId: ctx.user.id })
  revalidatePath(`/zamowienia/${id}`)
  return r.wynik === 'ANULOWANA' ? { blad: null, info: r.komunikat } : { blad: r.komunikat, info: null }
}

/**
 * wyszukiwarka punktów odbioru InPost (paczkomaty, PaczkoPunkty) przy poprawce punktu przed nadaniem: kod
 * paczkomatu, kod pocztowy albo miasto. Tylko odczyt publicznego API punktów (bez tokenu firmy, nic nie kosztuje).
 * Wybrany punkt zapisuje się zwykłą poprawką („Zapisz poprawkę”), z wpisem w historii zamówienia.
 */
export async function szukajPunktowAkcja(orderId: string, fraza: string): Promise<{ punkty: PunktZWyszukiwarki[]; blad: string | null }> {
  const ctx = await requirePermission('klienci.dane')
  return szukajPunktowDla(ctx, orderId, fraza, true)
}

/**
 * Ta sama wyszukiwarka w oknie sposobu wysyłki NOWEJ paczki („Dośle później”, „Podziel zamówienie”): punkt trafi do
 * dosyłki, więc przesyłka zamówienia, z którego paczka wychodzi (np. już spakowanego), wyszukiwania nie blokuje.
 */
export async function szukajPunktowNowejPaczkiAkcja(orderId: string, fraza: string): Promise<{ punkty: PunktZWyszukiwarki[]; blad: string | null }> {
  const ctx = await requirePermission('klienci.dane')
  return szukajPunktowDla(ctx, orderId, fraza, false)
}

async function szukajPunktowDla(ctx: Awaited<ReturnType<typeof requirePermission>>, orderId: string, fraza: string, przedNadaniem: boolean): Promise<{ punkty: PunktZWyszukiwarki[]; blad: string | null }> {
  const id = String(orderId ?? '')
  if (!ID_RE.test(id)) return { punkty: [], blad: 'Nie ma takiego zamówienia.' }
  const b = await trybKarty(ctx.db, id)
  if (b) return { punkty: [], blad: b }
  if (przedNadaniem && !(await moznaPoprawicAdres(ctx.db, id))) return { punkty: [], blad: 'Przesyłka już jest utworzona: punkt zmienia się w panelu przewoźnika, nie tutaj.' }
  if (!wolnoSzukacPunktow(ctx.organization.organizationId)) return { punkty: [], blad: 'Za dużo wyszukiwań punktów w ostatniej minucie: odczekaj chwilę albo wpisz kod punktu ręcznie.' }
  try {
    const punkty = await szukajPunktow((q) => pobierzPunkty(q), String(fraza ?? '').slice(0, 60))
    return { punkty, blad: punkty.length ? null : 'Nie znaleziono punktów: sprawdź kod paczkomatu albo wpisz miasto.' }
  } catch (e) {
    if (e instanceof InpostPunktyError) return { punkty: [], blad: e.retryable ? 'Wyszukiwarka punktów InPost chwilowo nie odpowiada: spróbuj za chwilę albo wpisz kod punktu ręcznie.' : 'Wyszukiwarka punktów InPost odrzuciła zapytanie: wpisz kod punktu ręcznie.' }
    if (e instanceof Error && /^Wpisz kod/.test(e.message)) return { punkty: [], blad: e.message }
    console.error('[punkty-inpost]', e instanceof Error ? e.message : e)
    return { punkty: [], blad: 'Nie udało się odczytać listy punktów: wpisz kod punktu ręcznie.' }
  }
}

const KLUCZ_SPOSOBU_RE = /^[A-Z_]{2,30}:[A-Z_]{2,30}$/

/**
 * „Zmień sposób wysyłki” (np. Paczkomat → kurier DPD) przed nadaniem: dane odbiorcy z formularza (adres, punkt) jak przy
 * poprawce adresu, bramki trybu pracy, przesyłki, statusu, pobrania i Allegro w lib/wysylka/zmiana-sposobu.ts. Wymaga
 * pełnych danych klientów (formularz pokazuje adres) i pakowania (ta sama osoba nadaje przesyłkę).
 */
export async function zmienSposobAkcja(orderId: string, form: FormData): Promise<WynikPrzyciskuPrzesylki> {
  const ctx = await requirePermission('klienci.dane')
  const id = String(orderId ?? '')
  if (!ID_RE.test(id)) return { blad: 'Nie ma takiego zamówienia.', info: null }
  if (!ctx.permissions.has('pakowanie.stanowisko')) return { blad: 'Sposób wysyłki zmienia osoba z uprawnieniem do pakowania i nadawania przesyłek.', info: null }
  const klucz = String(form.get('sposob') ?? '')
  if (!KLUCZ_SPOSOBU_RE.test(klucz)) return { blad: 'Wybierz nowy sposób wysyłki.', info: null }
  const [przewoznik, modul] = klucz.split(':') as [Carrier, ShippingModule]
  const rodzaj = rodzajOpcji(przewoznik, modul)
  try {
    const dostawa = rodzaj === 'ODBIOR' || rodzaj === 'Z_KANALU' || rodzaj === null ? null : poprawkaZFormularza(form)
    const w = await zmienSposobWysylki(ctx.db, id, { klucz, dostawa, zrodloPunktu: form.get('punkt_z_wyszukiwarki') === 'tak' ? 'WYSZUKIWARKA' : 'FORMULARZ' }, { actorId: ctx.user.id })
    revalidatePath(`/zamowienia/${id}`)
    if (w.wynik === 'ODMOWA') return { blad: w.powod, info: null }
    if (w.wynik === 'BEZ_ZMIAN') return { blad: null, info: 'To już jest sposób wysyłki tego zamówienia: adres i punkt poprawisz w „Popraw adres albo punkt odbioru”.' }
    return { blad: null, info: ['Sposób wysyłki zmieniony. Utwórz przesyłkę nową usługą.', w.info].filter(Boolean).join(' ') }
  } catch (e) {
    if (e instanceof BladPoprawki) return { blad: e.message, info: null }
    if (e instanceof Error && e.name === 'BrakKluczaSkrotow') return { blad: 'Dane klienta niedostępne: brak klucza skrótów (CUSTOMER_LOOKUP_KEY)', info: null }
    if (e instanceof Error && /BladSzyfruKlienta|BrakKluczaKlientow/.test(e.name)) return { blad: 'Dane klienta niedostępne: brak klucza szyfrowania', info: null }
    throw e
  }
}

export interface StanDodatkowej {
  powod: string | null
  nastepnyNumer: number
  moduly: { regulaId: string; nazwa: string; zamowienia: boolean }[]
  gabaryty: { kod: string; nazwa: string }[]
  rodzaje: { kod: string; nazwa: string }[]
  doSprawdzenia: { shipmentId: string; numer: number; referencja: string; rozstrzygalna: boolean; rozstrzygniecie: { etykietaNumeru: string; wskazowka: string } } | null
  /** Osoba ma `przesylki.rozstrzyganie` („Rozstrzygnij ręcznie” przy niejasnej dodatkowej przesyłce). */
  mozeRozstrzygnac: boolean
}

/** Stan okna „Dodaj przesyłkę” (dodatkowa przesyłka do zamówienia); null = brak zamówienia albo uprawnienia. */
export async function stanDodatkowejAkcja(orderId: string): Promise<StanDodatkowej | null> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  const id = String(orderId ?? '')
  if (!ID_RE.test(id)) return null
  const b = await bramkaDodatkowej(ctx.db, id)
  if (!b) return null
  return { ...b, rodzaje: Object.entries(RODZAJE_DODATKOWEJ).map(([kod, nazwa]) => ({ kod, nazwa })), mozeRozstrzygnac: ctx.permissions.has('przesylki.rozstrzyganie') }
}

/**
 * „Dodaj przesyłkę”: dodatkowa przesyłka u przewoźnika (dosyłka, paczka zastępcza, druga paczka) z rodzajem, powodem
 * i potwierdzeniem; host pilnuje numeru z okna (ponowne kliknięcie nie tworzy drugiej etykiety). Status zamówienia,
 * dokumenty i numer w sklepie bez zmian. To samo uprawnienie co „Utwórz przesyłkę”.
 */
export async function dodajPrzesylkeAkcja(
  orderId: string,
  p: { numer: number; regulaId: string; rodzaj: string; powod: string; gabaryt: string; koszt: string; potwierdzam: boolean; potwierdzone: string[] },
): Promise<WynikPrzyciskuPrzesylki> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  const id = String(orderId ?? '')
  if (!ID_RE.test(id) || !p || typeof p !== 'object') return { blad: 'Nie ma takiego zamówienia.', info: null }
  const regulaId = String(p.regulaId ?? '')
  if (!ID_RE.test(regulaId)) return { blad: 'Wybierz moduł przewoźnika z listy.', info: null }
  const pot = Array.isArray(p.potwierdzone) ? p.potwierdzone.filter((k) => typeof k === 'string' && KOD_RE.test(k)).slice(0, 20) : []
  const w = await utworzDodatkowa(ctx.db, {
    orderId: id,
    numer: Number(p.numer),
    regulaId,
    rodzaj: String(p.rodzaj ?? '').slice(0, 20),
    powod: String(p.powod ?? '').slice(0, 400),
    gabaryt: String(p.gabaryt ?? '').slice(0, 40),
    koszt: String(p.koszt ?? '').slice(0, 20),
    potwierdzam: p.potwierdzam === true,
    potwierdzoneOstrzezenia: pot,
    userId: ctx.user.id,
  })
  revalidatePath(`/zamowienia/${id}`)
  if (w.wynik === 'ODMOWA') return { blad: w.powod, info: null, ...(w.doPotwierdzenia ? { doPotwierdzenia: w.doPotwierdzenia } : {}) }
  if (w.wynik === 'BLAD') return { blad: `Przewoźnik nie utworzył przesyłki: ${w.powod} Kliknij „Utwórz” ponownie w tym samym oknie (nie powstanie druga paczka).`, info: null }
  if (w.wynik === 'W_TOKU') return { blad: null, info: 'Przesyłka właśnie powstaje: odśwież za chwilę.' }
  if (w.wynik === 'NIEJEDNOZNACZNA') return { blad: 'Nie wiadomo, czy przesyłka powstała u przewoźnika. Nie dodawaj jej drugi raz: kliknij „Sprawdź u przewoźnika” w tym oknie.', info: null }
  let info = w.istniala ? 'Ta przesyłka już była utworzona: nic nie wysłano drugi raz.' : `Dodatkowa przesyłka utworzona${w.przesylka.trackingNumber ? `, numer ${w.przesylka.trackingNumber}` : ''}. Status zamówienia i numer w sklepie bez zmian.`
  if (w.info) info += ` ${w.info}`
  // stan i plik z bazy po utworzeniu (etykieta zapisuje się po odpowiedzi przewoźnika); status zamówienia nie blokuje
  const zapisana = await ctx.db.shipment.findUnique({ where: { id: w.przesylka.id }, select: { state: true, labelFetchedAt: true } })
  const powod = zapisana ? (await powodBlokadyEtykiety(ctx.db, w.przesylka.id)) ?? powodEtykietyPrzesylki({ mozeMagazyn: true, wylaczone: null, stan: zapisana.state, etykieta: !!zapisana.labelFetchedAt, dodatkowa: true }) : 'Odśwież kartę zamówienia.'
  return { blad: null, info, dodatkowa: { id: w.przesylka.id, powod } }
}
