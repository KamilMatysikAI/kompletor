// Eksport CSV dla księgowej: zestawienie wystawionych faktur i korekt programu „KSeF bezpośrednio” (przyjętych w KSeF
// i wystawionych poza KSeF dla osób prywatnych) za okres DATY WYSTAWIENIA (miesiąc albo rok z filtra listy), z podziałem
// na stawki VAT (dokument z kilkoma stawkami = kilka wierszy z tym samym numerem). Faktury z wFirmy księgowa ma w wFirmie,
// więc ich tu nie ma.
//
// Kolumny: numer; data wystawienia; rodzaj (VAT/KOR); status (KSeF / poza KSeF); numer KSeF; nabywca; NIP (puste dla
// osoby prywatnej); netto; VAT; brutto; stawka; waluta; uwagi. Separator „;” i przecinek dziesiętny (Excel w polskich
// ustawieniach), UTF-8 z BOM. Pola tekstowe w cudzysłowach, a tekst zaczynający się od =, +, -, @, tabulatora albo
// powrotu karetki dostaje apostrof (bez formuł po otwarciu w arkuszu, CSV injection).
//
// Kwoty z treści dokumentu złożonej z bazy tak jak PDF (`trescDokumentuKsef`); gdy suma brutto różni się od kwoty
// zamrożonej przy wystawieniu (dane zmieniły się później) albo treść się nie składa (dane klienta usunięte), wiersz ma
// kwoty z chwili wystawienia bez podziału na stawki i uwagę. Dane nabywcy tylko w pliku: żadnych logów serwera z ich
// treścią, jeden wpis w dzienniku podglądów (liczba dokumentów i identyfikatory zamówień, bez danych osobowych).
import type { Prisma, PrismaClient } from '@prisma/client'
import { PODGLAD_AUDIT } from '../klienci/odczyt'
import { sumaStawki } from '../ksef/fa3/builder'
import { KOLEJNOSC_STAWEK } from '../ksef/fa3/typy'
import { STATUS_WYSTAWIONA_POZA_KSEF, STATUSY_KSEF_WYSTAWIONE } from '../rdzen/dokument-sprzedazy'
import type { FiltryFaktur } from './lista'
import { trescDokumentuKsef } from './pdf-ksef'

/** Cel wpisu w dzienniku podglądów przy eksporcie CSV. */
export const CEL_FAKTURY_CSV = 'FAKTURY_CSV'
/** Najwięcej dokumentów w jednym pliku (dłuższy okres: eksport po miesiącach). */
export const CSV_MAX_DOKUMENTOW = 2000

export const NAGLOWEK_CSV = ['Numer', 'Data wystawienia', 'Rodzaj', 'Status', 'Numer KSeF', 'Nabywca', 'NIP', 'Netto', 'VAT', 'Brutto', 'Stawka', 'Waluta', 'Uwagi'] as const

export const UWAGA_ROZJAZD = 'dane zmieniły się po wystawieniu: kwoty z chwili wystawienia, bez podziału na stawki'
export const UWAGA_BEZ_TRESCI = 'treść dokumentu nie do odczytu (np. usunięte dane klienta): kwoty z chwili wystawienia'

/** Pole tekstowe CSV: cudzysłowy, podwojony cudzysłów w treści, apostrof przed znakiem formuły, bez znaków nowej linii. */
export function poleTekstowe(v: string | null | undefined): string {
  let t = (v ?? '').replace(/[\r\n]+/g, ' ')
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`
  return `"${t.replace(/"/g, '""')}"`
}

/** Kwota w groszach jako liczba z przecinkiem dziesiętnym (bez separatora tysięcy, bez cudzysłowu). */
export const kwotaCsv = (gr: number): string => `${gr < 0 ? '-' : ''}${Math.floor(Math.abs(gr) / 100)},${String(Math.abs(gr) % 100).padStart(2, '0')}`

const etykietaStawki = (s: string) => (/^\d+$/.test(s) ? `${s}%` : s)

export interface WierszCsv {
  numer: string
  data: string
  rodzaj: 'VAT' | 'KOR'
  status: 'KSeF' | 'poza KSeF'
  ksefNumer: string | null
  nabywca: string
  nip: string | null
  nettoGr: number
  vatGr: number
  bruttoGr: number
  stawka: string
  waluta: string
  uwagi: string
}

export function liniaCsv(w: WierszCsv): string {
  return [
    poleTekstowe(w.numer),
    w.data,
    w.rodzaj,
    poleTekstowe(w.status),
    poleTekstowe(w.ksefNumer),
    poleTekstowe(w.nabywca),
    poleTekstowe(w.nip),
    kwotaCsv(w.nettoGr),
    kwotaCsv(w.vatGr),
    kwotaCsv(w.bruttoGr),
    poleTekstowe(w.stawka),
    poleTekstowe(w.waluta),
    poleTekstowe(w.uwagi),
  ].join(';')
}

/** Zakres dat wystawienia (RRRR-MM-DD, `do` wyłącznie) z roku i miesiąca filtra; null = bez ograniczenia. */
export function zakresWystawienia(f: Pick<FiltryFaktur, 'rok' | 'miesiac'>): { od: string; do: string } | null {
  if (!f.rok) return null
  if (f.miesiac) {
    const nast = f.miesiac === 12 ? `${f.rok + 1}-01-01` : `${f.rok}-${String(f.miesiac + 1).padStart(2, '0')}-01`
    return { od: `${f.rok}-${String(f.miesiac).padStart(2, '0')}-01`, do: nast }
  }
  return { od: `${f.rok}-01-01`, do: `${f.rok + 1}-01-01` }
}

