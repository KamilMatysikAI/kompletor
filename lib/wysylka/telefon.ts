// jeden odczyt numeru telefonu dla przewoźników. Wysyłam z Allegro od 01.10.2026 odrzuca przesyłkę bez
// prefiksu kraju w telefonie nadawcy i odbiorcy (`shipments/create-commands`) oraz w adresie podjazdu kuriera
// (`pickups/create-commands`): https://developer.allegro.pl/news/wysylam-z-allegro-od-1-pazdziernika-2026-prefiks-w-numerze-telefonu-bedzie-obowiazkowy-b2PbY8b3luR
// Ogłoszenie nie podaje formatu; wysyłamy postać międzynarodową bez spacji („+48600100200”, jak E.164). InPost ShipX
// chce 9 cyfr bez prefiksu (lib/wysylka/zlecenie-inpost.ts `telefonShipx`) i bierze je z tego samego odczytu.
//
// Zasady (bez zgadywania): separatory (spacje, myślniki, nawiasy, kropki, ukośniki) znikają; „+” albo „00” na początku
// = numer z prefiksem kraju (8–15 cyfr, pierwsza nie 0); 9 cyfr = numer polski (+48); „48” + 9 cyfr = numer polski
// z prefiksem bez plusa. Domyślne +48 tylko, gdy kraj osoby to PL albo kraju brak (numery CZ, SK,
// HU też mają 9 cyfr; z innym krajem numer bez „+”/„00” = null, nie cichy polski prefiks). Każda inna postać (litery, „0” na początku numeru krajowego, numer zagraniczny bez „+”/„00”,
// za krótki, za długi) = null, a wywołujący zwraca błąd do poprawy w karcie zamówienia zamiast wysyłki do przewoźnika.
// Komunikaty błędów nigdy nie zawierają wartości numeru (dane osobowe).

export type Telefon = {
  /** Prefiks kraju bez plusa, np. „48”; dla numerów zagranicznych cały numer jest w `miedzynarodowy`. */
  prefiks: string | null
  /** Numer polski bez prefiksu (9 cyfr) albo null dla numeru zagranicznego. */
  krajowyPL: string | null
  /** Postać międzynarodowa bez spacji: „+48600100200”. */
  miedzynarodowy: string
}

const SEPARATORY = /[\s\-()./]/g

/** Odczyt telefonu; null = nieczytelny albo bez rozpoznawalnego prefiksu kraju. */
export function odczytajTelefon(v: string | null | undefined, o: { krajDomyslny?: string | null } = {}): Telefon | null {
  if (typeof v !== 'string') return null
  const pl = !o.krajDomyslny?.trim() || o.krajDomyslny.trim().toUpperCase() === 'PL'
  const s = v.replace(SEPARATORY, '')
  if (!s) return null
  let cyfry: string
  if (/^\+\d+$/.test(s)) cyfry = s.slice(1)
  else if (/^00\d+$/.test(s)) cyfry = s.slice(2)
  else if (pl && /^\d{9}$/.test(s)) cyfry = `48${s}`
  else if (pl && /^48\d{9}$/.test(s)) cyfry = s
  else return null
  if (!/^[1-9]\d{7,14}$/.test(cyfry)) return null
  if (cyfry.startsWith('48')) {
    // numer polski: dokładnie 9 cyfr po prefiksie, bez „0” na początku numeru krajowego
    if (!/^48[1-9]\d{8}$/.test(cyfry)) return null
    return { prefiks: '48', krajowyPL: cyfry.slice(2), miedzynarodowy: `+${cyfry}` }
  }
  return { prefiks: null, krajowyPL: null, miedzynarodowy: `+${cyfry}` }
}

/** Telefon z prefiksem kraju („+48600100200”) albo null; `krajDomyslny` = kraj osoby (+48 tylko dla PL albo braku kraju). */
export function telefonZPrefiksem(v: string | null | undefined, o: { krajDomyslny?: string | null } = {}): string | null {
  return odczytajTelefon(v, o)?.miedzynarodowy ?? null
}

