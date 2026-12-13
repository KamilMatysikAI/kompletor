// Reguły firmy na osi statusów przesyłki (czyste funkcje): co robi stan drogi paczki po „Wysłane”.
import { describe, expect, it } from 'vitest'
import { STANY_DROGI, type StanDrogi } from './stany-przesylki'
import { ALERT_PROBLEM_PRZESYLKI, ALERT_ZWROT_PRZESYLKI, KODY_ZAPOWIEDZI_ZWROTU, PODPOWIEDZ_PONOWNEJ_WYSYLKI, skutkiDrogi, trescAlertuDrogi, wszystkieDoreczone, wznowicRegulyPaczki, zamowienieOdebrane } from './reguly-drogi'
import { groupOf } from '../powiadomienia/grupy'
import { zdarzeniaZDziennika } from '../automaty/silnik'
import { opisZdarzenia } from '../karta/historia'

const WSZYSTKO = { odebrane: true, powiadomienia: true, przewoznikObjety: true, praca: true }

describe('skutkiDrogi', () => {
  it('doręczona: „Odebrane” i zamknięcie alertu problemu, tylko z włączonym przełącznikiem', () => {
    expect(skutkiDrogi('DORECZONA', WSZYSTKO)).toEqual({ odebrane: true, alert: null, zamknijProblem: true })
    expect(skutkiDrogi('DORECZONA', { ...WSZYSTKO, odebrane: false })).toEqual({ odebrane: false, alert: null, zamknijProblem: true })
  })

  it('zwrot i problem: alert, nigdy zmiana statusu zamówienia', () => {
    expect(skutkiDrogi('ZWROT', WSZYSTKO)).toEqual({ odebrane: false, alert: 'ZWROT', zamknijProblem: false })
    expect(skutkiDrogi('PROBLEM', WSZYSTKO)).toEqual({ odebrane: false, alert: 'PROBLEM', zamknijProblem: false })
    expect(skutkiDrogi('ZWROT', { ...WSZYSTKO, powiadomienia: false }).alert).toBeNull()
  })

  it('podgląd albo przewoźnik spoza listy: nic (oś i historia zostają)', () => {
    for (const stan of STANY_DROGI) {
      expect(skutkiDrogi(stan, { ...WSZYSTKO, praca: false })).toEqual({ odebrane: false, alert: null, zamknijProblem: false })
      expect(skutkiDrogi(stan, { ...WSZYSTKO, przewoznikObjety: false })).toEqual({ odebrane: false, alert: null, zamknijProblem: false })
    }
  })

  it('pozostałe stany (w drodze, w punkcie, nieudane doręczenie…) nic nie robią', () => {
    for (const stan of STANY_DROGI.filter((s) => !['DORECZONA', 'ZWROT', 'PROBLEM'].includes(s))) expect(skutkiDrogi(stan, WSZYSTKO)).toEqual({ odebrane: false, alert: null, zamknijProblem: false })
  })
})

describe('wszystkieDoreczone', () => {
  it('każda aktywna przesyłka zamówienia doręczona; brak przesyłek = nie', () => {
    expect(wszystkieDoreczone([{ trackState: 'DORECZONA' }])).toBe(true)
    expect(wszystkieDoreczone([{ trackState: 'DORECZONA' }, { trackState: 'W_DRODZE' }])).toBe(false)
    expect(wszystkieDoreczone([{ trackState: 'DORECZONA' }, { trackState: null }])).toBe(false)
    expect(wszystkieDoreczone([])).toBe(false)
  })
})

describe('zamowienieOdebrane (główna i dosyłki tej samej paczki)', () => {
  const p = (state: 'TWORZENIE' | 'UTWORZONA' | 'NIEJEDNOZNACZNA' | 'BLAD' | 'ANULOWANA', trackState: StanDrogi | null) => ({ state, trackState })

  it('główna doręczona, dosyłka w drodze: jeszcze nie „Odebrane”', () => {
    expect(zamowienieOdebrane([p('UTWORZONA', 'DORECZONA'), p('UTWORZONA', 'PRZEKAZANA')])).toBe(false)
    expect(zamowienieOdebrane([p('UTWORZONA', 'PRZEKAZANA'), p('UTWORZONA', 'DORECZONA')])).toBe(false)
  })

  it('główna i dosyłka doręczone: „Odebrane”', () => {
    expect(zamowienieOdebrane([p('UTWORZONA', 'DORECZONA'), p('UTWORZONA', 'DORECZONA')])).toBe(true)
  })

  it('anulowana albo błędna dosyłka nie wstrzymuje; aktywna dosyłka bez odczytu stanu wstrzymuje', () => {
    expect(zamowienieOdebrane([p('UTWORZONA', 'DORECZONA'), p('ANULOWANA', null)])).toBe(true)
    expect(zamowienieOdebrane([p('UTWORZONA', 'DORECZONA'), p('BLAD', null)])).toBe(true)
    expect(zamowienieOdebrane([p('UTWORZONA', 'DORECZONA'), p('UTWORZONA', null)])).toBe(false)
    expect(zamowienieOdebrane([p('UTWORZONA', 'DORECZONA'), p('NIEJEDNOZNACZNA', null)])).toBe(false)
  })

  it('bez aktywnej przesyłki: nie', () => {
    expect(zamowienieOdebrane([])).toBe(false)
    expect(zamowienieOdebrane([p('ANULOWANA', 'DORECZONA')])).toBe(false)
  })
})

