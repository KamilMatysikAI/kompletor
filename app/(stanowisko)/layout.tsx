// Stanowisko pakowania: pełny ekran bez menu panelu — komputer z ekranem dotykowym i skanerem kart.
// Sesję sprawdza tu requireLayoutSession (bez przekierowania hasła startowego), a strona jeszcze raz sama
// przez requirePermission (z uprawnieniem pakowanie.stanowisko; ona też odsyła na zmianę hasła startowego).
import type { ReactNode } from 'react'
import { requireLayoutSession } from '@/lib/panel/kontekst'
import { KOMUNIKAT_ZAWIESZENIA, tylkoOdczyt } from '@/lib/hosting/konto'
import { Baner } from '@/app/ui'
import './stanowisko.css'

export const dynamic = 'force-dynamic'

export default async function StanowiskoLayout({ children }: { children: ReactNode }) {
  const ctx = await requireLayoutSession()
  // zawieszona firma — pakujący od razu widzi, dlaczego zapis (spakowanie, etykieta) się nie uda.
  // Okres próbny i zaległa płatność nie dotyczą stanowiska (baner tylko w panelu); bez zapytań do bazy.
  const zawieszona = tylkoOdczyt(ctx.organization.hosting)
  return (
    <div className="st-root">
      {zawieszona && (
        <div className="st-page st-baner-konta">
          <Baner ton="blad" tytul="Konto zawieszone: tylko odczyt." rola="alert">
            {KOMUNIKAT_ZAWIESZENIA}
          </Baner>
        </div>
      )}
      {children}
    </div>
  )
}
