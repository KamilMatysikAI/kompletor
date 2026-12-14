// Wykonanie przycisku z sekcji „Co dalej”. Woła akcja serwera karty zamówienia (akcje-praca.ts) i testy.
// Kolejność: zamówienie firmy (RLS) → obie bramki trybu PRACA (wyłącznik instancji + tryb konta), także przy ręcznym
// wywołaniu → przycisk dostępny wg `dostepnePrzejscia` (status, przewoźnik, uprawnienia) → funkcja rdzenia z
// `actorId: user:<id>`. Rdzeń sprawdza warunki jeszcze raz pod blokadą zamówienia. Powtórka (podwójne kliknięcie,
// ponowione żądanie) nic nie zmienia. Nic nie idzie do wFirmy ani przewoźnika: zmienia się status w Kompletorze.
// „Wysłane” z numerem nadania zapisuje paczkę nadaną poza Kompletorem jako przesyłkę zamówienia (lib/wysylka/reczna.ts)
// w tej samej transakcji co zmianę statusu; numer idzie stamtąd do kanału i do maila „Wysłane”, jak numer z modułu.
import type { Carrier, PrismaClient } from '@prisma/client'
import { cancelPicking, finishPicking, finishWithoutShipping, markReceived, markShipped, moveOrderInTx, readyForDispatch, startPicking } from '@/lib/rdzen/przejscia'
import { runTx } from '@/lib/rdzen/stan'
import { przewoznikRecznej, zapiszReczna, ZLY_PRZEWOZNIK } from '@/lib/wysylka/reczna'
import { PackError, packOrder, shipWithoutInvoice } from '@/lib/rdzen/rozchod'
import { TransitionError } from '@/lib/rdzen/statusy'
import { cancelOrder, isPaid, resolveClarification } from '@/lib/rdzen/zamowienia'
import { oplacZPrzywroceniem } from '@/lib/karta/platnosci'
import { PakujMimoError, pakujMimoFakturyBl } from '@/lib/rdzen/faktura-bl'
import { flagsOf } from '@/lib/rdzen/rezerwacja'
import { pozostaloDoZwrotu, przyjmijZwrotPoAnulowaniu, ReturnError } from '@/lib/rdzen/zwroty'
import { faktyEkranu, przewoznicyFirmy, wczytajZamowienieEkranu, zamowienieEkranu } from './dane'
import { type AkcjaPracy, celAkcji, dostepnePrzejscia, isAkcjaPracy, numerNadania } from './przejscia-ekran'
import { kontoZamowienia, pracaDostepna } from './wlacznik'

type Db = PrismaClient

export interface ZlecenieAkcji {
  orderId: string
  akcja: string
  userId: string
  uprawnienia: ReadonlySet<string>
  /** „Wysłane”: numer nadania paczki nadanej poza Kompletorem (opcjonalny): przesyłka ręczna zamówienia. */
  nadanie?: unknown
  /** „Wyjaśnione” z dołożonym towarem: przewoźnik z reguł firmy. */
  przewoznik?: unknown
  /** „Wysłane” z numerem: przewoźnik, którym paczka faktycznie wyszła (opcjonalny; pusty = nieznany, mail bez linku). */
  przewoznikNadania?: unknown
  /** „Wysłane” z numerem, który ma już inne zamówienie: potwierdzenie, że to wspólna paczka. */
  wspolnaPaczka?: unknown
}

export type WynikAkcji = { blad: string | null; zmiana: boolean }

const WYLACZONE = 'Zmiana statusu z karty działa tylko dla kont w trybie PRACA na instancji z włączonymi ekranami trybu PRACA.'

