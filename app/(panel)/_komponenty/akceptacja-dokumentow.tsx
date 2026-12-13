'use client'
// Ekran akceptacji dokumentów hostingu (właściciel firmy, pierwsze wejście albo nowa wersja). Rysuje go layout panelu
// zamiast treści ekranu; po zapisie layout odświeża się i pokazuje panel. Nowa wersja przed dniem wejścia w życie:
// pasek nad treścią ekranu z tym samym formularzem po rozwinięciu (panel działa dalej).
import { useActionState } from 'react'
import { Baner, Karta, Przycisk } from '@/app/ui'
import { zaakceptujDokumentyHostingu, type AkceptacjaState } from './akceptacja-akcje'

export interface DokumentDoAkceptacji {
  rodzaj: string
  nazwa: string
  wersja: string
  url: string
  /** data wejścia w życie do pokazania (np. „15 grudnia 2026”), tylko na pasku przed tym dniem */
  od?: string | null
}

const START: AkceptacjaState = { error: null }

/** Pasek nowej wersji przed dniem wejścia w życie: informacja i formularz akceptacji po rozwinięciu. */
export function NowaWersjaDokumentow({ dokumenty }: { dokumenty: DokumentDoAkceptacji[] }) {
  const opis = dokumenty.map((d) => `${d.nazwa} (wersja ${d.wersja}) obowiązuje od ${d.od ?? 'wkrótce'}`).join('; ')
  return (
    <Baner ton="info" tytul="Nowa wersja dokumentów." rola="note">
      {opis}. Do tego dnia pracujesz bez zmian, potem panel poprosi o akceptację.
      <details style={{ marginTop: 8 }}>
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Przeczytaj i zaakceptuj</summary>
        <div style={{ marginTop: 8 }}>
          <AkceptacjaDokumentow dokumenty={dokumenty} ponowna naPasku />
        </div>
      </details>
    </Baner>
  )
}

export function AkceptacjaDokumentow({ dokumenty, ponowna, naPasku = false }: { dokumenty: DokumentDoAkceptacji[]; ponowna: boolean; naPasku?: boolean }) {
  const [state, action, pending] = useActionState(zaakceptujDokumentyHostingu, START)
  return (
    <form action={action} className="stack" aria-label="Akceptacja dokumentów">
      <Karta
        tytul={naPasku ? 'Akceptacja nowej wersji' : ponowna ? 'Nowa wersja dokumentów' : 'Zanim zaczniesz'}
        opis={
          naPasku
            ? 'Możesz zaakceptować zmianę już teraz. Do dnia wejścia w życie panel działa bez zmian także bez akceptacji.'
            : ponowna
            ? 'Zmieniły się dokumenty usługi. Przeczytaj nową wersję i zaakceptuj ją, żeby dalej korzystać z panelu.'
            : 'Kompletor przechowuje dane Twojej firmy i jej klientów. Przeczytaj regulamin i umowę powierzenia przetwarzania danych, a potem je zaakceptuj.'
        }
      >
        <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {dokumenty.map((d) => (
            <li key={d.rodzaj}>
              <a href={d.url} target="_blank" rel="noopener noreferrer">
                {d.nazwa}
              </a>{' '}
              <span className="muted small">(wersja {d.wersja}, otwiera się w nowej karcie)</span>
              <input type="hidden" name={`wersja-${d.rodzaj}`} value={d.wersja} />
            </li>
          ))}
        </ul>
        <label className="check" style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 12 }}>
          <input type="checkbox" name="zgoda" value="tak" required />
          <span>Akceptuję w imieniu firmy powyższe dokumenty w podanych wersjach.</span>
        </label>
        {state.error && (
          <Baner ton="blad" rola="alert">
            {state.error}
          </Baner>
        )}
        <div className="actions">
          <Przycisk type="submit" wariant="glowny" ladowanie={pending}>
            Akceptuję
          </Przycisk>
        </div>
      </Karta>
    </form>
  )
}
