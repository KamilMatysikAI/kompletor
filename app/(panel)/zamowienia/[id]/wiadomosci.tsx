// Sekcja „Wiadomości do klienta” na karcie zamówienia: wiadomości wysłane z karty (kto, kiedy, szablon albo własna
// treść, temat, wynik, maska adresu) i formularz „Napisz do klienta”. Treść wysłanej wiadomości pokazuje osobny ekran
// tylko osobom z `klienci.dane`. Formularz z uprawnieniem `zamowienia.wiadomosci`; wysyłka działa na koncie w trybie
// pracy i przy włączonej poczcie firmy (przycisk nieaktywny z powodem, jak inne akcje karty).
// Szablony wypełnia serwer danymi zamówienia i danymi klienta z odczytu karty (bez drugiego odczytu): pełny numer
// telefonu w `{{telefon}}` tylko przy pełnym odczycie (`klienci.dane`); widok skrócony nie ma telefonu wcale, więc
// szablon idzie gałęzią bez numeru. Powód nieaktywności wysyłki liczy `powodNapisz` raz na kartę: ten sam dla przycisku
// „Napisz do klienta” w nagłówku i dla przycisku wysyłki w formularzu. Kanały: e-mail oraz, dla zamówienia z Allegro,
// wiadomość w Centrum wiadomości Allegro (domyślna, gdy konto ją wysyła); każdy kanał ma swój powód nieaktywności.
import Link from 'next/link'
import { Sekcja } from '@/app/ui'
import type { DaneKarty } from '@/lib/karta/dane'
import type { DaneKlienta } from '@/lib/klienci/odczyt'
import { when } from '@/lib/panel/format'
import { nazwyOsobFirmy } from '@/lib/panel/ustawienia-rezerwacji'
import type { PrismaClient } from '@prisma/client'
import { maskujAdres } from '@/lib/maile/transport'
import { adresZastepczyAllegro, EMAIL_NA_ADRES_ALLEGRO, KANAL, KANAL_SPRZEDAZY, NAZWA_KANALU, type KodKanalu } from '@/lib/wiadomosci/kanaly'
import { daneDoWiadomosci, klientDoWiadomosci } from '@/lib/wiadomosci/dane'
import { OPIS_STANU, wiadomosciZamowienia } from '@/lib/wiadomosci/lista'
import { szablonyWiadomosci } from '@/lib/wiadomosci/szablony'
import { nowyKluczFormularza } from '@/lib/wiadomosci/wysylka'
import { MAKS_TEMATU, MAKS_TRESCI, wypelnijSzablon } from '@/lib/wiadomosci/zmienne'
import { NapiszDoKlienta, type KanalFormularza, type SzablonFormularza } from './napisz-do-klienta'

/** Id formularza „Napisz do klienta” (cel przycisku w nagłówku karty). */
export const ID_NAPISZ = 'napisz-do-klienta'

export interface StanNapisz {
  /** null = wiadomość może wyjść choć jednym kanałem; tekst = powód dla przycisku w nagłówku. */
  powod: string | null
  kanaly: KanalFormularza[]
  domyslny: KodKanalu
}

/**
 * Kanały wiadomości dla zamówienia z powodami nieaktywności (liczone raz na kartę: nagłówek i formularz). Domyślny:
 * wiadomość w kanale sprzedaży, gdy działa; inaczej e-mail.
 */
export async function powodNapisz(db: PrismaClient, d: DaneKarty, klient: DaneKlienta | null): Promise<StanNapisz> {
  const sprzedazy = KANAL_SPRZEDAZY[d.o.channel]
  const kody: KodKanalu[] = sprzedazy ? [sprzedazy, 'EMAIL'] : ['EMAIL']
  if (!d.praca) {
    const powod = d.podglad?.powody.status ?? 'Konto sklepu w trybie „Tylko podgląd”: wiadomości z karty wysyłasz po włączeniu konta.'
    return { powod, kanaly: kody.map((kod) => ({ kod, nazwa: NAZWA_KANALU[kod], powod, maks: KANAL[kod].maksTresci, html: KANAL[kod].html })), domyslny: kody[0]! }
  }
  const rekord = klient?.stan === 'PELNY' ? klient.rekord : null
  const kanaly: KanalFormularza[] = []
  for (const kod of kody) {
    let powod = await KANAL[kod].dostepnosc(db, process.env, { channel: d.o.channel, channelAccountId: d.o.channelAccountId })
    if (!powod && kod === 'EMAIL' && rekord && !rekord.email?.trim()) powod = 'Zamówienie nie ma adresu e-mail.'
    // adres zastępczy Allegro: mail „wychodzi”, ale Allegro go odrzuca (serwer odmawia tak samo przy wysyłce)
    if (!powod && kod === 'EMAIL' && adresZastepczyAllegro(rekord?.email)) powod = EMAIL_NA_ADRES_ALLEGRO
    kanaly.push({ kod, nazwa: NAZWA_KANALU[kod], powod, maks: KANAL[kod].maksTresci, html: KANAL[kod].html })
  }
  const dziala = kanaly.find((k) => !k.powod)
  return { powod: dziala ? null : kanaly.map((k) => k.powod).join(' '), kanaly, domyslny: dziala?.kod ?? kody[0]! }
}

