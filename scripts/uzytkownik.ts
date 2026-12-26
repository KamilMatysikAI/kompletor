// Konta panelu (kod systemowy). Hasło startowe generuje skrypt i wypisuje WYŁĄCZNIE na terminal
// (nie do pliku, nie do logu); osoba zmienia je później (zmiana hasła w panelu: /ustawienia/haslo;
// zapomniane hasło: `haslo` niżej). Każda zmiana hasła wylogowuje wszystkie sesje tej osoby.
//
//   npm run uzytkownik -- dodaj --email anna@firma.pl --imie "Anna" --firma moja-firma --rola WLASCICIEL
//   npm run uzytkownik -- dodaj --email jan@firma.pl --imie "Jan" --firma moja-firma --rola BIURO \
//        --uprawnienia zamowienia.anuluj_po_fakturze,zamowienia.oznacz_oplacone,zwroty.pieniadze,produkty.zatwierdzanie
//   npm run uzytkownik -- dostep --email anna@firma.pl --firma inna-firma --rola WLASCICIEL   (kolejna firma; najpierw haslo,
//        bo hasło konta może znać firma, która je założyła;
//        bez --uprawnienia dodatkowe uprawnienia zostają bez zmian, --uprawnienia "" je czyści)
//   npm run uzytkownik -- odbierz --email osoba@firma.pl --firma moja-firma
//   npm run uzytkownik -- haslo --email osoba@firma.pl        (nowe hasło startowe, wylogowanie wszystkich sesji;
//        przy pierwszym logowaniu panel wymusza jego zmianę)
//   npm run uzytkownik -- lista [--firma moja-firma]
//   npm run uzytkownik -- sprzataj                           (usuwa wygasłe sesje, wygasłe i cofnięte zaproszenia, stare linki resetu hasła i niepotwierdzone rejestracje starsze niż 30 dni)
// Hosting (APP_MODE=hosted): `dodaj` i `dostep` to narzędzia obsługi instalacji, nie firm — dołączają konto do firmy
// bez zgody osoby. Firmy dodają ludzi zaproszeniami w panelu (docs/konta-i-zaproszenia.md).
import 'dotenv/config'
import type { MemberRole } from '@prisma/client'
import { createSystemClient } from '../lib/db'
import { generatePassword } from '../lib/auth/hasla'
import { addPersonAtomic, grantMembership, revokeMembership, setPassword } from '../lib/auth/sesje'
import { sprzatajKonta } from '../lib/auth/sprzatanie-kont'
import { isPermission, PERMISSIONS } from '../lib/auth/uprawnienia'
import { bramkaOpcji } from '../lib/cli/opcje'

/** Pomoc polecenia (`-h`, `--help`): ten sam opis co na górze pliku. */
const POMOC = `kompletor uzytkownik (pomoc: -h, --help)

Konta panelu (kod systemowy). Hasło startowe generuje skrypt i wypisuje WYŁĄCZNIE na terminal
(nie do pliku, nie do logu); osoba zmienia je później (zmiana hasła w panelu: /ustawienia/haslo;
zapomniane hasło: \`haslo\` niżej). Każda zmiana hasła wylogowuje wszystkie sesje tej osoby.

  npm run uzytkownik -- dodaj --email anna@firma.pl --imie "Anna" --firma moja-firma --rola WLASCICIEL
  npm run uzytkownik -- dodaj --email jan@firma.pl --imie "Jan" --firma moja-firma --rola BIURO \\
       --uprawnienia zamowienia.anuluj_po_fakturze,zamowienia.oznacz_oplacone,zwroty.pieniadze,produkty.zatwierdzanie
  npm run uzytkownik -- dostep --email anna@firma.pl --firma inna-firma --rola WLASCICIEL   (kolejna firma; najpierw haslo,
       bo hasło konta może znać firma, która je założyła;
       bez --uprawnienia dodatkowe uprawnienia zostają bez zmian, --uprawnienia "" je czyści)
  npm run uzytkownik -- odbierz --email osoba@firma.pl --firma moja-firma
  npm run uzytkownik -- haslo --email osoba@firma.pl        (nowe hasło startowe, wylogowanie wszystkich sesji;
       przy pierwszym logowaniu panel wymusza jego zmianę)
  npm run uzytkownik -- lista [--firma moja-firma]
  npm run uzytkownik -- sprzataj                           (usuwa wygasłe sesje oraz wygasłe i cofnięte zaproszenia)
Hosting (APP_MODE=hosted): \`dodaj\` i \`dostep\` to narzędzia obsługi instalacji, nie firm — dołączają konto do firmy
bez zgody osoby. Firmy dodają ludzi zaproszeniami w panelu (docs/konta-i-zaproszenia.md).`

const arg = (name: string) => {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const ROLES: MemberRole[] = ['WLASCICIEL', 'BIURO', 'MAGAZYN']

function role(): MemberRole {
  const r = (arg('--rola') ?? '').toUpperCase()
  if (!ROLES.includes(r as MemberRole)) throw new Error(`Podaj --rola: ${ROLES.join(' | ')}`)
  return r as MemberRole
}

function permissions(): string[] | undefined {
  const raw = arg('--uprawnienia')
  if (raw === undefined) return undefined // bez flagi: dostep nie zmienia dodatkowych uprawnień
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean)
  const bad = list.filter((p) => !isPermission(p))
  if (bad.length) throw new Error(`Nieznane uprawnienia: ${bad.join(', ')}. Dostępne: ${Object.keys(PERMISSIONS).join(', ')}`)
  return list
}

