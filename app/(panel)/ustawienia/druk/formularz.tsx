'use client'
// Ustawienia → Druk: formularze stanowisk. Walidacja wyłącznie po stronie serwera (lib/druk/stanowiska.ts).
// Token i kod instalacyjny widać tylko raz, w stanie formularza po utworzeniu (wzór: klucze API).
// wyniki jako toasty (useToast), kod stanowiska tworzy się z nazwy (własny kod w „Zaawansowane”), bez stylów
// inline (klasy druk-* w app/panel.css).
import type { TworcaKlucza } from '@/lib/api/zarzadzanie'
import { Tworca } from '../klucze-api/tworca'
import Link from 'next/link'
import { useActionState, useEffect, useRef, useState } from 'react'
import { dodaj, testuj, uniewaznij, utworzToken, wylacz, zapiszRouting, zmienNazwe } from './akcje'
import { BRAK_UPRAWNIENIA_TOKENU, STAN_AKCJI, STAN_TOKENU, type StanAkcji } from './stan-formularzy'
import { PoleTekstowe, Przycisk, PrzyciskPotwierdz, useToast, Zaawansowane } from '@/app/ui'
import { jestEtykietowaKolorowa, kodZNazwy, MSG_ETYKIETY_TYLKO_PLIKI, rolaDozwolonaDlaTypu, type TypZlecenia } from '@/lib/druk/role'

/** Wynik akcji jako toast: każdy nowy stan (nowy obiekt z useActionState) pokazuje swój komunikat raz. */
function Komunikat({ s }: { s: { error: string | null; ok?: string | null } }) {
  const toast = useToast()
  const poprzedni = useRef(s)
  useEffect(() => {
    if (s === poprzedni.current) return
    poprzedni.current = s
    if (s.error) toast.blad(s.error)
    else if (s.ok) toast.sukces(s.ok)
  }, [s, toast])
  return null
}

export function NoweStanowisko() {
  const [s, action, pending] = useActionState(dodaj, STAN_AKCJI)
  const [nazwa, setNazwa] = useState('')
  const [kod, setKod] = useState('')
  // po dodaniu pola od nowa
  useEffect(() => {
    if (s.ok) {
      setNazwa('')
      setKod('')
    }
  }, [s])
  const zNazwy = kodZNazwy(nazwa)
  return (
    <form action={action} aria-label="Nowe stanowisko druku">
      {/* druk-nowe-linia: pole i przycisk w jednym wierszu, opis pod spodem na całą szerokość; pole o stałej szerokości */}
      <div className="druk-nowe-linia">
        <PoleTekstowe
          id="d-nazwa"
          name="nazwa"
          etykieta="Nazwa stanowiska"
          maxLength={80}
          required
          placeholder="Pakowanie przy oknie"
          autoComplete="off"
          value={nazwa}
          onChange={(e) => setNazwa(e.target.value)}
          pomoc={
            nazwa.trim() ? (
              <>
                Kod stanowiska: <span className="mono">{kod.trim() || zNazwy}</span> (instalator pyta o niego przy instalacji)
              </>
            ) : (
              'Np. „Pakowanie przy oknie”. Kod stanowiska utworzy się z nazwy.'
            )
          }
        />
        <Przycisk type="submit" wariant="glowny" ladowanie={pending}>
          Dodaj stanowisko
        </Przycisk>
      </div>
      <Zaawansowane tytul="Własny kod stanowiska">
        <PoleTekstowe
          id="d-kod"
          name="kod"
          etykieta="Kod stanowiska"
          className="druk-kod-pole"
          maxLength={50}
          pattern="[A-Za-z0-9_\-]{1,50}"
          placeholder={nazwa.trim() ? zNazwy : 'magazyn-1'}
          autoComplete="off"
          title="Litery bez polskich znaków, cyfry, - i _"
          value={kod}
          onChange={(e) => setKod(e.target.value)}
          opcjonalne
          pomoc="Puste = z nazwy. Gdy taki kod już jest, dostanie końcówkę -2, -3…"
        />
      </Zaawansowane>
      <Komunikat s={s} />
    </form>
  )
}

