import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BladKonfiguracji, limitCzasuDrukuMs, ostrzezeniaKonfiguracji, sprawdzKonfiguracje, wczytajKonfiguracje } from '../src/konfiguracja.js'

const KATALOG = resolve('/opt/agent-druku')
const minimalna = {
  serwer: 'https://kompletor.example.pl',
  token: 'token-testowy-0123456789abcdef',
  stanowisko: 'magazyn-1',
  drukarki: { A4: 'Brother A4', TERMICZNA_1: 'Termiczna 1' },
}

describe('konfiguracja stanowiska', () => {
  it('domyślne wartości i ścieżki względem katalogu programu', () => {
    const k = sprawdzKonfiguracje(minimalna, KATALOG)
    expect(k).toMatchObject({
      odpytywanieSekundy: 5,
      stanSekundy: 60,
      maksKolejkaTermicznej: 5,
      powershell: 'powershell.exe',
      katalogDanych: join(KATALOG, 'dane'),
      katalogLogow: join(KATALOG, 'logi'),
      log: { maksMb: 5, plikow: 5 },
    })
    expect(k.drukarki).toEqual({ A4: 'Brother A4', TERMICZNA_1: 'Termiczna 1' })
  })

  it('zbiera wszystkie błędy naraz, po polsku', () => {
    try {
      sprawdzKonfiguracje({ serwer: 'ftp://x', token: 'krótki', stanowisko: 'stanowisko łódź', drukarki: { A5: 'x' }, odpytywanieSekundy: 0 }, KATALOG)
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(BladKonfiguracji)
      const b = (e as BladKonfiguracji).bledy.join('\n')
      for (const f of ['https://', 'za krótki', 'stanowisko', 'nieznana rola drukarki „A5”', 'nie ma żadnej drukarki', 'odpytywanieSekundy'])
        expect(b).toContain(f)
    }
  })

  it('wczytuje plik z BOM (Notatnik), brak pliku i zły JSON → czytelny błąd', () => {
    const kat = mkdtempSync(join(tmpdir(), 'konfig-'))
    const plik = join(kat, 'agent-druku.json')
    expect(() => wczytajKonfiguracje(plik, kat)).toThrow(/agent-druku\.przyklad\.json/)
    writeFileSync(plik, '{ "serwer": ')
    expect(() => wczytajKonfiguracje(plik, kat)).toThrow(/nie jest poprawnym JSON-em/)
    writeFileSync(plik, '﻿' + JSON.stringify(minimalna))
    expect(wczytajKonfiguracje(plik, kat).stanowisko).toBe('magazyn-1')
  })

  it('dozwoloneHostyPlikow: domyślnie pusta lista, same nazwy hostów (z portem lub bez), zły wpis = błąd', () => {
    expect(sprawdzKonfiguracje(minimalna, KATALOG).dozwoloneHostyPlikow).toEqual([])
    expect(sprawdzKonfiguracje({ ...minimalna, dozwoloneHostyPlikow: ['Pliki.Kompletor.pl', 'cdn.example.pl:8443'] }, KATALOG).dozwoloneHostyPlikow).toEqual([
      'pliki.kompletor.pl',
      'cdn.example.pl:8443',
    ])
    for (const zly of [['https://pliki.kompletor.pl'], ['pliki.kompletor.pl/sciezka'], [5], 'pliki.kompletor.pl'])
      expect(() => sprawdzKonfiguracje({ ...minimalna, dozwoloneHostyPlikow: zly }, KATALOG)).toThrow(/dozwoloneHostyPlikow/)
  })

  it('http:// do serwera innego niż lokalny = błąd konfiguracji (jak instalator i /api/polacz), localhost dozwolony', () => {
    for (const serwer of ['http://192.168.1.10:3100', 'http://app.kompletor.example', 'http://127.0.0.2:3100'])
      expect(() => sprawdzKonfiguracje({ ...minimalna, serwer }, KATALOG), serwer).toThrow(/bez https/)
    for (const serwer of ['http://localhost:3100', 'http://127.0.0.1:3100', 'http://[::1]:3100', 'https://app.kompletor.example'])
      expect(() => sprawdzKonfiguracje({ ...minimalna, serwer }, KATALOG), serwer).not.toThrow()
  })

  it('ostrzeżenia: brak A4', () => {
    expect(ostrzezeniaKonfiguracji(sprawdzKonfiguracje({ ...minimalna, serwer: 'http://localhost:3100' }, KATALOG))).toEqual([])
    expect(
      ostrzezeniaKonfiguracji(sprawdzKonfiguracje({ ...minimalna, drukarki: { TERMICZNA_1: 'Termiczna 1' } }, KATALOG)),
    ).toEqual([expect.stringMatching(/brak drukarki A4/)])
  })
})

