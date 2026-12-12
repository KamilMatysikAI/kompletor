import { indeksTowarow, naJednostkeBazowa, stanyZMagazynu } from '../fakturownia/katalog'
import { identyfikatorFakturowni, normalizujSku } from '../fakturownia/ustawienia'
import { jednostkaTowaruFakturowni, wycofanyTowarFakturowni, type ZrodloKataloguFakturowni } from '../import/fakturownia'
import { checkEan, checkSku } from './walidacja'
import { VAT_STAWKI } from './karta'

export async function podgladTowaruFakturowni({ api, magazynId }: ZrodloKataloguFakturowni, q: string) {
  const wpisaneSku = checkSku(q)
  if (!wpisaneSku.ok) return { error: 'Wpisz poprawny kod SKU towaru z Fakturowni.' }
  const sku = normalizujSku(wpisaneSku.value)
  let wiersz: Record<string, unknown> | undefined
  for await (const strona of api.strony('/products.json')) {
    for (const p of strona) {
      if (normalizujSku(p['code']) !== sku) continue
      if (wiersz) return { error: `Kilka produktów w Fakturowni ma kod SKU „${wpisaneSku.value}”. Popraw kody w Fakturowni.` }
      wiersz = p
    }
  }
  if (!wiersz) return { error: `Brak produktu o SKU „${wpisaneSku.value}” w Fakturowni.` }
  const id = indeksTowarow([wiersz]).poKodzie.get(sku)
  if (!id || wycofanyTowarFakturowni(wiersz)) return { error: 'Ten kod nie wskazuje aktywnego towaru magazynowego w Fakturowni.' }
  const karta = await api.odczyt<Record<string, unknown>>(`/products/${id}.json`, { warehouse_id: magazynId })
  if (!karta || identyfikatorFakturowni(karta['id']) !== id || indeksTowarow([karta]).poKodzie.get(sku) !== id || wycofanyTowarFakturowni(karta)) {
    return { error: 'Nie udało się potwierdzić produktu w magazynie Fakturowni. Wyszukaj SKU ponownie.' }
  }
  const jednostka = jednostkaTowaruFakturowni(karta['quantity_unit'])
  if (!jednostka) return { error: 'Kompletor przyjmuje stan w sztukach albo kilogramach. Ten towar ma inną jednostkę.' }
  const ilosc = naJednostkeBazowa(stanyZMagazynu([karta]).get(id) ?? NaN, jednostka)
  const ean = checkEan(karta['ean_code'])
  const vat = String(karta['tax'] ?? '').replace(/\.0+$/, '').toLowerCase()
  const cena = String(karta['price_gross'] ?? '').replace(',', '.')
  return {
    produkt: {
      sku: String(karta['code']).trim(),
      nazwa: typeof karta['name'] === 'string' ? karta['name'].trim().slice(0, 200) : '',
      ean: ean.ok ? ean.value ?? '' : '',
      jednostka,
      stan: ilosc === null ? '' : String(jednostka === 'KG' ? ilosc / 1000 : ilosc),
      cena: karta['currency'] === 'PLN' && /^\d+(?:\.\d{1,2})?$/.test(cena) ? cena : '',
      vat: (VAT_STAWKI as readonly string[]).includes(vat) ? vat : '',
    },
  }
}
