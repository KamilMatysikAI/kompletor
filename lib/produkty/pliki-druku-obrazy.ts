// Logo i tło etykiety kolorowej przy rodzaju pliku do druku (lib/produkty/pliki-druku.ts, wygląd KOLOROWY w
// lib/wydruki/etykieta-kolorowa.ts). Pliki firmy, nie kod: PNG albo JPG wgrany w ustawieniach rodzaju.
//
// Plik leży w magazynie plików firmy (lib/files/magazyn.ts, baza albo S3) pod ścieżką `druk-szablon/<kindId>/<logo|tlo>-<uuid>`,
// a rodzaj trzyma klucz i sha256 bajtów (CHECK w migracji: oba albo żadne). Nowy plik = nowy klucz; poprzedni plik
// zostaje w magazynie jako archiwum (liczy się do miejsca firmy, jak w dodajPlik). „Usuń” tylko odpina plik od rodzaju.
// Odczyt sprawdza skrót: plik, którego brakuje albo którego bajty się zmieniły, trafia do `brakPliku` (generowanie
// etykiety odmawia), nigdy nie zamienia się po cichu w „bez logo”.
//
// Wszystko na kliencie firmy (RLS). Typ pliku po treści (`sprawdzObrazEtykiety`: PNG bez przeplotu albo JPG, do 2 MB
// i 4000 px na bok), nie po nazwie; limit rozmiaru przed wczytaniem bajtów i odmowę SVG/HTML robi trasa wgrywania.
// Przed zapisem `obrazDoZapisu` dekoduje plik w całości (sharp, ucięty plik = odmowa), sprawdza wymiary, wypala obrót
// z EXIF i zdejmuje metadane; skrót liczy się z zapisanych bajtów.
import { createHash, randomUUID } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import sharp, { type Metadata } from 'sharp'
import { organizationIdOf } from '../db'
import { budzetMiejsca } from '../files/miejsce'
import { czytajPlik, przygotujZapis, sprawdzKlucz, type KluczPliku } from '../files/magazyn'
import { sniffFileKind, type UploadPolicy } from '../files/upload-guard'
import { TRANSAKCJA_ZAPISU_PLIKU } from '../cyfrowe/zasoby'
import { LIMITY_OBRAZU_ETYKIETY, sprawdzObrazEtykiety } from '../wydruki/etykieta-kolorowa'
import { MSG_BRAK_RODZAJU } from './pliki-druku'

type Env = Record<string, string | undefined>
type Db = PrismaClient

export type KtoryObraz = 'logo' | 'tlo'

export const KATALOG_OBRAZOW_SZABLONU = 'druk-szablon'
export const MSG_NIE_SZABLON = 'Logo i tło można dodać tylko do rodzaju generowanego z szablonu.'
export const MSG_ZLY_OBRAZ = 'Wybierz logo albo tło.'
export const MSG_OBRAZ_ROWNOCZESNIE = 'W tej chwili ktoś inny zmienia ten plik rodzaju. Odśwież stronę i spróbuj ponownie.'
/** Wartości pola `obrazRodzaju` we wpisach historii rodzaju (AuditLog). */
export const WPIS_OBRAZ_DODANY = 'plik dodany'
export const WPIS_OBRAZ_ODPIETY = 'plik odpięty (archiwum)'

/**
 * Osłona uploadu logo i tła rodzaju (trasa /api/wgraj/rodzaj-obraz, readUpload): PNG albo JPG po treści, te same
 * granice co rysowanie etykiety (2 MB, 4000 px na bok, 12 Mpx), więc odmowa pada, zanim bajty trafią do zapisu.
 */
export const OBRAZ_RODZAJU_POLICY: UploadPolicy = {
  kinds: ['png', 'jpg'],
  maxBytes: LIMITY_OBRAZU_ETYKIETY.maksBajtow,
  maxSide: LIMITY_OBRAZU_ETYKIETY.maksBokPx,
  maxPixels: LIMITY_OBRAZU_ETYKIETY.maksPikseli,
}

