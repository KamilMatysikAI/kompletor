// osłona uploadu — bomba ZIP, podmieniony typ, za duży plik, path traversal, SVG/HTML, wymiary obrazu.
import { describe, expect, it } from 'vitest'
import { CYFROWY_MAX_BYTES_BAZA, CYFROWY_MAX_BYTES_S3, cyfrowyMaxBytes, cyfrowyPolicy, guardUploadBytes, IMAGE_POLICY, imageSize, PLIK_DRUKU_POLICY, readUpload, readUploads, sanitizeUploadName, sniffFileKind } from './upload-guard'

/** Minimalny nagłówek PNG z IHDR o zadanych wymiarach (reszta pliku nieistotna dla osłony). */
function png(w: number, h: number): Uint8Array {
  const b = new Uint8Array(40)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13], 0)
  b.set([...'IHDR'].map((c) => c.charCodeAt(0)), 12)
  const dv = new DataView(b.buffer)
  dv.setUint32(16, w)
  dv.setUint32(20, h)
  return b
}

/** JPEG: SOI, APP0 (16 B), SOF0 z wymiarami. */
function jpg(w: number, h: number): Uint8Array {
  const b = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...new Array(14).fill(0), 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, ...new Array(12).fill(0)])
  return b
}

const file = (bytes: Uint8Array, name: string, type = 'image/png') => new File([bytes as Uint8Array<ArrayBuffer>], name, { type })

describe('rozpoznanie typu po bajtach', () => {
  it('obrazy, PDF, ZIP, SVG, HTML', () => {
    expect(sniffFileKind(png(10, 10))).toBe('png')
    expect(sniffFileKind(jpg(10, 10))).toBe('jpg')
    expect(sniffFileKind(new TextEncoder().encode('%PDF-1.7'))).toBe('pdf')
    expect(sniffFileKind(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2]))).toBe('zip')
    expect(sniffFileKind(new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="x"><script>1</script></svg>'))).toBe('svg')
    expect(sniffFileKind(new TextEncoder().encode('<!DOCTYPE html><html><body>x'))).toBe('html')
    expect(sniffFileKind(new Uint8Array())).toBe('empty')
  })

  it('wymiary z nagłówka PNG i JPEG', () => {
    expect(imageSize(png(800, 600), 'png')).toEqual({ width: 800, height: 600 })
    expect(imageSize(jpg(1024, 768), 'jpg')).toEqual({ width: 1024, height: 768 })
  })
})

