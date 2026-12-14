// Ustawienia → Integracje → Płatności online (PayU) (A-572): klucze punktu płatności PayU firmy, włącznik linków do
// płatności z karty zamówienia, środowisko testowe i ważność linku. Klucze to sekrety firmy: ekran pokazuje tylko
// „zapisany” albo „brak”, puste pole = bez zmiany. „Sprawdź połączenie” pyta PayU o token dla zapisanych kluczy.
// Adres powiadomień PayU idzie w każdym zamówieniu (notifyUrl), więc w panelu PayU nie trzeba go wpisywać; ekran go
// pokazuje do porównania. Układ jak Ustawienia → Poczta (karty, pola app/ui, wynik akcji jako toast). Tylko z
// uprawnieniem `ustawienia`.
import { Baner, Karta, NaglowekStrony, Odznaka, PasekZapisu, PoleLiczbowe, PoleTekstowe, Przelacznik, Przycisk, PrzyciskLink } from '@/app/ui'
import { requirePermission } from '@/lib/panel/kontekst'
import { czytajUstawieniaPayu, WAZNOSC_DNI_MAX, WAZNOSC_DNI_MIN } from '@/lib/platnosci-online/konfiguracja'
import { adresPubliczny, SCIEZKA_POWIADOMIEN } from '@/lib/platnosci-online/link'
import { ToastZAdresu } from '../../kanaly/toast-z-adresu'
import { sprawdzPayu, zapiszPayu } from './akcje'
import '../integracje.css'

export const metadata = { title: 'Płatności online (PayU)' }

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> }
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

const kluczPomoc = (zapisany: boolean) => (zapisany ? 'Zapisany. Puste pole = bez zmiany.' : 'Brak.')