const NAZWA: Record<KtoryObraz, string> = { logo: 'Logo', tlo: 'Tło' }
const MIME = { png: 'image/png', jpg: 'image/jpeg' } as const

/** Ścieżka pliku w magazynie firmy. */
export const sciezkaObrazuRodzaju = (kindId: string, ktory: KtoryObraz, id: string) => `${KATALOG_OBRAZOW_SZABLONU}/${kindId}/${ktory}-${id}`

/** sha256 hex bajtów (ten sam zapis co w CHECK migracji). */
export const skrotObrazu = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** Klucze i skróty obrazów rodzaju (wiersz PrintFileKind albo jego część). */
export interface KluczeObrazowRodzaju {
  id: string
  templateLogoKey: string | null
  templateLogoHash: string | null
  templateBackgroundKey: string | null
  templateBackgroundHash: string | null
}

const POLA: Record<KtoryObraz, { klucz: 'templateLogoKey' | 'templateBackgroundKey'; skrot: 'templateLogoHash' | 'templateBackgroundHash' }> = {
  logo: { klucz: 'templateLogoKey', skrot: 'templateLogoHash' },
  tlo: { klucz: 'templateBackgroundKey', skrot: 'templateBackgroundHash' },
}

export type WynikObrazuRodzaju =
  | { ok: true; klucz: string; skrot: string; /** klucz poprzedniego pliku, który poszedł do archiwum */ zastapiony: string | null }
  | { ok: false; message: string }

const czyKtory = (v: unknown): v is KtoryObraz => v === 'logo' || v === 'tlo'

/** Jakość JPG po wypaleniu obrotu i zdjęciu metadanych (logo i tło drukowane w 600 dpi, bez podpróbkowania barw). */
const JAKOSC_JPG = 92

/**
 * Bajty logo albo tła do zapisu (po `sprawdzObrazEtykiety`). Pełne dekodowanie przez sharp z limitem pikseli osłony
 * i `failOn: 'truncated'`: ucięty albo uszkodzony plik = odmowa. Wymiary najwyżej 4000 px na bok i 12 Mpx (także JPG,
 * którego `sprawdzObrazEtykiety` nie mierzy).
 * - JPG zawsze zapisany od nowa: obrót z EXIF wypalony w pikselach (pdfkit i przeglądarka obracają inaczej), metadane
 *   zdjęte, CMYK przekształcony do sRGB; sRGB bez zmiany kolorów.
 * - PNG bez obrotu zostaje bajt w bajt (przezroczystość bez zmian); PNG z obrotem w EXIF zapisany od nowa jako PNG.
 */