export async function wykonajPrzejscie(db: Db, z: ZlecenieAkcji, env: Record<string, string | undefined> = process.env): Promise<WynikAkcji> {
  const o = await wczytajZamowienieEkranu(db, String(z.orderId ?? ''))
  if (!o) return { blad: 'Nie ma takiego zamówienia.', zmiana: false }
  let dostepna: boolean
  try {
    dostepna = pracaDostepna(await kontoZamowienia(db, o, env), env)
  } catch {
    return { blad: 'Zła wartość EKRANY_PRACA na tej instancji: zmiana statusu wyłączona.', zmiana: false }
  }
  if (!dostepna) return { blad: WYLACZONE, zmiana: false }
  if (!isAkcjaPracy(z.akcja)) return { blad: 'Nieznana akcja.', zmiana: false }
  const akcja: AkcjaPracy = z.akcja

  const zam = zamowienieEkranu(o)
  if (juzZrobione(akcja, o)) return { blad: null, zmiana: false } // podwójne kliknięcie albo ponowione żądanie
  if (akcja === 'zwrot_na_stan' && o.status === 'ANULOWANE' && !(await pozostaloDoZwrotu(db, o.id)).length) return { blad: null, zmiana: false }
  const p = dostepnePrzejscia(zam, await faktyEkranu(db, o), z.uprawnienia).find((x) => x.akcja === akcja)
  if (!p) return { blad: 'Ta akcja nie pasuje do obecnego stanu zamówienia: odśwież kartę.', zmiana: false }
  if (p.powod) return { blad: p.powod, zmiana: false }

  const ctx = { actorId: `user:${z.userId}` }
  let nadanie: string | null = null
  if (akcja === 'wyslane') {
    const n = numerNadania(z.nadanie)
    if (n === false) return { blad: 'Numer nadania: same litery, cyfry i myślnik, od 4 do 40 znaków (albo zostaw puste).', zmiana: false }
    nadanie = n
  }
  // przewoźnik paczki jak w bloku „Przesyłka” (bez „Allegro”; przy „Wysyłam z Allegro” wybór wymagany); BRAK = nie
  // wybrano albo inny: do kanału idzie wtedy przewoźnik zamówienia, a do maila sam numer
  let przewoznikNadania: Carrier | null = null
  if (akcja === 'wyslane' && nadanie) {
    const wybrany = await przewoznikRecznej(db, o, z.przewoznikNadania)
    if ('powod' in wybrany) return { blad: wybrany.powod === ZLY_PRZEWOZNIK ? 'Przewoźnik paczki: wybierz z listy albo „nie wiem albo inny”.' : wybrany.powod, zmiana: false }
    przewoznikNadania = wybrany.carrier
  }
  let carrier: Carrier | null = null
  if (akcja === 'wyjasnione' && p.wyborPrzewoznika) {
    const wybrany = (await przewoznicyFirmy(db, o.channel)).find((x) => x.carrier === z.przewoznik)
    if (!wybrany) return { blad: 'W zamówieniu jest towar do wysłania: wybierz przewoźnika z listy.', zmiana: false }
    carrier = wybrany.carrier
  }

  try {
    switch (akcja) {
      case 'oplacone': {
        // ta sama droga co przycisk karty: termin może minąć między odczytem a blokadą i wtedy płatność przywraca
        // anulowane za brak wpłaty (osłona faktury, zlecenie otwarcia w sklepie). Bramka online: przycisk ma
        // powód z `dostepnePrzejscia`, a `oplacZPrzywroceniem` bez wpłaty odmawia jeszcze raz pod blokadą zamówienia
        const r = await db.order.findUniqueOrThrow({ where: { id: o.id }, select: { id: true, channel: true, channelAccountId: true, externalId: true, status: true, cancelReason: true } })
        const w = await oplacZPrzywroceniem(db, r, ctx.actorId)
        if (w.blad) return { blad: w.blad, zmiana: false }
        break
      }
      case 'anuluj':
        await cancelOrder(db, o.id, ctx)
        break
      case 'zbieranie':
        await startPicking(db, o.id, ctx)
        break
      case 'spakuj':
        await packOrder(db, o.id, ctx)
        break
      case 'zebrane':
        await finishPicking(db, o.id, ctx)
        break
      case 'przerwij':
        await cancelPicking(db, o.id, ctx)
        break
      case 'wydanie':
        await readyForDispatch(db, o.id, ctx)
        break
      case 'odebrane_bez_wysylki':
        await finishWithoutShipping(db, o.id, ctx)
        break
      case 'bez_faktury':
        await shipWithoutInvoice(db, o.id, ctx)
        break
      case 'wyslane':
        if (!nadanie) {
          await markShipped(db, o.id, ctx)
          break
        }
        // przesyłka ręczna i „Wysłane” razem albo wcale; kolejność blokad jak przy edycji: przesyłka, potem zamówienie
        await runTx(db, async (tx) => {
          const r = await zapiszReczna(tx, { orderId: o.id, numer: nadanie!, carrier: przewoznikNadania ?? 'BRAK', userId: z.userId, wspolnaPaczka: z.wspolnaPaczka === 'on' || z.wspolnaPaczka === '1' || z.wspolnaPaczka === true })
          if (r.wynik === 'POTWIERDZ') throw new TransitionError(`${r.powod} Przy „Wysłane” zaznacz „Wspólna paczka z innym zamówieniem”.`)
          if (r.wynik === 'ODMOWA') throw new TransitionError(r.powod)
          await moveOrderInTx(tx, o.id, 'WYSLANE', { ...ctx, trackingNo: nadanie!, ...(przewoznikNadania && przewoznikNadania !== 'BRAK' ? { trackingCarrier: przewoznikNadania } : {}) })
        })
        break
      case 'odebrane':
        await markReceived(db, o.id, ctx)
        break
      case 'wyjasnione':
        await resolveClarification(db, o.id, { ...ctx, carrier })
        break
      case 'zwrot_na_stan':
        await przyjmijZwrotPoAnulowaniu(db, o.id, ctx)
        break
      case 'pakuj_mimo_faktury_bl':
        await pakujMimoFakturyBl(db, o.id, ctx)
        break
    }
  } catch (e) {
    if (e instanceof ReturnError) {
      // dwa kliknięcia naraz: drugie odbiło się o limit zwrotu, a pierwsze już przyjęło całość
      if (akcja === 'zwrot_na_stan' && !(await pozostaloDoZwrotu(db, o.id)).length) return { blad: null, zmiana: false }
      return { blad: e.message, zmiana: false }
    }
    if (!(e instanceof TransitionError || e instanceof PackError || e instanceof PakujMimoError)) throw e
    // dwa kliknięcia naraz: drugie czekało na blokadę zamówienia, a pierwsze już zrobiło swoje (packOrder nie wraca bez zmian jak moveOrder)
    const teraz = await wczytajZamowienieEkranu(db, o.id)
    if (teraz && juzZrobione(akcja, teraz)) return { blad: null, zmiana: false }
    // ktoś inny zmienił stan w międzyczasie: komunikat bez nazw statusów z kodu
    if (teraz && teraz.status !== o.status) return { blad: 'Ta akcja nie pasuje do obecnego stanu zamówienia: odśwież kartę.', zmiana: false }
    return { blad: e.message, zmiana: false }
  }
  return { blad: null, zmiana: true }
}

/** Stan po akcji już jest: drugi klik nic nie robi i nie pokazuje błędu. */
function juzZrobione(akcja: AkcjaPracy, o: { status: string; carrier: Carrier | null; paymentState: Parameters<typeof isPaid>[0]; pendingAction: string | null; flags?: unknown }): boolean {
  if (akcja === 'oplacone') return isPaid(o.paymentState)
  if (akcja === 'anuluj') return o.status === 'ANULOWANE' || !!o.pendingAction?.startsWith('CANCEL')
  if (akcja === 'wyjasnione') return o.status !== 'DO_WYJASNIENIA'
  if (akcja === 'pakuj_mimo_faktury_bl') return !!flagsOf({ flags: (o.flags ?? null) as Parameters<typeof flagsOf>[0]['flags'] }).pakujMimoFakturyBl
  return o.status === celAkcji(akcja, o)
}