describe('role według wzoru i SumatraPDF z paczki', () => {
  it('przyjmuje A4_2 i dowolne TERMICZNA_<1–2 cyfry>; odrzuca role spoza wzoru', () => {
    const k = sprawdzKonfiguracje({ ...minimalna, drukarki: { A4: 'a', A4_2: 'b', TERMICZNA_1: 't1', TERMICZNA_4: 't4', TERMICZNA_12: 't12' } }, KATALOG)
    expect(Object.keys(k.drukarki)).toEqual(['A4', 'A4_2', 'TERMICZNA_1', 'TERMICZNA_4', 'TERMICZNA_12'])
    for (const zla of ['A5', 'A4_', 'A4_123', 'TERMICZNA', 'TERMICZNA_', 'TERMICZNA_100', 'termiczna_1', 'A4-2'])
      expect(() => sprawdzKonfiguracje({ ...minimalna, drukarki: { A4: 'a', [zla]: 'x' } }, KATALOG), zla).toThrow(`nieznana rola drukarki „${zla}”`)
  })

  it('domyślna Sumatra: najpierw sumatra\\SumatraPDF.exe obok programu, potem Program Files', () => {
    const zPaczki = join(KATALOG, 'sumatra', 'SumatraPDF.exe')
    expect(sprawdzKonfiguracje(minimalna, KATALOG, (p) => p === zPaczki).sumatraPdf).toBe(zPaczki)
    expect(sprawdzKonfiguracje(minimalna, KATALOG, () => false).sumatraPdf).toBe('C:\\Program Files\\SumatraPDF\\SumatraPDF.exe')
    expect(sprawdzKonfiguracje({ ...minimalna, sumatraPdf: 'D:\\S.exe' }, KATALOG, () => true).sumatraPdf).toBe('D:\\S.exe')
  })
})

describe('etykiety kolorowe w konfiguracji', () => {
  it('ETYKIETY_1 i ETYKIETY_12 to poprawne role; ETYKIETY_100 i ETYKIETY nie', () => {
    const k = sprawdzKonfiguracje({ ...minimalna, drukarki: { A4: 'a', TERMICZNA_1: 't1', ETYKIETY_1: 'k1', ETYKIETY_12: 'k12' } }, KATALOG)
    expect(Object.keys(k.drukarki)).toEqual(['A4', 'TERMICZNA_1', 'ETYKIETY_1', 'ETYKIETY_12'])
    for (const zla of ['ETYKIETY', 'ETYKIETY_', 'ETYKIETY_100', 'etykiety_1'])
      expect(() => sprawdzKonfiguracje({ ...minimalna, drukarki: { A4: 'a', [zla]: 'x' } }, KATALOG), zla).toThrow(`nieznana rola drukarki „${zla}”`)
  })
})

describe('etykiety kolorowe: komunikaty, ostrzeżenia i limit czasu druku', () => {
  it('komunikat o nieznanej roli wymienia też ETYKIETY_1, ETYKIETY_2…', () => {
    expect(() => sprawdzKonfiguracje({ ...minimalna, drukarki: { A4: 'a', KOLOROWA: 'x' } }, KATALOG)).toThrow(/ETYKIETY_1, ETYKIETY_2/)
  })

  it('brak drukarki etykiet kolorowych nie jest ostrzeżeniem (nie każda firma jej używa)', () => {
    expect(ostrzezeniaKonfiguracji(sprawdzKonfiguracje(minimalna, KATALOG))).toEqual([])
    expect(ostrzezeniaKonfiguracji(sprawdzKonfiguracje({ ...minimalna, drukarki: { ...minimalna.drukarki, ETYKIETY_1: 'k1' } }, KATALOG))).toEqual([])
  })

  it('limit czasu druku: typ plik = min(300, max(limit, 30 + 3 × kopie)) s, wyższa konfiguracja wygrywa; pozostałe typy bez zmian', () => {
    expect(limitCzasuDrukuMs('plik', 500, 60)).toBe(300_000)
    expect(limitCzasuDrukuMs('plik', 50, 60)).toBe(180_000)
    expect(limitCzasuDrukuMs('plik', 500, 450)).toBe(450_000)
    expect(limitCzasuDrukuMs('plik', 1, 600)).toBe(600_000)
    expect(limitCzasuDrukuMs('plik', 1, 60)).toBe(60_000)
    expect(limitCzasuDrukuMs('plik', 20, 120)).toBe(120_000)
    expect(limitCzasuDrukuMs('karta', 20, 60)).toBe(60_000)
    expect(limitCzasuDrukuMs('etykieta', 20, 60)).toBe(60_000)
  })
})