/** Komunikat dla człowieka (bez wartości numeru), gdy `telefonZPrefiksem` zwraca null. */
export const telefonBezPrefiksu = (kto: string) =>
  `telefon ${kto} nieczytelny albo bez prefiksu kraju: popraw go (np. +48 600 100 200; numer zagraniczny z „+” i prefiksem kraju)`

// ─── Telefon wymagany przed nadaniem ─────────────────────────────────────────
//
// Mapa wymagań per rodzina adaptera przewoźnika (pierwszy człon klucza). Źródło: kod każdego adaptera i jego
// dokumentacja w docs/integracje/:
//   basecourier  — wymagany zawsze (OrderDto `taker_phone`; paczkomat InPost wysyła SMS z kodem odbioru); moduł krajowy,
//                  ale numer zagraniczny z „+” przechodzi (decyduje przewoźnik w Base Courier);
//   inpost       — wymagany zawsze, polski 9 cyfr (ShipX `receiver.phone`, `telefonShipx`);
//   orlenpaczka  — wymagany zawsze, polski 9 cyfr (SMS z kodem odbioru, `telefonOrlen`);
//   pocztapolska — wymagany zawsze, polski komórkowy 9 cyfr (awizo SMS, `mobile`);
//   dpd, gls     — opcjonalny w API (pole idzie, gdy jest); brak telefonu nie blokuje;
//   allegro      — rozstrzyga Allegro (adapter i tak odmawia numeru nieczytelnego bez wywołania API).
// Rodzina spoza mapy = bez sprawdzenia (nowy adapter dopisuje się tu świadomie).

export type FormatTelefonu = 'DOWOLNY' | 'PL'

export interface WymogTelefonu {
  /** DOWOLNY = numer czytelny z prefiksem kraju (polski albo zagraniczny z „+”); PL = polski numer 9 cyfr. */
  format: FormatTelefonu
  /** Nazwa modułu w komunikacie („Base Courier”). */
  modul: string
}

export const WYMOG_TELEFONU: Readonly<Record<string, WymogTelefonu>> = {
  basecourier: { format: 'DOWOLNY', modul: 'Base Courier' },
  inpost: { format: 'PL', modul: 'InPost' },
  orlenpaczka: { format: 'PL', modul: 'Orlen Paczka' },
  pocztapolska: { format: 'PL', modul: 'Poczta Polska' },
}

/** Wymóg telefonu odbiorcy dla klucza adaptera (np. `basecourier.zapis.v1`); null = przewoźnik nie wymaga telefonu. */
export function wymogTelefonu(adapterKey: string | null | undefined): WymogTelefonu | null {
  if (!adapterKey) return null
  return WYMOG_TELEFONU[adapterKey.split('.')[0]!] ?? null
}

/** OK; BRAK = pusto albo sam prefiks kraju („+48”); ZLY = nieczytelny albo niepełny; NIE_PL = czytelny zagraniczny, a moduł chce polskiego. */
export type OcenaTelefonu = 'OK' | 'BRAK' | 'ZLY' | 'NIE_PL'

/** Ocena telefonu odbiorcy względem wymogu przewoźnika. Bez wartości numeru w wyniku. */
export function ocenaTelefonu(v: string | null | undefined, kraj: string | null | undefined, wymog: Pick<WymogTelefonu, 'format'>): OcenaTelefonu {
  const s = typeof v === 'string' ? v.replace(SEPARATORY, '') : ''
  // sam prefiks kraju (sklep wstawia „+48” w puste pole) to brak numeru, nie numer niepełny
  const bezPrefiksu = s.replace(/^(?:\+|00)/, '')
  if (!bezPrefiksu || (s !== bezPrefiksu && /^\d{1,3}$/.test(bezPrefiksu))) return 'BRAK'
  const t = odczytajTelefon(s, { krajDomyslny: kraj })
  if (!t) return 'ZLY'
  if (wymog.format === 'PL' && !t.krajowyPL) return 'NIE_PL'
  return 'OK'
}

