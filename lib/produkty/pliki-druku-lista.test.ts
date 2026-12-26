import { describe, expect, it } from 'vitest'
import { dzisWStrefieMagazynu, ostatniDzienDaty, ostrzezenieDat, podsumowanieDat } from './pliki-druku-lista'
import {
  MSG_NIEPOTWIERDZONE,
  MSG_ZA_DUZY_PLIK,
  odpowiedzPaczki,
  paczkiZKluczami,
  polaczWyniki,
  POWOD_ZA_DUZO_DANYCH,
  wyslijPaczki,
  type OdpowiedzPaczki,
  type PaczkaDruku,
  type PozycjaDrukuListy,
} from './pliki-druku-lista'
import { ileZPlikiem, MSG_BEZ_PRODUKTOW, MSG_BEZ_RODZAJU, MSG_NIC_DO_DRUKU, MSG_ZLE_SZTUK, MSG_ZLE_SZTUK_PRODUKTU, pozycjeDrukuListy } from './pliki-druku-lista'

const PLIKI = { p1: ['przod', 'tyl'], p2: ['przod'], p3: [] as string[] }

describe('pozycjeDrukuListy', () => {
  it('produkt bez pliku jest pominięty i wykazany z brakującymi rodzajami; sztuki liczone razem', () => {
    const w = pozycjeDrukuListy({ zaznaczone: ['p1', 'p2', 'p3'], rodzaje: ['przod', 'tyl'], pliki: PLIKI, sztuk: '3' })
    expect(w.ok).toBe(true)
    if (!w.ok) return
    expect(w.pozycje).toEqual([
      { productId: 'p1', kindId: 'przod', kopie: 3 },
      { productId: 'p1', kindId: 'tyl', kopie: 3 },
      { productId: 'p2', kindId: 'przod', kopie: 3 },
    ])
    expect(w.bezPliku).toEqual([
      { productId: 'p2', rodzaje: ['tyl'] },
      { productId: 'p3', rodzaje: ['przod', 'tyl'] },
    ])
    expect(w.sztukRazem).toBe(9)
    expect(w.paczki).toEqual([w.pozycje])
  })

  it('nadpisanie liczby przy produkcie; puste pole = wspólna liczba', () => {
    const w = pozycjeDrukuListy({ zaznaczone: ['p1', 'p2'], rodzaje: ['przod'], pliki: PLIKI, sztuk: '2', nadpisania: { p1: ' 25 ', p2: '' } })
    expect(w.ok && w.pozycje).toEqual([
      { productId: 'p1', kindId: 'przod', kopie: 25 },
      { productId: 'p2', kindId: 'przod', kopie: 2 },
    ])
    expect(w.ok && w.sztukRazem).toBe(27)
  })

  it('450 par → 3 paczki po najwyżej 200, bez powtórek par', () => {
    const zaznaczone = Array.from({ length: 225 }, (_, i) => `p${i}`)
    const pliki = Object.fromEntries(zaznaczone.map((id) => [id, ['przod', 'tyl']]))
    const w = pozycjeDrukuListy({ zaznaczone: [...zaznaczone, 'p0'], rodzaje: ['przod', 'tyl', 'przod'], pliki, sztuk: '1' })
    expect(w.ok).toBe(true)
    if (!w.ok) return
    expect(w.pozycje).toHaveLength(450)
    expect(w.paczki.map((p) => p.length)).toEqual([200, 200, 50])
    expect(new Set(w.pozycje.map((p) => `${p.productId}|${p.kindId}`)).size).toBe(450)
  })

  it('walidacja: sztuki 1–500 (wspólne i przy produkcie), brak produktów, brak rodzaju, nic do druku', () => {
    const baza = { zaznaczone: ['p1'], rodzaje: ['przod'], pliki: PLIKI }
    for (const s of ['0', '501', '', '1.5', '-1', 'abc']) expect(pozycjeDrukuListy({ ...baza, sztuk: s })).toEqual({ ok: false, blad: MSG_ZLE_SZTUK })
    expect(pozycjeDrukuListy({ ...baza, sztuk: '500' }).ok).toBe(true)
    expect(pozycjeDrukuListy({ ...baza, sztuk: '1' }).ok).toBe(true)
    expect(pozycjeDrukuListy({ ...baza, sztuk: '1', nadpisania: { p1: '0' } })).toEqual({ ok: false, blad: MSG_ZLE_SZTUK_PRODUKTU, productId: 'p1' })
    expect(pozycjeDrukuListy({ ...baza, sztuk: '1', nadpisania: { p1: '501' } })).toEqual({ ok: false, blad: MSG_ZLE_SZTUK_PRODUKTU, productId: 'p1' })
    expect(pozycjeDrukuListy({ ...baza, zaznaczone: [], sztuk: '1' })).toEqual({ ok: false, blad: MSG_BEZ_PRODUKTOW })
    expect(pozycjeDrukuListy({ ...baza, rodzaje: [], sztuk: '1' })).toEqual({ ok: false, blad: MSG_BEZ_RODZAJU })
    expect(pozycjeDrukuListy({ ...baza, zaznaczone: ['p3'], sztuk: '1' })).toEqual({ ok: false, blad: MSG_NIC_DO_DRUKU })
  })

  it('ileZPlikiem liczy zaznaczone produkty z plikiem rodzaju', () => {
    expect(ileZPlikiem(['p1', 'p2', 'p3'], PLIKI, 'przod')).toBe(2)
    expect(ileZPlikiem(['p1', 'p2', 'p3'], PLIKI, 'tyl')).toBe(1)
    expect(ileZPlikiem(['x'], PLIKI, 'tyl')).toBe(0)
  })
})

