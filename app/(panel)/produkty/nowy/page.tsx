// Produkty i stany → Dodaj produkt. Formularz produktu od zera: nazwa, SKU, EAN, ceny, VAT,
// stan początkowy, jednostka, lokalizacja, waga, wymiary, opis, zdjęcia, rodzaj (ze stanem / bez stanu / zestaw).
// „Pobierz z…” (oferta sklepu, kopia BaseLinkera) tylko wypełnia pola i jest widoczne wyłącznie, gdy firma
// ma daną integrację; błąd integracji nie blokuje formularza. Ekran nie publikuje na kanałach.
// Tylko z uprawnieniem `produkty.dodawanie`.
import Link from 'next/link'
import { programFaktur } from '@/lib/dokumenty/ustawienia'
import { FAKTUROWNIA_KEY, parseUstawieniaFakturowni } from '@/lib/fakturownia/ustawienia'
import { fakturowniaDoImportu } from '@/lib/konfiguracja'
import { requirePermission } from '@/lib/panel/kontekst'
import { firmaMaWfirme } from '@/lib/kanaly/firma'
import { maDostawceAi } from '@/lib/produkty/ai-opis'
import { podgladTowaruFakturowni } from '@/lib/produkty/podglad-fakturowni'
import { blPoId, dostepneZrodla, ofertaPoId, zBl, zOferty, type Propozycja, type Zrodla } from '@/lib/produkty/zrodla'
import { pobierzDane } from './akcje'
import { FormularzProduktu, type DomyslneProduktu, type OpcjaSkladnika } from './formularz'

export const metadata = { title: 'Dodaj produkt' }

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> }
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

const money = (n: number | null) => (n === null ? '—' : `${n.toFixed(2).replace('.', ',')} zł`)

export default async function DodajProdukt({ searchParams }: Props) {
  const ctx = await requirePermission('produkty.dodawanie')
  const sp = await searchParams
  const z = one(sp.z) ?? ''
  const [zrodla, hasWfirma, ai, firma] = await Promise.all([
    dostepneZrodla(ctx.db), firmaMaWfirme(ctx.db).catch(() => false), maDostawceAi(ctx.db),
    ctx.db.organization.findFirst({ select: { settings: true } }),
  ])
  const maFakturownie = !hasWfirma && programFaktur(firma?.settings) === FAKTUROWNIA_KEY && !!parseUstawieniaFakturowni(firma?.settings).magazynId
  // oferta sklepu / BaseLinker: lista dopasowań albo jedno wybrane
  const q = (one(sp.q) ?? '').trim().slice(0, 64)
  const ref = one(sp.ref) ?? ''
  let propozycje: Propozycja[] = []
  let wybrana: Propozycja | null = null
  let zFakturowni: DomyslneProduktu | undefined
  let istniejacyId: string | undefined
  let bladZrodla: string | null = null
  try {
    if (z === 'oferta') wybrana = ref ? await ofertaPoId(ctx.db, ref) : null
    if (z === 'bl') wybrana = ref ? await blPoId(ctx.db, ref) : null
    if (!wybrana && q && z === 'oferta') propozycje = await zOferty(ctx.db, q)
    if (!wybrana && q && z === 'bl') propozycje = await zBl(ctx.db, q)
    if (!wybrana && propozycje.length === 1 && !propozycje[0]!.productId) wybrana = propozycje[0]!
    if (z === 'fakturownia' && q) {
      const istniejacy = await ctx.db.product.findFirst({ where: { sku: { equals: q, mode: 'insensitive' } }, select: { id: true } })
      if (istniejacy) istniejacyId = istniejacy.id
      else if (!maFakturownie) bladZrodla = 'Pobieranie wymaga wyboru Fakturowni i jej magazynu w ustawieniach dokumentów sprzedaży.'
      else {
        const zrodlo = await fakturowniaDoImportu(ctx.db, { env: process.env, envFallback: false })
        if (zrodlo) {
          const wynik = await podgladTowaruFakturowni(zrodlo, q)
          bladZrodla = wynik.error ?? null
          zFakturowni = wynik.produkt
        } else bladZrodla = 'Brak ustawionego magazynu Fakturowni.'
      }
    }
  } catch {
    bladZrodla = 'Nie udało się odczytać danych źródła. Wpisz dane ręcznie.'
  }
  const skladniki: OpcjaSkladnika[] = (
    await ctx.db.product.findMany({ where: { kind: 'STOCKED', active: true }, select: { id: true, title: true, sku: true, unit: true }, orderBy: { title: 'asc' }, take: 1000 })
  ).map((p) => ({ id: p.id, label: `${p.title} (${p.sku})`, unit: p.unit as 'SZT' | 'KG' }))
  const d: DomyslneProduktu = zFakturowni ?? (wybrana
    ? {
        sku: wybrana.sku ?? q,
        nazwa: wybrana.title ?? '',
        ean: wybrana.ean ?? '',
        cena: wybrana.priceGross === null ? '' : wybrana.priceGross.toFixed(2).replace('.', ','),
        vat: wybrana.vatRate ?? '',
        stan: wybrana.stan === null ? '0' : String(wybrana.stan),
      }
    : { sku: q || undefined })
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Dodaj produkt</h1>
          <div className="sub">
            Wpisz dane produktu.
            {zrodla.oferta || zrodla.bl || maFakturownie ? ' Jeśli produkt już jest gdzie indziej, możesz pobrać i sprawdzić dane przed zapisem.' : ''}
          </div>
        </div>
      </header>

      <PasekZrodel zrodla={zrodla} fakturownia={maFakturownie} q={q} />
      {bladZrodla && (
        <div className="banner amber" role="status">
          <div>{bladZrodla}</div>
        </div>
      )}
      {!wybrana && propozycje.length > 0 && <ListaPropozycji propozycje={propozycje} z={z} q={q} />}
      {!wybrana && q && (z === 'oferta' || z === 'bl') && propozycje.length === 0 && !bladZrodla && (
        <div className="banner amber" role="status">
          <div>
            {z === 'oferta' ? 'Nie ma oferty sklepu' : 'Nie ma produktu w kopii BaseLinkera'} o SKU albo EAN „{q}” (z ostatniego pobrania). Wpisz dane ręcznie niżej.
          </div>
        </div>
      )}
      {wybrana?.productId && (
        <div className="banner blue" role="status">
          <div>
            To {wybrana.typ === 'KANAL' ? 'oferta' : 'produkt BaseLinkera'} jest już powiązane z produktem: <Link href={`/produkty/${wybrana.productId}`}>przejdź do produktu</Link>.
          </div>
        </div>
      )}
      {istniejacyId && <div className="banner blue" role="status">Produkt o tym SKU jest już w katalogu. <Link href={`/produkty/${istniejacyId}`}>Przejdź do produktu</Link>.</div>}
      {zFakturowni?.stan === '' && <div className="banner amber" role="status">Fakturownia nie zwróciła poprawnej ilości. Sprawdź stan i wpisz go w formularzu.</div>}

      <FormularzProduktu
        key={zFakturowni ? `fakturownia-${zFakturowni.sku}` : wybrana?.ref ?? 'reczny'}
        d={d}
        hasWfirma={hasWfirma}
        ai={ai}
        skladniki={skladniki}
        zrodlo={wybrana && !wybrana.productId ? { typ: wybrana.typ, ref: wybrana.ref, opis: wybrana.opis } : null}
        zFakturowni={!!zFakturowni}
      />

      <p className="muted small pr-mt">
        Produkt bez stanu (e-book, usługa) trafia też na listę <Link href="/produkty/bez-stanu">produktów bez stanu</Link>, żeby oferta z tym SKU łączyła się z nim przy imporcie. Ten
        ekran nie publikuje produktu na kanałach sprzedaży.
      </p>
    </>
  )
}

