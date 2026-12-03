'use server'
// Akcje serwera stanowiska pakowania. Każda zaczyna od requirePermission('pakowanie.stanowisko')
// (sesja + uprawnienie, klient bazy firmy z sesji — RLS); strażnik: tests/panel-dostep.integration.test.ts.
// Konto w cieniu: zapis wyłącznie ćwiczenia; konto w PRACY: brak i spakowanie idą do rdzenia (lib/stanowisko/cwiczenie.ts).
import { requirePermission, type PanelContext } from '@/lib/panel/kontekst'
import {
  BladStanowiska,
  cofnijBrak,
  komunikatStanowiska,
  dolozBrakDoPaczki,
  naPolceNieBylo,
  otworzZSesji,
  rozpoznajSkan,
  sprawdzSkan,
  zakonczCwiczenie,
  ZamowienieZmienione,
  type Blokada,
  type KtoPakuje,
  type OtwarteCwiczenie,
  type WynikSkanu,
} from '@/lib/stanowisko/cwiczenie'
import { wczytajZamowienia, zKomentarzemKlienta, type ZamowienieStanowiska } from '@/lib/stanowisko/zamowienia'
import { odczytajKodKoszyka } from '@/lib/koszyki/kod'
import { skanKoszyka } from '@/lib/stanowisko/koszyk'
import { wynikNaStanowisku, zlecTowarNaStanowisku } from '@/lib/karta/towar-uzupelniony'
import { wnioskiTowaru, type RodzajWyniku } from '@/lib/rdzen/towar-uzupelniony'

/** Zamówienie dla ekranu: bez migawki rejestru (ekran jej nie potrzebuje). */
export type ZamowienieEkranu = Omit<ZamowienieStanowiska, 'migawka'>

export type WynikAkcji =
  | { typ: 'blokada'; blokada: Blokada; zamowienie: { id: string; numer: string; tryb: 'CIEN' | 'PRACA' } | null }
  | { typ: 'ok'; zamowienie: ZamowienieEkranu; cwiczenie: OtwarteCwiczenie }
  | { typ: 'do_sesji'; zamowienie: ZamowienieEkranu; printId: string }
  /** skan koszyka — komunikat; `koszyk` = koszyk bieżącego zamówienia po skanie. */
  | { typ: 'koszyk'; ton: 'ok' | 'info' | 'blad'; tekst: string; orderId: string | null; koszyk: string | null }

function ekran(z: ZamowienieStanowiska): ZamowienieEkranu {
  const { migawka: _m, ...reszta } = z
  return reszta
}

function wynik(w: WynikSkanu): WynikAkcji {
  return w.typ === 'ok' ? { typ: 'ok', zamowienie: ekran(w.zamowienie), cwiczenie: w.cwiczenie } : w
}

/** Osoba z sesji; przejęcie cudzego okna tylko z uprawnieniem `pakowanie.przejecie`. */
const kto = (ctx: PanelContext): KtoPakuje => ({ userId: ctx.user.id, mozePrzejac: ctx.permissions.has('pakowanie.przejecie') })

/** Błąd dla pakującego zamiast wyjątku (komunikat na pasku okna; okno przejęte przez inną osobę mówi, przez kogo). */
async function bezpiecznie<T>(fn: () => Promise<T>, db?: PanelContext['db']): Promise<{ ok: true; wynik: T } | { ok: false; komunikat: string }> {
  try {
    return { ok: true, wynik: await fn() }
  } catch (e) {
    if (e instanceof BladStanowiska) return { ok: false, komunikat: db ? await komunikatStanowiska(db, e) : e.message }
    throw e
  }
}

/**
 * Skan w polu skanu: otwiera zamówienie w oknie. `wTrakcie` = okno otwarte, skan karty tylko dokłada do sesji.
 * Kod koszyka: przy otwartym oknie `biezace` trafia do koszyka, bez okna koszyk otwiera swoje zamówienie.
 */
