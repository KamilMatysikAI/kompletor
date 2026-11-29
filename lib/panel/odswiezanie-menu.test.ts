// kiedy otwarta karta panelu pyta serwer o liczniki menu. Sterownik bez DOM i bez Reacta (zegar, widoczność
// karty i zapytanie podstawione): karta ukryta nie pyta, nawigacja i powrót do karty nie pytają częściej niż co
// `minOdstepMs`, zmiana zgłoszona przez inną kartę pyta od razu, ale nie częściej niż co `odstepZmianyMs` (seria zmian =
// jedno zaległe ponowienie), świeże menu z serwera unieważnia zapytanie w locie, błąd sieci zostawia
// ostatni stan. Plus: rozgłaszanie tylko przy zmianie treści menu i ocena odpowiedzi trasy (odmowa i inna
// firma kończą odpytywanie; 503 przy awarii liczników zostawia stan).
import { describe, expect, it } from 'vitest'
import { czyRozglosic, kluczMenu, menuZOdpowiedzi, ocenOdpowiedz, ODSWIEZANIE_MENU, utworzOdswiezacz } from './odswiezanie-menu'
import type { SekcjaMenu } from './nawigacja'

function stanowisko(o: { widoczna?: boolean; blad?: boolean } = {}) {
  const s = { czas: 1_000_000, widoczna: o.widoczna ?? true, zapytania: 0, przerwane: 0, oczekujace: [] as (() => void)[] }
  // zegar odroczonych wywołań: `uplyw(ms)` przesuwa czas i odpala to, co dojrzało
  const zaplanowane: { kiedy: number; fn: () => void; zywe: boolean }[] = []
  const od = utworzOdswiezacz({
    teraz: () => s.czas,
    widoczna: () => s.widoczna,
    zaplanuj: (fn, ms) => {
      const z = { kiedy: s.czas + ms, fn, zywe: true }
      zaplanowane.push(z)
      return () => {
        z.zywe = false
      }
    },
    pobierz: (sygnal) =>
      new Promise<void>((ok, nie) => {
        s.zapytania++
        sygnal.addEventListener('abort', () => s.przerwane++)
        s.oczekujace.push(() => (o.blad ? nie(new Error('sieć')) : ok()))
      }),
  })
  const dokoncz = async () => {
    const f = s.oczekujace.shift()
    f?.()
    // dwa obroty mikrozadań: then() zapytania i ewentualne ponowienie
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  }
  const uplyw = (ms: number) => {
    s.czas += ms
    for (const z of [...zaplanowane]) {
      if (z.zywe && z.kiedy <= s.czas) {
        z.zywe = false
        z.fn()
      }
    }
  }
  const czekajace = () => zaplanowane.filter((z) => z.zywe).length
  return { s, od, dokoncz, uplyw, czekajace }
}