function PasekZrodel({ zrodla, fakturownia, q }: { zrodla: Zrodla; fakturownia: boolean; q: string }) {
  if (!zrodla.oferta && !zrodla.bl && !fakturownia) return null
  return (
    <section className="card" aria-labelledby="h-zrodla">
      <div className="card-head">
        <h2 id="h-zrodla">Pobierz dane (opcjonalnie)</h2>
        <span className="muted small">Wypełnia pola formularza; resztę wpiszesz sam</span>
      </div>
      <form action={pobierzDane} className="np-sku">
        <div className="field">
          <label htmlFor="np-q">{zrodla.oferta || zrodla.bl ? 'SKU albo EAN' : 'SKU'}</label>
          <input className="input mono" id="np-q" name="q" defaultValue={q} maxLength={64} required autoComplete="off" />
        </div>
        {zrodla.oferta && (
          <button className="btn" type="submit" name="z" value="oferta">
            Pobierz z oferty sklepu
          </button>
        )}
        {zrodla.bl && (
          <button className="btn" type="submit" name="z" value="bl">
            Pobierz z BaseLinkera
          </button>
        )}
        {fakturownia && <button className="btn" type="submit" name="z" value="fakturownia">Pobierz z Fakturowni po SKU</button>}
      </form>
    </section>
  )
}

function ListaPropozycji({ propozycje, z, q }: { propozycje: Propozycja[]; z: string; q: string }) {
  return (
    <section className="card" aria-labelledby="h-prop">
      <h2 id="h-prop">Znalezione dla „{q}”</h2>
      <ul className="plain">
        {propozycje.map((p) => (
          <li key={p.ref}>
            {p.productId ? (
              <>
                {p.title ?? p.sku} <span className="muted small">({p.opis})</span> · już powiązane: <Link href={`/produkty/${p.productId}`}>produkt</Link>
              </>
            ) : (
              <>
                <Link href={`/produkty/nowy?z=${z}&q=${encodeURIComponent(q)}&ref=${encodeURIComponent(p.ref)}`}>{p.title ?? p.sku ?? p.ref}</Link> <span className="muted small">({p.opis}{p.priceGross !== null ? `, ${money(p.priceGross)} brutto` : ''})</span>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