export default async function PlatnosciOnline({ searchParams }: Props) {
  const ctx = await requirePermission('ustawienia')
  const sp = await searchParams
  const u = await czytajUstawieniaPayu(ctx.db)
  const baza = adresPubliczny(process.env)
  const blad = one(sp.blad)?.slice(0, 400)
  const polaczenie = one(sp.polaczenie)
  const sukces = one(sp.zapisano) === '1' ? 'Zapisano.' : polaczenie ? `Połączenie z PayU działa${polaczenie === 'test' ? ' (środowisko testowe)' : ''}.` : null
  const stan = u.wlaczone && u.kompletne ? { ton: 'sukces' as const, tekst: 'linki włączone' } : u.wlaczone ? { ton: 'ostrzezenie' as const, tekst: 'brak kompletu kluczy' } : u.kompletne ? { ton: 'neutralny' as const, tekst: 'linki wyłączone' } : { ton: 'neutralny' as const, tekst: 'niepodłączone' }
  return (
    <>
      <ToastZAdresu sukces={sukces} blad={blad} />
      <NaglowekStrony
        tytul="Płatności online (PayU)"
        podtytul="Link do płatności z karty zamówienia: klient dopłaca przez PayU (dopłata, cała kwota, ponowna wysyłka), a wpłata sama zapisuje się na zamówieniu. Pieniądze trafiają na konto firmy w PayU."
        akcje={
          <PrzyciskLink href="/ustawienia/integracje" wariant="cichy">
            Wszystkie integracje
          </PrzyciskLink>
        }
      />
      <div className="stack">
        {!baza && (
          <Baner ton="ostrzezenie" rola="status">
            Serwer nie ma ustawionego adresu publicznego (APP_PUBLIC_URL albo PANEL_URL), więc linki do płatności nie powstaną. Poproś administratora instalacji o uzupełnienie.
          </Baner>
        )}
        <form action={zapiszPayu} className="stack" aria-label="Ustawienia płatności online PayU">
          <Karta tytul="Punkt płatności PayU" id="punkt" akcje={<Odznaka ton={stan.ton}>{stan.tekst}</Odznaka>} opis="Cztery wartości z panelu PayU (opis niżej). Włączyć linki można dopiero przy komplecie.">
            <Przelacznik
              id="payu-wlaczone"
              name="wlaczone"
              value="tak"
              defaultChecked={u.wlaczone}
              etykieta="Pokazuj „Link do płatności” na karcie zamówienia"
              pomoc="Przycisk widzą osoby z uprawnieniem do zapisu wpłat. Nie pojawia się przy zamówieniach z Allegro, anulowanych i w walucie innej niż złoty. Przy pobraniu działa tylko „Ponowna wysyłka”."
            />
            <div className="notif-grid">
              <PoleTekstowe id="payu-pos" name="pos_id" etykieta="Id punktu płatności (pos_id)" inputMode="numeric" defaultValue={u.posId} maxLength={20} autoComplete="off" />
              <PoleTekstowe id="payu-second" name="second_key" type="password" etykieta="Drugi klucz (MD5)" pomoc={kluczPomoc(u.klucze.secondKey)} defaultValue="" maxLength={200} autoComplete="new-password" />
              <PoleTekstowe id="payu-client-id" name="client_id" type="password" etykieta="Protokół OAuth: client_id" pomoc={kluczPomoc(u.klucze.clientId)} defaultValue="" maxLength={200} autoComplete="new-password" />
              <PoleTekstowe id="payu-client-secret" name="client_secret" type="password" etykieta="Protokół OAuth: client_secret" pomoc={kluczPomoc(u.klucze.clientSecret)} defaultValue="" maxLength={200} autoComplete="new-password" />
              <PoleLiczbowe id="payu-waznosc" name="waznosc_dni" etykieta="Ważność linku" jednostka="dni" min={WAZNOSC_DNI_MIN} max={WAZNOSC_DNI_MAX} step={1} defaultValue={u.waznoscDni} pomoc={`Od ${WAZNOSC_DNI_MIN} do ${WAZNOSC_DNI_MAX} dni. Po terminie klient zobaczy „Link nieaktualny”.`} />
            </div>
            <Przelacznik id="payu-sandbox" name="sandbox" value="tak" defaultChecked={u.sandbox} etykieta="Środowisko testowe PayU (sandbox)" pomoc="Tylko do prób kluczami z konta testowego PayU. Prawdziwe wpłaty idą przy wyłączonym przełączniku." />
            <PasekZapisu />
          </Karta>
        </form>

        <Karta tytul="Sprawdź połączenie" id="sprawdz" opis="Sprawdza zapisane klucze: czy PayU wydaje dla nich dostęp. Nie tworzy płatności i działa także przy wyłączonych linkach.">
          <form action={sprawdzPayu}>
            <Przycisk type="submit" disabled={!u.kompletne} powodWylaczenia={u.kompletne ? null : 'Najpierw zapisz identyfikator punktu płatności i trzy klucze.'}>
              Sprawdź połączenie
            </Przycisk>
          </form>
        </Karta>

        <Karta tytul="Skąd wziąć klucze" id="instrukcja">
          <ol className="payu-kroki">
            <li>Zaloguj się do panelu PayU i wejdź w Płatności elektroniczne → Moje sklepy, a potem w sklep i jego punkt płatności (dla dopłat najlepiej osobny punkt).</li>
            <li>
              W sekcji „Klucze konfiguracyjne” skopiuj cztery wartości: <b>Id punktu płatności (pos_id)</b>, <b>Drugi klucz (MD5)</b>, <b>Protokół OAuth: client_id</b> i <b>Protokół OAuth: client_secret</b>.
            </li>
            <li>Wklej je wyżej, zapisz i kliknij „Sprawdź połączenie”. Gdy działa, włącz „Pokazuj Link do płatności” i zapisz jeszcze raz.</li>
            <li>
              Adresu powiadomień nie musisz wpisywać w PayU: Kompletor podaje go przy każdej płatności sam
              {baza ? (
                <>
                  {' '}
                  (<span className="mono">{`${baza}${SCIEZKA_POWIADOMIEN}`}</span>)
                </>
              ) : null}
              .
            </li>
          </ol>
        </Karta>
      </div>
    </>
  )
}