// ── wysyłka paczek z kluczami ──────────────────────────────────────────────────────────────────────────────────
const poz = (n: number, kopie = 1): PozycjaDrukuListy => ({ productId: `p${n}`, kindId: 'k', kopie })
const klucze = () => {
  let i = 0
  return () => `klucz-${++i}`
}
/** serwer na niby: zapisuje wywołania; `odp` decyduje o odpowiedzi na n-te wywołanie */
function serwer(odp: (p: PaczkaDruku, n: number) => OdpowiedzPaczki | 'rzuc') {
  const wywolania: PaczkaDruku[] = []
  const wyslij = async (p: PaczkaDruku): Promise<OdpowiedzPaczki> => {
    wywolania.push({ klucz: p.klucz, pozycje: [...p.pozycje] })
    const o = odp(p, wywolania.length)
    if (o === 'rzuc') throw new TypeError('Failed to fetch')
    return o
  }
  return { wywolania, wyslij }
}
const zlecone = (p: PaczkaDruku): OdpowiedzPaczki => ({ rodzaj: 'wyniki', wyniki: p.pozycje.map((x) => ({ productId: x.productId, kindId: x.kindId, stan: 'zlecone', jobId: `job-${x.productId}` })) })

describe('odpowiedzPaczki', () => {
  it('5xx, brak wyników i 200 bez tablicy = niepewna; 4xx z error = blad całego żądania; 200 z wynikami = wyniki', () => {
    expect(odpowiedzPaczki(502, null)).toEqual({ rodzaj: 'niepewna' })
    expect(odpowiedzPaczki(200, {})).toEqual({ rodzaj: 'niepewna' })
    expect(odpowiedzPaczki(409, { error: 'Stanowisko „X” jest wyłączone' })).toEqual({ rodzaj: 'blad', error: 'Stanowisko „X” jest wyłączone' })
    expect(odpowiedzPaczki(404, null)).toEqual({ rodzaj: 'blad', error: 'Nie udało się zlecić druku (404).' })
    expect(odpowiedzPaczki(200, { wyniki: [] })).toEqual({ rodzaj: 'wyniki', wyniki: [] })
  })
})

describe('paczkiZKluczami', () => {
  it('ta sama paczka (stanowisko, pozycje, sztuki) dostaje ten sam klucz; inne sztuki albo stanowisko = nowy klucz', () => {
    const pamiec = new Map<string, string>()
    const nowy = klucze()
    const a = paczkiZKluczami('st1', [[poz(1), poz(2)], [poz(3)]], pamiec, nowy)
    expect(a.map((p) => p.klucz)).toEqual(['klucz-1', 'klucz-2'])
    expect(paczkiZKluczami('st1', [[poz(1), poz(2)], [poz(3)]], pamiec, nowy).map((p) => p.klucz)).toEqual(['klucz-1', 'klucz-2'])
    expect(paczkiZKluczami('st1', [[poz(1, 5), poz(2)]], pamiec, nowy)[0]!.klucz).toBe('klucz-3')
    expect(paczkiZKluczami('st2', [[poz(1), poz(2)]], pamiec, nowy)[0]!.klucz).toBe('klucz-4')
  })
})