export const KOD_PROBLEMU_TELEFONU = 'telefon_odbiorcy'

/** Brak w danych odbiorcy DPD za granicą: numer podany, ale nieczytelny albo bez prefiksu kraju. */
export const BRAK_TELEFONU_ZAGRANICZNEGO = 'telefon (za granicą z „+” i prefiksem kraju, np. +49 151 2345 6789)'
export const GDZIE_POPRAWIC_TELEFON = 'popraw w „Popraw adres albo punkt odbioru przed nadaniem” na karcie zamówienia'

/** Komunikat dla człowieka (bez wartości numeru); `usluga` np. „Paczkomaty przez Base Courier”. */
export function tekstProblemuTelefonu(ocena: Exclude<OcenaTelefonu, 'OK'>, usluga: string): string {
  if (ocena === 'BRAK') return `Brak numeru telefonu klienta (wymagany dla ${usluga}): ${GDZIE_POPRAWIC_TELEFON}.`
  if (ocena === 'NIE_PL') return `Numer telefonu klienta nie jest polskim numerem (9 cyfr), a ${usluga} go wymaga: ${GDZIE_POPRAWIC_TELEFON}.`
  return `Numer telefonu klienta jest niepełny albo nieczytelny (wymagany dla ${usluga}, np. +48 600 100 200; numer zagraniczny z „+” i prefiksem kraju): ${GDZIE_POPRAWIC_TELEFON}.`
}

/**
 * Problem BLAD przesyłki, gdy moduł wymaga telefonu, a odbiorca go nie ma albo ma nieczytelny; null = w porządku albo
 * moduł telefonu nie wymaga. `przewoznik` = nazwa przewoźnika zamówienia do komunikatu (np. „Paczkomaty”).
 */
export function problemTelefonu(
  adapterKey: string | null | undefined,
  przewoznik: string,
  odbiorca: { telefon: string | null; kraj: string | null } | null,
): { kod: string; poziom: 'BLAD'; tekst: string } | null {
  if (!odbiorca) return null
  // DPD nadaje za granicę (lib/wysylka/kraj.ts): telefon nie jest tam wymagany, ale podany numer bez prefiksu kraju
  // przewoźnikowi by nie poszedł, więc odbiorca za granicą z takim numerem dostaje błąd do poprawy przed nadaniem
  const kraj = odbiorca.kraj?.trim().toUpperCase() || 'PL'
  if (kraj !== 'PL' && (adapterKey ?? '').split('.')[0] === 'dpd' && ocenaTelefonu(odbiorca.telefon, kraj, { format: 'DOWOLNY' }) === 'ZLY') {
    return { kod: KOD_PROBLEMU_TELEFONU, poziom: 'BLAD', tekst: `Numer telefonu klienta za granicą jest nieczytelny albo bez prefiksu kraju: wpisz go z „+” i prefiksem kraju (np. +49 151 2345 6789), ${GDZIE_POPRAWIC_TELEFON}. Bez numeru paczka też pójdzie.` }
  }
  const w = wymogTelefonu(adapterKey)
  if (!w) return null
  const o = ocenaTelefonu(odbiorca.telefon, odbiorca.kraj, w)
  if (o === 'OK') return null
  // „InPost kurier” już mówi, przez kogo; „Paczkomaty” przez Base Courier dostaje nazwę modułu
  const usluga = !przewoznik ? w.modul : przewoznik.toLowerCase().includes(w.modul.toLowerCase()) ? przewoznik : `${przewoznik} przez ${w.modul}`
  return { kod: KOD_PROBLEMU_TELEFONU, poziom: 'BLAD', tekst: tekstProblemuTelefonu(o, usluga) }
}
