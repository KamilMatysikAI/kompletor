// Pakiet `fontkit` (zależność pdfkit) nie ma własnych typów; używamy go tylko jako fontkit dla pdf-lib
// (lib/cyfrowe/znak-wodny.ts) i do sprawdzania glifów, więc wystarcza funkcja, której oczekuje pdf-lib.
// Import przestrzeni nazw (`import * as`): wersja ESM pakietu nie ma eksportu domyślnego.
declare module 'fontkit' {
  import type { Fontkit } from 'pdf-lib'
  export const create: Fontkit['create']
}
