// czyste części ręcznej zmiany statusu z całą ścieżką (ustawienie firmy, opcje listy, opisy kroków).
import { describe, expect, it } from 'vitest'
import { KODY_ZATRZYMANIA } from '@/lib/rdzen/sciezka'
import { komunikatZatrzymania, krokFaktury, opcjeSciezki, opisKroku, parseZmianaDoPrzodu, type ZasadyPodgladu } from './status-sciezka'

const WSZYSTKIE = ['SPAKOWANE', 'DO_WYSLANIA', 'DO_ODBIORU', 'WYSLANE', 'ODEBRANE'] as const

describe('parseZmianaDoPrzodu', () => {
  it('brak pola, zła wartość = wyłączone; nieznane cele odrzucone, kolejność stała', () => {
    expect(parseZmianaDoPrzodu(null)).toEqual([])
    expect(parseZmianaDoPrzodu({ procedury: { zmianaDoPrzodu: 'DO_WYSLANIA' } })).toEqual([])
    expect(parseZmianaDoPrzodu({ procedury: { zmianaDoPrzodu: ['WYSLANE', 'ANULOWANE', 'SPAKOWANE'] } })).toEqual(['SPAKOWANE', 'WYSLANE'])
  })
})

describe('opcjeSciezki', () => {
  it('ze „Zbierania” (kurier): cele dalej niż następny; zwykła opcja ma pierwszeństwo', () => {
    const o = opcjeSciezki({ status: 'ZBIERANIE', carrier: 'DPD' }, false, WSZYSTKIE, new Set())
    expect(o.map((x) => x.wartosc)).toEqual(['S:SPAKOWANE', 'S:DO_WYSLANIA', 'S:WYSLANE', 'S:ODEBRANE'])
    expect(o[1]!.etykieta).toMatch(/\(z całą ścieżką\)$/)
    expect(opcjeSciezki({ status: 'SPAKOWANE', carrier: 'DPD' }, false, WSZYSTKIE, new Set(['DO_WYSLANIA'])).map((x) => x.wartosc)).toEqual(['S:WYSLANE', 'S:ODEBRANE'])
  })
  it('odbiór osobisty przez „Do odbioru”; bez paczki tylko „Odebrane”; nic wstecz ani z „Do wyjaśnienia”', () => {
    expect(opcjeSciezki({ status: 'ZEBRANE', carrier: 'OSOBISTY' }, false, WSZYSTKIE, new Set()).map((x) => x.wartosc)).toEqual(['S:SPAKOWANE', 'S:DO_ODBIORU', 'S:ODEBRANE'])
    expect(opcjeSciezki({ status: 'DO_REALIZACJI', carrier: 'BEZ_WYSYLKI' }, true, WSZYSTKIE, new Set()).map((x) => x.wartosc)).toEqual(['S:SPAKOWANE', 'S:ODEBRANE'])
    expect(opcjeSciezki({ status: 'WYSLANE', carrier: 'DPD' }, false, ['SPAKOWANE', 'DO_WYSLANIA'], new Set())).toEqual([])
    expect(opcjeSciezki({ status: 'DO_WYJASNIENIA', carrier: 'DPD' }, false, WSZYSTKIE, new Set())).toEqual([])
  })
  it('status firmy z tym statusem bazowym zastępuje nazwę rdzenia (dla przewoźnika zamówienia)', () => {
    const defs = [
      { key: 'gotowe', name: 'Gotowe do wysyłki', baseStatus: 'DO_WYSLANIA', active: true, carriers: [], sortOrder: 1, color: '#000' },
      { key: 'allegro', name: 'Gotowe Allegro', baseStatus: 'DO_WYSLANIA', active: true, carriers: ['ALLEGRO'], sortOrder: 2, color: '#000' },
    ] as never
    const o = opcjeSciezki({ status: 'ZBIERANIE', carrier: 'DPD' }, false, ['DO_WYSLANIA'], new Set(), defs)
    expect(o).toEqual([{ wartosc: 'S:F:gotowe', etykieta: 'Gotowe do wysyłki (z całą ścieżką)' }])
  })
})

