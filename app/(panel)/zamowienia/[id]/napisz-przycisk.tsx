'use client'
// Przycisk „Napisz do klienta” w nagłówku karty: otwiera formularz w sekcji „Wiadomości do klienta”, przewija do niego
// i ustawia kursor na wyborze szablonu. Bez JavaScriptu zwykły odnośnik do formularza (przewinięcie do „Napisz do
// klienta”). Te same warunki co formularz: bez uprawnienia albo z powodem, dla którego wiadomość teraz nie wyjdzie,
// przycisk jest nieaktywny i mówi dlaczego (zasada fal: funkcja widoczna, nie ukryta).
import { klasyPrzycisku, Przycisk } from '@/app/ui'

// `etykieta`: ten sam przycisk w sekcji „Płatność” jako „Wyślij mailem” przy aktywnym linku do płatności (A-572).
export function NapiszPrzycisk({ cel, powod, etykieta = 'Napisz do klienta' }: { cel: string; powod: string | null; etykieta?: string }) {
  const idPowodu = etykieta === 'Napisz do klienta' ? 'napisz-powod' : 'napisz-powod-platnosc'
  // powód widocznym tekstem pod przyciskiem, jak przy innych nieaktywnych akcjach karty (na ekranie dotykowym dymek
  // po najechaniu się nie pokaże)
  if (powod)
    return (
      <div className="ui-akcja">
        <Przycisk powodWylaczenia={powod} aria-describedby={idPowodu}>
          {etykieta}
        </Przycisk>
        <p id={idPowodu} className="ui-akcja-powod">
          {powod}
        </p>
      </div>
    )
  return (
    <a
      className={klasyPrzycisku('drugorzedny')}
      href={`#${cel}`}
      onClick={(e) => {
        const el = document.getElementById(cel)
        if (!(el instanceof HTMLDetailsElement)) return
        e.preventDefault()
        el.open = true
        // bez animacji, gdy system prosi o ograniczenie ruchu (reguła w panel.css obejmuje tylko przejścia CSS)
        el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' })
        // fokus bez drugiego przewinięcia (przewija scrollIntoView wyżej)
        el.querySelector<HTMLElement>('select, textarea, input:not([type="hidden"])')?.focus({ preventScroll: true })
        history.replaceState(null, '', `#${cel}`)
      }}
    >
      {etykieta}
    </a>
  )
}