export async function obrazDoZapisu(bytes: Buffer): Promise<{ ok: true; bytes: Buffer; typ: 'png' | 'jpg' } | { ok: false; powod: string }> {
  const opcje = { limitInputPixels: OBRAZ_RODZAJU_POLICY.maxPixels, failOn: 'truncated' } as const
  const USZKODZONY = 'Plik jest uszkodzony albo niekompletny (nie daje się odczytać w całości). Zapisz go ponownie i wgraj jeszcze raz.'
  let meta: Metadata
  try {
    // sam nagłówek (bez dekodowania pikseli): wymiary sprawdzamy niżej z własnym komunikatem, zanim zadziała limit sharp
    meta = await sharp(bytes, { failOn: 'truncated' }).metadata()
  } catch {
    return { ok: false, powod: USZKODZONY }
  }
  const typ = meta.format === 'png' ? 'png' : meta.format === 'jpeg' ? 'jpg' : null
  if (!typ) return { ok: false, powod: 'Plik musi być PNG albo JPG.' }
  const w = meta.width ?? 0
  const h = meta.height ?? 0
  const maksBok = OBRAZ_RODZAJU_POLICY.maxSide ?? LIMITY_OBRAZU_ETYKIETY.maksBokPx
  if (!w || !h || w > maksBok || h > maksBok || w * h > LIMITY_OBRAZU_ETYKIETY.maksPikseli)
    return { ok: false, powod: `Obraz ma ${w} × ${h} px: najwyżej ${maksBok} px na bok i ${LIMITY_OBRAZU_ETYKIETY.maksPikseli / 1_000_000} Mpx. Zmniejsz go i wgraj ponownie.` }
  const obrot = (meta.orientation ?? 1) !== 1
  try {
    if (typ === 'png' && !obrot) {
      await sharp(bytes, opcje).raw().toBuffer() // pełne dekodowanie, zapis bez przekodowania
      return { ok: true, bytes, typ }
    }
    const src = sharp(bytes, opcje).rotate()
    const wynik = typ === 'png' ? await src.png({ compressionLevel: 9 }).toBuffer() : await src.toColourspace('srgb').jpeg({ quality: JAKOSC_JPG, chromaSubsampling: '4:4:4' }).toBuffer()
    if (wynik.length > LIMITY_OBRAZU_ETYKIETY.maksBajtow) return { ok: false, powod: 'Plik po przetworzeniu do druku ma ponad 2 MB. Zmniejsz go i wgraj ponownie.' }
    return { ok: true, bytes: wynik, typ }
  } catch {
    return { ok: false, powod: USZKODZONY }
  }
}

/**
 * Przypina logo albo tło do rodzaju (tylko rodzaj tej firmy, niearchiwalny, z szablonu). Poprzedni plik idzie do
 * archiwum magazynu w tej samej transakcji. Przy magazynie S3 obiekt idzie do zasobnika PRZED transakcją, a nieudana
 * transakcja go usuwa. Zły plik, brak rodzaju albo miejsca = komunikat, nie błąd.
 */
export async function zapiszObrazRodzaju(
  db: Db,
  p: { kindId: string; ktory: KtoryObraz; bytes: Buffer; actorId: string },
  opts: { env?: Env; now?: Date } = {},
): Promise<WynikObrazuRodzaju> {
  const env = opts.env ?? process.env
  const now = opts.now ?? new Date()
  const organizationId = organizationIdOf(db)
  if (!czyKtory(p.ktory)) return { ok: false, message: MSG_ZLY_OBRAZ }
  const rodzaj = await db.printFileKind.findFirst({ where: { id: p.kindId, archivedAt: null }, select: { id: true, name: true, source: true } })
  if (!rodzaj) return { ok: false, message: MSG_BRAK_RODZAJU }
  if (rodzaj.source !== 'SZABLON') return { ok: false, message: MSG_NIE_SZABLON }
  const kontrola = sprawdzObrazEtykiety(p.bytes)
  if (!kontrola.ok) return { ok: false, message: `${NAZWA[p.ktory]}: ${kontrola.powod.charAt(0).toLowerCase()}${kontrola.powod.slice(1)}` }
  const typWejscia = sniffFileKind(p.bytes)
  // sprawdzObrazEtykiety przepuszcza tylko PNG i JPG; druga kontrola chroni przed rozjazdem obu funkcji w przyszłości
  if (typWejscia !== 'png' && typWejscia !== 'jpg') return { ok: false, message: `${NAZWA[p.ktory]}: plik musi być PNG albo JPG.` }
  const gotowy = await obrazDoZapisu(p.bytes)
  if (!gotowy.ok) return { ok: false, message: `${NAZWA[p.ktory]}: ${gotowy.powod.charAt(0).toLowerCase()}${gotowy.powod.slice(1)}` }
  const { bytes, typ } = gotowy
  const budzet = await budzetMiejsca(db, env)
  if (!budzet.zmiesci(bytes.length)) return { ok: false, message: budzet.komunikat() }
  const pola = POLA[p.ktory]
  const klucz: KluczPliku = { organizationId, sciezka: sciezkaObrazuRodzaju(rodzaj.id, p.ktory, randomUUID()) }
  sprawdzKlucz(klucz)
  const skrot = skrotObrazu(bytes)
  const zapis = await przygotujZapis(klucz, bytes, MIME[typ], env)
  try {
    const zastapiony = await db.$transaction(async (tx) => {
      const przed = await tx.printFileKind.findFirst({ where: { id: rodzaj.id, archivedAt: null, source: 'SZABLON' }, select: { templateLogoKey: true, templateBackgroundKey: true } })
      if (!przed) throw new OdmowaObrazu(MSG_BRAK_RODZAJU)
      const poprzedni = przed[pola.klucz]
      await zapis.zapiszWiersz(tx)
      // warunek na poprzedni klucz: równoległa zmiana tego samego pliku nie nadpisze cudzego wyniku po cichu
      const r = await tx.printFileKind.updateMany({
        where: { organizationId, id: rodzaj.id, archivedAt: null, [pola.klucz]: poprzedni },
        data: { [pola.klucz]: klucz.sciezka, [pola.skrot]: skrot },
      })
      if (!r.count) throw new OdmowaObrazu(MSG_OBRAZ_ROWNOCZESNIE)
      if (poprzedni) await tx.storedFile.updateMany({ where: { key: poprzedni, archivedAt: null }, data: { archivedAt: now } })
      await tx.auditLog.create({
        data: {
          entity: 'PrintFileKind',
          entityId: rodzaj.id,
          actorId: p.actorId,
          after: { obrazRodzaju: WPIS_OBRAZ_DODANY, ktory: p.ktory, rodzaj: rodzaj.name, klucz: klucz.sciezka, skrot, rozmiar: bytes.length, ...(poprzedni ? { zastapil: poprzedni } : {}) },
        },
      })
      return poprzedni
    }, TRANSAKCJA_ZAPISU_PLIKU)
    return { ok: true, klucz: klucz.sciezka, skrot, zastapiony }
  } catch (e) {
    await zapis.wycofaj()
    if (e instanceof OdmowaObrazu) return { ok: false, message: e.message }
    throw e
  }
}