describe('opisKroku i krokFaktury', () => {
  const bez = { kanal: false, baselinker: false }
  const kompletor: ZasadyPodgladu = { wydanieWlasne: true, dokumentWymagany: false, faktura: { program: 'wFirma', moment: 'SPAKOWANE', tylkoNaZadanie: false }, zewnatrz: bez }
  const lustro: ZasadyPodgladu = { wydanieWlasne: false, dokumentWymagany: true, faktura: null, zewnatrz: bez }
  const f = (o: Partial<{ aktywne: number; pozycje: number; fakturaWystawiona: boolean }> = {}) => ({ aktywne: 3, uslugi: 0, fakturaWystawiona: false, pozycje: 1, ...o })
  it('spakowanie: liczba pozycji zamówienia (zestaw z 3 składników = 1 pozycja), faktura tylko w kroku, w którym powstaje', () => {
    expect(opisKroku('SPAKOWANIE', 'SPAKOWANE', f(), kompletor, true)).toBe('Spakuje zamówienie tak jak przycisk „Spakuj” (1 pozycja zamówienia). Wystawi fakturę (wFirma).')
    expect(opisKroku('SPAKOWANIE', 'SPAKOWANE', f({ pozycje: 5 }), lustro, true)).toMatch(/\(5 pozycji zamówienia\)\. Kompletor nie wystawia tu faktury .* Towar zejdzie ze stanu razem z fakturą\.$/)
    expect(opisKroku('SPAKOWANIE', 'SPAKOWANE', f({ fakturaWystawiona: true }), kompletor, true)).toMatch(/Faktura już jest, druga nie powstanie\./)
    expect(opisKroku('SPAKOWANIE', 'SPAKOWANE', f(), kompletor, false)).not.toMatch(/faktur/i)
  })
  it('wydanie: zdjęcie ze stanu przy magazynie Kompletora, czekanie na fakturę z terminem doby', () => {
    expect(opisKroku('WYDANIE', 'DO_WYSLANIA', f(), kompletor)).toBe('Status „Do wysłania”. Zdejmie ze stanu magazynu cały zarezerwowany towar.')
    expect(opisKroku('WYDANIE', 'DO_WYSLANIA', f(), lustro)).toMatch(/przejdzie dalej sam po jej wystawieniu \(automat czeka najwyżej dobę\)/)
  })
  it('„Wysłane” i „Odebrane”: skutki na zewnątrz według konta i firmy', () => {
    expect(opisKroku('WYSLANE', 'WYSLANE', f(), kompletor)).toBe('Status „Wysłane”. Zadziałają reguły planu akcji ustawione na ten status, tak jak przy zwykłej zmianie.')
    const t = opisKroku('ODEBRANE', 'ODEBRANE', f(), { ...kompletor, zewnatrz: { kanal: true, baselinker: true } })
    expect(t).toMatch(/kanału sprzedaży/)
    expect(t).toMatch(/BaseLinker dostanie status/)
  })
  it('krokFaktury: pierwszy krok w momencie wystawienia; po terminie zmiany = -1', () => {
    const kroki = [
      { krok: 'SPAKOWANIE' as const, na: 'SPAKOWANE' as const },
      { krok: 'WYDANIE' as const, na: 'DO_WYSLANIA' as const },
      { krok: 'WYSLANE' as const, na: 'WYSLANE' as const },
    ]
    expect(krokFaktury(kroki, { fakturaWystawiona: false }, kompletor)).toBe(0)
    expect(krokFaktury(kroki, { fakturaWystawiona: false }, { faktura: { program: 'wFirma', moment: 'DO_WYSLANIA', tylkoNaZadanie: false } })).toBe(1)
    expect(krokFaktury(kroki, { fakturaWystawiona: false }, { faktura: { program: 'wFirma', moment: 'WYSLANE', tylkoNaZadanie: false } })).toBe(2)
    expect(krokFaktury(kroki.slice(0, 1), { fakturaWystawiona: false }, { faktura: { program: 'wFirma', moment: 'WYSLANE', tylkoNaZadanie: false } })).toBe(-1)
    expect(krokFaktury(kroki, { fakturaWystawiona: true }, kompletor)).toBe(0)
    expect(krokFaktury(kroki.slice(1), { fakturaWystawiona: false }, lustro)).toBe(-1)
  })
  it('Kompletor nie wystawi faktury (obca waluta, faktura z innego systemu): zdanie mówi to wprost, bez obietnicy czekania', () => {
    const kroki = [
      { krok: 'SPAKOWANIE' as const, na: 'SPAKOWANE' as const },
      { krok: 'WYDANIE' as const, na: 'DO_WYSLANIA' as const },
    ]
    const waluta: ZasadyPodgladu = { ...kompletor, bezFaktury: 'Zamówienie w CZK: wystaw fakturę ręcznie w programie do faktur.' }
    expect(krokFaktury(kroki, { fakturaWystawiona: false }, { faktura: { program: 'wFirma', moment: 'DO_WYSLANIA', tylkoNaZadanie: false }, bezFaktury: 'x' })).toBe(0)
    const pak = opisKroku('SPAKOWANIE', 'SPAKOWANE', f(), waluta, true)
    expect(pak).toMatch(/Kompletor nie wystawi tu faktury: Zamówienie w CZK: wystaw fakturę ręcznie/)
    expect(pak).not.toMatch(/Wystawi fakturę/)
    const wyd = opisKroku('WYDANIE', 'DO_WYSLANIA', f(), { ...waluta, dokumentWymagany: true })
    expect(wyd).toMatch(/Status przejdzie dalej bez faktury z Kompletora\./)
    expect(wyd).not.toMatch(/po jej wystawieniu/)
    const bl = opisKroku('SPAKOWANIE', 'SPAKOWANE', f(), { ...lustro, bezFaktury: 'zamówienie ma fakturę z BaseLinkera (FV 1/2026), druga nie powstanie.' }, true)
    expect(bl).toMatch(/nie wystawi tu faktury: zamówienie ma fakturę z BaseLinkera \(FV 1\/2026\)/)
  })
})