export function NazwaStanowiska({ id, nazwa }: { id: string; nazwa: string }) {
  const [s, action, pending] = useActionState(zmienNazwe, STAN_AKCJI)
  return (
    <form action={action} aria-label="Nazwa stanowiska" className="druk-wiersz">
      <input type="hidden" name="id" value={id} />
      <div className="field">
        <label htmlFor={`n-${id}`}>Nazwa</label>
        <input className="input" id={`n-${id}`} name="nazwa" maxLength={80} required defaultValue={nazwa} />
      </div>
      <button className="btn" type="submit" disabled={pending}>
        Zmień nazwę
      </button>
      <Komunikat s={s} />
    </form>
  )
}

export function WlaczWylacz({ id, nazwa, wylaczone, korzystaja = [] }: { id: string; nazwa: string; wylaczone: boolean; /** „Pakowanie 2: etykiety” — kto drukuje na drukarkach tego komputera. */ korzystaja?: string[] }) {
  const [s, action, pending] = useActionState(wylacz, STAN_AKCJI)
  return (
    <form action={action} className="druk-wiersz-srodek">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="wylacz" value={wylaczone ? 'nie' : 'tak'} />
      <PrzyciskPotwierdz
        wariant={wylaczone ? "drugorzedny" : "niebezpieczny"}
        disabled={pending}
        pomin={wylaczone}
        tytul={`Wyłączyć stanowisko „${nazwa}”?`}
        pytanie={
          korzystaja.length
            ? `Program druku na tym komputerze od razu dostanie odmowę, a stanowisko zniknie z wyboru przy „Drukuj”. Na drukarkach tego komputera drukują też inne stanowiska i ich wydruki przestaną wychodzić: ${korzystaja.join('; ')}.`
            : 'Program druku na tym komputerze od razu dostanie odmowę, a stanowisko zniknie z wyboru przy „Drukuj”.'
        }
        tak="Wyłącz stanowisko"
      >
        {wylaczone ? "Włącz stanowisko" : "Wyłącz stanowisko"}
      </PrzyciskPotwierdz>
      <Komunikat s={s} />
    </form>
  )
}

