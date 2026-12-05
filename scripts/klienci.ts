// Dane klientów: rotacja kluczy i przebieg retencji z wiersza poleceń. Nic nie wypisuje wartości: tylko
// liczby i numery wersji kluczy.
//   npm run klienci -- stan --firma moja-firma                       — wpisy per wersja klucza CUSTOMER_DATA_KEYS
//   npm run klienci -- przeszyfruj --firma moja-firma                — rotacja CUSTOMER_DATA_KEYS: starsze wpisy najnowszym kluczem
//   npm run klienci -- przeszyfruj --firma moja-firma --skroty       — też przeliczenie skrótów (po zmianie CUSTOMER_LOOKUP_KEY)
//   npm run klienci -- przeszyfruj --wszystkie-firmy [--skroty]      — to samo po kolei dla każdej firmy (jej klientem, pod RLS)
//   npm run klienci -- retencja --firma moja-firma                   — przebieg retencji teraz (tryb z ustawień firmy)
//   npm run klienci -- nazwy --firma moja-firma [--limit 5000]        — uzupełnienie pola szukania po imieniu, nazwisku i firmie
//   npm run klienci -- nazwy --wszystkie-firmy [--limit 5000]         —   w rekordach sprzed zmiany (partiami, idempotentnie)
//   npm run klienci -- konta --firma moja-firma [--limit 5000]        — skróty loginu i numeru konta kupującego (Allegro)
//   npm run klienci -- konta --wszystkie-firmy [--zapisz]             —   w rekordach sprzed zmiany; bez --zapisz na sucho
//   npm run klienci -- uzupelnij --firma moja-firma [--proba] [--limit 500] [--odstep-ms 3000] [--wszystkie] [--ponow]
//                                                                    —: zadania odczytu klienta z kanału dla
//                                                                      zamówień bez danych (otwartych; --wszystkie też
//                                                                      odebranych i anulowanych; --ponow też zamówień, których
//                                                                      zadanie skończyło się bez zapisu); robi je worker z limitem tempa
import 'dotenv/config'
import { createOrgClient, createSystemClient } from '../lib/db'
import { przebiegRetencji } from '../lib/klienci/retencja'
import { uzupelnijDaneKlientow } from '../lib/klienci/uzupelnij'
import { reencryptCustomers, wersjeKluczyKlientow } from '../lib/klienci/szyfr'
import { przeszyfrujTresciFaktur } from '../lib/klienci/tresc-faktury'
import { uzupelnijNazwyDoSzukania } from '../lib/klienci/nazwy-uzupelnij'
import { uzupelnijSkrotyKont } from '../lib/klienci/konta-uzupelnij'
import { bramkaOpcji } from '../lib/cli/opcje'

/** Pomoc polecenia (`-h`, `--help`): ten sam opis co na górze pliku. */
const POMOC = `kompletor klienci (pomoc: -h, --help)

Dane klientów: rotacja kluczy i przebieg retencji z wiersza poleceń. Nic nie wypisuje wartości: tylko
liczby i numery wersji kluczy.
  npm run klienci -- stan --firma moja-firma                       — wpisy per wersja klucza CUSTOMER_DATA_KEYS
  npm run klienci -- przeszyfruj --firma moja-firma                — rotacja CUSTOMER_DATA_KEYS: starsze wpisy najnowszym kluczem
  npm run klienci -- przeszyfruj --firma moja-firma --skroty       — też przeliczenie skrótów (po zmianie CUSTOMER_LOOKUP_KEY)
  npm run klienci -- przeszyfruj --wszystkie-firmy [--skroty]      — to samo po kolei dla każdej firmy (jej klientem, pod RLS)
  npm run klienci -- retencja --firma moja-firma                   — przebieg retencji teraz (tryb z ustawień firmy)
  npm run klienci -- nazwy --firma moja-firma [--limit 5000]        — uzupełnienie pola szukania po imieniu, nazwisku i firmie
  npm run klienci -- nazwy --wszystkie-firmy [--limit 5000]         —   w rekordach sprzed zmiany (partiami, idempotentnie)
  npm run klienci -- konta --firma moja-firma [--limit 5000]        — skróty loginu i numeru konta kupującego (Allegro)
  npm run klienci -- konta --wszystkie-firmy [--zapisz]             —   w rekordach sprzed zmiany; bez --zapisz na sucho
  npm run klienci -- uzupelnij --firma moja-firma [--proba] [--limit 500] [--odstep-ms 3000] [--wszystkie] [--ponow]
                                                                   —: zadania odczytu klienta z kanału dla
                                                                     zamówień bez danych (otwartych; --wszystkie też
                                                                     odebranych i anulowanych; --ponow też zamówień, których
                                                                     zadanie skończyło się bez zapisu); robi je worker z limitem tempa`