class OdmowaObrazu extends Error {}

/**
 * „Usuń” logo albo tło: odpina plik od rodzaju (tylko rodzaj tej firmy, niearchiwalny), bajty zostają w archiwum
 * magazynu. Idempotentne: rodzaj bez pliku = `odpiety: false`. Źródła rodzaju nie sprawdzamy, żeby po przełączeniu
 * na gotowy PDF dało się posprzątać plik.
 */
export async function usunObrazRodzaju(
  db: Db,
  p: { kindId: string; ktory: KtoryObraz; actorId: string },
  opts: { now?: Date } = {},
): Promise<{ ok: true; odpiety: boolean } | { ok: false; message: string }> {
  const organizationId = organizationIdOf(db)
  const now = opts.now ?? new Date()
  if (!czyKtory(p.ktory)) return { ok: false, message: MSG_ZLY_OBRAZ }
  const pola = POLA[p.ktory]
  return db.$transaction(async (tx) => {
    const k = await tx.printFileKind.findFirst({ where: { id: p.kindId, archivedAt: null }, select: { id: true, name: true, templateLogoKey: true, templateBackgroundKey: true } })
    if (!k) return { ok: false as const, message: MSG_BRAK_RODZAJU }
    const poprzedni = k[pola.klucz]
    if (!poprzedni) return { ok: true as const, odpiety: false }
    const r = await tx.printFileKind.updateMany({ where: { organizationId, id: k.id, [pola.klucz]: poprzedni }, data: { [pola.klucz]: null, [pola.skrot]: null } })
    if (!r.count) return { ok: true as const, odpiety: false }
    await tx.storedFile.updateMany({ where: { key: poprzedni, archivedAt: null }, data: { archivedAt: now } })
    await tx.auditLog.create({ data: { entity: 'PrintFileKind', entityId: k.id, actorId: p.actorId, after: { obrazRodzaju: WPIS_OBRAZ_ODPIETY, ktory: p.ktory, rodzaj: k.name, klucz: poprzedni } } })
    return { ok: true as const, odpiety: true }
  })
}

