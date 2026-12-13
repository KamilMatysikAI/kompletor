// Poczta instancji: serwer poczty, który ustawia administrator instalacji prowadzonej dla wielu firm, a nie firma.
// Służy jednej rzeczy: zaproszeniu pierwszego właściciela firmy założonej przez API operatora. Nowa firma nie ma jeszcze
// własnej poczty (Ustawienia → Komunikacja i poczta → Poczta), więc zwykła droga zaproszeń (lib/poczta/zaproszenia.ts)
// dałaby tylko link do skopiowania.
//
// Bramki: tryb hostingu (`APP_MODE=hosted`), `POCZTA_WYSYLKA=1` (ta sama zmienna co cała wysyłka maili instancji)
// i komplet `POCZTA_INSTANCJI_*` (serwer, port, nadawca). Brak którejkolwiek = `delivered: false`: API operatora oddaje
// wtedy link operatorowi, a konto z tego linku ma hasło do zmiany przy pierwszym logowaniu (jak link skopiowany).
// Hasło serwera tylko z env (`POCZTA_INSTANCJI_HASLO`), nigdy w bazie i w logu. Link i adres nie trafiają do logu.
import { appModeOf } from '../db'
import { ROLE_LABEL } from '../auth/uprawnienia'
import type { InvitationMessage, InvitationSender } from '../auth/zaproszenia'
import { renderujMail } from '../maile'
import { BEZPIECZENSTWO, maskujAdres, poprawnyAdres, transportSmtp, type Bezpieczenstwo, type KonfiguracjaSmtp, type TransportPoczty, type WynikSmtp } from '../maile/transport'
import { wysylkaPocztyZEnv } from '../poczta/ustawienia'

type Env = Record<string, string | undefined>

export interface PocztaInstancji {
  smtp: KonfiguracjaSmtp
  nadawca: { email: string; nazwa: string }
}

/** Kolor przycisku w mailu instancji (marka Kompletora, nie firmy). */
const KOLOR = '#1f6feb'
export const DOMYSLNA_NAZWA_NADAWCY = 'Kompletor'

/**
 * Konfiguracja z env albo powód, dla którego jej nie ma (do logu, bez sekretów). Port domyślny 587, zabezpieczenie
 * domyślne STARTTLS. Serwer lokalny jest dozwolony: ustawia go administrator instalacji, nie firma.
 */
export function pocztaInstancjiZEnv(env: Env): { ok: true; poczta: PocztaInstancji } | { ok: false; powod: string } {
  if (appModeOf(env) !== 'hosted') return { ok: false, powod: 'instalacja nie jest w trybie hostingu' }
  let wysylka: boolean
  try {
    wysylka = wysylkaPocztyZEnv(env)
  } catch {
    return { ok: false, powod: 'zła wartość POCZTA_WYSYLKA' }
  }
  if (!wysylka) return { ok: false, powod: 'wysyłka maili na instancji wyłączona (POCZTA_WYSYLKA)' }
  const host = (env['POCZTA_INSTANCJI_HOST'] ?? '').trim()
  const email = (env['POCZTA_INSTANCJI_NADAWCA'] ?? '').trim()
  if (!host || !email) return { ok: false, powod: 'brak POCZTA_INSTANCJI_HOST albo POCZTA_INSTANCJI_NADAWCA' }
  if (!poprawnyAdres(email)) return { ok: false, powod: 'POCZTA_INSTANCJI_NADAWCA nie jest adresem e-mail' }
  const portRaw = (env['POCZTA_INSTANCJI_PORT'] ?? '').trim()
  const port = portRaw ? Number(portRaw) : 587
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, powod: 'POCZTA_INSTANCJI_PORT poza zakresem 1–65535' }
  const bezp = ((env['POCZTA_INSTANCJI_BEZPIECZENSTWO'] ?? '').trim().toUpperCase() || 'STARTTLS') as Bezpieczenstwo
  if (!(BEZPIECZENSTWO as readonly string[]).includes(bezp)) return { ok: false, powod: 'POCZTA_INSTANCJI_BEZPIECZENSTWO: STARTTLS, TLS albo BRAK' }
  const login = (env['POCZTA_INSTANCJI_LOGIN'] ?? '').trim() || null
  const haslo = env['POCZTA_INSTANCJI_HASLO'] || null
  const nazwa = (env['POCZTA_INSTANCJI_NAZWA_NADAWCY'] ?? '').trim().slice(0, 80) || DOMYSLNA_NAZWA_NADAWCY
  return { ok: true, poczta: { smtp: { host, port, bezpieczenstwo: bezp, login, haslo }, nadawca: { email, nazwa } } }
}

/**
 * Z błędu serwera poczty do logu idzie tylko kod odpowiedzi SMTP (np. `550 5.7.1`), bez cytowanej treści: serwer potrafi
 * zacytować fragment maila (także zakodowany quoted-printable albo base64), a link zaproszenia daje dostęp do firmy.
 */
export function kodBleduSmtp(blad: string): string {
  const m = /\b([45]\d\d)(?:[ -]([245]\.\d{1,3}\.\d{1,3}))?\b/.exec(blad)
  return m ? [m[1], m[2]].filter(Boolean).join(' ') : 'bez kodu SMTP'
}

export interface DepsPocztyInstancji {
  transport?: (cfg: KonfiguracjaSmtp) => TransportPoczty
  log?: (m: string) => void
}

/**
 * Wysyłka zaproszenia pocztą instancji. Jedna próba; wynik inny niż „serwer przyjął mail” = `delivered: false`
 * (operator dostaje link do przekazania). Błąd nigdy nie przerywa założenia firmy.
 */
export function zaproszeniaPocztaInstancji(env: Env, deps: DepsPocztyInstancji = {}): InvitationSender {
  const log = deps.log ?? ((m: string) => console.warn(m))
  return {
    async send(m: InvitationMessage): Promise<{ delivered: boolean }> {
      const cfg = pocztaInstancjiZEnv(env)
      if (!cfg.ok) {
        log(`[operator] zaproszenie do ${maskujAdres(m.email)} bez maila (${cfg.powod}): link wraca do operatora`)
        return { delivered: false }
      }
      const { smtp, nadawca } = cfg.poczta
      let res: WynikSmtp
      try {
        const mail = renderujMail(
          'zaproszenie',
          { firma: { nazwa: m.organizationName, adres: [] }, sklep: { nazwa: nadawca.nazwa, kolorGlowny: KOLOR, odpowiedzDo: nadawca.email } },
          { email: m.email, link: m.link, rola: ROLE_LABEL[m.role], waznyDo: m.expiresAt },
        )
        const id = m.id ? `zaproszenie:${m.id}` : null
        res = await (deps.transport ?? ((c: KonfiguracjaSmtp) => transportSmtp(c)))(smtp).wyslij(mail, { od: nadawca, do: m.email, odpowiedzDo: nadawca.email, id })
      } catch (e) {
        res = { kind: 'UNCERTAIN', error: e instanceof Error ? e.message : String(e) }
      }
      if (res.kind === 'SENT') return { delivered: true }
      log(`[operator] mail z zaproszeniem do ${maskujAdres(m.email)} nie wyszedł (${res.kind}: ${kodBleduSmtp(res.error)}): link wraca do operatora`)
      return { delivered: false }
    },
  }
}