export async function skanujKarte(tekst: string, wTrakcie: boolean, biezace: string | null = null): Promise<WynikAkcji> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  const t = String(tekst ?? '').slice(0, 300)
  const koszyk = odczytajKodKoszyka(t)
  if (koszyk) {
    const id = wTrakcie && typeof biezace === 'string' && /^[a-z0-9]{1,40}$/i.test(biezace) ? biezace : null
    if (wTrakcie && !id) return { typ: 'koszyk', ton: 'blad', tekst: 'Najpierw otwórz zamówienie, potem zeskanuj koszyk.', orderId: null, koszyk: null }
    const s = await bezpiecznie(() => skanKoszyka(ctx.db, koszyk, id, kto(ctx)))
    if (!s.ok) return { typ: 'koszyk', ton: 'blad', tekst: s.komunikat, orderId: null, koszyk: null }
    return s.wynik.typ === 'koszyk' ? s.wynik : wynik(s.wynik.wynik)
  }
  if (wTrakcie) {
    const s = await sprawdzSkan(ctx.db, t)
    return s.typ === 'do_sesji' ? { typ: 'do_sesji', zamowienie: ekran(s.zamowienie), printId: s.karta.printId } : s
  }
  return wynik(await rozpoznajSkan(ctx.db, t, kto(ctx)))
}

export async function otworzZListy(orderId: string, printId: string | null): Promise<WynikAkcji> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  return wynik(await otworzZSesji(ctx.db, String(orderId ?? ''), printId ? String(printId) : null, kto(ctx)))
}

/** 19.11.2026: podgląd zamówienia w oknie pakowania, tylko odczyt: spakowanego (pozycje, przesyłka, etykieta) i od 02.12.2026 zablokowanego („NIE PAKUJ”, uwaga). */
export async function podgladZamowienia(orderId: string): Promise<ZamowienieEkranu | null> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  const id = String(orderId ?? '')
  if (!id) return null
  const [z] = await zKomentarzemKlienta(ctx.db, await wczytajZamowienia(ctx.db, [id]), { actorId: ctx.user.id, miejsce: 'OKNO' })
  return z ? ekran(z) : null
}

export async function zapiszBrak(drillId: string, klucz: string, ilosc: number) {
  const ctx = await requirePermission('pakowanie.stanowisko')
  return bezpiecznie(() => naPolceNieBylo(ctx.db, { drillId: String(drillId), klucz: String(klucz), ilosc: Number(ilosc), userId: ctx.user.id }), ctx.db)
}

export async function usunBrak(drillId: string, fixId: string) {
  const ctx = await requirePermission('pakowanie.stanowisko')
  return bezpiecznie(() => cofnijBrak(ctx.db, { drillId: String(drillId), fixId: String(fixId), userId: ctx.user.id }), ctx.db)
}

export async function zapiszWynik(a: { drillId: string; wynik: 'SPAKOWANE' | 'NIE_SPAKOWANO'; gabaryt: string | null; zebrane: Record<string, number>; uwagiOdhaczone: boolean }): Promise<WynikZapisu> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  const zebrane: Record<string, number> = {}
  for (const [k, v] of Object.entries(a?.zebrane ?? {}).slice(0, 500)) zebrane[String(k)] = Number(v)
  try {
    const w = await zakonczCwiczenie(ctx.db, {
      drillId: String(a?.drillId ?? ''),
      wynik: a?.wynik,
      gabaryt: a?.gabaryt ?? null,
      zebrane,
      uwagiOdhaczone: a?.uwagiOdhaczone === true,
      userId: ctx.user.id,
    })
    return { ok: true, wynik: w }
  } catch (e) {
    if (e instanceof ZamowienieZmienione) {
      // nic nie zapisane: okno dostaje świeże pozycje i ramkę „Brakuje”, pakujący sprawdza paczkę i potwierdza jeszcze raz
      const [z] = await wczytajZamowienia(ctx.db, [e.orderId])
      return { ok: false, komunikat: e.message, odswiez: z ? { pozycje: z.pozycje, brakujace: z.brakujace } : null }
    }
    if (e instanceof BladStanowiska) return { ok: false, komunikat: await komunikatStanowiska(ctx.db, e) }
    throw e
  }
}

/** Wynik „Spakowano” / „Nie spakowano”; `odswiez` = pozycje zmieniły się w trakcie zapisu (świeże do okna). */
export type WynikZapisu =
  | { ok: true; wynik: { wynik: 'SPAKOWANE' | 'NIE_SPAKOWANO' } }
  | { ok: false; komunikat: string; odswiez?: { pozycje: ZamowienieStanowiska['pozycje']; brakujace: ZamowienieStanowiska['brakujace'] } | null }

