// Sekcja „Płatność” karty zamówienia: kwota zamówienia, zapłacono, różnica („Do dopłaty” albo „Do zwrotu”)
// i zapis wpłat. Tylko zapis w Kompletorze: bez połączenia z bankiem i bez linków płatności. „Zwrot różnicy” to wpis
// OrderPayment ZWROT bez `exportedAt` — pozycja do eksportu przelewów (port lib/zwroty/eksport-przelewow.ts, plik
// banku to osobne zadanie). Każdy zapis: bramka trybu PRACA, blokada zamówienia, zdarzenie i dziennik (bez danych klienta).
import type { Order, OrderPaymentKind, PaymentState, PrismaClient } from '@prisma/client'
import type { Permission } from '@/lib/auth/uprawnienia'
import { money } from '@/lib/panel/format'
import { lockOrder } from '@/lib/rdzen/przejscia'
import { cenaZTekstu, grosze } from '@/lib/rdzen/edycja'
import { flagsOf } from '@/lib/rdzen/rezerwacja'
import { runTx, type Tx } from '@/lib/rdzen/stan'
import { walutaZamowienia } from '@/lib/rdzen/waluta'
import { zamknijAlertyZwrotu } from '@/lib/rdzen/wplata-klienta'
import { isPaid, markPaid } from '@/lib/rdzen/zamowienia'
import { defaultRegistry } from '@/lib/adaptery/domyslne'
import type { AdapterRegistry } from '@/lib/adaptery/rejestr'
import { planOtwarcia, zapiszOtwarcie, type PlanOtwarcia } from '@/lib/kanaly/zapis-host'
import { bramkaKarty } from './bramka'
import { BRAMKA_BEZ_POTWIERDZENIA, bramkaOnline, POLE_POTWIERDZENIA_BRAMKI } from './bramka-online'
import { BEZ_UPRAWNIENIA, type WynikKarty } from './pozycje'

type Db = PrismaClient
type Env = Record<string, string | undefined>

/** Wpis dziennika zmian (`AuditLog.entity`) dla płatności zapisanej z karty; `entityId` = id zamówienia. */
export const AUDIT_PLATNOSC = 'ZAMOWIENIE_PLATNOSC'

export const METODY_PLATNOSCI = ['przelew', 'gotówka', 'karta', 'BLIK', 'inna'] as const
export const RODZAJ_LABEL: Record<OrderPaymentKind, string> = { WPLATA: 'wpłata', DOPLATA: 'dopłata', ZWROT: 'zwrot różnicy' }

export interface Rozliczenie {
  zamowienieGr: number
  zaplaconoGr: number
  /** > 0: do dopłaty, < 0: do zwrotu, 0: rozliczone. */
  roznicaGr: number
  /** Różnica ma sens: zamówienie opłacone (poza pobraniem), niedopłata albo są wpisy płatności. */
  pokaz: boolean
  /** Za pobraniem: klient płaci kurierowi przy odbiorze, więc to nie jest wpłata („Do zapłaty przy odbiorze”). */
  pobranie: boolean
  /**
   * Najwyższy zwrot, jaki można zapisać: przy opłaconym nadpłata („Do zwrotu”), przy nieopłaconym w pełni cała wpłata
   * klienta (zwrot wpłaty, gdy klient rezygnuje). 0 = zwrotu nie ma czego zapisać.
   */
  zwrotMaxGr: number
  /** Zwrot dotyczy wpłaty klienta przy zamówieniu nieopłaconym w pełni, nie nadpłaty: inna etykieta przycisku. */
  zwrotWplaty: boolean
}

/**
 * Rozliczenie (czysta funkcja). Podstawa „zapłacono”: kwota sprzed pierwszej edycji z karty (`kwotaZaplacona`), a bez
 * edycji kwota zamówienia, gdy jest opłacone; przy częściowej wpłacie kwota podana przez sklep (`wplataKanalu`).
 * Pobranie: klient płaci kurierowi kwotę bieżącą, więc różnicy nie ma, a „zapłacono” to tylko zapisane wpisy (pobranie
 * nie jest wpłatą, dopóki kurier nie odda pieniędzy).
 */
