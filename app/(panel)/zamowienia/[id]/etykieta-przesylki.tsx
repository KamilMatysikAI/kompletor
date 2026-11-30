// „Drukuj etykietę” i „Pobierz etykietę” jednej przesyłki na karcie zamówienia: w bloku „Przesyłki” (główna i dodatkowe)
// i w oknie „Dodaj przesyłkę” po utworzeniu przesyłki z etykietą.
// Druk to ta sama akcja co wiersz listy Przesyłki (po id przesyłki, stanowisko wybrane na tym urządzeniu), pobranie
// to ten sam plik co „Etykieta” w wierszu. Dodatkowa przesyłka bez pobranej etykiety ma zamiast nich
// „Pobierz etykietę od przewoźnika”. Bez hooków i bez bazy: działa w komponencie serwerowym i klienckim.
import { klasyPrzycisku, Przycisk } from '@/app/ui'
import { DrukujWiersz } from '../../przesylki/_lista/akcje-przesylek'
import { PobierzEtykieteDosylki } from './pobierz-etykiete-dosylki'

export const POWOD_DOSYLKI_DO_POBRANIA = 'Etykieta tej dodatkowej przesyłki nie została jeszcze pobrana od przewoźnika. Po pobraniu pojawią się „Drukuj etykietę” i „Pobierz etykietę”.'

/**
 * Nieaktywne z widocznym powodem (brak etykiety, konto z wyłączonym nadawaniem); bez etykiety tylko jeden nieaktywny
 * przycisk, żeby nie dublować „Pobierz etykietę” od przewoźnika z bloku nadania. `pobierzZ` = id zamówienia, gdy
 * jedynym brakiem jest niepobrana etykieta dodatkowej przesyłki (wtedy aktywne pobranie od przewoźnika).
 */
export function EtykietaPrzesylki({ id, powod, pobierzZ }: { id: string; powod: string | null; pobierzZ?: string }) {
  const opisId = `ety-powod-${id}`
  if (powod && pobierzZ)
    return (
      <div className="ui-akcja kz-odstep-gora">
        <div className="kz-poz-akcje">
          <PobierzEtykieteDosylki orderId={pobierzZ} id={id} opisId={opisId} />
        </div>
        <p id={opisId} className="ui-akcja-powod">
          {POWOD_DOSYLKI_DO_POBRANIA}
        </p>
      </div>
    )
  if (powod)
    return (
      <div className="ui-akcja kz-odstep-gora">
        <div className="kz-poz-akcje">
          <Przycisk rozmiar="sm" powodWylaczenia={powod} aria-describedby={opisId}>
            Drukuj etykietę
          </Przycisk>
        </div>
        <p id={opisId} className="ui-akcja-powod">
          {powod}
        </p>
      </div>
    )
  return (
    <div className="kz-poz-akcje kz-odstep-gora">
      <DrukujWiersz id={id} powod={null} tekst="Drukuj etykietę" wariant="drugorzedny" />
      <a className={klasyPrzycisku('drugorzedny', 'sm')} href={`/api/przesylki/etykiety?z=${id}`} target="_blank" rel="noopener">
        Pobierz etykietę<span className="sr"> (otwiera się w nowej karcie)</span>
      </a>
    </div>
  )
}