describe('wyslijPaczki', () => {
  it('błąd sieci: jedno automatyczne ponowienie z tym samym kluczem, potem zlecone', async () => {
    const s = serwer((p, n) => (n === 1 ? 'rzuc' : zlecone(p)))
    const w = await wyslijPaczki([{ klucz: 'A', pozycje: [poz(1), poz(2)] }], s.wyslij, klucze())
    expect(s.wywolania.map((x) => x.klucz)).toEqual(['A', 'A'])
    expect(w.zlecone.map((x) => x.jobId)).toEqual(['job-p1', 'job-p2'])
    expect(w.bledy).toEqual([])
    expect(w.niepotwierdzone).toEqual([])
  })

  it('dwa razy 5xx: paczka niepotwierdzona z tym samym kluczem; „Ponów niewysłane” wysyła ją z tym samym kluczem i łączy wynik', async () => {
    const nowy = klucze()
    const s1 = serwer((p) => (p.klucz === 'B' ? { rodzaj: 'niepewna' } : zlecone(p)))
    const w1 = await wyslijPaczki([{ klucz: 'A', pozycje: [poz(1)] }, { klucz: 'B', pozycje: [poz(2), poz(3)] }], s1.wyslij, nowy)
    expect(s1.wywolania.map((x) => x.klucz)).toEqual(['A', 'B', 'B'])
    expect(w1.zlecone.map((x) => x.productId)).toEqual(['p1'])
    expect(w1.niepotwierdzone).toEqual([{ klucz: 'B', pozycje: [poz(2), poz(3)] }])
    expect(MSG_NIEPOTWIERDZONE).toMatch(/Ponów niewysłane/)

    const s2 = serwer((p) => zlecone(p))
    const w2 = polaczWyniki(w1, await wyslijPaczki(w1.niepotwierdzone, s2.wyslij, nowy))
    expect(s2.wywolania.map((x) => x.klucz)).toEqual(['B'])
    expect(w2.zlecone.map((x) => x.productId)).toEqual(['p1', 'p2', 'p3'])
    expect(w2.niepotwierdzone).toEqual([])
  })

  it('błąd całego żądania (4xx): każda pozycja paczki z jednym komunikatem, bez ponowienia; kolejne paczki idą dalej', async () => {
    const s = serwer((p) => (p.klucz === 'A' ? { rodzaj: 'blad', error: 'Stanowisko „X” jest wyłączone' } : zlecone(p)))
    const w = await wyslijPaczki([{ klucz: 'A', pozycje: [poz(1), poz(2)] }, { klucz: 'B', pozycje: [poz(3)] }], s.wyslij, klucze())
    expect(s.wywolania.map((x) => x.klucz)).toEqual(['A', 'B'])
    expect(w.bledy).toEqual([
      { productId: 'p1', kindId: 'k', powod: 'Stanowisko „X” jest wyłączone' },
      { productId: 'p2', kindId: 'k', powod: 'Stanowisko „X” jest wyłączone' },
    ])
    expect(w.zlecone.map((x) => x.productId)).toEqual(['p3'])
  })

  it('„za dużo danych”: pozostałe pozycje idą w nowej paczce z nowym kluczem, aż wszystkie zlecone', async () => {
    // serwer przyjmuje najwyżej 2 pozycje na żądanie, resztę odsyła z powodem „za dużo danych”
    const s = serwer((p) => ({
      rodzaj: 'wyniki',
      wyniki: p.pozycje.map((x, i) => (i < 2 ? { productId: x.productId, kindId: 'k', stan: 'zlecone' as const, jobId: `job-${x.productId}` } : { productId: x.productId, kindId: 'k', stan: 'blad' as const, powod: POWOD_ZA_DUZO_DANYCH })),
    }))
    const w = await wyslijPaczki([{ klucz: 'A', pozycje: [poz(1), poz(2), poz(3), poz(4), poz(5)] }], s.wyslij, klucze())
    expect(s.wywolania.map((x) => [x.klucz, x.pozycje.map((p) => p.productId)])).toEqual([
      ['A', ['p1', 'p2', 'p3', 'p4', 'p5']],
      ['klucz-1', ['p3', 'p4', 'p5']],
      ['klucz-2', ['p5']],
    ])
    expect(w.zlecone.map((x) => x.productId)).toEqual(['p1', 'p2', 'p3', 'p4', 'p5'])
    expect(w.bledy).toEqual([])
  })

  it('plik sam ponad limit: błąd tej pozycji, pozostałe w nowej paczce; brak pętli', async () => {
    // p2 jest za duży zawsze; serwer od pierwszej pozycji ponad limit odsyła powód wszystkim kolejnym
    const s = serwer((p) => {
      let zaDuzo = false
      return {
        rodzaj: 'wyniki',
        wyniki: p.pozycje.map((x) => {
          if (zaDuzo || x.productId === 'p2') {
            zaDuzo = true
            return { productId: x.productId, kindId: 'k', stan: 'blad' as const, powod: POWOD_ZA_DUZO_DANYCH }
          }
          return { productId: x.productId, kindId: 'k', stan: 'zlecone' as const, jobId: `job-${x.productId}` }
        }),
      }
    })
    const w = await wyslijPaczki([{ klucz: 'A', pozycje: [poz(1), poz(2), poz(3)] }], s.wyslij, klucze())
    expect(s.wywolania.map((x) => [x.klucz, x.pozycje.map((p) => p.productId)])).toEqual([
      ['A', ['p1', 'p2', 'p3']],
      ['klucz-1', ['p2', 'p3']],
      ['klucz-2', ['p3']],
    ])
    expect(w.zlecone.map((x) => x.productId)).toEqual(['p1', 'p3'])
    expect(w.bledy).toEqual([{ productId: 'p2', kindId: 'k', powod: MSG_ZA_DUZY_PLIK }])
  })

  it('serwer zawsze odsyła „za dużo danych”: każda pozycja kończy jako błąd po skończonej liczbie żądań', async () => {
    const s = serwer((p) => ({ rodzaj: 'wyniki', wyniki: p.pozycje.map((x) => ({ productId: x.productId, kindId: 'k', stan: 'blad' as const, powod: POWOD_ZA_DUZO_DANYCH })) }))
    const w = await wyslijPaczki([{ klucz: 'A', pozycje: [poz(1), poz(2), poz(3)] }], s.wyslij, klucze())
    expect(s.wywolania.length).toBeLessThanOrEqual(4)
    expect(w.bledy.map((b) => b.productId).sort()).toEqual(['p1', 'p2', 'p3'])
    expect(w.zlecone).toEqual([])
  })
})


