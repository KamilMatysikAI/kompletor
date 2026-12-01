import type { NextConfig } from 'next'

// CSP bez nonce: Next potrzebuje skryptów inline do hydratacji, więc 'unsafe-inline' zostaje
// w script-src; twarde dyrektywy (ramki, base, formularze, object) niczego nie psują. Tryb dev dokłada 'unsafe-eval'
// (React Refresh). Nonce w proxy.ts — kolejny krok, gdy wejdą ekrany z akcjami.
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'production' ? '' : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ')

/** Ścieżki, które dostają `no-store`: wszystko poza plikami statycznymi Next i trasami z własną pamięcią podręczną. */
export const BEZ_PAMIECI_PODRECZNEJ = '/((?!_next/static|_next/image|api/produkty/zdjecia/|api/firma/logo).*)'

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  // pływająca ikona narzędzi Next w trybie dev zasłaniała menu i pola wyboru na telefonie (zrzuty, demo)
  devIndicators: false,
  // Pliki (zdjęcia produktu, CSV, logo, zdjęcie zwrotu) idą osobną trasą /api/wgraj/<cel> z własnym limitem
  // strumieniowym (lib/files/trasa-wgrywania.ts), wyłączoną z proxy. Next kopiuje do pamięci treść każdego żądania,
  // które przechodzi przez proxy, do proxyClientMaxBodySize, zanim proxy odpowie, także od osoby bez sesji: dlatego
  // reszta panelu ma mały limit (PANEL_BODY_LIMIT_BYTES z lib/files/upload-guard.ts). Spójność pilnuje
  // lib/files/upload-limity.test.ts.
  experimental: {
    serverActions: { bodySizeLimit: '2mb' },
    proxyClientMaxBodySize: '2mb',
  },
  // pdfkit i bwip-js (wydruki) czytają swoje pliki danych z dysku — nie pakować ich bundlerem.
  // xmllint-wasm (walidator XSD FA(3)) uruchamia worker z własnego katalogu (plik .wasm), jak w DewFlow.
  // imapflow (czytnik odbić) ciągnie pino z wątkami roboczymi: też poza bundlerem.
  // undici (połączenie z przypiętym adresem, lib/siec/przypiete.ts): z node_modules, jak w workerze, bez przepakowania.
  serverExternalPackages: ['@prisma/client', 'pg', 'pdfkit', 'bwip-js', '@node-rs/argon2', 'xmllint-wasm', 'sharp', 'imapflow', 'undici'],
  // Fonty wydruków (lib/wydruki/fonty) i schematy XSD FA(3) (lib/ksef/xsd) są czytane przez fs, a worker xmllint-wasm
  // ładuje się z node_modules: dołączyć je do wyjścia standalone (Dockerfile kopiuje tylko .next/standalone).
  // docs/ czyta ekran Pomoc (lib/pomoc/dokumenty.ts), też przez fs.
  outputFileTracingIncludes: {
    '/**': ['./lib/wydruki/fonty/**', './lib/ksef/xsd/**', './node_modules/xmllint-wasm/**/*', './docs/**'],
  },
  // panel z danymi zamówień — bez osadzania w ramkach, bez wycieku adresu w Referer, bez cache pośredników.
  // HSTS pod tym samym warunkiem co prefiks __Host- ciasteczka sesji
  // (lib/auth/sesja-ciasteczko.ts), czyli instalacja po https. Bez includeSubDomains (domena główna bywa osobną stroną)
  // i bez preload. Przeglądarka ignoruje ten nagłówek po http, więc self-host po http nie ucierpi. Warunek liczy się
  // przy budowie (Next zapisuje nagłówki w manifeście), w obrazie zwykle NODE_ENV=production bez COOKIE_SECURE.
  async headers() {
    const https = process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'false'
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: CSP },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          ...(https ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000' }] : []),
        ],
      },
      {
        // Nagłówek z tej listy nadpisuje nagłówek ustawiony przez trasę, więc trasy z własną pamięcią podręczną
        // (zdjęcia produktów: treść pod danym id nigdy się nie zmienia; logo firmy) muszą być z niej wyłączone.
        // Pilnuje tego tests/naglowki-pamieci-podrecznej.test.ts.
        source: BEZ_PAMIECI_PODRECZNEJ,
        headers: [{ key: 'Cache-Control', value: 'private, no-store' }],
      },
    ]
  },
}

export default nextConfig