describe('polityka zdjęć produktu', () => {
  it('przyjmuje PNG i JPEG z wymiarami', () => {
    expect(guardUploadBytes(png(800, 600), IMAGE_POLICY)).toMatchObject({ ok: true, kind: 'png', width: 800, height: 600 })
    expect(guardUploadBytes(jpg(100, 50), IMAGE_POLICY)).toMatchObject({ ok: true, kind: 'jpg', mime: 'image/jpeg' })
  })

  it('bomba ZIP i dokument Office: odmowa bez rozpakowania', () => {
    const zip = new Uint8Array(1000)
    zip.set([0x50, 0x4b, 0x03, 0x04])
    expect(guardUploadBytes(zip, IMAGE_POLICY)).toMatchObject({ ok: false, code: 'zip' })
    const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])
    expect(guardUploadBytes(ole, IMAGE_POLICY)).toMatchObject({ ok: false, code: 'zip' })
  })

  it('podmieniony typ: SVG z nazwą .png i typem image/png to odmowa', async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>')
    const r = await readUpload(file(svg, 'zdjecie.png', 'image/png'), IMAGE_POLICY)
    expect(r).toMatchObject({ ok: false, code: 'markup' })
    const html = new TextEncoder().encode('<html><script>alert(1)</script></html>')
    expect(await readUpload(file(html, 'a.jpg', 'image/jpeg'), IMAGE_POLICY)).toMatchObject({ ok: false, code: 'markup' })
    expect(await readUpload(file(new TextEncoder().encode('%PDF-1.4 x'), 'a.png'), IMAGE_POLICY)).toMatchObject({ ok: false, code: 'wrong_type' })
  })

  it('za duży plik: odmowa z rozmiaru, zanim bajty zostaną przeczytane', async () => {
    const big = { size: IMAGE_POLICY.maxBytes + 1, name: 'duze.jpg', arrayBuffer: () => Promise.reject(new Error('nie wolno czytać')) }
    Object.setPrototypeOf(big, Blob.prototype)
    expect(await readUpload(big, IMAGE_POLICY)).toMatchObject({ ok: false, code: 'too_big' })
  })

  it('za duże wymiary (bomba pikseli) i nieczytelny nagłówek', () => {
    expect(guardUploadBytes(png(20_000, 100), IMAGE_POLICY)).toMatchObject({ ok: false, code: 'dimensions' })
    expect(guardUploadBytes(png(8000, 8000), IMAGE_POLICY)).toMatchObject({ ok: false, code: 'dimensions' })
    expect(guardUploadBytes(new Uint8Array([0xff, 0xd8, 0xff, 0x00]), IMAGE_POLICY)).toMatchObject({ ok: false, code: 'dimensions' })
  })

  it('path traversal i znaki sterujące w nazwie', async () => {
    expect(sanitizeUploadName('../../etc/passwd.png', 'png')).toBe('passwd.png')
    expect(sanitizeUploadName(['..', '..', 'windows', 'a"b.jpg'].join(String.fromCharCode(92)), 'jpg')).toBe('ab.jpg')
    expect(sanitizeUploadName('...', 'webp', 'zdjecie')).toBe('zdjecie.webp')
    const r = await readUpload(file(png(10, 10), '../../x.exe'), IMAGE_POLICY)
    expect(r).toMatchObject({ ok: true, file: { fileName: 'x.png', kind: 'png' } })
  })

  it('kilka plików: limit liczby i jeden zły plik odrzuca całość', async () => {
    const ok = file(png(10, 10), 'a.png')
    expect(await readUploads([ok, ok, ok], IMAGE_POLICY, { maxFiles: 2 })).toMatchObject({ ok: false, code: 'too_many' })
    const bad = file(new TextEncoder().encode('<svg></svg>'), 'b.png')
    expect(await readUploads([ok, bad], IMAGE_POLICY)).toMatchObject({ ok: false, code: 'markup', originalName: 'b.png' })
    const r = await readUploads([ok, '', null], IMAGE_POLICY)
    expect(r.ok && r.files.length).toBe(1)
  })
})

/** Początek EPUB: nagłówek ZIP, pierwszy wpis `mimetype` bez kompresji z treścią `application/epub+zip`. */
function epub(): Uint8Array {
  const b = new Uint8Array(30 + 8 + 20 + 16)
  b.set([0x50, 0x4b, 0x03, 0x04], 0)
  b[26] = 8
  b.set([...'mimetype'].map((c) => c.charCodeAt(0)), 30)
  b.set([...'application/epub+zip'].map((c) => c.charCodeAt(0)), 38)
  return b
}

/** Początek MOBI: nazwa bazy PalmDB (32 B, zakończona zerem), pola nagłówka, typ i twórca „BOOKMOBI” na bajtach 60–67. */
function mobi(): Uint8Array {
  const b = new Uint8Array(120)
  b.set([...'Poradnik_probny'].map((c) => c.charCodeAt(0)), 0)
  b.set([...'BOOKMOBI'].map((c) => c.charCodeAt(0)), 60)
  return b
}

const ascii60 = (b: Uint8Array) => String.fromCharCode(...b.subarray(60, 68))
// magazyn plików w bazie (domyślny, bez MAGAZYN_PLIKOW)
const CYFROWY = cyfrowyPolicy({})
const MIB = 1024 * 1024
/** Plik o zadeklarowanym rozmiarze bez alokacji tylu bajtów (osłona sprawdza `File.size` przed czytaniem). */
const pdfORozmiarze = (size: number) => {
  const f = file(new TextEncoder().encode('%PDF-1.7 x'), 'Poradnik.pdf', 'application/pdf')
  Object.defineProperty(f, 'size', { value: size })
  return f
}