describe('daty etykiet z szablonu w oknie druku', () => {
  // 15.12.2026 12:00 czasu polskiego
  const TERAZ = new Date('2026-12-15T11:00:00Z')

  it('ostatni dzień ważności: dzień albo koniec miesiąca (luty przestępny), zły tekst = null', () => {
    expect(ostatniDzienDaty('30.06.2027')).toBe('2027-06-30')
    expect(ostatniDzienDaty('06.2027')).toBe('2027-06-30')
    expect(ostatniDzienDaty('02.2028')).toBe('2028-02-29')
    expect(ostatniDzienDaty('02.2027')).toBe('2027-02-28')
    expect(ostatniDzienDaty('31.02.2027')).toBeNull()
    expect(ostatniDzienDaty('13.2027')).toBeNull()
    expect(ostatniDzienDaty('2027-06-30')).toBeNull()
    expect(ostatniDzienDaty('')).toBeNull()
  })

  it('„dziś” liczone w strefie Europe/Warsaw (po północy w Polsce, wieczorem w UTC)', () => {
    expect(dzisWStrefieMagazynu(new Date('2026-12-15T23:30:00Z'))).toBe('2026-12-16')
    expect(dzisWStrefieMagazynu(new Date('2026-06-30T21:59:00Z'))).toBe('2026-06-30')
    expect(dzisWStrefieMagazynu(new Date('2026-06-30T22:00:00Z'))).toBe('2026-07-01')
  })

  it('wspólna data rodzaju i brak ostrzeżenia', () => {
    const d = podsumowanieDat(
      [
        { productId: 'p1', kindId: 'tylna' },
        { productId: 'p2', kindId: 'tylna' },
      ],
      { p1: { tylna: '06.2027' }, p2: { tylna: '06.2027' } },
      ['tylna'],
      TERAZ,
    )
    expect(d).toEqual([{ kindId: 'tylna', grupy: [{ data: '06.2027', produktow: 2 }], wspolna: '06.2027', minione: [] }])
    expect(ostrzezenieDat(d[0]!)).toBe(false)
  })

  it('różne daty: grupy od najwcześniejszej z liczbą produktów, plik bez daty na końcu', () => {
    const d = podsumowanieDat(
      [
        { productId: 'p1', kindId: 'tylna' },
        { productId: 'p2', kindId: 'tylna' },
        { productId: 'p3', kindId: 'tylna' },
        { productId: 'p4', kindId: 'tylna' },
      ],
      { p1: { tylna: '07.2027' }, p2: { tylna: '06.2027' }, p3: { tylna: '07.2027' } },
      ['tylna'],
      TERAZ,
    )
    expect(d[0]!.grupy).toEqual([
      { data: '06.2027', produktow: 1 },
      { data: '07.2027', produktow: 2 },
      { data: null, produktow: 1 },
    ])
    expect(d[0]!.wspolna).toBeNull()
    expect(ostrzezenieDat(d[0]!)).toBe(true)
  })

  it('data minęła: miesiąc dopiero po ostatnim dniu, dzień po tym dniu (strefa Polski)', () => {
    const daty = { p1: { t: '11.2026' }, p2: { t: '12.2026' }, p3: { t: '14.12.2026' }, p4: { t: '15.12.2026' } }
    const poz = ['p1', 'p2', 'p3', 'p4'].map((productId) => ({ productId, kindId: 't' }))
    expect(podsumowanieDat(poz, daty, ['t'], TERAZ)[0]!.minione).toEqual(['p1', 'p3'])
    // 31.12.2026 23:30 w Polsce: grudzień jeszcze ważny
    expect(podsumowanieDat(poz, daty, ['t'], new Date('2026-12-31T22:30:00Z'))[0]!.minione).toEqual(['p1', 'p3', 'p4'])
    // 01.01.2027 00:30 w Polsce (w UTC jeszcze 31.12): grudzień minął
    expect(podsumowanieDat(poz, daty, ['t'], new Date('2026-12-31T23:30:00Z'))[0]!.minione).toEqual(['p1', 'p2', 'p3', 'p4'])
  })

  it('liczy tylko pozycje planu i rodzaje z szablonu; rodzaj bez pozycji pominięty, osobno dla każdego rodzaju', () => {
    const d = podsumowanieDat(
      [
        { productId: 'p1', kindId: 'przod' },
        { productId: 'p1', kindId: 'pdf' },
        { productId: 'p2', kindId: 'przod' },
      ],
      { p1: { przod: '06.2027', tylna: '01.2020' }, p2: { przod: '06.2027' }, p3: { przod: '01.2020' } },
      ['tylna', 'przod'],
      TERAZ,
    )
    expect(d).toEqual([{ kindId: 'przod', grupy: [{ data: '06.2027', produktow: 2 }], wspolna: '06.2027', minione: [] }])
  })

  it('działa na pozycjach planu druku z pozycjeDrukuListy (produkt bez pliku nie liczy się)', () => {
    const plan = pozycjeDrukuListy({ zaznaczone: ['p1', 'p2', 'p3'], rodzaje: ['przod'], pliki: { p1: ['przod'], p2: ['przod'] }, sztuk: '1' })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    const d = podsumowanieDat(plan.pozycje, { p1: { przod: '06.2027' }, p2: { przod: '01.2026' }, p3: { przod: '01.2020' } }, ['przod'], TERAZ)
    expect(d[0]!.grupy).toEqual([
      { data: '01.2026', produktow: 1 },
      { data: '06.2027', produktow: 1 },
    ])
    expect(d[0]!.minione).toEqual(['p2'])
  })
})
