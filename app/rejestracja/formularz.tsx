'use client'
// Formularz rejestracji firmy. Pola i przyciski z app/ui; zgody jako osobne pola wyboru (regulamin i umowa
// powierzenia wymagane, maile o nowościach osobno, opcjonalnie, domyślnie odznaczone). Hasła tu nie ma: właściciel
// ustawia je na stronie potwierdzenia, po kliknięciu linku z maila. Pole-pułapka ukryte przed ludźmi i czytnikami ekranu.
// Po wysłaniu formularz zastępuje baner „sprawdź skrzynkę” (ta sama odpowiedź dla każdego adresu).
import { useActionState } from 'react'
import { Baner, PoleTekstowe, Przycisk } from '@/app/ui'
import { zarejestruj, type RejestracjaState } from './akcje'

const START: RejestracjaState = { message: null, error: null, bledy: {}, wartosci: { nazwa: '', nip: '', email: '' } }

interface DokumentWidok {
  rodzaj: string
  nazwa: string
  wersja: string
  url: string
}

function Zgoda({ name, blad, children }: { name: string; blad?: string; children: React.ReactNode }) {
  const id = `pole-${name}`
  return (
    <div className="rejestracja-zgoda">
      <label htmlFor={id}>
        <input id={id} type="checkbox" name={name} value="tak" aria-invalid={blad ? true : undefined} aria-describedby={blad ? `${id}-blad` : undefined} />
        <span>{children}</span>
      </label>
      {blad && (
        <p className="ui-blad" id={`${id}-blad`} role="alert">
          {blad}
        </p>
      )}
    </div>
  )
}

export function FormularzRejestracji({ znacznik, dokumenty, polityka }: { znacznik: string; dokumenty: DokumentWidok[]; polityka: string }) {
  const [state, action, pending] = useActionState(zarejestruj, START)
  if (state.message)
    return (
      <Baner ton="sukces" rola="status" tytul="Prawie gotowe.">
        {state.message}
      </Baner>
    )
  const b = state.bledy
  const regulamin = dokumenty.find((d) => d.rodzaj === 'regulamin')
  const powierzenie = dokumenty.find((d) => d.rodzaj === 'umowa-powierzenia')
  const link = (d: DokumentWidok | undefined, tekst: string) =>
    d ? (
      <a href={d.url} target="_blank" rel="noopener noreferrer">
        {tekst}
      </a>
    ) : (
      tekst
    )
  return (
    <form action={action} className="login-form" noValidate>
      {state.error && <Baner ton="blad">{state.error}</Baner>}
      <input type="hidden" name="znacznik" value={znacznik} />
      {dokumenty.map((d) => (
        <input key={d.rodzaj} type="hidden" name={`wersja-${d.rodzaj}`} value={d.wersja} />
      ))}
      <div className="rejestracja-pulapka" aria-hidden="true">
        <label htmlFor="strona_www">Zostaw to pole puste</label>
        <input id="strona_www" name="strona_www" type="text" tabIndex={-1} autoComplete="off" data-1p-ignore="" data-lpignore="true" defaultValue="" />
      </div>
      <PoleTekstowe id="nazwa" name="nazwa" etykieta="Nazwa firmy" autoComplete="organization" defaultValue={state.wartosci.nazwa} blad={b.nazwa} required maxLength={120} />
      <PoleTekstowe id="nip" name="nip" etykieta="NIP" inputMode="numeric" autoComplete="off" pomoc="10 cyfr, np. 7792512345" defaultValue={state.wartosci.nip} blad={b.nip} required />
      <PoleTekstowe id="email" name="email" type="email" etykieta="E-mail" autoComplete="email" pomoc="Na ten adres wyślemy link do potwierdzenia. Hasło ustawisz po kliknięciu linku. To będzie Twój login." defaultValue={state.wartosci.email} blad={b.email} required />
      <div className="rejestracja-zgody">
        <Zgoda name="zgoda-regulamin" blad={b.zgodaRegulamin}>
          Akceptuję {link(regulamin, 'regulamin usługi')}
          {regulamin ? ` (wersja ${regulamin.wersja})` : ''} i oświadczam, że mogę zawrzeć umowę w imieniu firmy.
        </Zgoda>
        <Zgoda name="zgoda-powierzenie" blad={b.zgodaPowierzenie}>
          Akceptuję {link(powierzenie, 'umowę powierzenia przetwarzania danych osobowych')}
          {powierzenie ? ` (wersja ${powierzenie.wersja})` : ''}.
        </Zgoda>
        <Zgoda name="zgoda-marketing">Chcę dostawać mailem informacje o nowościach w Kompletorze (opcjonalnie, zgodę możesz wycofać w każdej chwili).</Zgoda>
      </div>
      <div className="small muted rejestracja-uwagi">
        <p>Zakładając firmę, prosisz o rozpoczęcie usługi przed upływem 14 dni na odstąpienie od umowy.</p>
        <p>
          Jak przetwarzamy dane:{' '}
          <a href={polityka} target="_blank" rel="noopener noreferrer">
            polityka prywatności
          </a>
        </p>
      </div>
      <Przycisk wariant="glowny" type="submit" className="login-submit" ladowanie={pending}>
        {pending ? 'Wysyłanie…' : 'Załóż konto'}
      </Przycisk>
    </form>
  )
}