/** „Jednak jest w paczce” przy ramce „Brakuje, nie pakuj” (towar w ręku, system go nie przydzielił). */
export async function dolozDoPaczki(drillId: string, orderLineId: string) {
  const ctx = await requirePermission('pakowanie.stanowisko')
  return bezpiecznie(() => dolozBrakDoPaczki(ctx.db, { drillId: String(drillId), orderLineId: String(orderLineId), userId: ctx.user.id }), ctx.db)
}

/**
 * „Przejmij zamówienie” po potwierdzeniu „Pakuje je X od 15:28. Przejąć?”. `drillId` = okno z pytania: gdy
 * w międzyczasie przejął ktoś inny, wraca nowa blokada z nowym pytaniem. Bez uprawnienia `pakowanie.przejecie` zwykła
 * blokada (serwer sprawdza uprawnienie sam, ukrycie przycisku to tylko wygoda).
 */
export async function przejmijZamowienie(orderId: string, printId: string | null, drillId: string): Promise<WynikAkcji> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  const okno = typeof drillId === 'string' && /^[a-z0-9]{1,40}$/i.test(drillId) ? drillId : null
  return wynik(await otworzZSesji(ctx.db, String(orderId ?? ''), printId ? String(printId) : null, kto(ctx), new Date(), { przejmij: okno }))
}

/** Wynik „Towar uzupełniony” dla okna: zdania wyniku i ramka po zmianie (pozycje z rdzenia, jak po „Jednak jest w paczce”). */
export type WynikTowaruStanowiska =
  | { typ: 'wynik'; wynik: RodzajWyniku; wnioski: string[]; pozycje: ZamowienieEkranu['pozycje']; brakujace: ZamowienieEkranu['brakujace'] }
  | { typ: 'czekaj'; od: string }
  | { typ: 'blad'; komunikat: string }

async function poWyniku(ctx: PanelContext, drillId: string, w: { wynik: RodzajWyniku } & Record<string, unknown>): Promise<WynikTowaruStanowiska> {
  const okno = await ctx.db.packDrill.findUnique({ where: { id: drillId }, select: { orderId: true } })
  const [z] = okno ? await wczytajZamowienia(ctx.db, [okno.orderId]) : []
  return { typ: 'wynik', wynik: w.wynik, wnioski: wnioskiTowaru(w), pozycje: z?.pozycje ?? [], brakujace: z?.brakujace ?? [] }
}

/**
 * „Towar uzupełniony” w ramce „Brakuje, nie pakuj”: stan brakujących pozycji odświeżony ze źródła stanów i, gdy
 * pozwala, to samo co „Jednak jest w paczce” (lib/stanowisko/towar-uzupelniony.ts). Stan z wFirmy czyta worker:
 * wtedy `czekaj` i okno pyta o wynik (`wynikTowaruUzupelnionego`). Uprawnienie jak „Jednak jest w paczce”.
 */
export async function towarUzupelnionyNaStanowisku(drillId: string): Promise<WynikTowaruStanowiska> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  const id = String(drillId ?? '')
  const r = await zlecTowarNaStanowisku(ctx.db, { drillId: id, userId: ctx.user.id })
  if (r.typ === 'blad') return r
  if (r.typ === 'wynik') return poWyniku(ctx, id, r.wynik as unknown as { wynik: RodzajWyniku } & Record<string, unknown>)
  return { typ: 'czekaj', od: r.od }
}

/** Okno pyta o wynik zlecenia z chwili `od` (co kilka sekund, do kilku minut). */
export async function wynikTowaruUzupelnionego(drillId: string, od: string): Promise<WynikTowaruStanowiska> {
  const ctx = await requirePermission('pakowanie.stanowisko')
  const id = String(drillId ?? '')
  const r = await wynikNaStanowisku(ctx.db, { drillId: id, od: String(od ?? '') })
  if (r.wynik) return poWyniku(ctx, id, r.wynik as unknown as { wynik: RodzajWyniku } & Record<string, unknown>)
  if (r.koniec) return { typ: 'blad', komunikat: 'Sprawdzenie nie dało wyniku. Kliknij „Towar uzupełniony” jeszcze raz.' }
  return { typ: 'czekaj', od: String(od) }
}