export function rozliczenie(
  o: { totalGross: { toString(): string } | number; paymentState: PaymentState; flags: unknown },
  wpisy: { kind: OrderPaymentKind; amount: { toString(): string } | number }[],
): Rozliczenie {
  const zamowienieGr = grosze(o.totalGross)
  const ruch = wpisy.reduce((s, w) => s + (w.kind === 'ZWROT' ? -1 : 1) * grosze(w.amount), 0)
  if (o.paymentState === 'COD') return { zamowienieGr, zaplaconoGr: ruch, roznicaGr: 0, pokaz: false, pobranie: true, zwrotMaxGr: 0, zwrotWplaty: false }
  const f = flagsOf({ flags: o.flags as Order['flags'] })
  const oplacone = isPaid(o.paymentState)
  const kanal = o.paymentState === 'PARTIAL' && f.wplataKanalu !== undefined ? grosze(f.wplataKanalu) : 0
  const podstawa = oplacone ? (f.kwotaZaplacona !== undefined ? grosze(f.kwotaZaplacona) : zamowienieGr) : kanal
  const zaplaconoGr = podstawa + ruch
  const roznicaGr = zamowienieGr - zaplaconoGr
  const zwrotWplaty = !oplacone
  const zwrotMaxGr = Math.max(0, zwrotWplaty ? zaplaconoGr : -roznicaGr)
  return { zamowienieGr, zaplaconoGr, roznicaGr, pokaz: oplacone || o.paymentState === 'PARTIAL' || wpisy.length > 0, pobranie: false, zwrotMaxGr, zwrotWplaty }
}

/** Data wpłaty z formularza (RRRR-MM-DD), najwyżej rok wstecz i nie z przyszłości; puste = dziś. */
export function dataWplaty(v: unknown, now: Date): Date | null {
  const s = String(v ?? '').trim()
  if (!s) return now
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null
  const d = new Date(`${s}T12:00:00Z`)
  if (Number.isNaN(d.getTime()) || d.getTime() > now.getTime() + 86400_000 || d.getTime() < now.getTime() - 366 * 86400_000) return null
  return d
}

const wczytaj = (db: Db) => (id: string) => db.order.findUnique({ where: { id }, select: { id: true, channel: true, channelAccountId: true } })

/**
 * Ostrzeżenie przy „Zwrot różnicy”: część „Do zwrotu” mogła powstać z pomyłki w rozliczeniu karty. Biuro zapisało
 * „dopłatę” (np. na pełną kwotę) zamiast „Oznacz jako opłacone”, a potem sklep zgłosił „opłacone”: podstawą jest wtedy
 * cała kwota zamówienia i dopłata liczy się drugi raz. Kod nie odróżni tego od prawdziwej podwójnej wpłaty, więc zwrot
 * tej części wymaga potwierdzenia. Podejrzane jest tylko saldo dopłat z karty sprzed ostatniego opłacenia (minus zwroty
 * sprzed niego i części już zwrócone z potwierdzeniem); reszta nadpłaty (np. zamówienie zmniejszone po opłaceniu) idzie
 * bez potwierdzenia i zwraca się najpierw. Opłacenie z karty (`user:` = „Oznacz jako opłacone”) się nie liczy: ta droga
 * liczy dopłaty do pełnej wpłaty (`markPaid`). Opłacenie wpłatą z linku PayU (`system:payu`) też nie: podstawą jest
 * wtedy tylko wpłata częściowa ze sklepu, więc dopłaty z karty nie liczą się drugi raz.
 */
export const OSTRZEZENIE_NADPLATY =
  'Nadpłata może być pomyłką: dopłata zapisana na karcie i opłacenie w sklepie liczą się razem. Sprawdź wyciąg przed zwrotem.'
const ZDARZENIA_OPLACENIA = ['OPLACONE', 'OPLACONE_PO_ANULOWANIU', 'PLATNOSC_PO_ANULOWANIU']
/** Aktor opłacenia wpłatą z linku PayU (`AKTOR_PAYU` w lib/platnosci-online/link.ts; tu tekstem, bez cyklu importów). */
const AKTOR_OPLACENIA_PAYU = 'system:payu'
/** Pole w danych zdarzenia ZWROT_ROZNICY: ile groszy zwrotu przyszło z podejrzanego salda (po potwierdzeniu). */
const POLE_POTWIERDZONE = 'zSaldaKanaluGr'