export function TokenStanowiska({
  id,
  nazwa,
  maToken,
  utworzono,
  pobranieUrl,
  tworca = null,
  mozeTworzyc = true,
}: {
  id: string
  nazwa: string
  maToken: boolean
  utworzono: string | null
  pobranieUrl: string | null
  /** kto utworzył obecny token (oznaczenie, gdy osoba nie ma już dostępu do firmy) */
  tworca?: TworcaKlucza | null
  /** nowy token tylko z uprawnieniem „Stanowisko pakowania” (token pobiera etykiety z adresem klienta) */
  mozeTworzyc?: boolean
}) {
  const [s, action, pending] = useActionState(utworzToken, STAN_TOKENU)
  const [u, uAction, uPending] = useActionState(uniewaznij, STAN_AKCJI)
  const [skopiowano, setSkopiowano] = useState('')
  const kopiuj = async (co: string, tekst: string) => {
    try {
      await navigator.clipboard.writeText(tekst)
      setSkopiowano(co)
    } catch {
      setSkopiowano('')
    }
  }
  const nowy = s.utworzony?.stationId === id ? s.utworzony : null
  return (
    <div>
      {nowy && (
        <div className="banner leaf-soft" role="status" key={nowy.token.slice(-8)}>
          <div>
            <b>Kod instalacyjny dla „{nowy.stanowisko}”.</b> Skopiuj go teraz i wklej w instalatorze na komputerze w magazynie
            (<span className="mono">Zainstaluj.cmd</span>). Kod widać <b>tylko raz</b>: po odświeżeniu strony zostanie samo „token utworzony”. Kod
            zawiera token: nie wysyłaj go mailem ani czatem, przepisz albo przenieś na pendrivie.
            {nowy.ostrzezenie && (
              <div className="banner amber druk-kod-blok" role="alert">
                {nowy.ostrzezenie}
              </div>
            )}
            <div className="druk-kod-blok">
              <code className="mono druk-kod" aria-label="Kod instalacyjny">
                {nowy.kod}
              </code>
            </div>
            <div className="druk-kod-blok druk-wiersz-srodek">
              <button className="btn primary" type="button" onClick={() => kopiuj('kod', nowy.kod)}>
                {skopiowano === 'kod' ? 'Skopiowano kod' : 'Kopiuj kod instalacyjny'}
              </button>
              <button className="btn" type="button" onClick={() => kopiuj('token', nowy.token)}>
                {skopiowano === 'token' ? 'Skopiowano token' : 'Kopiuj sam token (ręczna konfiguracja)'}
              </button>
            </div>
            {pobranieUrl && (
              <div className="small druk-kod-blok">
                Paczka programu: <a href={pobranieUrl} download>pobierz Kompletor-Druk (ZIP)</a>
              </div>
            )}
          </div>
        </div>
      )}
      <div className="druk-wiersz-srodek">
        <span className="small">
          {maToken ? (
            <>
              token utworzony {utworzono}
              {tworca && (
                <>
                  , utworzył: <Tworca tworca={tworca} aktywny />
                </>
              )}
            </>
          ) : (
            <span className="muted">brak aktywnego tokenu</span>
          )}
        </span>
        <form action={action} onSubmit={() => setSkopiowano('')}>
          <input type="hidden" name="id" value={id} />
          <PrzyciskPotwierdz
            disabled={pending}
            powodWylaczenia={mozeTworzyc ? undefined : BRAK_UPRAWNIENIA_TOKENU}
            pomin={!maToken}
            tytul={`Utworzyć nowy token dla „${nazwa}”?`}
            pytanie="Poprzedni przestanie działać od razu: program druku na komputerze dostanie odmowę, dopóki nie wkleisz nowego kodu w instalatorze."
            tak="Utwórz nowy token"
          >
            {pending ? "Tworzenie…" : maToken ? "Nowy token (unieważnia obecny)" : "Utwórz token i kod instalacyjny"}
          </PrzyciskPotwierdz>
        </form>
        {maToken && (
          <form action={uAction}>
            <input type="hidden" name="id" value={id} />
            <PrzyciskPotwierdz wariant="niebezpieczny" disabled={uPending} tytul={`Unieważnić token „${nazwa}”?`} pytanie="Program druku na komputerze od razu dostanie odmowę.">
              Unieważnij token
            </PrzyciskPotwierdz>
          </form>
        )}
        <Komunikat s={s} />
        <Komunikat s={u} />
      </div>
    </div>
  )
}

const TYPY: [TypZlecenia, string][] = [
  ['karta', 'Karty zamówień'],
  ['lista', 'Lista wysyłkowa'],
  ['spis', 'Spis produktów'],
  ['etykieta', 'Etykiety'],
  ['plik', 'Pliki produktów'],
]

/** drukarka do wyboru w „Co na jakiej drukarce”: wartość `rola` (ten komputer) albo `<id>:<rola>`. */
export interface OpcjaDrukarki {
  wartosc: string
  etykieta: string
}

/** rola z wartości przypisania: `rola` (ten komputer) albo `<id>:<rola>` */
const rolaWartosci = (w: string) => w.slice(w.lastIndexOf(':') + 1)

/**
 * „Co na jakiej drukarce”: każdy rodzaj wydruku wybiera drukarkę z listy drukarek wszystkich włączonych stanowisk
 * firmy. Obecne przypisanie spoza listy (komputer wyłączony albo drukarka zniknęła z raportu) zostaje
 * na liście z dopiskiem, żeby zapis innego pola go nie zmienił po cichu. Drukarka etykiet kolorowych jest do wyboru
 * tylko w polu „Pliki produktów” (serwer odrzuca inne przypisanie); takie przypisanie zapisane wcześniej zostaje
 * w polu jako nieprawidłowe, z prośbą o zmianę.
 */