const arg = (name: string) => {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function main(): Promise<number> {
  bramkaOpcji({ pomoc: POMOC, opcje: ['--firma', '--limit', '--odstep-ms', '--ponow', '--proba', '--skroty', '--wszystkie', '--wszystkie-firmy', '--zapisz'] })
  const cmd = process.argv[2]
  if (!cmd || !['stan', 'przeszyfruj', 'retencja', 'uzupelnij', 'nazwy', 'konta'].includes(cmd))
    throw new Error('Użycie: klienci stan | przeszyfruj | retencja | uzupelnij | nazwy | konta --firma <slug> (przeszyfruj, nazwy i konta także --wszystkie-firmy; przeszyfruj --skroty; nazwy i konta --limit; konta --zapisz; uzupelnij --proba, --limit, --odstep-ms, --wszystkie, --ponow)')
  const all = process.argv.includes('--wszystkie-firmy')
  const slug = arg('--firma')
  if (!slug === !all) throw new Error('Podaj --firma <slug> albo --wszystkie-firmy')
  if (all && !['przeszyfruj', 'nazwy', 'konta'].includes(cmd)) throw new Error('--wszystkie-firmy działa tylko z przeszyfruj, nazwy i konta')
  const sys = createSystemClient({ poolMax: 1 })
  const orgs = await (all ? sys.organization.findMany({ orderBy: { slug: 'asc' } }) : sys.organization.findMany({ where: { slug } })).finally(() => sys.$disconnect())
  if (!orgs.length) throw new Error(`Nie ma firmy ${slug}`)
  let kod = 0
  for (const org of orgs) {
    const db = createOrgClient(org.id, { poolMax: 1 })
    try {
      if (cmd === 'stan') {
        const w = await wersjeKluczyKlientow(db)
        console.log(`[klienci] ${org.slug}: ${w.length ? w.map((x) => `v${x.keyVersion}: ${x.wpisy}`).join(', ') : 'brak wpisów'}`)
      } else if (cmd === 'uzupelnij') {
        const liczba = (n: string) => (arg(n) === undefined ? undefined : Number(arg(n)))
        const proba = process.argv.includes('--proba')
        const r = await uzupelnijDaneKlientow(db, { limit: liczba('--limit'), odstepMs: liczba('--odstep-ms'), wszystkie: process.argv.includes('--wszystkie'), ponow: process.argv.includes('--ponow'), proba })
        console.log(
          proba
            ? `[klienci] ${org.slug}: próba — do zaplanowania albo wznowienia: ${r.kandydaci}, już w kolejce ${r.wKolejce}, wykonane bez zapisu (bez --ponow pomijane) ${r.pominieteWykonane}`
            : `[klienci] ${org.slug}: nowe zadania ${r.zaplanowane}, wznowione ${r.wznowione}, już w kolejce ${r.wKolejce} (wykona worker; nie liczą się do --limit), wykonane bez zapisu pominięte ${r.pominieteWykonane} (--ponow je wznawia)`,
        )
      } else if (cmd === 'nazwy') {
        const limit = arg('--limit') === undefined ? undefined : Number(arg('--limit'))
        const r = await uzupelnijNazwyDoSzukania(db, process.env, { limit })
        console.log(`[klienci] ${org.slug}: pole szukania uzupełnione ${r.uzupelnione}, pominięte (zmienione w trakcie) ${r.pominiete}, błędy ${r.bledy} (numery zamówień wyżej), bez pola zostało ${r.pozostale}`)
        if (r.bledy) kod = 1
      } else if (cmd === 'konta') {
        const limit = arg('--limit') === undefined ? undefined : Number(arg('--limit'))
        const r = await uzupelnijSkrotyKont(db, process.env, { limit, zapisz: process.argv.includes('--zapisz') })
        console.log(
          r.zapis
            ? `[klienci] ${org.slug}: skróty konta zapisane ${r.uzupelnione} (z loginem ${r.zLoginem}, z numerem ${r.zNumerem}), pominięte (zmienione w trakcie) ${r.pominiete}, błędy ${r.bledy} (numery zamówień wyżej), bez skrótów zostało ${r.pozostale}`
            : `[klienci] ${org.slug}: na sucho — przejrzane ${r.przejrzane}, z loginem ${r.zLoginem}, z numerem ${r.zNumerem}, błędy ${r.bledy}; nic nie zapisane (zapis: --zapisz), bez skrótów ${r.pozostale}`,
        )
        if (r.bledy) kod = 1
      } else if (cmd === 'retencja') {
        const r = await przebiegRetencji(db, process.env, { actorId: 'system:cli' })
        console.log(`[klienci] ${org.slug}: tryb ${r.tryb}, przeliczone terminy ${r.przeliczone}, po terminie ${r.poTerminie}, usunięte ${r.usuniete}, błędy ${r.bledy}`)
        if (r.bledy) kod = 1
      } else {
        const r = await reencryptCustomers(db, org.id, process.env, { skroty: process.argv.includes('--skroty') })
        console.log(
          `[klienci] ${org.slug}: przeszyfrowane ${r.przeszyfrowane} kluczem v${r.keyVersion}, przeliczone skróty ${r.przeliczoneSkroty}, pominięte (zmienione w trakcie) ${r.pominiete}, starszym kluczem zostało ${r.pozostale}, błędy ${r.bledy} (numery zamówień wyżej)`,
        )
        if (r.pozostale || r.bledy) kod = 1
        // zamrożone treści faktur poza KSeF są zaszyfrowane tym samym pierścieniem: rotacja obejmuje i je
        const t = await przeszyfrujTresciFaktur(db, process.env)
        console.log(`[klienci] ${org.slug}: treści faktur przeszyfrowane ${t.przeszyfrowane}, błędy ${t.bledy}`)
        if (t.bledy) kod = 1
      }
    } catch (e) {
      kod = 1
      console.error(`[klienci] ${org.slug}: błąd:`, e instanceof Error ? e.message : e)
    } finally {
      await db.$disconnect()
    }
  }
  if (cmd === 'przeszyfruj')
    console.log(kod ? '[klienci] NIE usuwaj starego klucza z env: są błędy albo wpisy starszym kluczem (uruchom ponownie)' : '[klienci] wszystkie wpisy najnowszym kluczem — starą wersję można usunąć z CUSTOMER_DATA_KEYS')
  return kod
}

main().then(
  (c) => process.exit(c),
  (e: unknown) => {
    console.error('[klienci] błąd:', e instanceof Error ? e.message : e)
    process.exit(1)
  },
)