export async function Wiadomosci({ db, d, klient, uprawnienia, napisz }: { db: PrismaClient; d: DaneKarty; klient: DaneKlienta | null; uprawnienia: ReadonlySet<string>; napisz: StanNapisz | null }) {
  const moze = uprawnienia.has('zamowienia.wiadomosci')
  const pelne = uprawnienia.has('klienci.dane')
  const lista = await wiadomosciZamowienia(db, d.o.id)
  const nazwy = await nazwyOsobFirmy(db, [...new Set(lista.map((w) => w.actorId).filter((a) => a.startsWith('user:')).map((a) => a.slice(5)))])
  const now = new Date()
  if (!moze && !lista.length) return null

  let formularz: React.ReactNode = null
  if (moze) {
    const rekord = klient?.stan === 'PELNY' ? klient.rekord : null
    // pełny numer tylko z pełnego odczytu, który karta robi wyłącznie z `klienci.dane` (lib/klienci/odczyt.ts)
    const [dane, szablony] = await Promise.all([daneDoWiadomosci(db, d.o.id, klientDoWiadomosci(klient, pelne)), szablonyWiadomosci(db, { tylkoWlaczone: true })])
    const wypelnione: SzablonFormularza[] = []
    for (const s of szablony) {
      try {
        const w = wypelnijSzablon(s, dane?.wartosci ?? {})
        wypelnione.push({ id: s.id, nazwa: s.nazwa, temat: w.temat, tresc: w.tresc, braki: w.braki })
      } catch {
        // szablon z błędem składni (zapisany przed zmianą reguł): pomijamy, popraw w Ustawieniach
      }
    }
    const email = rekord?.email?.trim() || null
    const adresat = pelne ? (email ? `${email} (${NAZWA_KANALU.EMAIL} z zamówienia)` : 'brak adresu e-mail w danych zamówienia') : email ? maskujAdres(email) : 'adres e-mail z zamówienia (pełny adres widzą osoby z dostępem do danych klienta)'
    formularz = (
      <details className="kz-dodaj kz-odstep-gora" id={ID_NAPISZ}>
        <summary className="btn">Napisz do klienta</summary>
        <NapiszDoKlienta
          orderId={d.o.id}
          klucz={nowyKluczFormularza()}
          szablony={wypelnione}
          adresat={adresat}
          odpowiedzDo={dane?.sklep.odpowiedzDo ?? 'adres firmy'}
          nazwaSklepu={dane?.sklep.nazwa ?? d.nazwaKonta}
          kanaly={napisz?.kanaly ?? [{ kod: 'EMAIL', nazwa: NAZWA_KANALU.EMAIL, powod: null, maks: MAKS_TRESCI, html: true }]}
          domyslny={napisz?.domyslny ?? 'EMAIL'}
          maks={{ temat: MAKS_TEMATU, tresc: MAKS_TRESCI }}
        />
      </details>
    )
  }

  return (
    <Sekcja id="wiadomosci" tytul="Wiadomości do klienta">
      {lista.length === 0 ? (
        <p className="muted small kz-bez-marginesu">Brak wiadomości z karty. Odpowiedzi klienta przychodzą na skrzynkę firmy albo do Centrum wiadomości Allegro.</p>
      ) : (
        <ul className="kz-notatki">
          {lista.map((w) => (
            <li key={w.id}>
              <p className="small muted kz-bez-marginesu">
                {nazwy.get(w.actorId.replace(/^user:/, '')) ?? 'użytkownik'}, {when(w.kiedy, now)} · {w.szablon ? `szablon „${w.szablon}”` : 'własna treść'} · {NAZWA_KANALU[w.kanal as KodKanalu] ?? 'e-mail'} · {OPIS_STANU[w.stan] ?? w.stan}
                {w.adresat ? ` · ${w.adresat}` : ''}
              </p>
              <p className="kz-notatka">{w.usunieta ? <span className="muted">Treść usunięta razem z danymi klienta.</span> : (w.temat ?? '(bez tematu)')}</p>
              {w.blad && w.stan !== 'SENT' && <p className="small muted kz-bez-marginesu">Błąd: {w.blad}</p>}
              {pelne && !w.usunieta && (
                <Link className="small" href={`/zamowienia/${d.o.id}/wiadomosci/${w.id}`} prefetch={false}>
                  Pokaż treść
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
      {formularz}
    </Sekcja>
  )
}
