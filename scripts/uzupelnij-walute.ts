// Uzupełnienie waluty zamówień po wydaniu z migracją 20261201110000. Uruchom, gdy panel i worker są już na
// nowym kodzie: wyrównuje `Order.currency` do waluty kopii zamówienia kanału (dawna reguła), także dla zamówień
// przyjętych przez stary kod w oknie wydania. Opis: lib/rdzen/waluta-uzupelnienie.ts.
//
//   npm run uzupelnij:walute -- [--firma <slug> | --wszystkie-firmy] [--zapisz]
//   w obrazie:  kompletor uzupelnij-walute --wszystkie-firmy [--zapisz]   (albo: node dist/uzupelnij-walute.cjs …)
//
// Bez --zapisz: na sucho, lista zamówień do poprawy (numer, kanał, waluta teraz → wg kopii), nic nie zapisuje.
// Z --zapisz: każde zamówienie osobno, z wpisem w historii; błąd jednego = linia w wyniku i kod wyjścia 1, reszta leci.
// Powtórka po zapisie wypisuje 0 zamówień do poprawy. Bez danych klientów.
import 'dotenv/config'
import { createOrgClient, createSystemClient } from '../lib/db'
import { listActiveOrganizations } from '../lib/organizacje'
import { uzupelnijWalute } from '../lib/rdzen/waluta-uzupelnienie'
import { bramkaOpcji } from '../lib/cli/opcje'

/** Pomoc polecenia (`-h`, `--help`): ten sam opis co na górze pliku. */
const POMOC = `kompletor uzupelnij-walute (pomoc: -h, --help)

Uzupełnienie waluty zamówień po wydaniu z migracją 20261201110000. Uruchom, gdy panel i worker są już na
nowym kodzie: wyrównuje \`Order.currency\` do waluty kopii zamówienia kanału (dawna reguła), także dla zamówień
przyjętych przez stary kod w oknie wydania. Opis: lib/rdzen/waluta-uzupelnienie.ts.

  npm run uzupelnij:walute -- [--firma <slug> | --wszystkie-firmy] [--zapisz]
  w obrazie:  kompletor uzupelnij-walute --wszystkie-firmy [--zapisz]   (albo: node dist/uzupelnij-walute.cjs …)

Bez --zapisz: na sucho, lista zamówień do poprawy (numer, kanał, waluta teraz → wg kopii), nic nie zapisuje.
Z --zapisz: każde zamówienie osobno, z wpisem w historii; błąd jednego = linia w wyniku i kod wyjścia 1, reszta leci.
Powtórka po zapisie wypisuje 0 zamówień do poprawy. Bez danych klientów.`

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function main(): Promise<number> {
  bramkaOpcji({ pomoc: POMOC, opcje: ['--firma', '--wszystkie-firmy', '--zapisz'] })
  const zapisz = process.argv.includes('--zapisz')
  const wszystkie = process.argv.includes('--wszystkie-firmy')
  const sys = createSystemClient({ poolMax: 1 })
  let firmy: { id: string; slug: string }[]
  try {
    const orgs = await listActiveOrganizations(sys)
    if (wszystkie) firmy = orgs
    else {
      const slug = arg('--firma') ?? process.env['SELFHOST_ORG_SLUG']
      const found = slug ? orgs.find((o) => o.slug === slug) : orgs.length === 1 ? orgs[0] : undefined
      if (!found) throw new Error(slug ? `Nie ma aktywnej firmy ${slug}` : `Wskaż firmę (--firma) albo --wszystkie-firmy, aktywnych: ${orgs.length}`)
      firmy = [found]
    }
  } finally {
    await sys.$disconnect()
  }
  let kod = 0
  for (const org of firmy) {
    const db = createOrgClient(org.id, { poolMax: 2 })
    try {
      const w = await uzupelnijWalute(db, { naSucho: !zapisz })
      console.log(`firma ${org.slug}${zapisz ? '' : ' (na sucho, bez --zapisz nic nie zapisano)'}: zamówienia z walutą inną niż w kopii kanału: ${w.doPoprawy.length}`)
      for (const r of w.doPoprawy) console.log(`  ${r.externalId} (${r.channel}/${r.channelAccountId}): ${r.obecna} → ${r.regula}`)
      if (zapisz) console.log(`  poprawione: ${w.poprawione}, alerty dla biura (dokument albo wpłata w starej walucie): ${w.alerty}, błędy: ${w.bledy.length}`)
      for (const b of w.bledy) console.log(`  błąd ${b.externalId}: ${b.blad}`)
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