/**
 * Kwota w groszach z „Do zwrotu”, której zwrot wymaga potwierdzenia (0 = żadna). Czysta funkcja: `potwierdzoneGr` to
 * suma zwrotów z podejrzanego salda zapisanych po tym opłaceniu.
 */
export function nadplataZOplaceniaWKanale(
  r: Pick<Rozliczenie, 'roznicaGr' | 'zwrotWplaty' | 'zwrotMaxGr'>,
  wpisy: { kind: OrderPaymentKind; amount: { toString(): string } | number; createdAt: Date }[],
  oplacenie: { actorId: string; createdAt: Date } | null,
  potwierdzoneGr = 0,
): number {
  if (r.zwrotWplaty || r.roznicaGr >= 0 || !oplacenie || oplacenie.actorId.startsWith('user:') || oplacenie.actorId === AKTOR_OPLACENIA_PAYU) return 0
  const przed = wpisy.filter((w) => w.createdAt < oplacenie.createdAt && w.kind !== 'WPLATA')
  const doplaty = przed.reduce((s, w) => s + (w.kind === 'ZWROT' ? -1 : 1) * grosze(w.amount), 0)
  return Math.min(r.zwrotMaxGr, Math.max(0, doplaty - potwierdzoneGr))
}

/** Ostatnie opłacenie zamówienia (zdarzenie) i suma zwrotów z podejrzanego salda po nim, do `nadplataZOplaceniaWKanale`. */
export async function nadplataDoPotwierdzenia(
  db: Pick<Db, 'orderEvent'>,
  orderId: string,
  r: Pick<Rozliczenie, 'roznicaGr' | 'zwrotWplaty' | 'zwrotMaxGr'>,
  wpisy: { kind: OrderPaymentKind; amount: { toString(): string } | number; createdAt: Date }[],
): Promise<number> {
  if (r.zwrotWplaty || r.roznicaGr >= 0 || !wpisy.some((w) => w.kind === 'DOPLATA')) return 0
  const oplacenie = await db.orderEvent.findFirst({ where: { orderId, kind: { in: ZDARZENIA_OPLACENIA } }, orderBy: { createdAt: 'desc' }, select: { actorId: true, createdAt: true } })
  if (!oplacenie) return 0
  const zwroty = await db.orderEvent.findMany({ where: { orderId, kind: 'ZWROT_ROZNICY', createdAt: { gt: oplacenie.createdAt } }, select: { data: true } })
  const potwierdzone = zwroty.reduce((s, e) => s + (Number((e.data as Record<string, unknown> | null)?.[POLE_POTWIERDZONE]) || 0), 0)
  return nadplataZOplaceniaWKanale(r, wpisy, oplacenie, potwierdzone)
}

export interface ZleceniePlatnosci {
  orderId: unknown
  rodzaj: unknown
  kwota: unknown
  data?: unknown
  metoda?: unknown
  /** „tak” = osoba potwierdziła zwrot mimo ostrzeżenia `OSTRZEZENIE_NADPLATY`. */
  potwierdzenie?: unknown
  userId: string
  uprawnienia: ReadonlySet<string>
}

const UPRAWNIENIE: Record<'DOPLATA' | 'ZWROT', Permission> = { DOPLATA: 'zamowienia.oznacz_oplacone', ZWROT: 'zwroty.pieniadze' }

