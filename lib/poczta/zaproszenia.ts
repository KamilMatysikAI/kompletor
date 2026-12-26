// Zaproszenia mailem: `InvitationSender` (lib/auth/zaproszenia.ts) przez pocztę instalacji (RESET_SMTP_*), jak reset
// hasła. Nigdy przez pocztę firmy: jej serwer ustawia każdy z uprawnieniem `ustawienia`, więc link z rolą (także
// właściciela) trafiałby na serwer wybrany przez tę osobę, a „serwer przyjął mail” nie dowodziłoby, że link dostał
// właściciel adresu. Konta są wspólne dla instalacji, więc ma to znaczenie także dla innych firm.
//
// Gotowa poczta instalacji (POCZTA_WYSYLKA=1 i komplet RESET_SMTP_*): link idzie wyłącznie na adres zaproszonej osoby
// i nigdy nie wraca do zapraszającego (`tylkoMail`), także przy błędzie: zaproszenie przepada (poprzednie wraca), a panel
// mówi, co zrobić. Tak samo przy popsutej konfiguracji (host podany, reszta zła). Bez RESET_SMTP_HOST albo przy
// wyłączonej POCZTA_WYSYLKA: kopiowanie linku (`delivered: false`), konto z takiego linku ma hasło do zmiany.
// Jedna próba na zaproszenie (MailDelivery „zaproszenie:<id>”, SENDING przed wywołaniem serwera); ponowienie = nowe
// zaproszenie z nowym linkiem. Link i adres nie trafiają do bazy ani logu (w MailDelivery maska adresu).
// Mail ma markę Kompletora, od firmy bierze tylko nazwę: wychodzi z domeny instalacji na dowolny adres.
//
// Hamulce (na adres i na firmę) są w lib/panel/uzytkownicy.ts, przed założeniem zaproszenia. Akcja w panelu czeka na
// serwer poczty najwyżej TIMEOUT_MS na krok (połączenie, powitanie, gniazdo), nie domyślne 20 s.
import type { PrismaClient } from '@prisma/client'
import { copyLinkSender, type InvitationMessage, type InvitationSender, type WynikZaproszenia } from '../auth/zaproszenia'
import { ROLE_LABEL } from '../auth/uprawnienia'
import { renderujMail } from '../maile'
import { maskujAdres, transportSmtp, type KonfiguracjaSmtp, type TransportPoczty, type WynikSmtp } from '../maile/transport'
import type { Env } from '../sekrety'
import { kodBleduSmtp } from '../hosting/poczta-instancji'
import { pocztaInstalacji, pocztaInstalacjiPodana } from './instalacja'
import { hosting, wysylkaPocztyZEnv } from './ustawienia'

export interface DepsZaproszen {
  transport?: (cfg: KonfiguracjaSmtp) => TransportPoczty
  now?: () => Date
  log?: (m: string) => void
}

/** Rodzaj wpisu wysyłki (MailDelivery.kind) dla zaproszeń. */
export const RODZAJ_ZAPROSZENIA = 'zaproszenie'
/** Czas oczekiwania na serwer poczty w akcji panelu (na krok), zamiast domyślnych 20 s transportu. */
export const TIMEOUT_MS = 10_000

/** Kolor przycisku w mailu (marka Kompletora, jak w lib/hosting/poczta-instancji.ts). */
const KOLOR = '#1f6feb'

/** Domyślny transport zaproszeń: krótszy czas oczekiwania, bo czeka osoba w panelu. */
export const transportZaproszen = (env: Env) => (c: KonfiguracjaSmtp) => transportSmtp(c, { tylkoPubliczne: hosting(env), timeoutMs: TIMEOUT_MS })

/** Klient firmy (RLS) i env instancji. Bez poczty instalacji = `copyLinkSender`. */
export function zaproszeniaPoczta(db: PrismaClient, env: Env, deps: DepsZaproszen = {}): InvitationSender {
  const log = deps.log ?? ((m: string) => console.warn(m))
  let wlaczona: boolean | null
  try {
    wlaczona = wysylkaPocztyZEnv(env)
  } catch {
    wlaczona = null // błędna wartość to nie świadome wyłączenie
  }
  if (!pocztaInstalacjiPodana(env) || wlaczona === false) return copyLinkSender
  const inst = pocztaInstalacji(env)
  if (!inst.ok || wlaczona === null) {
    // popsuta konfiguracja nie może po cichu włączyć kopiowania linku: zaproszenia nie wychodzą, przyczyna jest w logu
    const powod = inst.ok ? 'POCZTA_WYSYLKA ma błędną wartość' : inst.brak
    return {
      tylkoMail: true,
      async send() {
        log(`[zaproszenia] mail nie wyszedł: ${powod}`)
        return { delivered: false }
      },
    }
  }
  const { smtp, nadawca } = inst.poczta
  return {
    tylkoMail: true,
    async send(m: InvitationMessage): Promise<WynikZaproszenia> {
      const now = (deps.now ?? (() => new Date()))()
      const mail = renderujMail(
        'zaproszenie',
        { firma: { nazwa: m.organizationName, adres: [] }, sklep: { nazwa: nadawca.nazwa, kolorGlowny: KOLOR, odpowiedzDo: nadawca.email } },
        { email: m.email, link: m.link, rola: ROLE_LABEL[m.role], waznyDo: m.expiresAt },
      )
      const maska = maskujAdres(m.email)
      const dedupeKey = m.id ? `zaproszenie:${m.id}` : `zaproszenie:${now.getTime()}:${Math.random().toString(36).slice(2, 10)}`
      const delivery = await db.mailDelivery.create({ data: { dedupeKey, kind: RODZAJ_ZAPROSZENIA, state: 'SENDING', attempts: 1, lastAttemptAt: now, recipient: maska }, select: { id: true } })
      let res: WynikSmtp
      try {
        res = await (deps.transport ?? transportZaproszen(env))(smtp).wyslij(mail, { od: nadawca, do: m.email, odpowiedzDo: nadawca.email, id: dedupeKey })
      } catch (e) {
        res = { kind: 'UNCERTAIN', error: e instanceof Error ? e.message : String(e) }
      }
      if (res.kind === 'SENT') {
        await db.mailDelivery.update({ where: { id: delivery.id }, data: { state: 'SENT', sentAt: now, messageId: res.messageId, lastError: null } })
        return { delivered: true }
      }
      // bez treści odpowiedzi serwera: może cytować mail, a Ostatnie maile widzi osoba z uprawnieniem `ustawienia`
      await db.mailDelivery.update({ where: { id: delivery.id }, data: { state: res.kind === 'UNCERTAIN' ? 'UNCERTAIN' : 'FAILED', nextAttemptAt: null, lastError: `Serwer poczty Kompletora nie potwierdził przyjęcia maila (${kodBleduSmtp(res.error)})` } })
      // login i ustawienia poczty instalacji (RESET_SMTP_*) to sprawa operatora: poczta firmy bez zmian
      log(`[zaproszenia] mail do ${maska} nie wyszedł (${res.kind}: ${kodBleduSmtp(res.error)})`)
      return { delivered: false }
    },
  }
}