async function orgId(sys: ReturnType<typeof createSystemClient>, slug: string | undefined): Promise<string> {
  if (!slug) throw new Error('Podaj --firma <slug>')
  const o = await sys.organization.findUnique({ where: { slug } })
  if (!o) throw new Error(`Nie ma firmy ${slug} (npm run org:list)`)
  return o.id
}

function printPassword(email: string, password: string): void {
  // Tylko terminal. Nie przekierowuj wyjścia do pliku.
  process.stdout.write(`\nKonto: ${email}\nHasło startowe: ${password}\nPrzekaż je osobiście albo innym kanałem niż e-mail z loginem.\n\n`)
}

async function main(): Promise<number> {
  bramkaOpcji({ pomoc: POMOC, opcje: ['--email', '--firma', '--imie', '--rola', '--uprawnienia'] })
  const cmd = process.argv[2]
  const sys = createSystemClient({ poolMax: 1 })
  try {
    if (cmd === 'dodaj') {
      const email = arg('--email')
      const name = arg('--imie')
      if (!email || !name) throw new Error('Podaj --email i --imie')
      const organizationId = await orgId(sys, arg('--firma'))
      const r = role()
      const perms = permissions()
      // wspólna funkcja z Ustawieniami → Użytkownicy; istniejące konto dostaje tylko dostęp do firmy
      const res = await addPersonAtomic(sys, { email, name, organizationId, role: r, permissions: perms })
      if (!res.ok && res.reason === 'other_org')
        throw new Error(`${email} ma już konto w innej firmie, a hasło może znać ten, kto je założył. Sprawdź tożsamość osoby, nadaj nowe hasło (haslo --email ${email}), a potem dostęp (dostep --email ${email} --firma … --rola …)`)
      if (!res.ok) throw new Error(`${email} ma już dostęp do tej firmy (zmiana roli: dostep)`)
      console.log(`[uzytkownik] dodany ${email} w firmie ${organizationId} jako ${r}${perms?.length ? ` + ${perms.join(', ')}` : ''}`)
      if (res.password) printPassword(email, res.password)
      else console.log('[uzytkownik] konto już istniało — dostęp do firmy nadany, hasło bez zmian')
      return 0
    }
    if (cmd === 'dostep') {
      const email = arg('--email')
      if (!email) throw new Error('Podaj --email')
      const organizationId = await orgId(sys, arg('--firma'))
      await grantMembership(sys, { email, organizationId, role: role(), permissions: permissions() })
      console.log(`[uzytkownik] ${email}: dostęp do ${organizationId} zapisany`)
      return 0
    }
    if (cmd === 'odbierz') {
      const email = arg('--email')
      if (!email) throw new Error('Podaj --email')
      await revokeMembership(sys, email, await orgId(sys, arg('--firma')))
      console.log(`[uzytkownik] ${email}: dostęp odebrany (sesje w tej firmie przestają działać przy następnym żądaniu)`)
      return 0
    }
    if (cmd === 'haslo') {
      const email = arg('--email')
      if (!email) throw new Error('Podaj --email')
      const password = generatePassword()
      await setPassword(sys, email, password)
      console.log(`[uzytkownik] ${email}: nowe hasło, wszystkie sesje wylogowane`)
      printPassword(email, password)
      return 0
    }
    if (cmd === 'lista') {
      const slug = arg('--firma')
      const where = slug ? { organizationId: await orgId(sys, slug) } : {}
      const rows = await sys.membership.findMany({ where, include: { user: { select: { email: true, name: true, active: true, lastLoginAt: true } } }, orderBy: [{ organizationId: 'asc' }, { createdAt: 'asc' }] })
      for (const m of rows)
        console.log(
          `${m.organizationId}\t${m.user.email}\t${m.user.name}\t${m.role}${m.permissions.length ? `+${m.permissions.join(',')}` : ''}${m.deniedPermissions.length ? `-${m.deniedPermissions.join(',')}` : ''}\t${m.active && m.user.active ? 'aktywny' : 'wyłączony'}\t${m.user.lastLoginAt?.toISOString() ?? 'nie logował się'}`,
        )
      return 0
    }
    if (cmd === 'sprzataj') {
      // ta sama funkcja co worker raz na dobę (lib/auth/sprzatanie-kont.ts)
      const s = await sprzatajKonta(sys)
      console.log(`[uzytkownik] usunięte wygasłe sesje: ${s.sesje ?? 'błąd'}`)
      console.log(`[uzytkownik] usunięte wygasłe i cofnięte zaproszenia: ${s.zaproszenia ?? 'błąd'}`)
      console.log(`[uzytkownik] usunięte stare linki resetu hasła: ${s.resety ?? 'błąd'}`)
      console.log(`[uzytkownik] usunięte niepotwierdzone rejestracje starsze niż 30 dni: ${s.rejestracje ?? 'błąd'}`)
      for (const b of s.bledy) console.error(`[uzytkownik] sprzątanie: ${b}`)
      return s.bledy.length ? 1 : 0
    }
    console.error('Użycie: tsx scripts/uzytkownik.ts dodaj | dostep | odbierz | haslo | lista | sprzataj (opis na górze pliku)')
    return 2
  } finally {
    await sys.$disconnect()
  }
}

main().then(
  (c) => process.exit(c),
  (e: unknown) => {
    console.error('[uzytkownik] błąd:', e instanceof Error ? e.message : e)
    process.exit(1)
  },
)
