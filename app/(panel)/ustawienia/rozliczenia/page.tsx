// Ustawienia → Dokumenty i faktury → Rozliczenia: pakiet i stan konta u dostawcy Kompletora, limity i zużycie
// w bieżącym miesiącu, dane do faktury, osoby do kontaktu i zaakceptowane dokumenty. Tylko na instalacji prowadzonej
// dla wielu firm (`APP_MODE=hosted`); w self-hoście ekranu nie ma (404). Same odczyty, bez akcji.
import { notFound } from 'next/navigation'
import { Baner, Karta, ListaOpisowa, NaglowekStrony, Odznaka, PrzyciskLink, Tabela, type KolumnaTabeli, type WierszTabeli } from '@/app/ui'
import { dokumentyInstancji, historiaAkceptacji } from '@/lib/hosting/dokumenty'
import type { StanHostingu } from '@/lib/hosting/konto'
import { widokRozliczen } from '@/lib/hosting/rozliczenia'
import { requirePermission } from '@/lib/panel/kontekst'
import { listMembers, maKontoHostingu } from '@/lib/panel/uzytkownicy'

export const metadata = { title: 'Rozliczenia' }

const DZIEN = new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', day: 'numeric', month: 'long', year: 'numeric' })
const CHWILA = new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', dateStyle: 'medium', timeStyle: 'short' })
const LICZBA = new Intl.NumberFormat('pl-PL')
const ZL = new Intl.NumberFormat('pl-PL', { style: 'currency', currency: 'PLN' })

type Ton = 'sukces' | 'info' | 'ostrzezenie' | 'blad' | 'neutralny'
const STAN: Record<StanHostingu, { nazwa: string; ton: Ton }> = {
  trial: { nazwa: 'Okres próbny', ton: 'info' },
  active: { nazwa: 'Aktywne', ton: 'sukces' },
  past_due: { nazwa: 'Zaległa płatność', ton: 'ostrzezenie' },
  suspended: { nazwa: 'Zawieszone', ton: 'blad' },
  closed: { nazwa: 'Zamknięte', ton: 'blad' },
}

const KOLUMNY_ZUZYCIA: KolumnaTabeli[] = [
  { klucz: 'co', etykieta: 'Co liczymy' },
  { klucz: 'ile', etykieta: 'Teraz', wyrownanie: 'prawo' },
  { klucz: 'limit', etykieta: 'Limit pakietu', wyrownanie: 'prawo' },
  { klucz: 'stan', etykieta: 'Stan' },
]

const KOLUMNY_DOKUMENTOW: KolumnaTabeli[] = [
  { klucz: 'dokument', etykieta: 'Dokument' },
  { klucz: 'wersja', etykieta: 'Wersja', szerokosc: '11ch' },
  { klucz: 'kiedy', etykieta: 'Zaakceptowany', szerokosc: '19ch' },
  { klucz: 'kto', etykieta: 'Przez' },
]

