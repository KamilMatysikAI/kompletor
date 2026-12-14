// Blok pulpitu „Nieopłacone, anulują się w ciągu …”: nieopłacone „Nowe”, które automat anuluje w ciągu progu z zasad
// rezerwacji (Ustawienia → Zasady rezerwacji → Ostrzeżenie przed anulowaniem; 0 wyłącza). Wpłata przelewem tradycyjnym
// nie przychodzi sama ze sklepu, więc ktoś z biura ma ją oznaczyć, zanim zamówienie anuluje się po cichu (także
// w sklepie). „Oznacz jako opłacone” to ta sama akcja co na karcie zamówienia (`oznaczOplaconeKarta`, uprawnienie
// `zamowienia.oznacz_oplacone`, bramka trybu PRACA i warunki w lib/karta/platnosci.ts): po zapisie osoba trafia na
// kartę z komunikatem. Bez listy (albo przy progu 0) blok się nie pokazuje. Przy bramce online nieudanej albo
// niepotwierdzonej w sklepie zamiast przycisku jest odnośnik do formularza wpłaty na karcie: przelewy
// oznacza się dalej jednym kliknięciem w serii, a zamówienie PayU/BLIK nie przejdzie do pakowania bez wpisu wpłaty.
import Link from 'next/link'
import { Przycisk, PrzyciskLink } from '@/app/ui'
import { sposobPlatnosci } from '@/lib/karta/opis'
import type { DashboardData } from '@/lib/panel/dane'
import { int, money, when } from '@/lib/panel/format'
import { oznaczOplaconeKarta } from '../zamowienia/[id]/akcje-platnosc'

/** Podpowiedź przy odnośniku zamiast „Oznacz jako opłacone” (bramka online). */
const POWOD_BRAMKI_PULPIT = 'Płatność online w sklepie nieudana albo niepotwierdzona: opłacenie z kwotą i datą wpłaty na karcie zamówienia.'

/** „1 dnia roboczego”, „2 dni roboczych”. */
export function wCiaguDni(dni: number): string {
  return dni === 1 ? '1 dnia roboczego' : `${dni} dni roboczych`
}

export function NieoplaconePrzedAnulowaniem({ dane, now, mozeOznaczyc }: { dane: DashboardData['przedAnulowaniem']; now: Date; mozeOznaczyc: boolean }) {
  if (dane.dni <= 0 || dane.wiersze.length === 0) return null
  const reszta = dane.razem - dane.wiersze.length
  return (
    <section className="card pn-blok" aria-labelledby="h-przed-anulowaniem">
      <div className="card-head">
        <h2 id="h-przed-anulowaniem">Nieopłacone, anulują się w ciągu {wCiaguDni(dane.dni)}</h2>
        <span className="muted small">zamówień: {int(dane.razem)}</span>
      </div>
      <p className="small muted pn-opis">
        Kompletor anuluje je sam po terminie płatności (także w sklepie). Wpłata przelewem tradycyjnym nie przychodzi ze sklepu: jeśli klient zapłacił, oznacz zamówienie jako opłacone.
      </p>
      <table className="tbl cards pn-tabela">
        <thead>
          <tr>
            <th>Numer</th>
            <th className="right">Kwota</th>
            <th>Płatność</th>
            <th>Anuluje się</th>
            <th>
              <span className="sr">Akcja</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {dane.wiersze.map((z) => (
            <tr key={z.id}>
              <td data-label="Numer">
                <Link href={`/zamowienia/${z.id}`} className="mono">
                  {z.numer}
                </Link>
              </td>
              <td data-label="Kwota" className="right num">
                {money(z.kwota, z.waluta)}
              </td>
              <td data-label="Płatność">{sposobPlatnosci(z.kanal, z.sposobPlatnosci, 'UNPAID')}</td>
              <td data-label="Anuluje się">{when(z.termin, now)}</td>
              <td data-label="" className="pn-akcja">
                {z.bramkaOnline ? (
                  // bramka online nieudana albo niepotwierdzona: opłacenie tylko formularzem wpłaty na karcie
                  <PrzyciskLink href={`/zamowienia/${z.id}#platnosc`} wariant="drugorzedny" rozmiar="sm" title={POWOD_BRAMKI_PULPIT}>
                    Sprawdź wpłatę na karcie
                  </PrzyciskLink>
                ) : (
                <form action={oznaczOplaconeKarta}>
                  <input type="hidden" name="zamowienie" value={z.id} />
                  <Przycisk type="submit" wariant="drugorzedny" rozmiar="sm" powodWylaczenia={mozeOznaczyc ? undefined : 'Nie masz uprawnienia do oznaczania wpłat'}>
                    Oznacz jako opłacone
                  </Przycisk>
                </form>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {reszta > 0 && (
        <p className="small muted pn-opis">
          i {int(reszta)} kolejnych: <Link href="/zamowienia?widok=wymaga">Wymaga działania</Link>
        </p>
      )}
    </section>
  )
}