/**
 * Plik CSV (z BOM) i liczba dokumentów. Filtry jak na liście (rok, miesiąc, seria, nabywca, stan); zakładka nie ma
 * znaczenia (faktury i korekty razem, jak w rejestrze sprzedaży). Stan „do wystawienia” i „błąd” = pusty plik.
 */
export async function eksportFakturCsv(db: PrismaClient, f: FiltryFaktur, o: { actorId: string; now?: Date }): Promise<{ csv: string; dokumenty: number; obciete: boolean }> {
  if (!o.actorId.trim()) throw new Error('eksportFakturCsv: brak actorId')
  const naglowek = `﻿${NAGLOWEK_CSV.map((n) => poleTekstowe(n)).join(';')}\r\n`
  const stan = f.stan ?? null
  const zam = f.zamowieniaNabywcy ?? null
  if ((stan && stan !== 'wystawione' && stan !== 'ksef' && stan !== 'poza_ksef') || (zam && !zam.length)) return { csv: naglowek, dokumenty: 0, obciete: false }
  const statusy = stan === 'ksef' ? ['PRZYJETA'] : stan === 'poza_ksef' ? [STATUS_WYSTAWIONA_POZA_KSEF] : [...STATUSY_KSEF_WYSTAWIONE]
  const zakres = zakresWystawienia(f)
  const seria = f.seria?.trim() || null
  const where: Prisma.KsefInvoiceDraftWhereInput = {
    numer: seria ? { startsWith: seria, mode: 'insensitive' } : { not: null },
    dataWystawienia: zakres ? { gte: zakres.od, lt: zakres.do } : { not: null },
    status: { in: statusy },
    ...(zam ? { orderId: { in: zam } } : {}),
  }
  const docs = await db.ksefInvoiceDraft.findMany({ where, orderBy: [{ dataWystawienia: 'asc' }, { rodzaj: 'desc' }, { numer: 'asc' }], take: CSV_MAX_DOKUMENTOW + 1 })
  const obciete = docs.length > CSV_MAX_DOKUMENTOW
  const lista = docs.slice(0, CSV_MAX_DOKUMENTOW)
  const now = o.now ?? new Date()
  const linie: string[] = []
  // po kolei: każdy dokument składa się z bazy (odszyfrowanie nabywcy); błąd jednego nie zatrzymuje reszty
  for (const d of lista) {
    const baza = {
      numer: d.numer!,
      data: d.dataWystawienia!,
      rodzaj: d.rodzaj === 'KOR' ? ('KOR' as const) : ('VAT' as const),
      status: d.status === STATUS_WYSTAWIONA_POZA_KSEF ? ('poza KSeF' as const) : ('KSeF' as const),
      ksefNumer: d.ksefNumer,
    }
    const zamrozone = (nabywca: string, nip: string | null, waluta: string, uwagi: string): WierszCsv => ({ ...baza, nabywca, nip, nettoGr: d.nettoGr, vatGr: d.bruttoGr - d.nettoGr, bruttoGr: d.bruttoGr, stawka: 'różne', waluta, uwagi })
    let t: Awaited<ReturnType<typeof trescDokumentuKsef>> | null = null
    try {
      t = await trescDokumentuKsef(db, { ...d, numer: d.numer!, dataWystawienia: d.dataWystawienia! }, now)
    } catch {
      t = null
    }
    if (!t) {
      linie.push(liniaCsv(zamrozone('', null, 'PLN', UWAGA_BEZ_TRESCI)))
      continue
    }
    const w = t.wejscie
    const nip = w.nabywca.nip?.trim() || null
    const perStawka = new Map<string, number>()
    for (const r of w.wiersze) perStawka.set(r.stawka, (perStawka.get(r.stawka) ?? 0) + r.bruttoGr)
    const sumy = KOLEJNOSC_STAWEK.flatMap((k) => (perStawka.has(k) ? [sumaStawki(k, perStawka.get(k)!)] : []))
    const brutto = sumy.reduce((a, x) => a + x.bruttoGr, 0)
    if (brutto !== d.bruttoGr || !sumy.length) {
      linie.push(liniaCsv(zamrozone(w.nabywca.nazwa, nip, w.waluta || 'PLN', UWAGA_ROZJAZD)))
      continue
    }
    for (const s of sumy) linie.push(liniaCsv({ ...baza, nabywca: w.nabywca.nazwa, nip, nettoGr: s.nettoGr, vatGr: s.vatGr, bruttoGr: s.bruttoGr, stawka: etykietaStawki(s.stawka), waluta: w.waluta || 'PLN', uwagi: '' }))
  }
  if (lista.length) {
    const zamowienia = [...new Set(lista.map((d) => d.orderId))]
    await db.auditLog.create({ data: { entity: PODGLAD_AUDIT, entityId: 'faktury-csv', actorId: o.actorId, after: { cel: CEL_FAKTURY_CSV, zakres: 'PELNY', dokumenty: lista.length, zamowienia } } })
  }
  return { csv: naglowek + linie.map((l) => `${l}\r\n`).join(''), dokumenty: lista.length, obciete }
}