describe('odświeżanie liczników menu', () => {
  it('stałe: co 60 s, nie częściej niż co 5 s', () => {
    expect(ODSWIEZANIE_MENU.coMs).toBe(60_000)
    expect(ODSWIEZANIE_MENU.minOdstepMs).toBe(5_000)
    expect(ODSWIEZANIE_MENU.odstepZmianyMs).toBe(2_500)
  })

  it('widoczna karta: interwał pyta, kolejny tick po 60 s pyta znowu', async () => {
    const { s, od, dokoncz } = stanowisko()
    od.zadaj('interwal')
    expect(s.zapytania).toBe(1)
    await dokoncz()
    s.czas += 60_000
    od.zadaj('interwal')
    expect(s.zapytania).toBe(2)
  })

  it('ukryta karta nie pyta; po powrocie pyta raz, choć ostatnie pytanie było przed chwilą', async () => {
    const { s, od, dokoncz } = stanowisko()
    od.zadaj('interwal')
    await dokoncz()
    s.widoczna = false
    s.czas += 1_000
    od.zadaj('interwal')
    od.zadaj('zmiana')
    od.zadaj('nawigacja')
    expect(s.zapytania).toBe(1)
    s.widoczna = true
    od.zadaj('widocznosc')
    expect(s.zapytania).toBe(2)
    await dokoncz()
    od.zadaj('widocznosc')
    expect(s.zapytania).toBe(2)
  })

  it('nawigacja i powrót do karty: najwyżej raz na 5 s', async () => {
    const { s, od, dokoncz } = stanowisko()
    od.zadaj('nawigacja')
    await dokoncz()
    s.czas += 2_000
    od.zadaj('nawigacja')
    od.zadaj('widocznosc')
    expect(s.zapytania).toBe(1)
    s.czas += 3_000
    od.zadaj('nawigacja')
    expect(s.zapytania).toBe(2)
  })

  it('zapytanie w locie: kolejne prośby nie dublują go; zmiana z innej karty w trakcie = jedno ponowienie po nim', async () => {
    const { s, od, dokoncz, uplyw } = stanowisko()
    od.zadaj('interwal')
    od.zadaj('nawigacja')
    od.zadaj('widocznosc')
    expect(s.zapytania).toBe(1)
    od.zadaj('zmiana')
    od.zadaj('zmiana')
    expect(s.zapytania).toBe(1)
    await dokoncz()
    // ponowienie po zapytaniu w locie trzyma odstęp zmian od jego startu
    expect(s.zapytania).toBe(1)
    uplyw(ODSWIEZANIE_MENU.odstepZmianyMs)
    expect(s.zapytania).toBe(2)
    await dokoncz()
    uplyw(60_000 - 1)
    expect(s.zapytania).toBe(2)
  })

  it('zmiana z innej karty: od razu, gdy odstęp 2,5 s minął (mimo odstępu 5 s nawigacji)', async () => {
    const { s, od, dokoncz } = stanowisko()
    od.zadaj('interwal')
    await dokoncz()
    s.czas += 3_000
    od.zadaj('zmiana')
    expect(s.zapytania).toBe(2)
  })

  it('seria „zmian” co 1 s (inna karta z router.refresh() w pętli) = najwyżej jedno zapytanie na odstęp i jedno końcowe', async () => {
    const { s, od, dokoncz, uplyw, czekajace } = stanowisko()
    od.zadaj('interwal')
    await dokoncz()
    const start = s.zapytania
    for (let i = 0; i < 30; i++) {
      uplyw(1_000)
      od.zadaj('zmiana')
      expect(czekajace()).toBeLessThanOrEqual(1)
      await dokoncz()
    }
    // 30 s serii: zapytanie najwyżej raz na odstęp 2,5 s, nie co 1 s
    expect(s.zapytania - start).toBeLessThanOrEqual(Math.ceil(30_000 / ODSWIEZANIE_MENU.odstepZmianyMs))
    expect(s.zapytania - start).toBeGreaterThan(0)
    // koniec serii: najwyżej jedno zaległe ponowienie i cisza
    const poSerii = s.zapytania
    uplyw(ODSWIEZANIE_MENU.odstepZmianyMs)
    await dokoncz()
    expect(s.zapytania - poSerii).toBeLessThanOrEqual(1)
    const koniec = s.zapytania
    uplyw(30_000)
    expect(s.zapytania).toBe(koniec)
  })

  it('zmiana tuż po zapytaniu nie przepada: jedno ponowienie po upływie odstępu', async () => {
    const { s, od, dokoncz, uplyw, czekajace } = stanowisko()
    od.zadaj('interwal')
    await dokoncz()
    s.czas += 500
    od.zadaj('zmiana')
    od.zadaj('zmiana')
    expect(s.zapytania).toBe(1)
    expect(czekajace()).toBe(1)
    uplyw(ODSWIEZANIE_MENU.odstepZmianyMs - 500 - 1)
    expect(s.zapytania).toBe(1)
    uplyw(1)
    expect(s.zapytania).toBe(2)
    expect(czekajace()).toBe(0)
  })

  it('zaległe ponowienie odwołują: świeże menu z serwera i zatrzymanie', async () => {
    const { s, od, dokoncz, uplyw, czekajace } = stanowisko()
    od.zadaj('interwal')
    await dokoncz()
    od.zadaj('zmiana')
    expect(czekajace()).toBe(1)
    od.swiezeZSerwera()
    expect(czekajace()).toBe(0)
    uplyw(10_000)
    od.zadaj('zmiana')
    expect(s.zapytania).toBe(2)
    await dokoncz()
    od.zadaj('zmiana')
    od.zatrzymaj()
    uplyw(10_000)
    expect(s.zapytania).toBe(2)
  })

  it('świeże menu z serwera (render layoutu): przerywa zapytanie w locie i liczy się jak odświeżenie', async () => {
    const { s, od, dokoncz } = stanowisko()
    od.zadaj('interwal')
    od.swiezeZSerwera()
    expect(s.przerwane).toBe(1)
    await dokoncz()
    s.czas += 1_000
    od.zadaj('nawigacja')
    expect(s.zapytania).toBe(1)
    s.czas += 60_000
    od.zadaj('interwal')
    expect(s.zapytania).toBe(2)
  })

  it('błąd sieci nie zatrzymuje odświeżania', async () => {
    const { s, od, dokoncz } = stanowisko({ blad: true })
    od.zadaj('interwal')
    await dokoncz()
    s.czas += 60_000
    od.zadaj('interwal')
    expect(s.zapytania).toBe(2)
  })

  it('zatrzymany sterownik (odmowa trasy) nie pyta przy kolejnych tickach i przerywa zapytanie w locie', () => {
    const { s, od, uplyw } = stanowisko()
    od.zadaj('interwal')
    od.zatrzymaj()
    expect(s.przerwane).toBe(1)
    for (let i = 0; i < 5; i++) {
      uplyw(60_000)
      od.zadaj('interwal')
      od.zadaj('widocznosc')
      od.zadaj('nawigacja')
      od.zadaj('zmiana')
    }
    expect(s.zapytania).toBe(1)
  })
})

