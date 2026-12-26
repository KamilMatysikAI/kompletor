// Produkty → przycisk „Wgraj pliki do druku” (także odnośnik „Wgraj wiele plików” w sekcji „Pliki do druku” na karcie
// produktu): masowe wgrywanie PDF-ów, nazwa pliku = SKU produktu (gdy nie pasuje, EAN). Bez pozycji w menu. Ekran widzi
// osoba z uprawnieniem `produkty.dodawanie` (jak wgrywanie pliku na karcie produktu).
import Link from 'next/link'
import { PLIK_DRUKU_POLICY } from '@/lib/files/upload-guard'
import { requirePermission } from '@/lib/panel/kontekst'
import { listaRodzajow } from '@/lib/produkty/pliki-druku'
import { MAX_BAJTOW_PACZKI, MAX_PLIKOW_PACZKI } from '@/lib/produkty/pliki-druku-import'
import { WgrajPlikiDruku } from './formularz'

export const metadata = { title: 'Wgraj pliki do druku' }

export default async function ProduktyPlikiDruku() {
  const ctx = await requirePermission('produkty.dodawanie')
  const rodzaje = await listaRodzajow(ctx.db)
  const ustawienia = ctx.permissions.has('ustawienia')
  const maxMb = Math.round(PLIK_DRUKU_POLICY.maxBytes / 1024 / 1024)
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Wgraj pliki do druku</h1>
          <div className="sub">
            <Link href="/produkty">← Produkty</Link> · wiele plików PDF naraz, każdy trafia do produktu o tym samym SKU
          </div>
        </div>
      </header>

      <section className="card" aria-labelledby="h-wgraj">
        <div className="card-head">
          <h2 id="h-wgraj">Wgrywanie</h2>
          <span className="muted small">PDF do {maxMb} MB na plik</span>
        </div>
        <ul className="small" style={{ marginTop: 0 }}>
          <li>
            Nazwij pliki numerem SKU produktu, np. <span className="mono">AB-123.pdf</span>. Gdy nazwa nie pasuje do SKU, szukamy po kodzie EAN. Wielkość liter nie ma znaczenia.
          </li>
          <li>Wszystkie wybrane pliki dostają ten sam rodzaj (np. etykieta). Inny rodzaj wgraj osobno.</li>
          <li>Produkt ma już plik tego rodzaju: nowy go zastępuje, a poprzedni trafia do archiwum. Ten sam komplet wgrany drugi raz tylko podmieni pliki.</li>
          <li>Plik bez pasującego produktu albo pasujący do kilku produktów jest pominięty i opisany w raporcie; pozostałe się zapisują.</li>
        </ul>
        {rodzaje.length ? (
          <WgrajPlikiDruku rodzaje={rodzaje.map((r) => ({ id: r.id, nazwa: r.name }))} maxBajtowPliku={PLIK_DRUKU_POLICY.maxBytes} maxPlikowPaczki={MAX_PLIKOW_PACZKI} maxBajtowPaczki={MAX_BAJTOW_PACZKI} />
        ) : (
          <p className="small muted" style={{ margin: 0 }} data-bez-rodzajow="">
            Firma nie ma jeszcze rodzajów plików do druku (np. etykieta, instrukcja).{' '}
            {ustawienia ? (
              <>
                Dodasz je w <Link className="w-zdaniu" href="/ustawienia/pliki-druku">Ustawienia → Wysyłka i druk → Pliki do druku</Link>.
              </>
            ) : (
              'Poproś właściciela konta o dodanie rodzajów plików w Ustawieniach.'
            )}
          </p>
        )}
      </section>
    </>
  )
}