export default async function Rozliczenia() {
  const ctx = await requirePermission('ustawienia')
  // self-host i firma bez konta hostingu: ekranu nie ma (404) niezależnie od uprawnień osoby
  if (!maKontoHostingu(ctx.organization.hosting)) notFound()
  const dok = dokumentyInstancji()
  const [w, osoby, historia] = await Promise.all([
    widokRozliczen(ctx.db),
    listMembers({ userId: ctx.user.id, organizationId: ctx.organization.organizationId }),
    historiaAkceptacji(ctx.db, dok),
  ])
  const k = w.konto
  const stan = k ? STAN[k.stan] : null
  const termin =
    k?.stan === 'trial' && k.koniecProby ? `do ${DZIEN.format(new Date(k.koniecProby))}` : k?.stan === 'past_due' && k.terminPlatnosci ? `termin ${DZIEN.format(new Date(k.terminPlatnosci))}` : null
  const wierszeZuzycia: WierszTabeli[] = w.zuzycie.map((z) => ({
    id: z.klucz,
    komorki: {
      co: z.nazwa,
      ile: LICZBA.format(z.wartosc),
      limit: z.limit === null ? <span className="muted">bez limitu</span> : LICZBA.format(z.limit),
      stan: z.ponad ? <Odznaka ton="ostrzezenie">ponad limit</Odznaka> : z.limit === null ? <span className="muted">–</span> : <Odznaka ton="sukces">w limicie</Odznaka>,
    },
  }))
  const wlasciciele = (osoby ?? []).filter((o) => o.active && o.role === 'WLASCICIEL')
  const p = w.profil
  return (
    <>
      <NaglowekStrony tytul="Rozliczenia" podtytul="Twój pakiet w Kompletorze, wykorzystanie w tym miesiącu i dane, na które wystawiamy faktury." />
      <Karta tytul="Pakiet i stan konta">
        {k && stan ? (
          <ListaOpisowa
            kolumny={2}
            pozycje={[
              { etykieta: 'Pakiet', wartosc: k.pakiet ?? <span className="muted">nie podano</span> },
              {
                etykieta: 'Stan konta',
                wartosc: (
                  <>
                    <Odznaka ton={stan.ton}>{stan.nazwa}</Odznaka> {termin && <span className="muted small">{termin}</span>}
                  </>
                ),
              },
              ...(k.komunikat ? [{ etykieta: 'Wiadomość od dostawcy', wartosc: k.komunikat }] : []),
            ]}
          />
        ) : (
          <p className="muted">Konto nie ma jeszcze przypisanego pakietu. Do tego czasu Kompletor działa bez limitów.</p>
        )}
      </Karta>
      <Karta tytul={`Wykorzystanie: ${w.miesiac}`} opis="Przekroczenie limitu niczego nie wyłącza: zamówienia dalej wpadają, a o dopłacie informuje dostawca.">
        <Tabela id="rozliczenia-zuzycie" etykieta="Wykorzystanie pakietu w bieżącym miesiącu" kolumny={KOLUMNY_ZUZYCIA} wiersze={wierszeZuzycia} />
        {w.ai.wywolania > 0 && (
          <p className="muted small">
            Asystent AI w tym miesiącu: {LICZBA.format(w.ai.wywolania)} zapytań, koszt {ZL.format(w.ai.kosztGrosze / 100)}.
          </p>
        )}
      </Karta>
      <Karta
        tytul="Dane do faktury"
        opis="Faktury za Kompletora wystawiamy na dane z ekranu Dane firmy."
        akcje={
          <PrzyciskLink href="/ustawienia/firma" rozmiar="sm">
            Zmień dane firmy
          </PrzyciskLink>
        }
      >
        {w.brakiProfilu.length > 0 && (
          <Baner ton="ostrzezenie" rola="status">
            Do uzupełnienia: {w.brakiProfilu.join(', ')}.
          </Baner>
        )}
        <ListaOpisowa
          kolumny={2}
          pozycje={[
            { etykieta: 'Nazwa', wartosc: p.nazwa ?? '–' },
            { etykieta: 'NIP', wartosc: p.nip ?? '–' },
            { etykieta: 'Adres', wartosc: p.adres ? `${p.adres.ulica}, ${p.adres.kodPocztowy} ${p.adres.miasto}` : '–' },
            { etykieta: 'E-mail biura', wartosc: p.emailBiura ?? p.email ?? '–' },
          ]}
        />
      </Karta>
      <Karta
        tytul="Kontakt w sprawie rozliczeń"
        opis="Wiadomości o pakiecie i płatnościach dostają właściciele firmy na swoje adresy e-mail."
        akcje={
          osoby ? (
            <PrzyciskLink href="/ustawienia/uzytkownicy" rozmiar="sm">
              Użytkownicy i uprawnienia
            </PrzyciskLink>
          ) : undefined
        }
      >
        {osoby === null ? (
          <p className="muted">Listę osób widzi ktoś z uprawnieniem do zarządzania użytkownikami.</p>
        ) : wlasciciele.length ? (
          <ListaOpisowa pozycje={wlasciciele.map((o) => ({ klucz: o.userId, etykieta: o.name, wartosc: o.email }))} />
        ) : (
          <p className="muted">Firma nie ma aktywnego właściciela.</p>
        )}
      </Karta>
      <Karta
        tytul="Zaakceptowane dokumenty"
        opis={dok.aktywne ? 'Regulamin usługi i umowa powierzenia przetwarzania danych. Nową wersję właściciel akceptuje przy wejściu do panelu.' : undefined}
      >
        {historia.length ? (
          <Tabela
            id="rozliczenia-dokumenty"
            etykieta="Zaakceptowane dokumenty"
            kolumny={KOLUMNY_DOKUMENTOW}
            wiersze={historia.map((h, i) => ({
              id: `${h.rodzaj}-${h.wersja}-${i}`,
              komorki: {
                dokument: (
                  <>
                    {h.nazwa} {h.biezaca && <Odznaka ton="sukces" rozmiar="sm">obowiązuje</Odznaka>}
                  </>
                ),
                wersja: h.wersja,
                kiedy: CHWILA.format(h.kiedy),
                // e-mail tylko dla osób, które i tak widzą listę użytkowników
                kto: ctx.permissions.has('uzytkownicy') ? h.kto : h.imie,
              },
            }))}
          />
        ) : (
          <p className="muted">{dok.aktywne ? 'Brak zaakceptowanych dokumentów.' : 'Na tej instalacji akceptacja dokumentów nie jest wymagana.'}</p>
        )}
      </Karta>
    </>
  )
}
