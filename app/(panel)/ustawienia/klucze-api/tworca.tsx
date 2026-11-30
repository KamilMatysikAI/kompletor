// Kolumna „Utworzył” na listach kluczy (Klucze API, Agenci AI, stanowiska druku): imię i nazwisko osoby tej firmy
// i oznaczenie, gdy osoba nie ma już dostępu do firmy. Klucz takiej osoby działa dalej (integracja nie pada razem
// z odejściem osoby); oznaczenie jest sygnałem do przejrzenia, odwołanie zostaje decyzją osoby z ustawieniami.
import type { TworcaKlucza } from '@/lib/api/zarzadzanie'

export function Tworca({ tworca, aktywny }: { tworca: TworcaKlucza | null; aktywny: boolean }) {
  if (!tworca) return <span className="muted small">brak danych</span>
  return (
    <span className="small">
      {tworca.nazwa ?? <span className="muted">osoba spoza firmy</span>}
      {tworca.wylaczony && aktywny && (
        <>
          {' '}
          <span className="chip amber" title="Ta osoba nie ma już dostępu do firmy, a klucz dalej działa. Sprawdź, czy jest potrzebny; jeśli nie, odwołaj go.">
            osoba bez dostępu
          </span>
        </>
      )}
    </span>
  )
}
