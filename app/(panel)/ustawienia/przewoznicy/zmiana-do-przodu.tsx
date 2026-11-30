'use client'
// Ustawienia → Przewoźnicy → karta „Zmiana statusu do przodu”: firma wybiera, na które statusy osoba
// z uprawnieniem może przejść ręcznie z całą ścieżką (np. ze „Zbierania” od razu „Do wysłania”). Nic nie zaznaczone =
// funkcja wyłączona. Sekcja istniejącego ekranu, bez nowej pozycji w menu.
import { useActionState } from 'react'
import { Karta, PasekZapisu, ToastPoAkcji } from '@/app/ui'
import type { CelDoPrzodu } from '@/lib/praca/status-sciezka'
import { zapiszZmianeDoPrzodu, type StanZmianyDoPrzodu } from './akcje-zmiana-do-przodu'

export function FormularzZmianyDoPrzodu({ cele, opcje }: { cele: CelDoPrzodu[]; opcje: { cel: CelDoPrzodu; nazwa: string }[] }) {
  const [stan, akcja, trwa] = useActionState<StanZmianyDoPrzodu, FormData>(zapiszZmianeDoPrzodu, {})
  const wybrane = stan.cele ?? cele
  return (
    <Karta
      tytul="Zmiana statusu do przodu"
      opis="Na które statusy można przejść z karty zamówienia albo akcją masową od razu z wcześniejszego, z wykonaniem wszystkich kroków po drodze (spakowanie z fakturą i zdjęciem ze stanu, potem kolejne statusy). Przed zapisem osoba widzi listę kroków i ją potwierdza. Potrzebne uprawnienie „Zmiana statusu do przodu z całą ścieżką” (Zespół i dostęp → Użytkownicy i uprawnienia). Nic nie zaznaczone = wyłączone."
      className="przew-do-przodu"
    >
      <form action={akcja} aria-label="Zmiana statusu do przodu">
        <ToastPoAkcji stan={stan} />
        <fieldset className="stack" key={wybrane.join()}>
          <legend className="small muted">Dozwolone statusy docelowe</legend>
          {opcje.map((o) => (
            <label key={o.cel} className="toggle">
              <input type="checkbox" name="cel" value={o.cel} defaultChecked={wybrane.includes(o.cel)} />
              <span>{o.nazwa}</span>
            </label>
          ))}
        </fieldset>
        <PasekZapisu oczekuje={trwa} />
      </form>
    </Karta>
  )
}
