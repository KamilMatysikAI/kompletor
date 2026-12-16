// Treść faktury (FS) albo paragonu (PA) w Fakturowni z pozycji dokumentu Kompletora (lib/dokumenty/pozycje.ts:
// jednostka dokumentu szt./kg, wartość linii brutto w groszach) i kontrahenta. Czysta funkcja, bez sieci.
//
// Reguły z produkcji (app/documents.py, app/order_workflow.py):
//   - faktura, gdy klient jej chce albo nabywca ma aktywny numer VAT UE (VIES); inaczej paragon bez fiskalizacji;
//   - `oid` = referencja próby hosta z `oid_unique: yes`: Fakturownia odrzuci drugi dokument z tym samym `oid`, a
//     po niejasnym wyniku dokument odszukuje się po `oid`;
//   - towar z jednoznacznym kodem w Fakturowni idzie z `product_id` i magazynem: dokument rozlicza stan; usługi
//     (wysyłka, e-book) bez magazynu;
//   - KSeF (`gov_save_and_send`) tylko dla faktury z polskim NIP-em nabywcy albo numerem VAT UE potwierdzonym w VIES;
//     pozostałe zostają w Fakturowni bez zlecenia wysyłki;
//   - nabywca z VAT UE potwierdzonym w VIES: stawka 0 (jak produkcja);
//   - kwoty brutto linii zachowane (`calculating_strategy: keep_gross`).
import type { LiniaDokumentu } from '../dokumenty/pozycje'
import { normalizujSku } from './ustawienia'

export interface KontrahentDokumentu {
  name: string
  nip?: string
  street: string
  zip: string
  city: string
  country?: string
}

export interface WejscieDokumentu {
  /** Referencja próby (`<orderId>/<paczka>/<próba>`), w Fakturowni `oid`. */
  oid: string
  orderId: string
  linie: readonly LiniaDokumentu[]
  kontrahent: KontrahentDokumentu
  chceFakture: boolean
  /** Numer VAT UE nabywcy potwierdzony w VIES. */
  vatUe: boolean
  magazynId: number
  /** Kod towaru → id towaru Fakturowni (jednoznaczne kody). */
  towary: ReadonlyMap<string, number>
  wysylka?: { id: number; nazwa: string }
  /** `cod` (pobranie) albo `transfer`. */
  platnosc: string
  zaplaconoGr: number
  dataWplaty?: string
  waluta?: string
  /** Data wystawienia RRRR-MM-DD (czas Warszawy). */
  data: string
}

export interface TrescDokumentu {
  body: { invoice: Record<string, unknown>; gov_save_and_send?: true }
  rodzaj: 'vat' | 'receipt'
  doKsef: boolean
  bruttoGr: number
}

export class BladTresci extends Error {}

const STAWKI = new Set(['23', '8', '5', '0', 'zw'])
const zl = (gr: number) => (gr / 100).toFixed(2)

/** NIP polskiego nabywcy (10 cyfr, opcjonalnie z „PL”); kraj pusty liczy się jak PL. */
export function polskiNip(nip: string | undefined, kraj: string | undefined): boolean {
  const n = (nip ?? '').replace(/[\s-]/g, '').toUpperCase()
  return (!kraj || kraj.toUpperCase() === 'PL') && /^(PL)?\d{10}$/.test(n)
}

