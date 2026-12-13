'use client'
// Potwierdzenie rejestracji z ustawieniem hasła: pola jak przy nowym haśle z linku resetu (app/ui, „Pokaż”), token w
// ukrytym polu (POST), hasła nie wracają w stanie formularza. Po sukcesie akcja przekierowuje na pulpit.
import { useActionState } from 'react'
import { Baner, PoleHasla, PrzyciskLink, Przycisk } from '@/app/ui'
import { potwierdz, type PotwierdzenieState } from '../akcje'

const START: PotwierdzenieState = { error: null, doLogowania: false }

export function FormularzPotwierdzenia({ token, min }: { token: string; min: number }) {
  const [state, action, pending] = useActionState(potwierdz, START)
  return (
    <form action={action} className="login-form" noValidate>
      <input type="hidden" name="t" value={token} />
      {state.error && <Baner ton="blad">{state.error}</Baner>}
      {state.doLogowania ? (
        <PrzyciskLink href="/logowanie" wariant="glowny" className="login-submit">
          Przejdź do logowania
        </PrzyciskLink>
      ) : (
        <>
          <PoleHasla id="haslo" name="haslo" etykieta="Hasło" autoComplete="new-password" minLength={min} maxLength={1024} required autoFocus pomoc={`Co najmniej ${min} znaków. Najprościej: kilka przypadkowych słów.`} />
          <PoleHasla id="haslo2" name="haslo2" etykieta="Powtórz hasło" autoComplete="new-password" minLength={min} maxLength={1024} required />
          <Przycisk wariant="glowny" type="submit" className="login-submit" ladowanie={pending}>
            {pending ? 'Zakładanie firmy…' : 'Ustaw hasło i załóż firmę'}
          </Przycisk>
        </>
      )}
    </form>
  )
}