/** „Zapisz dopłatę” albo „Zwrot różnicy”: wpis w Kompletorze; zwrot najwyżej do kwoty „Do zwrotu”. */
export async function zapiszPlatnosc(db: Db, z: ZleceniePlatnosci, env: Env = process.env, now = new Date()): Promise<WynikKarty> {
  const rodzaj = z.rodzaj === 'DOPLATA' || z.rodzaj === 'ZWROT' ? z.rodzaj : null
  if (!rodzaj) return { blad: 'Nieznany rodzaj płatności.', zmiana: false }
  if (!z.uprawnienia.has(UPRAWNIENIE[rodzaj])) return { blad: BEZ_UPRAWNIENIA, zmiana: false }
  const b = await bramkaKarty(db, z.orderId, wczytaj(db), env)
  if (!b.ok) return { blad: b.blad, zmiana: false }
  const gr = cenaZTekstu(z.kwota)
  if (gr === null || gr <= 0) return { blad: 'Kwota: liczba większa od zera, najwyżej 2 miejsca po przecinku.', zmiana: false }
  const paidAt = dataWplaty(z.data, now)
  if (!paidAt) return { blad: 'Data: dzień w formacie RRRR-MM-DD, najwyżej rok wstecz i nie z przyszłości.', zmiana: false }
  const metoda = METODY_PLATNOSCI.find((m) => m === z.metoda) ?? null
  if (!metoda) return { blad: 'Wybierz metodę płatności z listy.', zmiana: false }
  const actorId = `user:${z.userId}`
  return runTx(db, async (tx) => {
    const o = await lockOrder(tx, b.o.id)
    const wpisy = await tx.orderPayment.findMany({ where: { orderId: o.id }, select: { kind: true, amount: true, createdAt: true } })
    const r = rozliczenie(o, wpisy)
    if (rodzaj === 'ZWROT' && gr > r.zwrotMaxGr) return { blad: r.zwrotWplaty ? 'Kwota większa niż wpłata klienta.' : 'Kwota większa niż różnica do zwrotu.', zmiana: false }
    // zwrot najpierw z nadpłaty bez wątpliwości, dopiero nadwyżka wchodzi w podejrzane saldo i wymaga potwierdzenia
    const podejrzaneGr = rodzaj === 'ZWROT' ? await nadplataDoPotwierdzenia(tx, o.id, r, wpisy) : 0
    const zSaldaGr = podejrzaneGr > 0 ? Math.max(0, gr - (r.zwrotMaxGr - podejrzaneGr)) : 0
    if (zSaldaGr > 0 && z.potwierdzenie !== 'tak')
      return { blad: `${OSTRZEZENIE_NADPLATY} Dotyczy ${money(podejrzaneGr / 100, await walutaZamowienia(tx, o))} z kwoty „Do zwrotu”. Zaznacz „Sprawdziłem wyciąg” i zapisz zwrot jeszcze raz.`, zmiana: false }
    const kwota = (gr / 100).toFixed(2)
    await tx.orderPayment.create({ data: { orderId: o.id, kind: rodzaj, amount: kwota, method: metoda, paidAt, actorId } })
    await tx.orderEvent.create({ data: { orderId: o.id, kind: rodzaj === 'ZWROT' ? (r.zwrotWplaty ? 'ZWROT_WPLATY' : 'ZWROT_ROZNICY') : 'DOPLATA_ZAPISANA', actorId, data: { kwota, metoda, ...(zSaldaGr > 0 ? { [POLE_POTWIERDZONE]: zSaldaGr } : {}) } } })
    // anulowane zamówienie: cała wpłata zwrócona, więc alert „zwrot wpłaty” albo „płatność po anulowaniu” jest załatwiony
    if (rodzaj === 'ZWROT' && o.status === 'ANULOWANE' && r.zaplaconoGr - gr <= 0) await zamknijAlertyZwrotu(tx, o.id, now)
    await tx.auditLog.create({ data: { entity: AUDIT_PLATNOSC, entityId: o.id, actorId, after: { rodzaj, kwota, metoda, dzien: paidAt.toISOString().slice(0, 10) } } })
    return { blad: null, zmiana: true }
  })
}

/**
 * Anulowane w kanale albo przez obsługę: karta go nie przywraca (wraca tylko anulowane za brak wpłaty w terminie).
 * Anulowanie z kanału cofa się samo, gdy zamówienie zostanie otwarte w kanale (`updateOrder`, `cancelled === false`).
 */
export const ANULOWANE_NIE_Z_KARTY =
  'Zamówienie anulowane w kanale sprzedaży albo przez obsługę: z karty go nie przywrócisz. Zwróć wpłatę klientowi albo otwórz zamówienie ponownie w kanale (gdy anulowanie przyszło z kanału, Kompletor przywróci je przy kolejnym odczycie).'

