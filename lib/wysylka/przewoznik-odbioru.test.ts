// „Przewoźnik odbioru” konta Wysyłam z Allegro: jedno miejsce odczytu ustawienia (wartość domyślna tylko tam, lista po
// przecinku albo „*” = wszyscy), jedno porównanie przewoźnika przesyłki i zdanie pod paskiem o przesyłkach innego
// przewoźnika. Funkcje czyste, dane fikcyjne.
import { describe, expect, it } from 'vitest'
import {
  ALLEGRO_WYSYLAM_ZAPIS_MANIFEST,
  obejmujePrzewoznika,
  opisPrzewoznikowOdbioru,
  PRZEWOZNIK_ODBIORU_DOMYSLNY,
  PRZEWOZNIK_ODBIORU_RE,
  przewoznicyOdbioruZKonfiguracji,
} from '../adaptery/allegro-wysylam-zapis'
import { zdanieInnychPrzewoznikow } from './zamowienie-kuriera'

const z = (v: unknown) => przewoznicyOdbioruZKonfiguracji({ przewoznikOdbioru: v })
const DOMYSLNY = { wszyscy: false, lista: [PRZEWOZNIK_ODBIORU_DOMYSLNY], wartosc: PRZEWOZNIK_ODBIORU_DOMYSLNY }

describe('przewoznicyOdbioruZKonfiguracji', () => {
  it('puste albo niepoprawne pole = domyślny przewoźnik (jak przed listą)', () => {
    expect(przewoznicyOdbioruZKonfiguracji({})).toEqual(DOMYSLNY)
    for (const v of ['', '   ', 'X', 12, null, true, 'ALLEGRO,', ',INPOST', 'INPOST, X', 'IN POST', 'INPOST;DPD', '**', '*,ALLEGRO', 'ALLEGRO,*'])
      expect(z(v), String(v)).toEqual(DOMYSLNY)
    // ponad PRZEWOZNIK_ODBIORU_MAX wpisów
    expect(z(Array.from({ length: 21 }, (_, i) => `P${i}X`).join(','))).toEqual(DOMYSLNY)
  })

  it('jeden przewoźnik: przycięty i wielkimi literami', () => {
    expect(z(' inpost ')).toEqual({ wszyscy: false, lista: ['INPOST'], wartosc: 'INPOST' })
    expect(z('DPD')).toEqual({ wszyscy: false, lista: ['DPD'], wartosc: 'DPD' })
  })

  it('lista po przecinku: spacje dowolne, bez powtórek, wartość do przekazania dalej', () => {
    const p = z(' allegro , INPOST,inpost,  ORLEN ')
    expect(p).toEqual({ wszyscy: false, lista: ['ALLEGRO', 'INPOST', 'ORLEN'], wartosc: 'ALLEGRO,INPOST,ORLEN' })
    // wartość przekazana do adaptera czyta się tak samo
    expect(z(p.wartosc)).toEqual(p)
  })

  it('„*” = wszyscy przewoźnicy', () => {
    expect(z('*')).toEqual({ wszyscy: true, lista: [], wartosc: '*' })
    expect(z(' * ')).toEqual({ wszyscy: true, lista: [], wartosc: '*' })
  })
})

describe('obejmujePrzewoznika i opis', () => {
  it('lista: tylko przewoźnicy z listy, bez wielkości liter; brak przewoźnika = nie', () => {
    const p = z('ALLEGRO,INPOST')
    expect(obejmujePrzewoznika(p, 'ALLEGRO')).toBe(true)
    expect(obejmujePrzewoznika(p, ' inpost ')).toBe(true)
    expect(obejmujePrzewoznika(p, 'DPD')).toBe(false)
    expect(obejmujePrzewoznika(p, null)).toBe(false)
    expect(obejmujePrzewoznika(p, '')).toBe(false)
    expect(opisPrzewoznikowOdbioru(p)).toBe('ALLEGRO, INPOST')
  })

  it('wszyscy: każdy znany przewoźnik, nadal nie przesyłka bez przewoźnika', () => {
    const p = z('*')
    for (const c of ['ALLEGRO', 'INPOST', 'ORLEN', 'dhl']) expect(obejmujePrzewoznika(p, c)).toBe(true)
    expect(obejmujePrzewoznika(p, undefined)).toBe(false)
    expect(opisPrzewoznikowOdbioru(p)).toBe('wszyscy przewoźnicy')
  })

  it('puste pole: tylko ALLEGRO (regresja)', () => {
    const p = przewoznicyOdbioruZKonfiguracji({})
    expect(obejmujePrzewoznika(p, 'allegro')).toBe(true)
    expect(obejmujePrzewoznika(p, 'INPOST')).toBe(false)
    expect(opisPrzewoznikowOdbioru(p)).toBe('ALLEGRO')
  })

  it('format pola w karcie przyjmuje listę i „*”, odrzuca śmieci; manifest używa tego wzorca', () => {
    for (const v of ['ALLEGRO', 'allegro, inpost', '*', ' * ', 'A1,B2,C_3']) expect(PRZEWOZNIK_ODBIORU_RE.test(v), v).toBe(true)
    for (const v of ['X', 'ALLEGRO,', 'IN POST', '*,ALLEGRO', 'a;b', '']) expect(PRZEWOZNIK_ODBIORU_RE.test(v), v).toBe(false)
    expect(ALLEGRO_WYSYLAM_ZAPIS_MANIFEST.config.find((f) => f.key === 'przewoznikOdbioru')?.pattern).toBe(PRZEWOZNIK_ODBIORU_RE)
  })
})

describe('zdanieInnychPrzewoznikow', () => {
  it('brak przesyłek = null; liczba, przewoźnicy od najliczniejszego, bieżące ustawienie i podpowiedź „*”', () => {
    expect(zdanieInnychPrzewoznikow(new Map(), 'ALLEGRO')).toBeNull()
    expect(zdanieInnychPrzewoznikow(new Map([['INPOST', 1]]), 'ALLEGRO')).toBe(
      '1 przesyłka innego przewoźnika (INPOST ×1, np. do automatu paczkowego albo punktu): odbioru kuriera się dla niej nie zamawia, bo „Przewoźnik odbioru” w karcie Wysyłam z Allegro to ALLEGRO. Wpisz tam „*”, żeby kurier zabierał paczki wszystkich przewoźników.',
    )
    const s = zdanieInnychPrzewoznikow(new Map([['DPD', 1], ['INPOST', 4]]), 'ALLEGRO, ORLEN')
    expect(s).toMatch(/^5 przesyłek innego przewoźnika \(INPOST ×4, DPD ×1, np\./)
    expect(s).toContain('dla nich nie zamawia')
    expect(s).toContain('to ALLEGRO, ORLEN.')
  })
})