describe('historia karty', () => {
  it('wpis STATUS_SCIEZKA: skąd, dokąd, kroki, czekanie i powód słowami', async () => {
    const { opisZdarzenia } = await import('@/lib/karta/historia')
    expect(opisZdarzenia('STATUS_SCIEZKA', { z: 'ZBIERANIE', na: 'SPAKOWANE', cel: 'DO_WYSLANIA', kroki: ['SPAKOWANIE'], zatrzymanie: { rodzaj: 'CZEKA', powod: 'Czeka na fakturę.' }, powod: 'pilne' })).toBe(
      'Zmiana statusu z całą ścieżką: Zbieranie → Spakowane, cel Do wysłania; kroki: spakowanie; czeka: Czeka na fakturę.; powód: pilne',
    )
    expect(opisZdarzenia('STATUS_SCIEZKA', { z: 'DO_WYSLANIA', na: 'DO_WYSLANIA', cel: 'DO_WYSLANIA', kroki: [], statusFirmy: 'X', nazwa: 'Gotowe do wysyłki', dokonczenie: true })).toBe(
      'Zmiana statusu z całą ścieżką, status firmy po dokończeniu przez automat: Do wysłania → Do wysłania, cel Do wysłania („Gotowe do wysyłki”)',
    )
  })
})

describe('komunikatZatrzymania', () => {
  it('każdy kod rdzenia ma komunikat: gdzie stoi i co zrobić, bez długich myślników', () => {
    for (const kod of KODY_ZATRZYMANIA) {
      const t = komunikatZatrzymania({ kod, powod: 'powód rdzenia.' }, 'SPAKOWANE', 'Do wysłania')
      expect(t, kod).toMatch(/^Zamówienie stoi w statusie „Spakowane”\. /)
      expect(t, kod).not.toMatch(/[—–]|undefined/)
    }
  })
  it('czekanie: przejdzie samo z terminem doby; odmowy: konkretny przycisk; ponowny wybór bez „(z całą ścieżką)”', () => {
    expect(komunikatZatrzymania({ kod: 'FAKTURA_W_DRODZE', powod: '' }, 'SPAKOWANE', 'Do wysłania')).toMatch(/przejdzie sam na „Do wysłania”\. Jeśli nie stanie się to w ciągu doby/)
    const st = komunikatZatrzymania({ kod: 'OKNO_STANOWISKA', powod: '' }, 'ZBIERANIE', 'Do wysłania')
    expect(st).toMatch(/stanowisku pakowania.*automat po zamknięciu okna, najpóźniej po 30 minutach.*„Nie spakowano”/)
    expect(komunikatZatrzymania({ kod: 'BRAKI', powod: '' }, 'ZBIERANIE', 'Do wysłania')).toMatch(/„Spakuj”.*„Braki towaru”.*wybierz „Do wysłania” na liście „Nowy status” jeszcze raz/)
    expect(komunikatZatrzymania({ kod: 'NIEOPLACONE', powod: '' }, 'NOWE', 'Wysłane')).toMatch(/„Oznacz jako opłacone”/)
    expect(komunikatZatrzymania({ kod: 'DO_WYJASNIENIA', powod: '' }, 'DO_WYJASNIENIA', 'Wysłane')).toMatch(/„Wyjaśnione”/)
    expect(komunikatZatrzymania({ kod: 'BLAD_FAKTURY', powod: '' }, 'SPAKOWANE', 'Wysłane')).toMatch(/„Ponów fakturę”/)
    expect(komunikatZatrzymania({ kod: 'FAKTURA_NIE_POWSTANIE', powod: 'Faktura z innego programu.' }, 'SPAKOWANE', 'Wysłane')).toMatch(/nie wystawi tu faktury: Faktura z innego programu\. Co zrobić: wystaw fakturę/)
    for (const kod of KODY_ZATRZYMANIA) expect(komunikatZatrzymania({ kod, powod: 'x.' }, 'SPAKOWANE', 'Wysłane'), kod).not.toMatch(/z całą ścieżką\)” jeszcze raz|Nic nie musisz robić/)
  })
})