const PRZYWROCENIE_START = 'Towar zarezerwuje się od nowa i zamówienie wróci do realizacji; jeśli czegoś zabraknie, całe zamówienie trafi do „Do wyjaśnienia”.'

/** Zdanie pod przyciskiem „Przywróć i oznacz jako opłacone”, gdy Kompletor sam nie zmieni statusu w sklepie. */
export const PRZYWROCENIE_OPIS = `${PRZYWROCENIE_START} W sklepie zostanie „Anulowano”: zmień tam status od razu, inaczej kolejna zmiana w sklepie przestawi zamówienie na „Do wyjaśnienia”.`

/** Zamówienie bez sklepu po drugiej stronie (ręczne, AI): samo przywrócenie, bez zdania o sklepie. */
export const PRZYWROCENIE_OPIS_BEZ_SKLEPU = PRZYWROCENIE_START

/** To samo, gdy konto sklepu przyjmuje otwarcie z Kompletora (`channelBehavior.reopenStatus`, zapis statusów włączony). */
export const PRZYWROCENIE_OPIS_SKLEP = `${PRZYWROCENIE_START} Kompletor sam zmieni status w sklepie na opłacone w realizacji; jeśli sklep odmówi, zobaczysz tu ostrzeżenie.`

/** Powód nieaktywnego „Zmień na pobranie” obok aktywnego przywrócenia (zamiast ogólnego „płatności nie zmienisz”). */
export const POWOD_POBRANIA_PRZY_PRZYWROCENIU = 'Zamówienie anulowane: pobrania nie ustawisz.'

/** Linia stanu zlecenia zmiany statusu w sklepie po przywróceniu (wiersz zapisu `PRZYWROCONE`). */
export const STATUS_W_SKLEPIE = { CZEKA: 'Status w sklepie: zmiana czeka na wysłanie', ZMIENIONY: 'Status w sklepie: zmieniony' } as const

/** Zdanie pod przyciskiem: `BEZ_SKLEPU` = zamówienie bez sklepu (ręczne), true = Kompletor sam otworzy, false = obsługa w sklepie. */
export const opisPrzywrocenia = (otworzySklep: boolean | 'BEZ_SKLEPU'): string =>
  otworzySklep === 'BEZ_SKLEPU' ? PRZYWROCENIE_OPIS_BEZ_SKLEPU : otworzySklep ? PRZYWROCENIE_OPIS_SKLEP : PRZYWROCENIE_OPIS

/** Odmowa przywrócenia z karty, gdy do zamówienia wystawiono fakturę (towar już zdjęty fakturą, korekta czeka). */
export const PRZYWROCENIE_PO_FAKTURZE = 'Do zamówienia wystawiono fakturę: przywrócenie z karty nie jest możliwe, najpierw korekta faktury.'

/**
 * Czy do zamówienia wystawiono (albo właśnie wystawia się) fakturę: rezerwacje zdjęte fakturą (`CONSUMING`/`CONSUMED`)
 * albo próba faktury wysłana, w niepewnym stanie albo wystawiona. Ten sam warunek co sąsiednie ścieżki przywracania
 * w rdzeniu (nieudana płatność, reaktywacja w kanale): po fakturze przywrócenie zdjęłoby towar drugi raz.
 */
export async function fakturaDoZamowienia(db: Pick<Tx, 'reservation' | 'invoiceAttempt'>, orderId: string): Promise<boolean> {
  const rez = await db.reservation.count({ where: { orderId, state: { in: ['CONSUMING', 'CONSUMED'] } } })
  const fv = await db.invoiceAttempt.count({ where: { orderId, state: { in: ['SENDING', 'UNKNOWN', 'ISSUED'] } } })
  return rez + fv > 0
}

/** Wyjątek z haków `przedPrzywroceniem` i `przedPlatnoscia` (pod blokadą): cofa transakcję karty, wołający zamienia go na odmowę. */
class OdmowaOplacenia extends Error {}

/** Wpłata podana w formularzu „Oznacz jako opłacone” przy bramce online, już sprawdzona. */
export interface WplataPrzyOplaceniu {
  gr: number
  paidAt: Date
  metoda: (typeof METODY_PLATNOSCI)[number]
}

