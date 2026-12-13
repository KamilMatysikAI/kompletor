'use server'
// Akcje rejestracji firmy. Logika i bramki w lib/hosting/rejestracja.ts; tu tylko formularz, IP,
// ciasteczko sesji i `after` (mail i rozgałęzienie zależne od bazy po wysłaniu odpowiedzi).
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { after } from 'next/server'
import { clientIp } from '@/lib/auth/limiter'
import { sessionCookieOpts } from '@/lib/auth/sesja-ciasteczko'
import { SESSION_COOKIE } from '@/lib/auth/sesje'
import { systemPrisma } from '@/lib/db'
import { DOKUMENTY, type RodzajDokumentu } from '@/lib/hosting/dokumenty'
import { POLE_PULAPKA, potwierdzRejestracje, wyslijFormularz, type PoleRejestracji } from '@/lib/hosting/rejestracja'

export interface RejestracjaState {
  message: string | null
  error: string | null
  bledy: Partial<Record<PoleRejestracji, string>>
  /** wpisane wartości do ponownego pokazania po błędzie */
  wartosci: { nazwa: string; nip: string; email: string }
}

const txt = (fd: FormData, k: string) => {
  const v = fd.get(k)
  return typeof v === 'string' ? v : ''
}

export async function zarejestruj(_prev: RejestracjaState, fd: FormData): Promise<RejestracjaState> {
  const h = await headers()
  const wersje: Partial<Record<RodzajDokumentu, string>> = {}
  for (const d of DOKUMENTY) wersje[d] = txt(fd, `wersja-${d}`)
  const wartosci = { nazwa: txt(fd, 'nazwa').slice(0, 200), nip: txt(fd, 'nip').slice(0, 30), email: txt(fd, 'email').slice(0, 200) }
  const r = await wyslijFormularz(
    systemPrisma(),
    {
      ...wartosci,
      zgodaRegulamin: fd.get('zgoda-regulamin') === 'tak',
      zgodaPowierzenie: fd.get('zgoda-powierzenie') === 'tak',
      zgodaMarketing: fd.get('zgoda-marketing') === 'tak',
      wersje,
      znacznik: txt(fd, 'znacznik'),
      pulapka: txt(fd, POLE_PULAPKA),
    },
    { ip: clientIp(h) },
    { env: process.env, poOdpowiedzi: (fn) => after(fn) },
  )
  if (r.ok) return { message: r.message, error: null, bledy: {}, wartosci }
  return { message: null, error: r.message, bledy: r.bledy ?? {}, wartosci }
}

export interface PotwierdzenieState {
  error: string | null
  /** link już użyty: zamiast ponownej próby przycisk logowania */
  doLogowania: boolean
}

export async function potwierdz(_prev: PotwierdzenieState, fd: FormData): Promise<PotwierdzenieState> {
  const h = await headers()
  const r = await potwierdzRejestracje(
    systemPrisma(),
    txt(fd, 't').slice(0, 200),
    { haslo: txt(fd, 'haslo').slice(0, 1100), powtorz: txt(fd, 'haslo2').slice(0, 1100) },
    { ip: clientIp(h) },
    { env: process.env, userAgent: h.get('user-agent'), poOdpowiedzi: (fn) => after(fn) },
  )
  if (!r.ok) return { error: r.message, doLogowania: r.powod === 'uzyty' || r.powod === 'konto-istnieje' }
  ;(await cookies()).set(SESSION_COOKIE, r.sesja.token, sessionCookieOpts(r.sesja.expiresAt))
  redirect('/pulpit?firma=nowa')
}
