// Potwierdzenie rejestracji. Wejście GET niczego nie zakłada (skanery linków w poczcie otwierają linki
// same); firma powstaje dopiero przyciskiem (akcja POST). Strona publiczna z `Referrer-Policy: no-referrer` (proxy.ts).
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { systemPrisma } from '@/lib/db'
import { rejestracjaDoPotwierdzenia, rejestracjaOtwarta } from '@/lib/hosting/rejestracja'
import { MIN_PASSWORD_LENGTH } from '@/lib/auth/hasla'
import { FormularzPotwierdzenia } from './formularz'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Potwierdź rejestrację', robots: { index: false, follow: false }, referrer: 'no-referrer' as const }

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> }
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

export default async function PotwierdzRejestracje({ searchParams }: Props) {
  if (!rejestracjaOtwarta(process.env)) notFound()
  const token = one((await searchParams).t)
  const info = await rejestracjaDoPotwierdzenia(systemPrisma(), token).catch(() => null)
  return (
    <main className="login">
      <div className="login-box">
        <div className="brand login-brand">
          <b>Kompletor</b>
          <span>zamówienia i wysyłki</span>
        </div>
        {info ? (
          <>
            <h1 style={{ overflowWrap: 'anywhere' }}>Załóż firmę {info.nazwa}</h1>
            <p className="muted small">
              Ustaw hasło do konta i kliknij przycisk. Firma powstanie od razu, a Ty wejdziesz do jej panelu. Okres próbny trwa miesiąc i nic nie kosztuje.
            </p>
            <FormularzPotwierdzenia token={token ?? ''} min={MIN_PASSWORD_LENGTH} />
          </>
        ) : (
          <>
            <h1>Link nieważny</h1>
            <p className="muted small">Link wygasł (działa 24 godziny), został już użyty albo firma powstała z innego linku. Jeśli firma już powstała, zaloguj się. Jeśli nie, załóż konto jeszcze raz.</p>
            <div className="stack" style={{ marginTop: 16 }}>
              <Link className="btn primary login-submit" href="/logowanie" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                Przejdź do logowania
              </Link>
              <Link className="btn login-submit" href="/rejestracja" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                Załóż konto jeszcze raz
              </Link>
            </div>
          </>
        )}
      </div>
    </main>
  )
}