/**
 * Pola formularza wpłaty przy „Oznacz jako opłacone” → wpłata albo odmowa. `null` = formularza nie wysłano (brak
 * potwierdzenia i kwoty): przy zamówieniu bez bramki online to zwykłe kliknięcie, przy bramce odmowa pod blokadą.
 */
export function wplataZFormularza(z: { kwota?: unknown; data?: unknown; metoda?: unknown; potwierdzenie?: unknown }, now: Date): { wplata: WplataPrzyOplaceniu | null } | { blad: string } {
  const puste = (v: unknown) => v === undefined || v === null || String(v).trim() === ''
  if (puste(z.potwierdzenie) && puste(z.kwota)) return { wplata: null }
  if (z.potwierdzenie !== 'tak') return { blad: `Zaznacz „${POLE_POTWIERDZENIA_BRAMKI}” i zapisz jeszcze raz.` }
  const gr = cenaZTekstu(z.kwota)
  if (gr === null || gr <= 0) return { blad: 'Kwota: liczba większa od zera, najwyżej 2 miejsca po przecinku.' }
  const paidAt = dataWplaty(z.data, now)
  if (!paidAt) return { blad: 'Data: dzień w formacie RRRR-MM-DD, najwyżej rok wstecz i nie z przyszłości.' }
  const metoda = METODY_PLATNOSCI.find((m) => m === z.metoda) ?? null
  if (!metoda) return { blad: 'Wybierz metodę płatności z listy.' }
  return { wplata: { gr, paidAt, metoda } }
}

/**
 * Suma zapisanych wpłat (grosze, `zaplaconoGr`), gdy wpisy na nieopłaconym zamówieniu już pokrywają jego kwotę i jest
 * wśród nich wpłata albo dopłata; 0 = nie (A-596 reszta W1, wariant a). Takie wpisy spełniają bramkę online przy
 * „Oznacz jako opłacone”: wpłatę z linku PayU potwierdził PayU, dopłatę z karty zapisała osoba z tym samym uprawnieniem
 * (`zamowienia.oznacz_oplacone`) z kwotą, datą i metodą. Opłacenie idzie wtedy bez formularza i bez nowego wpisu, inaczej
 * powstałoby fałszywe „Do zwrotu”. Zwrot wpłaty liczy się przez `roznicaGr`: zwrócona wpłata bramki nie spełnia.
 */
export function wpisyPokrywajace(r: Pick<Rozliczenie, 'roznicaGr' | 'zaplaconoGr'>, wpisy: { kind: OrderPaymentKind }[]): number {
  if (r.roznicaGr > 0 || r.zaplaconoGr <= 0) return 0
  return wpisy.some((w) => w.kind === 'WPLATA' || w.kind === 'DOPLATA') ? r.zaplaconoGr : 0
}

/** Odmowa wpłaty z formularza bramki, gdy zapisane wpłaty już pokrywają zamówienie (druga wpłata = fałszywe „Do zwrotu”). */
export const WPLATY_JUZ_POKRYWAJA =
  'Wpłaty zapisane na zamówieniu już pokrywają jego kwotę, więc kolejnej nie dopisujemy. Odśwież kartę i kliknij „Oznacz jako opłacone” (albo „Przywróć i oznacz jako opłacone”) bez podawania kwoty: zapisane wpłaty wystarczą.'

async function wpisyPokrywaja(db: Pick<Tx, 'orderPayment'>, o: { id: string; totalGross: Order['totalGross']; paymentState: PaymentState; flags: unknown }): Promise<boolean> {
  const wpisy = await db.orderPayment.findMany({ where: { orderId: o.id }, select: { kind: true, amount: true } })
  return wpisyPokrywajace(rozliczenie(o, wpisy), wpisy) > 0
}

/** Anulowane przez Kompletor za brak wpłaty w terminie: wpłata przywraca je do realizacji (`applyPaymentInTx` w rdzeniu). */
export function anulowaneZaBrakWplaty(o: { status: string; cancelReason: string | null }): boolean {
  return o.status === 'ANULOWANE' && o.cancelReason === 'EXPIRED_UNPAID'
}

