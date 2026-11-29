'use client'
// Liczniki menu na bieżąco w karcie otwartej od rana. Menu z layoutu (props) jest punktem startu; potem karta
// sama pyta GET /api/panel/menu (sesja, `panel.podglad`, RLS firmy z sesji; samo menu, bez listy zamówień) — kiedy, decyduje
// `utworzOdswiezacz` z lib/panel/odswiezanie-menu.ts. Podmieniane jest tylko menu: lista, zaznaczenia, filtry w adresie
// i przewinięcie strony zostają (to nie jest router.refresh()). Zdarzenia: co 60 s przy widocznej karcie, powrót do karty
// (`visibilitychange`, fokus okna), nawigacja w kliencie, a przez BroadcastChannel zmiana z innej karty tej firmy (karta,
// w której render layoutu dał menu o innej TREŚCI niż poprzednie, mówi o tym pozostałym; `czyRozglosic`).
// Odmowa trasy (401/403/404) i odpowiedź innej firmy kończą odpytywanie w tej karcie; przy 401 jedno `router.refresh()`,
// layout sam odsyła na /logowanie. Co zrobić z odpowiedzią, decyduje `ocenOdpowiedz`.
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import type { SekcjaMenu } from '@/lib/panel/nawigacja'
import { czyRozglosic, KANAL_MENU, kluczMenu, ocenOdpowiedz, ODSWIEZANIE_MENU, utworzOdswiezacz, type Odswiezacz } from '@/lib/panel/odswiezanie-menu'

export function useMenuNaBiezaco(menuSerwera: SekcjaMenu[], firma: string): SekcjaMenu[] {
  const [stan, setStan] = useState({ zrodlo: menuSerwera, menu: menuSerwera })
  // nowe menu z serwera (akcja serwera, router.refresh, zmiana firmy) wygrywa z ostatnio pobranym
  let menu = stan.menu
  if (stan.zrodlo !== menuSerwera) {
    setStan({ zrodlo: menuSerwera, menu: menuSerwera })
    menu = menuSerwera
  }
  // źródło (menu z layoutu) z chwili startu zapytania; wynik zapytania starszego niż świeży render layoutu odpada
  const zrodloRef = useRef(menuSerwera)
  zrodloRef.current = menuSerwera
  const odswiezacz = useRef<Odswiezacz | null>(null)
  const kanal = useRef<BroadcastChannel | null>(null)
  const router = useRouter()

  useEffect(() => {
    const od = utworzOdswiezacz({
      teraz: () => Date.now(),
      widoczna: () => document.visibilityState === 'visible',
      pobierz: async (sygnal) => {
        const start = zrodloRef.current
        try {
          const r = await fetch('/api/panel/menu', { cache: 'no-store', credentials: 'same-origin', signal: sygnal })
          const j: unknown = r.ok ? await r.json().catch(() => null) : null
          if (sygnal.aborted) return
          const ocena = ocenOdpowiedz(r.status, j, firma)
          if (ocena.typ === 'stop') {
            od.zatrzymaj()
            if (ocena.odswiezStrone) router.refresh()
          } else if (ocena.typ === 'menu') {
            const nowe = ocena.menu
            setStan((s) => (s.zrodlo === start ? { ...s, menu: nowe } : s))
          }
        } catch {
          // brak sieci, przerwane zapytanie — zostaje ostatni znany stan
        }
      },
    })
    odswiezacz.current = od
    const t = setInterval(() => od.zadaj('interwal'), ODSWIEZANIE_MENU.coMs)
    const naWidocznosc = () => od.zadaj('widocznosc')
    document.addEventListener('visibilitychange', naWidocznosc)
    window.addEventListener('focus', naWidocznosc)
    let bc: BroadcastChannel | null = null
    try {
      bc = new BroadcastChannel(KANAL_MENU)
      bc.onmessage = (e: MessageEvent) => {
        if ((e.data as { firma?: unknown } | null)?.firma === firma) od.zadaj('zmiana')
      }
    } catch {
      // przeglądarka bez BroadcastChannel: zostaje interwał i powrót do karty
    }
    kanal.current = bc
    return () => {
      od.zatrzymaj()
      clearInterval(t)
      document.removeEventListener('visibilitychange', naWidocznosc)
      window.removeEventListener('focus', naWidocznosc)
      bc?.close()
      if (odswiezacz.current === od) odswiezacz.current = null
      if (kanal.current === bc) kanal.current = null
    }
  }, [firma, router])

  // świeże menu z layoutu: zapytanie w locie unieważnione; inne karty tej firmy dostają znak tylko, gdy zmieniła się
  // TREŚĆ menu (ekrany z router.refresh() w pętli dają nową tablicę co 3–5 s przy tych samych licznikach).
  // Porównanie z poprzednim, nie flaga „pierwszy raz”: tryb StrictMode uruchamia efekty dwa razy.
  const poprzednieMenu = useRef(menuSerwera)
  const poprzedniKlucz = useRef<string | null>(null)
  useEffect(() => {
    poprzedniKlucz.current ??= kluczMenu(poprzednieMenu.current)
    if (poprzednieMenu.current === menuSerwera) return
    poprzednieMenu.current = menuSerwera
    odswiezacz.current?.swiezeZSerwera()
    const { rozglos, klucz } = czyRozglosic(poprzedniKlucz.current, menuSerwera)
    poprzedniKlucz.current = klucz
    if (!rozglos) return
    try {
      kanal.current?.postMessage({ firma })
    } catch {
      // kanał zamknięty — inne karty dowiedzą się przy najbliższym odświeżeniu
    }
  }, [menuSerwera, firma])

  // nawigacja w kliencie (layout się nie renderuje): pytamy, najwyżej raz na 5 s
  const sciezka = usePathname()
  const zapytanie = useSearchParams()?.toString() ?? ''
  const adres = `${sciezka}?${zapytanie}`
  const poprzedniAdres = useRef(adres)
  useEffect(() => {
    if (poprzedniAdres.current === adres) return
    poprzedniAdres.current = adres
    odswiezacz.current?.zadaj('nawigacja')
  }, [adres])

  return menu
}
