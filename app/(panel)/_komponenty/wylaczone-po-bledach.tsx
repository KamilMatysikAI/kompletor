import { Baner, Przycisk } from '@/app/ui'
import { type StanWylaczenia, wlaczanieTrwa } from '@/lib/integracje/zdrowie'
import { when } from '@/lib/panel/format'

export function WylaczonePoBledach({ stan, now, akcja, pola, nazwa, ostatniTest }: { stan: StanWylaczenia; now: Date; akcja: (form: FormData) => Promise<void>; pola: Record<string, string>; /** nazwa konta, gdy ekran ma kilka kont */ nazwa?: string; ostatniTest?: { testOk: boolean | null; testCheckedAt: Date | null } }) {
  const trwa = wlaczanieTrwa(stan, now)
  const udanyTest = ostatniTest?.testOk === true && ostatniTest.testCheckedAt && ostatniTest.testCheckedAt > stan.disabledAt ? ostatniTest.testCheckedAt : null
  return (
    <Baner
      ton={udanyTest ? 'ostrzezenie' : 'blad'}
      tytul={udanyTest ? 'Połączenie działa, blokada pozostała.' : nazwa ? `${nazwa}: wyłączone po błędach.` : 'Wyłączone po błędach.'}
      rola={udanyTest ? 'status' : 'alert'}
      akcja={
        <form action={akcja}>
          {Object.entries(pola).map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <Przycisk wariant="glowny" type="submit" ladowanie={trwa}>
            Włącz ponownie
          </Przycisk>
        </form>
      }
    >
      Kompletor zablokował konto {when(stan.disabledAt, now)}.
      {!udanyTest && stan.powod && <> Powód blokady: {stan.powod}.</>}
      {' '}„Włącz ponownie” zdejmuje blokadę po udanym teście.
      {stan.wlaczanieOd && trwa && <> Sprawdzam połączenie (zlecone {when(stan.wlaczanieOd, now)}).</>}
      {stan.wlaczanieOd && !trwa && (!udanyTest || stan.wlaczanieOd > udanyTest) && <> Poprzednia próba włączenia (zlecona {when(stan.wlaczanieOd, now)}) nie dała wyniku: kliknij „Włącz ponownie” jeszcze raz.</>}
      {!udanyTest && stan.ostatniaProba && <> Ostatnia próba włączenia nie przeszła: {stan.ostatniaProba}.</>}
    </Baner>
  )
}