describe('treść alertu', () => {
  it('zwrot z kodu „zapowiedzi” mówi, że paczka może jeszcze zostać odebrana', () => {
    expect(KODY_ZAPOWIEDZI_ZWROTU.has('pickup_time_expired')).toBe(true)
    expect(KODY_ZAPOWIEDZI_ZWROTU.has('rejected_by_receiver')).toBe(true)
    const z = trescAlertuDrogi('ZWROT', { nr: 'SD 1001', numerNadania: 'NR1', kod: 'pickup_time_expired' })
    expect(z).toContain('może jeszcze zostać odebrana')
    expect(z).toContain('SD 1001')
    const pewny = trescAlertuDrogi('ZWROT', { nr: 'SD 1001', numerNadania: 'NR1', kod: 'returned_to_sender' })
    expect(pewny).not.toContain('może jeszcze')
    expect(pewny).toContain('wraca do nadawcy')
    expect(trescAlertuDrogi('PROBLEM', { nr: 'SD 1001', numerNadania: 'NR1', kod: 'ISSUE' })).toContain('problem')
  })

  it('pewny zwrot z gotowymi płatnościami online: zdanie o „Ponowna wysyłka”; bez nich, przy zapowiedzi i problemie bez zdania', () => {
    expect(trescAlertuDrogi('ZWROT', { nr: 'SD 1001', numerNadania: 'NR1', kod: 'returned_to_sender', ponownaWysylka: true })).toContain(PODPOWIEDZ_PONOWNEJ_WYSYLKI)
    expect(PODPOWIEDZ_PONOWNEJ_WYSYLKI).toContain('„Link do płatności” → „Ponowna wysyłka”')
    expect(trescAlertuDrogi('ZWROT', { nr: 'SD 1001', numerNadania: 'NR1', kod: 'returned_to_sender' })).not.toContain('Ponowna wysyłka')
    expect(trescAlertuDrogi('ZWROT', { nr: 'SD 1001', numerNadania: 'NR1', kod: 'pickup_time_expired', ponownaWysylka: true })).not.toContain('Ponowna wysyłka')
    expect(trescAlertuDrogi('PROBLEM', { nr: 'SD 1001', numerNadania: 'NR1', kod: 'ISSUE', ponownaWysylka: true })).not.toContain('Ponowna wysyłka')
  })

  it('rodzaje alertów w grupach powiadomień', () => {
    expect(groupOf(ALERT_ZWROT_PRZESYLKI)).toBe('MAGAZYN')
    expect(groupOf(ALERT_PROBLEM_PRZESYLKI)).toBe('INNE')
  })
})

describe('zdarzenie zamówienia o stanie przesyłki', () => {
  it('nie uruchamia automatycznych akcji (żadnego zdarzenia reguł)', () => {
    expect(zdarzeniaZDziennika({ kind: 'PRZESYLKA_STAN', actorId: 'system:sledzenie-przesylki', data: { stan: 'DORECZONA' } })).toEqual([])
  })
  it('w historii karty: opis stanu po polsku i kod przewoźnika', () => {
    expect(opisZdarzenia('PRZESYLKA_STAN', { stan: 'DORECZONA', kod: 'delivered' })).toBe('Przesyłka: Doręczona (kod przewoźnika: delivered)')
    expect(opisZdarzenia('PRZESYLKA_STAN', { stan: 'ZWROT', kod: '' })).toBe('Przesyłka: Zwrot do nadawcy')
  })
})

describe('wznowicRegulyPaczki', () => {
  it('doręczona przesyłka spoza listy objętych, przy włączonym „Odebrane” i trybie pracy: wznawia reguły paczki', () => {
    expect(wznowicRegulyPaczki('DORECZONA', { ...WSZYSTKO, przewoznikObjety: false })).toBe(true)
  })
  it('objęta (sama sprawdza „wszystkie doręczone”), bez przełącznika, bez trybu pracy albo niedoręczona: nie', () => {
    expect(wznowicRegulyPaczki('DORECZONA', WSZYSTKO)).toBe(false)
    expect(wznowicRegulyPaczki('DORECZONA', { ...WSZYSTKO, przewoznikObjety: false, odebrane: false })).toBe(false)
    expect(wznowicRegulyPaczki('DORECZONA', { ...WSZYSTKO, przewoznikObjety: false, praca: false })).toBe(false)
    for (const st of STANY_DROGI.filter((x) => x !== 'DORECZONA')) expect(wznowicRegulyPaczki(st, { ...WSZYSTKO, przewoznikObjety: false })).toBe(false)
  })
})
