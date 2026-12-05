// POST /api/wgraj/<cel> — formularze z plikami (zdjęcia produktu, import CSV, logo firmy, zdjęcie zwrotu). Każdy cel
// woła tę samą funkcję co dawniej akcja serwera ekranu (sesja, uprawnienie i osłona uploadu w środku bez zmian), ale treść
// żądania czyta trasa: z własnym limitem, strumieniem, dopiero po sprawdzeniu sesji i uprawnienia
// (lib/files/trasa-wgrywania.ts). Trasa jest poza proxy, więc Basic Auth i CSRF też sprawdza sama.
import type { NextRequest } from 'next/server'
import { akcjaZdjec } from '@/app/(panel)/produkty/[id]/produkt-akcje'
import { akcjaPlikow } from '@/app/(panel)/produkty/[id]/pliki-akcje'
import { importujCsv } from '@/app/(panel)/produkty/csv/akcje'
import { dodajProdukt, zapiszNowyProdukt } from '@/app/(panel)/produkty/nowy/akcje'
import { wgrajLogoFirmy } from '@/app/(panel)/ustawienia/firma/akcje'
import { dodajZdjecie, stworzZwrot } from '@/app/(panel)/zwroty/akcje'
import type { Permission } from '@/lib/auth/uprawnienia'
import { LOGO_POLICY } from '@/lib/firma/logo'
import { obsluzWgrywanie, type CelWgrywania } from '@/lib/files/trasa-wgrywania'
import { CSV_POLICY, cyfrowyMaxBytes, cyfrowyPolicy, tooBigMessage, UPLOAD_ROUTE_MAX_BYTES } from '@/lib/files/upload-guard'
import { requirePermissionApi } from '@/lib/stanowisko/sesja-api'
import { ZDJECIE_ZWROTU_POLICY } from '@/lib/zwroty/zdjecie'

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
