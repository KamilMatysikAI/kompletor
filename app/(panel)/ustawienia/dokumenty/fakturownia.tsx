import { Karta } from '@/app/ui'
import type { UstawieniaFakturowni } from '@/lib/fakturownia/ustawienia'

export function PolaFakturowni({ u, wybrana, subdomena, token, cenniki }: {
  u: UstawieniaFakturowni
  wybrana: boolean
  subdomena: boolean
  token: boolean
  cenniki: { key: string; name: string }[]
}) {
  return (
    <Karta zwijana otwarta={wybrana} tytul="Ustawienia Fakturowni" opis="Tylko gdy jako program do faktur wybierzesz Fakturownię.">
      <input type="hidden" name="fakturowniaPole" value="tak" />
      <div className="grid g2">
        <div className="field">
          <label htmlFor="fw-subdomena">Subdomena konta</label>
          <input className="input" id="fw-subdomena" name="fakturownia.subdomena" maxLength={100} autoComplete="off" placeholder={subdomena ? 'Zapisana — zostaw puste, bez zmiany' : 'np. moj-sklep'} />
        </div>
        <div className="field">
          <label htmlFor="fw-token">Token API Fakturowni</label>
          <input className="input" id="fw-token" name="fakturownia.token" type="password" maxLength={8192} autoComplete="new-password" placeholder={token ? 'Zapisany — zostaw puste, bez zmiany' : 'Wklej token z Fakturowni'} />
        </div>
        <div className="field">
          <label htmlFor="fw-magazyn">Numer magazynu Fakturowni</label>
          <input className="input" id="fw-magazyn" name="fakturownia.magazynId" inputMode="numeric" maxLength={16} defaultValue={u.magazynId ?? ''} />
        </div>
        <div className="field">
          <label htmlFor="fw-klient">Numer klienta na rezerwacji (opcjonalnie)</label>
          <input className="input" id="fw-klient" name="fakturownia.klientRezerwacjiId" inputMode="numeric" maxLength={16} defaultValue={u.klientRezerwacjiId ?? ''} />
        </div>
        <div className="field">
          <label htmlFor="fw-cennik">Numer cennika brutto w Fakturowni</label>
          <input className="input" id="fw-cennik" name="fakturownia.cennikId" inputMode="numeric" maxLength={16} defaultValue={u.cennikId ?? ''} />
        </div>
        <div className="field">
          <label htmlFor="fw-cennik-kompletor">Cennik docelowy Kompletora (PLN)</label>
          <select className="input" id="fw-cennik-kompletor" name="fakturownia.cennikKlucz" defaultValue={u.cennikKlucz ?? ''}>
            <option value="">Wybierz cennik</option>
            {cenniki.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
          </select>
        </div>
      </div>
      <div className="field" style={{ marginTop: 16 }}>
        <label htmlFor="fw-zakres">Zakres synchronizacji i rezerwacji poza obiegiem ZK</label>
        <select className="input" id="fw-zakres" name="fakturownia.zakres" defaultValue={u.pelnyKatalog ? 'pelny' : 'wybrane'} aria-describedby="fw-zakres-pomoc">
          <option value="wybrane">Wybrane SKU</option>
          <option value="pelny">Wszystkie produkty magazynowe</option>
        </select>
        <span className="small muted" id="fw-zakres-pomoc">Pełny katalog dopasowuje produkty magazynowe Kompletora po SKU. Zmiana zakresu może objąć także wcześniejsze zamówienia, które przyjęto od daty włączenia rezerwacji i które nadal się kwalifikują.</span>
      </div>
      <div className="field">
        <label htmlFor="fw-sku">Kody w trybie Wybrane SKU</label>
        <textarea className="input" id="fw-sku" name="fakturownia.produkty" rows={3} defaultValue={u.produkty.join('\n')} aria-describedby="fw-sku-pomoc" />
        <span className="small muted" id="fw-sku-pomoc">Wpisz po jednym kodzie w wierszu. Lista jest zapisana także w trybie pełnego katalogu.</span>
      </div>
      <label className="checkrow">
        <input type="checkbox" name="fakturownia.stany" value="tak" defaultChecked={wybrana && u.stany} />
        <span>Pobieraj stany produktów<span className="sub">Przy pełnym katalogu w trybie zapisu, z obiegiem ZK albo rezerwacjami poza Kompletorem, dostępność pochodzi z Fakturowni. Przydział do kompletacji nie pomniejsza jej ponownie.</span></span>
      </label>
      <label className="checkrow">
        <input type="checkbox" name="fakturownia.ceny" value="tak" defaultChecked={wybrana && u.ceny} />
        <span>Pobieraj ceny produktów</span>
      </label>
      <label className="checkrow">
        <input type="checkbox" name="fakturownia.rezerwacje" value="tak" defaultChecked={wybrana && u.rezerwacje} />
        <span>Zakładaj i zwalniaj rezerwacje<span className="sub">Tylko dla nowych zamówień z aktywnych kont. Przed wyłączeniem rozlicz otwarte rezerwacje.</span></span>
      </label>
      <label className="checkrow">
        <input type="checkbox" name="fakturownia.rezerwacjeZewnetrzne" value="tak" defaultChecked={wybrana && u.rezerwacjeZewnetrzne} />
        <span>Rezerwacje zakłada Fakturownia poza Kompletorem
          <span className="sub">Stan z Fakturowni ma już odjęte rezerwacje. Kompletor nie trzyma własnych rezerwacji i nie zakłada dokumentów REZ. Wymaga pobierania stanów pełnego katalogu w trybie zapisu.</span>
        </span>
      </label>
      <label className="checkrow">
        <input type="checkbox" name="fakturownia.obiegZk" value="tak" defaultChecked={wybrana && u.obiegZk} />
        <span>Obieg ZK i automatyczna sprzedaż po nadaniu
          <span className="sub">Dla nowych zamówień WooCommerce i Allegro. Rezerwuj wszystkie pozycje magazynowe przed zbieraniem. Po spakowaniu całości, pobraniu etykiety i numeru przesyłki wystaw paragon lub fakturę. Zapisz PDF i przekaż dokument do Allegro dla zamówień z tego kanału.</span>
        </span>
      </label>
      <label className="checkrow">
        <input type="checkbox" name="fakturownia.korekty" value="tak" defaultChecked={wybrana && u.korekty} />
        <span>Zezwalaj na korekty faktur przy zwrotach<span className="sub">Korekta jest zlecana przez operatora na karcie zwrotu. Wystawianie wymaga trybu zapisu i aktywnego konta sklepu.</span></span>
      </label>
      <div className="field">
        <label htmlFor="fw-miejsce">Miejsce wystawienia faktur</label>
        <input className="input" id="fw-miejsce" name="fakturownia.miejsceWystawienia" maxLength={100} defaultValue={u.miejsceWystawienia} />
      </div>
      <div className="field">
        <label htmlFor="fw-dzial">Numer działu Fakturowni</label>
        <input className="input" type="number" min="1" id="fw-dzial" name="fakturownia.dzialId" defaultValue={u.dzialId ?? ''} />
      </div>
      <div className="field">
        <label htmlFor="fw-wysylka">Numer karty usługi dostawy w Fakturowni</label>
        <input className="input" id="fw-wysylka" name="fakturownia.wysylkaProduktId" inputMode="numeric" maxLength={16} defaultValue={u.wysylkaProduktId ?? ''} aria-describedby="fw-wysylka-pomoc" />
        <span className="small muted" id="fw-wysylka-pomoc">Wymagany przy płatnej dostawie w obiegu ZK. Stawka VAT pochodzi z ustawień pozycji wysyłki.</span>
      </div>
      <div className="field">
        <span className="small muted">W obiegu ZK dla zamówień zagranicznych stawki towarów od 17% do 27% są przeliczane na 23% zgodnie z dotychczasowym obiegiem Base. Pierwszeństwo mają stawki z kart wskazanych poniżej oraz rozliczenie VAT UE po potwierdzeniu w VIES.</span>
        <label htmlFor="fw-vat-karta">SKU ze stawką VAT z karty Fakturowni</label>
        <textarea className="input" id="fw-vat-karta" name="fakturownia.vatZKartySku" rows={2} defaultValue={u.vatZKartySku?.join('\n')} />
      </div>
      <div className="field">
        <label htmlFor="fw-vat-pa">SKU ze zmianą VAT z 23% na 8% na paragonie</label>
        <textarea className="input" id="fw-vat-pa" name="fakturownia.paragonVat8Sku" rows={2} defaultValue={u.paragonVat8Sku?.join('\n')} />
      </div>
      <div className="field">
        <label htmlFor="fw-tryb">Tryb Fakturowni</label>
        <select className="input" id="fw-tryb" name="fakturownia.tryb" defaultValue={!wybrana || u.suchyPrzebieg ? 'suchy' : 'zapis'} aria-describedby="fw-tryb-pomoc">
          <option value="suchy">Suchy przebieg (bez zapisów)</option>
          <option value="zapis">Zapis w Kompletorze i Fakturowni</option>
        </select>
        <span className="small muted" id="fw-tryb-pomoc">Suchy przebieg liczy plan bez zmian stanów i cen, zakładania rezerwacji ani wystawiania dokumentów.</span>
      </div>
    </Karta>
  )
}