/**
 * „Oznacz jako opłacone” w sekcji „Płatność”: istniejące `markPaid` (rdzeń), uprawnienie `zamowienia.oznacz_oplacone`.
 * Anulowane za brak wpłaty w terminie („Przywróć i oznacz jako opłacone”): ta sama droga, rdzeń pod blokadą rezerwuje
 * towar od nowa i oddaje zamówienie do realizacji (braki → „Do wyjaśnienia”), a w tej samej transakcji, pod blokadą
 * zamówienia, powstaje zlecenie otwarcia w sklepie albo alert „zmień status w sklepie” (`zapiszOtwarcie`). Dzięki temu
 * odczyt „anulowane” z kanału zaraz po przywróceniu widzi zlecenie i nie przestawia zamówienia na „Do wyjaśnienia”.
 * Plan (konto, manifest) jest czytany przed transakcją; hak rdzenia odpala go tylko, gdy płatność naprawdę przywróciła
 * zamówienie (także gdy wygasło między odczytem karty a blokadą). Inne anulowane: odmowa z powodem.
 * Bramka online (`bramkaOnline`): bez wpłaty z formularza (kwota, data, metoda, „Sprawdziłem wpłatę…”)
 * odmowa, chyba że zapisane wpłaty albo dopłaty już pokrywają kwotę (`wpisyPokrywajace`: opłacenie bez nowego
 * wpisu); z wpłatą zapis wiersza `OrderPayment` WPLATA w tej samej transakcji co opłacenie (odmowa, gdy wpisy już
 * pokrywają kwotę: `WPLATY_JUZ_POKRYWAJA`). Wpłata z formularza przy
 * zamówieniu bez bramki (znacznik zszedł między wyświetleniem a zapisem) też się zapisuje: osoba ją sprawdziła.
 */
export async function oznaczOplacone(
  db: Db,
  z: { orderId: unknown; userId: string; uprawnienia: ReadonlySet<string>; kwota?: unknown; data?: unknown; metoda?: unknown; potwierdzenie?: unknown },
  env: Env = process.env,
  opts: { registry?: AdapterRegistry; now?: Date } = {},
): Promise<WynikKarty> {
  if (!z.uprawnienia.has('zamowienia.oznacz_oplacone')) return { blad: BEZ_UPRAWNIENIA, zmiana: false }
  const b = await bramkaKarty(db, z.orderId, (id) => db.order.findUnique({ where: { id }, select: { id: true, channel: true, channelAccountId: true, externalId: true, paymentState: true, status: true, cancelReason: true, flags: true, totalGross: true } }), env)
  if (!b.ok) return { blad: b.blad, zmiana: false }
  if (isPaid(b.o.paymentState)) return { blad: null, zmiana: false } // podwójne kliknięcie
  if (b.o.status === 'ANULOWANE' && !anulowaneZaBrakWplaty(b.o)) return { blad: ANULOWANE_NIE_Z_KARTY, zmiana: false }
  const f = wplataZFormularza(z, opts.now ?? new Date())
  if ('blad' in f) return { blad: f.blad, zmiana: false }
  // szybka odmowa przed planem otwarcia; ten sam warunek jeszcze raz pod blokadą (`przedPlatnoscia`)
  if (!f.wplata && bramkaOnline(b.o) && !(await wpisyPokrywaja(db, b.o))) return { blad: BRAMKA_BEZ_POTWIERDZENIA, zmiana: false }
  return oplacZPrzywroceniem(db, b.o, `user:${z.userId}`, { ...opts, wplata: f.wplata })
}

/**
 * Ręczne „opłacone” (karta i akcja z list pracy): `markPaid` z osłoną faktury i zleceniem otwarcia w sklepie, gdy
 * płatność przywraca zamówienie anulowane za brak wpłaty. Uprawnienia i tryb konta sprawdza wołający.
 * Pod blokadą zamówienia: przy bramce online (`bramkaOnline` na świeżym wierszu) bez `wplata` odmowa
 * (`BRAMKA_BEZ_POTWIERDZENIA`), także gdy woła akcja „Co dalej” albo inna droga bez formularza; z `wplata` kwota musi
 * pokryć to, co zostało do zapłaty, a wpis WPLATA powstaje przed podstawą pełnej wpłaty (`kwotaZaplacona` w rdzeniu).
 */