describe('limit pliku produktu cyfrowego zależy od magazynu plików', () => {
  it('40 MB przy magazynie w bazie (domyślnie), 100 MB przy S3', () => {
    expect(CYFROWY_MAX_BYTES_BAZA).toBe(40 * MIB)
    expect(CYFROWY_MAX_BYTES_S3).toBe(100 * MIB)
    expect(cyfrowyMaxBytes({})).toBe(40 * MIB)
    expect(cyfrowyMaxBytes({ MAGAZYN_PLIKOW: 'baza' })).toBe(40 * MIB)
    expect(cyfrowyMaxBytes({ MAGAZYN_PLIKOW: ' s3 ' })).toBe(100 * MIB)
    expect(cyfrowyPolicy({ MAGAZYN_PLIKOW: 's3' }).maxBytes).toBe(100 * MIB)
    expect(() => cyfrowyMaxBytes({ MAGAZYN_PLIKOW: 'dysk' })).toThrow(/MAGAZYN_PLIKOW/)
  })

  it('plik 41 MB: odrzucony przy magazynie w bazie z komunikatem o limicie, przyjęty przy S3', async () => {
    const baza = await readUpload(pdfORozmiarze(41 * MIB), cyfrowyPolicy({}))
    expect(baza).toMatchObject({ ok: false, code: 'too_big', message: 'Plik jest za duży (najwyżej 40 MB).' })
    expect(await readUpload(pdfORozmiarze(41 * MIB), cyfrowyPolicy({ MAGAZYN_PLIKOW: 's3' }))).toMatchObject({ ok: true })
    expect(await readUpload(pdfORozmiarze(40 * MIB), cyfrowyPolicy({}))).toMatchObject({ ok: true })
  })

  it('twardy sufit 100 MB: przy S3 plik ponad 100 MB odrzucony, żaden magazyn nie daje więcej', async () => {
    const s3 = cyfrowyPolicy({ MAGAZYN_PLIKOW: 's3' })
    expect(await readUpload(pdfORozmiarze(100 * MIB), s3)).toMatchObject({ ok: true })
    expect(await readUpload(pdfORozmiarze(100 * MIB + 1), s3)).toMatchObject({ ok: false, code: 'too_big', message: 'Plik jest za duży (najwyżej 100 MB).' })
    for (const env of [{}, { MAGAZYN_PLIKOW: 'baza' }, { MAGAZYN_PLIKOW: 's3' }]) expect(cyfrowyMaxBytes(env)).toBeLessThanOrEqual(CYFROWY_MAX_BYTES_S3)
  })
})