export function zlozDokumentFakturowni(w: WejscieDokumentu): TrescDokumentu {
  if (!w.linie.length) throw new BladTresci('Dokument bez pozycji')
  const waluta = w.waluta ?? 'PLN'
  const rodzaj: 'vat' | 'receipt' = w.chceFakture || w.vatUe || waluta !== 'PLN' ? 'vat' : 'receipt'
  const kraj = (w.kontrahent.country ?? 'PL').toUpperCase()
  const nip = (w.kontrahent.nip ?? '').replace(/[\s-]/g, '').toUpperCase()
  const doKsef = rodzaj === 'vat' && (polskiNip(nip, kraj) || w.vatUe)
  if (rodzaj === 'vat' && !w.kontrahent.name.trim()) throw new BladTresci('Faktura bez nazwy nabywcy')

  let bruttoGr = 0
  let towarZMagazynu = false
  const positions = w.linie.map((l) => {
    const tax = w.vatUe ? '0' : l.stawkaVat.toLowerCase()
    if (!STAWKI.has(tax)) throw new BladTresci(`Stawka VAT „${l.stawkaVat}” wymaga decyzji księgowej (pozycja ${l.sku ?? l.nazwa})`)
    const wysylka = l.wysylka ? w.wysylka : undefined
    const nazwa = wysylka?.nazwa ?? l.nazwa
    if (!nazwa.trim()) throw new BladTresci('Pozycja bez nazwy')
    bruttoGr += l.bruttoGr
    const towar = !l.usluga && !l.wysylka && l.sku ? w.towary.get(normalizujSku(l.sku)) : undefined
    if (towar) towarZMagazynu = true
    const productId = towar ?? wysylka?.id
    return {
      ...(productId ? { product_id: productId } : {}),
      name: nazwa,
      quantity: String(Math.round(l.ilosc * 1000) / 1000),
      quantity_unit: l.jednostka,
      tax,
      total_price_gross: zl(l.bruttoGr),
    }
  })
  if (bruttoGr <= 0) throw new BladTresci('Kwota dokumentu musi być dodatnia')
  const zaplacono = w.zaplaconoGr
  if (!Number.isSafeInteger(zaplacono) || zaplacono < 0 || zaplacono > bruttoGr || (w.platnosc === 'cod' && zaplacono)) throw new BladTresci('Kwota wpłat nie odpowiada zamówieniu')
  if (zaplacono && !/^\d{4}-\d{2}-\d{2}$/.test(w.dataWplaty ?? '')) throw new BladTresci('Brak potwierdzonej daty wpłaty')
  const invoice: Record<string, unknown> = {
    kind: rodzaj,
    oid: w.oid,
    oid_unique: 'yes',
    currency: waluta,
    issue_date: w.data,
    sell_date: w.data,
    internal_note: `Zamówienie Kompletora: ${w.orderId}`,
    warehouse_id: w.magazynId,
    exclude_from_stock_level: !towarZMagazynu,
    payment_type: w.platnosc === 'cod' ? 'cod' : 'transfer',
    payment_to_kind: 'off',
    paid: zl(zaplacono),
    status: zaplacono === bruttoGr ? 'paid' : zaplacono ? 'partial' : 'issued',
    ...(zaplacono ? { paid_date: w.dataWplaty } : {}),
    buyer_name: w.kontrahent.name,
    buyer_company: doKsef || !!nip,
    buyer_tax_no: nip,
    buyer_street: w.kontrahent.street,
    buyer_post_code: w.kontrahent.zip,
    buyer_city: w.kontrahent.city,
    buyer_country: kraj,
    positions,
    calculating_strategy: { position: 'keep_gross', sum: 'keep_gross', invoice_form_price_kind: 'gross' },
  }
  return { body: { invoice, ...(doKsef ? { gov_save_and_send: true as const } : {}) }, rodzaj, doKsef, bruttoGr }
}

// ─── VIES ────────────────────────────────────────────────────────────────────

export const KRAJE_VAT_UE = new Set(['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'EL', 'ES', 'FI', 'FR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PT', 'RO', 'SE', 'SI', 'SK', 'XI'])

/** Numer do sprawdzenia w VIES (kraj UE poza PL, numer bez prefiksu kraju) albo null. */
export function numerVies(nip: string | undefined, kraj: string | undefined): { kraj: string; numer: string } | null {
  const k0 = (kraj ?? '').toUpperCase()
  const k = k0 === 'GR' ? 'EL' : k0
  const n = (nip ?? '').replace(/[^0-9A-Za-z+*]/g, '').toUpperCase()
  if (!KRAJE_VAT_UE.has(k) || !n) return null
  const numer = n.startsWith(k) ? n.slice(k.length) : n
  // HU: VIES zna tylko 8 cyfr, reszta (np. -2-13) to kod podatnika i urzędu.
  return { kraj: k, numer: k === 'HU' && /^[0-9]{11}$/.test(numer) ? numer.slice(0, 8) : numer }
}

export class BladVies extends Error {}

/** Aktywny numer VAT UE w VIES (REST Komisji Europejskiej). Niedostępny VIES = BladVies (ponowić później). */
export async function viesAktywny(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>, kraj: string, numer: string): Promise<boolean> {
  let res: Response
  try {
    res = await fetchImpl(`https://ec.europa.eu/taxation_customs/vies/rest-api/ms/${encodeURIComponent(kraj)}/vat/${encodeURIComponent(numer)}`, { redirect: 'error' })
  } catch {
    throw new BladVies('VIES niedostępny (sieć)')
  }
  const j = res.ok ? ((await res.json().catch(() => null)) as Record<string, unknown> | null) : null
  const wynik = j?.['userError']
  if (wynik !== 'VALID' && wynik !== 'INVALID') throw new BladVies('VIES niedostępny')
  return wynik === 'VALID'
}
