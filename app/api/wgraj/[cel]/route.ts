// POST /api/wgraj/<cel> — formularze z plikami (zdjęcia produktu, pliki do druku przy produkcie i masowo po SKU, logo i tło rodzaju pliku do druku, import CSV, logo firmy, zdjęcie zwrotu). Każdy cel
// woła tę samą funkcję co dawniej akcja serwera ekranu (sesja, uprawnienie i osłona uploadu w środku bez zmian), ale treść
// żądania czyta trasa: z własnym limitem, strumieniem, dopiero po sprawdzeniu sesji i uprawnienia
// (lib/files/trasa-wgrywania.ts). Trasa jest poza proxy, więc Basic Auth i CSRF też sprawdza sama.
import type { NextRequest } from 'next/server'
import { akcjaZdjec } from '@/app/(panel)/produkty/[id]/produkt-akcje'
import { akcjaPlikow } from '@/app/(panel)/produkty/[id]/pliki-akcje'
import { akcjaPlikowDruku } from '@/app/(panel)/produkty/[id]/pliki-druku-akcje'
import { importujPlikiDruku } from '@/app/(panel)/produkty/pliki-druku/akcje'
import { importujCsv } from '@/app/(panel)/produkty/csv/akcje'
import { dodajProdukt, zapiszNowyProdukt } from '@/app/(panel)/produkty/nowy/akcje'
import { wgrajLogoFirmy } from '@/app/(panel)/ustawienia/firma/akcje'
import { akcjaObrazuRodzaju } from '@/app/(panel)/ustawienia/pliki-druku/obrazy-akcje'
import { dodajZdjecie, stworzZwrot } from '@/app/(panel)/zwroty/akcje'
import type { Permission } from '@/lib/auth/uprawnienia'
import { LOGO_POLICY } from '@/lib/firma/logo'
import { obsluzWgrywanie, type CelWgrywania } from '@/lib/files/trasa-wgrywania'
import { CSV_POLICY, cyfrowyMaxBytes, cyfrowyPolicy, PLIK_DRUKU_POLICY, tooBigMessage, UPLOAD_ROUTE_MAX_BYTES } from '@/lib/files/upload-guard'
import { requirePermissionApi } from '@/lib/stanowisko/sesja-api'
import { ZDJECIE_ZWROTU_POLICY } from '@/lib/zwroty/zdjecie'
import { OBRAZ_RODZAJU_POLICY } from '@/lib/produkty/pliki-druku-obrazy'

export const dynamic = 'force-dynamic'

// zapas na pola formularza i nagłówki części multipart ponad limit pliku z osłony
const ZAPAS = 1024 * 1024

function dostep(p: Permission) {
  return async () => {
    const ctx = await requirePermissionApi(p)
    return ctx instanceof Response ? ctx : { firma: ctx.organization.organizationId }
  }
}

const CELE: Record<string, CelWgrywania> = {
  'produkt-zdjecia': {
    maxBajtow: UPLOAD_ROUTE_MAX_BYTES,
    sprawdzDostep: dostep('produkty.dodawanie'),
    wykonaj: (f) => {
      f.set('co', 'wgraj')
      return akcjaZdjec({ ok: true, komunikat: null }, f)
    },
  },
  // plik produktu bez stanu (e-book do 40 MB przy magazynie plików w bazie, do 100 MB przy S3): jedyny cel z sufitem
  // ponad ogólny limit trasy; limit liczony przy każdym żądaniu z bieżącej konfiguracji magazynu
  'produkt-plik-cyfrowy': {
    get maxBajtow() {
      return cyfrowyMaxBytes() + ZAPAS
    },
    sufitCyfrowy: true,
    komunikatZaDuzy: () => tooBigMessage(cyfrowyPolicy()),
    sprawdzDostep: dostep('produkty.dodawanie'),
    wykonaj: (f) => {
      f.set('co', 'wgraj')
      return akcjaPlikow({ ok: false, komunikat: null }, f)
    },
  },
  // PDF do druku przy produkcie (dowolnego rodzaju): zwykły cel z limitem osłony plików do druku, bez sufitu cyfrowego
  'produkt-plik-druku': {
    maxBajtow: PLIK_DRUKU_POLICY.maxBytes + ZAPAS,
    komunikatZaDuzy: () => tooBigMessage(PLIK_DRUKU_POLICY),
    sprawdzDostep: dostep('produkty.dodawanie'),
    wykonaj: (f) => {
      f.set('co', 'wgraj')
      return akcjaPlikowDruku({ ok: false, komunikat: null }, f)
    },
  },
  // logo albo tło etykiety kolorowej przy rodzaju pliku do druku (Ustawienia → Pliki do druku): limit osłony obrazu rodzaju
  'rodzaj-obraz': {
    maxBajtow: OBRAZ_RODZAJU_POLICY.maxBytes + ZAPAS,
    komunikatZaDuzy: () => tooBigMessage(OBRAZ_RODZAJU_POLICY),
    sprawdzDostep: dostep('ustawienia'),
    wykonaj: (f) => {
      f.set('co', 'wgraj')
      return akcjaObrazuRodzaju({ ok: false, komunikat: null }, f)
    },
  },
  // masowe wgrywanie PDF-ów do druku (nazwa pliku = SKU albo EAN): paczka do 20 plików, ok. 40 MB, w ogólnym limicie
  // trasy; formularz wysyła paczki po kolei (jedno duże wgranie naraz na firmę)
  'produkty-pliki-druku': {
    maxBajtow: UPLOAD_ROUTE_MAX_BYTES,
    sprawdzDostep: dostep('produkty.dodawanie'),
    wykonaj: (f) => importujPlikiDruku({ blad: null, wyniki: null }, f),
  },
  'produkt-nowy': { maxBajtow: UPLOAD_ROUTE_MAX_BYTES, sprawdzDostep: dostep('produkty.dodawanie'), wykonaj: (f) => zapiszNowyProdukt({ error: null, field: null }, f) },
  'produkt-z-wfirmy': { maxBajtow: UPLOAD_ROUTE_MAX_BYTES, sprawdzDostep: dostep('produkty.dodawanie'), wykonaj: (f) => dodajProdukt({ error: null, field: null }, f) },
  'produkty-csv': { maxBajtow: CSV_POLICY.maxBytes + ZAPAS, sprawdzDostep: dostep('produkty.dodawanie'), wykonaj: (f) => importujCsv({ blad: null, wynik: null }, f) },
  'zwrot-nowy': { maxBajtow: ZDJECIE_ZWROTU_POLICY.maxBytes + ZAPAS, sprawdzDostep: dostep('zwroty.przyjecie'), wykonaj: (f) => stworzZwrot({ blad: null }, f) },
  'zwrot-zdjecie': { maxBajtow: ZDJECIE_ZWROTU_POLICY.maxBytes + ZAPAS, sprawdzDostep: dostep('zwroty.przyjecie'), wykonaj: (f) => dodajZdjecie({ blad: null }, f) },
  // formularz bez skryptu (ekran z serwera): błąd trasy wraca na ekran tym samym parametrem co błąd akcji
  logo: {
    maxBajtow: LOGO_POLICY.maxBytes + ZAPAS,
    sprawdzDostep: dostep('ustawienia'),
    wykonaj: (f) => wgrajLogoFirmy(f),
    adresBledu: (komunikat) => `/ustawienia/firma?${new URLSearchParams({ blad: komunikat })}`,
  },
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ cel: string }> }): Promise<Response> {
  const { cel } = await params
  return obsluzWgrywanie(req, Object.hasOwn(CELE, cel) ? CELE[cel]! : null)
}