export interface ObrazyRodzaju {
  logo: Buffer | null
  tlo: Buffer | null
  /** klucz jest w rodzaju, a pliku nie ma w magazynie albo jego sha256 nie zgadza się z zapisanym */
  brakPliku: KtoryObraz[]
}

/**
 * Bajty logo i tła rodzaju do rysowania etykiety. Wejście: identyfikator rodzaju (jedno zapytanie o rodzaj) albo
 * wiersz rodzaju z kluczami i skrótami (bez dodatkowego zapytania). Rodzaj innej firmy albo nieistniejący = brak
 * obrazów. Plik brakujący albo zmieniony = `brakPliku`, bufor null.
 */
export async function czytajObrazyRodzaju(db: Db, rodzaj: string | KluczeObrazowRodzaju, opts: { env?: Env } = {}): Promise<ObrazyRodzaju> {
  const organizationId = organizationIdOf(db)
  const env = opts.env ?? process.env
  const k: KluczeObrazowRodzaju | null =
    typeof rodzaj === 'string'
      ? await db.printFileKind.findFirst({ where: { id: rodzaj }, select: { id: true, templateLogoKey: true, templateLogoHash: true, templateBackgroundKey: true, templateBackgroundHash: true } })
      : rodzaj
  const wynik: ObrazyRodzaju = { logo: null, tlo: null, brakPliku: [] }
  if (!k) return wynik
  for (const ktory of ['logo', 'tlo'] as const) {
    const sciezka = k[POLA[ktory].klucz]
    if (!sciezka) continue
    // klucz spoza wzoru magazynu (np. wpisany ręcznie w bazie) = plik niedostępny, nie wyjątek przy generowaniu
    const plik = await czytajPlik(db, { organizationId, sciezka }, env).catch((e: unknown) => {
      if (e instanceof Error && e.message.startsWith('magazyn plików: zł')) return null
      throw e
    })
    if (!plik || skrotObrazu(plik.bytes) !== k[POLA[ktory].skrot]) wynik.brakPliku.push(ktory)
    else wynik[ktory] = plik.bytes
  }
  return wynik
}

/**
 * Ekran ustawień: które pliki rodzajów zniknęły z magazynu albo zmieniły bajty (`brakPliku` z `czytajObrazyRodzaju`),
 * po identyfikatorze rodzaju. Czyta tylko rodzaje z przypiętym logo albo tłem (jedno zapytanie o rodzaje).
 * Awaria magazynu (np. S3 nie odpowiada) przy jednym rodzaju nie blokuje ekranu: rodzaj trafia do `nieSprawdzone`,
 * błąd do logu serwera, reszta rodzajów sprawdza się dalej.
 */
export async function brakiObrazowRodzajow(db: Db, opts: { env?: Env } = {}): Promise<{ braki: Record<string, KtoryObraz[]>; nieSprawdzone: string[] }> {
  const rodzaje = await db.printFileKind.findMany({
    where: { archivedAt: null, OR: [{ templateLogoKey: { not: null } }, { templateBackgroundKey: { not: null } }] },
    select: { id: true, templateLogoKey: true, templateLogoHash: true, templateBackgroundKey: true, templateBackgroundHash: true },
  })
  const braki: Record<string, KtoryObraz[]> = {}
  const nieSprawdzone: string[] = []
  for (const k of rodzaje) {
    try {
      const { brakPliku } = await czytajObrazyRodzaju(db, k, opts)
      if (brakPliku.length) braki[k.id] = brakPliku
    } catch (e) {
      console.error(`[pliki-druku] nie udało się sprawdzić logo i tła rodzaju ${k.id}:`, e instanceof Error ? e.message : e)
      nieSprawdzone.push(k.id)
    }
  }
  return { braki, nieSprawdzone }
}
