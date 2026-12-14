// Rejestracja firmy (hosting): tylko `APP_MODE=hosted` i `REJESTRACJA_OTWARTA=1`, inaczej 404.
// Formularz na app/ui; logika w lib/hosting/rejestracja.ts. Odpowiedź po wysłaniu zawsze ta sama („sprawdź skrzynkę”).
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { dokumentyZEnv } from '@/lib/hosting/dokumenty'
import { politykaPrywatnosciUrl, rejestracjaOtwarta, znacznikFormularza } from '@/lib/hosting/rejestracja'
import { currentSession } from '@/lib/panel/kontekst'
import { FormularzRejestracji } from './formularz'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Załóż konto firmy', robots: { index: false, follow: false } }

export default async function Rejestracja() {
  if (!rejestracjaOtwarta(process.env)) notFound()
  if (await currentSession()) redirect('/pulpit')
  const dok = dokumentyZEnv(process.env)
  return (
    <main className="login">
      <div className="login-box rejestracja-box">
        <div className="brand login-brand">
          <b>Kompletor</b>
          <span>zamówienia i wysyłki</span>
        </div>
        <h1>Załóż konto firmy</h1>
        <p className="muted small">
          Pierwszy miesiąc jest bezpłatny i bez karty płatniczej. Po potwierdzeniu adresu e-mail ustawisz hasło i od razu wejdziesz do panelu swojej firmy. Potem płacisz za pakiet z dołu, fakturą z terminem 7 dni.
        </p>
        <FormularzRejestracji
          znacznik={znacznikFormularza(process.env, new Date())}
          dokumenty={dok.aktywne ? dok.dokumenty.map((d) => ({ rodzaj: d.rodzaj, nazwa: d.nazwa, wersja: d.wersja, url: d.url })) : []}
          polityka={politykaPrywatnosciUrl(process.env)}
        />
      </div>
      <p className="login-foot small muted">
        Masz już konto? <Link href="/logowanie">Zaloguj się</Link>
      </p>
    </main>
  )
}