describe('odpowiedź GET /api/panel/menu', () => {
  const menu = [{ sekcja: 'zamowienia', pozycje: [{ href: '/zamowienia', etykieta: 'Zamówienia', dzieci: [] }] }]

  it('menu tej samej firmy przechodzi', () => {
    expect(menuZOdpowiedzi({ firma: 'f1', menu }, 'f1')).toEqual(menu)
  })

  it('menu innej firmy (zmiana firmy w drugiej karcie) albo zły kształt: bez podmiany', () => {
    expect(menuZOdpowiedzi({ firma: 'f2', menu }, 'f1')).toBeNull()
    expect(menuZOdpowiedzi({ firma: 'f1' }, 'f1')).toBeNull()
    expect(menuZOdpowiedzi({ firma: 'f1', menu: [{ sekcja: 'x' }] }, 'f1')).toBeNull()
    expect(menuZOdpowiedzi(null, 'f1')).toBeNull()
    expect(menuZOdpowiedzi({ error: 'Wymagane logowanie' }, 'f1')).toBeNull()
  })
})

describe('rozgłaszanie zmiany innym kartom', () => {
  const menu = (licznik: number): SekcjaMenu[] => [{ sekcja: 'zamowienia', pozycje: [{ href: '/zamowienia', etykieta: 'Zamówienia', licznik, dzieci: [] }] }] as never

  it('pierwsze menu karty nie rozgłasza', () => {
    expect(czyRozglosic(null, menu(1))).toEqual({ rozglos: false, klucz: kluczMenu(menu(1)) })
  })

  it('nowa tablica o tej samej treści (router.refresh() w pętli) nie rozgłasza; zmiana licznika rozgłasza', () => {
    const k = kluczMenu(menu(3))
    expect(czyRozglosic(k, menu(3)).rozglos).toBe(false)
    expect(czyRozglosic(k, structuredClone(menu(3))).rozglos).toBe(false)
    const z = czyRozglosic(k, menu(4))
    expect(z.rozglos).toBe(true)
    expect(z.klucz).toBe(kluczMenu(menu(4)))
    // jedna zmiana, potem 20 odświeżeń w pętli bez zmiany treści: jedno rozgłoszenie
    let klucz: string | null = k
    let rozglosy = 0
    for (const m of [menu(4), ...Array.from({ length: 20 }, () => menu(4))]) {
      const r = czyRozglosic(klucz, m)
      klucz = r.klucz
      if (r.rozglos) rozglosy++
    }
    expect(rozglosy).toBe(1)
  })
})

describe('ocena odpowiedzi trasy', () => {
  const menu = [{ sekcja: 'zamowienia', pozycje: [{ href: '/zamowienia', etykieta: 'Zamówienia', dzieci: [] }] }]

  it('menu tej firmy: podmiana', () => {
    expect(ocenOdpowiedz(200, { firma: 'f1', menu }, 'f1')).toEqual({ typ: 'menu', menu })
  })

  it('401: koniec pytania i jedno odświeżenie strony (layout odeśle do logowania); 403 i 404: koniec bez odświeżenia', () => {
    expect(ocenOdpowiedz(401, { error: 'Wymagane logowanie' }, 'f1')).toEqual({ typ: 'stop', odswiezStrone: true })
    expect(ocenOdpowiedz(403, null, 'f1')).toEqual({ typ: 'stop', odswiezStrone: false })
    expect(ocenOdpowiedz(404, null, 'f1')).toEqual({ typ: 'stop', odswiezStrone: false })
  })

  it('odpowiedź innej firmy (przełączenie firmy w drugiej karcie): koniec pytania, bez podmiany', () => {
    expect(ocenOdpowiedz(200, { firma: 'f2', menu }, 'f1')).toEqual({ typ: 'stop', odswiezStrone: false })
  })

  it('5xx, 503 przy awarii liczników i zły kształt: ostatni stan, pytamy dalej', () => {
    expect(ocenOdpowiedz(503, { error: 'Liczniki chwilowo niedostępne' }, 'f1')).toEqual({ typ: 'zostaw' })
    expect(ocenOdpowiedz(500, null, 'f1')).toEqual({ typ: 'zostaw' })
    expect(ocenOdpowiedz(502, null, 'f1')).toEqual({ typ: 'zostaw' })
    expect(ocenOdpowiedz(200, { firma: 'f1' }, 'f1')).toEqual({ typ: 'zostaw' })
    expect(ocenOdpowiedz(200, null, 'f1')).toEqual({ typ: 'zostaw' })
  })
})
