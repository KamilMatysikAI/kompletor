// Uzupełnienie opcji pozycji (wybory klienta, np. „Mielenie kawy”) w otwartych zamówieniach WooCommerce, PrestaShop i IdoSell
// po wydaniu z odczytem opcji (pierwsze: migracja 20261201220000). Uruchom, gdy panel i worker są już na nowym kodzie. Każde zamówienie
// przechodzi tę samą drogę co „Odśwież z kanału” na karcie (odczyt ze sklepu tylko do odczytu, zapis opisu).
// Opis: lib/karta/opcje-uzupelnienie.ts.
//
//   npm run uzupelnij:opcje -- [--firma <slug> | --wszystkie-firmy] [--zapisz] [--na-sucho] [--limit <n>]
//   w obrazie:  kompletor uzupelnij-opcje-pozycji --firma <slug> [--zapisz]   (albo: node dist/uzupelnij-opcje-pozycji.cjs …)
//
// Bez --zapisz (albo z --na-sucho): tylko liczba kandydatów, bez odczytu sklepu i bez zapisu.
// Z --zapisz: każde zamówienie osobno; liczniki ok / bez zmian / pominięte / błędy; błąd jednego = linia i kod 1.
// Powtórka po zapisie daje same „bez zmian”. Bez danych klientów w wyniku.
import 'dotenv/config'
import { createOrgClient, createSystemClient } from '../lib/db'
import { listActiveOrganizations, appModeOf } from '../lib/organizacje'
import { defaultRegistry } from '../lib/adaptery/domyslne'
import { uzupelnijOpcjePozycji } from '../lib/karta/opcje-uzupelnienie'
import { bramkaOpcji } from '../lib/cli/opcje'

const POMOC = `kompletor uzupelnij-opcje-pozycji (pomoc: -h, --help)

Uzupełnienie opcji pozycji (wybory klienta, np. „Mielenie kawy”) w otwartych zamówieniach WooCommerce, PrestaShop
i IdoSell po wydaniu z odczytem opcji. Każde zamówienie: odczyt ze sklepu i zapis opisu jak „Odśwież z kanału” na karcie.

  npm run uzupelnij:opcje -- [--firma <slug> | --wszystkie-firmy] [--zapisz] [--na-sucho] [--limit <n>]

Bez --zapisz (albo z --na-sucho): tylko liczba kandydatów, nic nie czyta ze sklepu i nic nie zapisuje.
Z --zapisz: każde zamówienie osobno; błąd jednego = linia w wyniku i kod wyjścia 1, reszta leci. Powtórka = bez zmian.`

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function main(): Promise<number> {
  bramkaOpcji({ pomoc: POMOC, opcje: ['--firma', '--wszystkie-firmy', '--zapisz', '--na-sucho', '--limit'] })
  const naSucho = !process.argv.includes('--zapisz') || process.argv.includes('--na-sucho')
  const limitTxt = arg('--limit')
  const limit = limitTxt ? Number(limitTxt) : undefined
  if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) throw new Error('--limit: liczba całkowita > 0')
  const sys = createSystemClient({ poolMax: 1 })
  let firmy: { id: string; slug: string }[]
  try {
    const orgs = await listActiveOrganizations(sys)
    if (process.argv.includes('--wszystkie-firmy')) firmy = orgs
    else {
      const slug = arg('--firma') ?? process.env['SELFHOST_ORG_SLUG']
      const found = slug ? orgs.find((o) => o.slug === slug) : orgs.length === 1 ? orgs[0] : undefined
      if (!found) throw new Error(slug ? `Nie ma aktywnej firmy ${slug}` : `Wskaż firmę (--firma) albo --wszystkie-firmy, aktywnych: ${orgs.length}`)
      firmy = [found]
    }
  } finally {
    await sys.$disconnect()
  }
  const deps = { registry: defaultRegistry(), secrets: { env: process.env, envFallback: appModeOf(process.env) === 'self-host' }, actorId: 'system:uzupelnij-opcje' }
  let kod = 0
  for (const org of firmy) {
    const db = createOrgClient(org.id, { poolMax: 2 })
    try {
      const w = await uzupelnijOpcjePozycji(db, { naSucho, deps, ...(limit ? { limit } : {}) })
      if (naSucho) console.log(`firma ${org.slug} (na sucho, nic nie odczytano ani nie zapisano): otwarte zamówienia (WooCommerce, PrestaShop, IdoSell) do odczytu: ${w.kandydaci}`)
      else console.log(`firma ${org.slug}: kandydaci ${w.kandydaci}, zapisane zmiany ${w.ok}, bez zmian ${w.bezZmian}, pominięte ${w.pominiete}, błędy ${w.bledy.length}`)
      for (const b of w.bledy) console.log(`  błąd ${b.externalId}: ${b.powod.slice(0, 200)}`)
      if (w.bledy.length) kod = 1
    } catch (e) {
      console.log(`firma ${org.slug}: błąd ${(e instanceof Error ? e.message : String(e)).slice(0, 300)}`)
      kod = 1
    } finally {
      await db.$disconnect()
    }
  }
  return kod
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof Error ? e.message : String(e))
    process.exit(1)
  },
)