describe('polityka plików produktów cyfrowych', () => {
  it('rozpoznaje EPUB i MOBI po treści; zwykły ZIP zostaje ZIP-em', () => {
    expect(sniffFileKind(epub())).toBe('epub')
    expect(sniffFileKind(mobi())).toBe('mobi')
    expect(sniffFileKind(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2]))).toBe('zip')
  })

  it('HTML z tekstem „BOOKMOBI” na pozycji 60 to dalej HTML (bez bajtu zerowego nagłówka PalmDB): odmowa jak dla znaczników', () => {
    const tekst = '<!DOCTYPE html><script>alert(1)</script>'.padEnd(60, ' ') + 'BOOKMOBI' + ' '.repeat(40)
    const html = new TextEncoder().encode(tekst)
    expect(ascii60(html)).toBe('BOOKMOBI')
    expect(sniffFileKind(html)).toBe('html')
    expect(guardUploadBytes(html, CYFROWY)).toMatchObject({ ok: false, code: 'markup' })
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg">'.padEnd(60, ' ') + 'BOOKMOBI' + '</svg>'.padEnd(40, ' '))
    expect(sniffFileKind(svg)).toBe('svg')
  })

  it('przyjmuje PDF, EPUB, MOBI i ZIP (bez rozpakowania), z typem i rozszerzeniem z treści', async () => {
    expect(guardUploadBytes(new TextEncoder().encode('%PDF-1.7 x'), CYFROWY)).toMatchObject({ ok: true, kind: 'pdf', mime: 'application/pdf' })
    expect(guardUploadBytes(epub(), CYFROWY)).toMatchObject({ ok: true, kind: 'epub', mime: 'application/epub+zip' })
    expect(guardUploadBytes(mobi(), CYFROWY)).toMatchObject({ ok: true, kind: 'mobi' })
    expect(guardUploadBytes(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2]), CYFROWY)).toMatchObject({ ok: true, kind: 'zip', mime: 'application/zip' })
    // EPUB wysłany pod nazwą .pdf dostaje rozszerzenie z treści
    const r = await readUpload(file(epub(), 'Poradnik próbny.pdf', 'application/pdf'), CYFROWY)
    expect(r).toMatchObject({ ok: true, file: { kind: 'epub', fileName: 'Poradnik próbny.epub' } })
  })

  it('odmawia: plik udający PDF, dokument Office, obraz, HTML; za duży plik po rozmiarze', async () => {
    const udaje = await readUpload(file(new TextEncoder().encode('to nie jest pdf, tylko tekst'), 'Poradnik.pdf', 'application/pdf'), CYFROWY)
    expect(udaje).toMatchObject({ ok: false, code: 'wrong_type' })
    expect(guardUploadBytes(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]), CYFROWY)).toMatchObject({ ok: false, code: 'zip' })
    expect(guardUploadBytes(png(10, 10), CYFROWY)).toMatchObject({ ok: false, code: 'wrong_type' })
    expect(guardUploadBytes(new TextEncoder().encode('<!DOCTYPE html><html>'), CYFROWY)).toMatchObject({ ok: false, code: 'markup' })
    const duzy = file(new Uint8Array(1), 'duzy.pdf', 'application/pdf')
    Object.defineProperty(duzy, 'size', { value: CYFROWY.maxBytes + 1 })
    expect(await readUpload(duzy, CYFROWY)).toMatchObject({ ok: false, code: 'too_big' })
  })

  it('inne polityki dalej odrzucają EPUB i ZIP jako archiwum', () => {
    expect(guardUploadBytes(epub(), IMAGE_POLICY)).toMatchObject({ ok: false, code: 'zip' })
    expect(guardUploadBytes(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2]), IMAGE_POLICY)).toMatchObject({ ok: false, code: 'zip' })
    expect(guardUploadBytes(mobi(), IMAGE_POLICY)).toMatchObject({ ok: false, code: 'wrong_type' })
  })
})

describe('polityka plików do druku przy produkcie', () => {
  it('przyjmuje tylko PDF (po treści), do 20 MiB włącznie', async () => {
    expect(await readUpload(pdfORozmiarze(20 * MIB), PLIK_DRUKU_POLICY)).toMatchObject({ ok: true, file: { kind: 'pdf', fileName: 'Poradnik.pdf' } })
    expect(await readUpload(pdfORozmiarze(20 * MIB + 1), PLIK_DRUKU_POLICY)).toMatchObject({ ok: false, code: 'too_big' })
  })

  it('obraz, ZIP i EPUB z nazwą .pdf = odmowa; nazwa bez ścieżki', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
    expect(await readUpload(file(png, 'Etykieta przednia.pdf', 'application/pdf'), PLIK_DRUKU_POLICY)).toMatchObject({ ok: false })
    expect(await readUpload(file(epub(), 'Instrukcja.pdf', 'application/pdf'), PLIK_DRUKU_POLICY)).toMatchObject({ ok: false, code: 'zip' })
    const r = await readUpload(file(new TextEncoder().encode('%PDF-1.7 x'), '../../Etykieta.pdf', 'application/pdf'), PLIK_DRUKU_POLICY)
    expect(r).toMatchObject({ ok: true })
    expect(r?.ok && r.file.fileName).not.toContain('/')
  })
})