export async function oplacZPrzywroceniem(
  db: Db,
  o: { id: string; channel: Order['channel']; channelAccountId: string; externalId: string; status: string; cancelReason: string | null },
  actorId: string,
  opts: { registry?: AdapterRegistry; wplata?: WplataPrzyOplaceniu | null } = {},
): Promise<WynikKarty> {
  if (anulowaneZaBrakWplaty(o) && (await fakturaDoZamowienia(db, o.id))) return { blad: PRZYWROCENIE_PO_FAKTURZE, zmiana: false }
  // „Nowe” też: termin może minąć między odczytem karty a blokadą, a wtedy ta sama wpłata przywraca zamówienie
  let plan: PlanOtwarcia | null = null
  if (o.status === 'ANULOWANE' || o.status === 'NOWE') {
    try {
      plan = await planOtwarcia(db, opts.registry ?? defaultRegistry(), o)
    } catch (e) {
      // bez planu przywrócenie i tak przejdzie; brakujące zlecenie dołoży plan zapisu kanałów (uzupelnijOtwarcia)
      console.warn(`[karta] plan otwarcia w sklepie dla ${o.id} nie powstał: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  // ten sam warunek faktury jeszcze raz pod blokadą (faktura mogła powstać między odczytem a blokadą); rdzeń bez zmian
  const przedPrzywroceniem = async (tx: Tx) => {
    if (await fakturaDoZamowienia(tx, o.id)) throw new OdmowaOplacenia(PRZYWROCENIE_PO_FAKTURZE)
  }
  const w = opts.wplata ?? null
  const przedPlatnoscia = async (tx: Tx, order: Order): Promise<'wplata-wpisana' | void> => {
    if (!w) {
      // zapisane wpłaty/dopłaty pokrywające kwotę spełniają bramkę: opłacenie bez nowego wpisu (podstawa pełnej wpłaty = 0)
      if (bramkaOnline(order) && !(await wpisyPokrywaja(tx, order))) throw new OdmowaOplacenia(BRAMKA_BEZ_POTWIERDZENIA)
      return
    }
    const wpisy = await tx.orderPayment.findMany({ where: { orderId: order.id }, select: { kind: true, amount: true } })
    const r = rozliczenie(order, wpisy)
    // wpisy już pokrywają kwotę (wpłata PayU do anulowanego, dopłaty z karty): kolejny wpis dałby fałszywe „Do zwrotu”
    if (r.roznicaGr <= 0) throw new OdmowaOplacenia(WPLATY_JUZ_POKRYWAJA)
    if (w.gr < r.roznicaGr)
      throw new OdmowaOplacenia(`Kwota mniejsza niż do zapłaty (${money(r.roznicaGr / 100, await walutaZamowienia(tx, order))}). Jeśli klient zapłacił część, zapisz ją przyciskiem „Zapisz dopłatę”: zamówienie zostanie nieopłacone.`)
    const kwota = (w.gr / 100).toFixed(2)
    await tx.orderPayment.create({ data: { orderId: order.id, kind: 'WPLATA', amount: kwota, method: w.metoda, paidAt: w.paidAt, actorId } })
    const stan = bramkaOnline(order)
    await tx.auditLog.create({ data: { entity: AUDIT_PLATNOSC, entityId: order.id, actorId, after: { rodzaj: 'WPLATA', kwota, metoda: w.metoda, dzien: w.paidAt.toISOString().slice(0, 10), sprawdzone: true, ...(stan ? { bramkaOnline: stan } : {}) } } })
    // podstawa spoza wpisów = część ze sklepu albo 0 (rdzeń), nie „pełna minus wpisy”: nadwyżka zostaje „Do zwrotu”
    return 'wplata-wpisana'
  }
  try {
    await markPaid(db, o.id, 'PAID', { actorId, przedPrzywroceniem, przedPlatnoscia, ...(plan ? { poPrzywroceniu: (tx) => zapiszOtwarcie(tx, o, plan, new Date()) } : {}) })
  } catch (e) {
    if (e instanceof OdmowaOplacenia) return { blad: e.message, zmiana: false }
    throw e
  }
  return { blad: null, zmiana: true }
}