export function Routing({ id, wartosci, opcje, obecne }: { id: string; wartosci: Record<string, string>; opcje: OpcjaDrukarki[]; obecne: Record<string, string> }) {
  const [s, action, pending] = useActionState(zapiszRouting, STAN_AKCJI)
  return (
    <form action={action} aria-label="Przypisanie drukarek" className="druk-nowe">
      <input type="hidden" name="id" value={id} />
      {TYPY.map(([t, opis]) => {
        const w = wartosci[t]!
        // pliki produktów bez drukarki etykiet kolorowych w firmie: spokojna informacja, nie błąd (firma może ich nie drukować)
        // (domyślne przypisanie na ten komputer, który nie zgłasza żadnej drukarki etykiet kolorowych)
        const bezEtykiet = t === 'plik' && !opcje.some((o) => o.wartosc === w) && w.startsWith('ETYKIETY_') && !opcje.some((o) => o.wartosc.startsWith('ETYKIETY_'))
        const etykietyGdzieIndziej = opcje.some((o) => /:ETYKIETY_/.test(o.wartosc))
        const brakuje = bezEtykiet ? 'nie wybrano: ten komputer nie ma drukarki etykiet kolorowych' : `${obecne[t] ?? w} (niedostępna)`
        const dozwolone = opcje.filter((o) => rolaDozwolonaDlaTypu(t, rolaWartosci(o.wartosc)))
        const zlaRola = !rolaDozwolonaDlaTypu(t, rolaWartosci(w))
        const lista = zlaRola
          ? [{ wartosc: w, etykieta: `${opcje.find((o) => o.wartosc === w)?.etykieta ?? obecne[t] ?? w} (nieprawidłowe, wybierz inną)` }, ...dozwolone]
          : dozwolone.some((o) => o.wartosc === w)
            ? dozwolone
            : [{ wartosc: w, etykieta: brakuje }, ...dozwolone]
        const pomocId = t === 'plik' || zlaRola ? `r-${id}-${t}-pomoc` : undefined
        return (
          <div className={`field${t === 'plik' ? ' druk-pole-plikow' : ''}`} key={t}>
            <label htmlFor={`r-${id}-${t}`}>{opis}</label>
            <select className="input druk-select" id={`r-${id}-${t}`} name={`r-${t}`} defaultValue={w} {...(pomocId ? { 'aria-describedby': pomocId } : {})} {...(zlaRola ? { 'aria-invalid': true } : {})}>
              {lista.map((o) => (
                <option key={o.wartosc} value={o.wartosc}>
                  {o.etykieta}
                </option>
              ))}
            </select>
            {zlaRola && (
              <p className="ui-pomoc druk-zle-przypisanie" id={pomocId} data-zle-przypisanie={t}>
                {MSG_ETYKIETY_TYLKO_PLIKI} Wybierz inną drukarkę i kliknij „Zapisz przypisanie”.
              </p>
            )}
            {t === 'plik' && (
              <p className="ui-pomoc" id={pomocId}>
                {bezEtykiet &&
                  (etykietyGdzieIndziej
                    ? 'Możesz wybrać drukarkę etykiet innego komputera. Jeśli z tego stanowiska nie drukujesz plików przy produktach, zostaw to pole. '
                    : 'Żaden komputer firmy nie zgłasza drukarki etykiet kolorowych. Jeśli nie drukujesz plików przy produktach, zostaw to pole. ')}
                Tu idą pliki produktów, gdy rodzaj pliku nie ma własnej drukarki. Rodzaje plików: <Link href="/ustawienia/pliki-druku">Pliki do druku</Link>.
              </p>
            )}
          </div>
        )
      })}
      <button className="btn" type="submit" disabled={pending}>
        Zapisz przypisanie
      </button>
      <Komunikat s={s} />
    </form>
  )
}

export function WydrukTestowy({ id, rola }: { id: string; rola: string }) {
  const [s, action, pending] = useActionState(testuj, STAN_AKCJI)
  // strona testowa A4 na drukarce etykiet kolorowych (druk bez skalowania) wyszłaby przycięta
  if (jestEtykietowaKolorowa(rola)) return <p className="small muted druk-bez-testu">Wydruk testowy niedostępny: sprawdź wydrukiem pliku z karty produktu.</p>
  return (
    <form action={action} className="druk-wiersz-srodek">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="rola" value={rola} />
      <button className="btn small" type="submit" disabled={pending}>
        {pending ? 'Wysyłanie…' : 'Wydruk testowy'}
      </button>
      <Komunikat s={s} />
    </form>
  )
}
