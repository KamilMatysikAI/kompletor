// Wspólna bramka opcji poleceń `kompletor …` (scripts/*.ts): `-h`/`--help` pokazuje pomoc i kończy bez pracy, a opcja
// spoza listy polecenia to błąd przed startem. Bez tego polecenia czytające opcje przez `process.argv.includes` po cichu
// pomijały nieznane słowa, a `--help` uruchamiało właściwą pracę (np. import katalogu z zapisem do bazy).

export interface OpisPolecenia {
  /** tekst pomocy (użycie i opis opcji) */
  pomoc: string
  /** opcje, które polecenie rozumie, z `--` (np. `--firma`) */
  opcje: readonly string[]
}

export type WynikOpcji = { kod: 'dalej' } | { kod: 'pomoc'; tekst: string } | { kod: 'blad'; tekst: string }

const POMOC = new Set(['-h', '--help', '--pomoc'])

/**
 * Sprawdza argumenty polecenia (bez `node` i ścieżki skryptu). Pomoc wygrywa z resztą. Za opcję uznajemy słowo
 * zaczynające się od `--` (także w formie `--opcja=wartość`, której polecenia nie rozumieją) albo pojedyncze `-litera`;
 * wartości opcji (np. `--dni 7`, ujemna liczba) nie są sprawdzane. Samo `--` (separator npm) jest pomijane.
 */
export function sprawdzOpcje(argv: readonly string[], opis: OpisPolecenia): WynikOpcji {
  if (argv.some((a) => POMOC.has(a))) return { kod: 'pomoc', tekst: opis.pomoc }
  const znane = new Set(opis.opcje)
  const nieznane = argv.filter((a) => a !== '--' && (a.startsWith('--') ? !znane.has(a) : /^-[a-zA-Z]$/.test(a)))
  if (nieznane.length)
    return { kod: 'blad', tekst: `Nieznana opcja: ${nieznane.join(', ')}. Nic nie zostało uruchomione.\n\n${opis.pomoc}` }
  return { kod: 'dalej' }
}

/**
 * Bramka na początku `main()` polecenia: pomoc → wypisuje i kończy proces kodem 0, nieznana opcja → kod 2, inaczej
 * wraca i polecenie robi swoje.
 */
export function bramkaOpcji(opis: OpisPolecenia, argv: readonly string[] = process.argv.slice(2)): void {
  const w = sprawdzOpcje(argv, opis)
  if (w.kod === 'pomoc') {
    console.log(w.tekst)
    process.exit(0)
  }
  if (w.kod === 'blad') {
    console.error(w.tekst)
    process.exit(2)
  }
}
