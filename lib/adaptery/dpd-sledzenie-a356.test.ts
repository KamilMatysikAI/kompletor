// mapowanie zdarzeń DPDInfoServices na stan przesyłki i klient `getEventsForWaybillV1` (bez sieci).
import { describe, expect, it } from 'vitest'
import { DPD_DORECZONA, DPD_NEUTRALNE, DPD_PRZEKAZANA, stanZdarzenDpd } from './dpd'
import { DPD_INFO_URL, DPD_INFO_URL_RE, DpdInfoError, DpdSledzenie, kopertaZdarzen, zdarzeniaZOdpowiedzi, type ZdarzenieDpd } from '../zrodla/dpd-sledzenie'
import { FAULT_LOGOWANIA, odpowiedzZdarzen } from '../../tests/dpd-info-atrapa'

const z = (kod: string, czas: string, opis: string | null = null): ZdarzenieDpd => ({ kod, czas, opis })

describe('DPD: stan przesyłki ze zdarzeń', () => {
  it('zdarzenia paczki z 20.11.2026: odebrana przez kuriera = PRZEKAZANA, status i opis z ostatniego zdarzenia', () => {
    // kolejność jak w odpowiedzi DPD: najnowsze pierwsze
    const w = stanZdarzenDpd([
      z('330135', '2026-11-20T18:41:12.067', 'Przyjęcie przesyłki w oddziale DPD '),
      z('170310', '2026-11-20T14:35:08.41', 'Powiadomienie mail'),
      z('040101', '2026-11-20T14:32:40.534', 'Przesyłka odebrana przez Kuriera'),
      z('030103', '2026-11-20T11:46:37.848', 'Zarejestrowano dane przesyłki, przesyłka jeszcze nie nadana'),
    ])
    expect(w).toEqual({
      stan: 'PRZEKAZANA',
      status: '330135',
      opis: 'Przyjęcie przesyłki w oddziale DPD',
      czas: '2026-11-20T18:41:12.067',
      stanDrogi: 'W_DRODZE',
      kod: '330135',
      przekazanaO: '2026-11-20T14:32:40.534',
    })
  })

  it('sama rejestracja danych (030103) = PRZED_NADANIEM', () => {
    expect(stanZdarzenDpd([z('030103', '2026-11-20T11:46:37', 'Zarejestrowano dane przesyłki, przesyłka jeszcze nie nadana')])).toMatchObject({ stan: 'PRZED_NADANIEM', status: '030103' })
  })

  it('170310 (powiadomienie mail) NIGDY nie daje DORECZONA: sam, po rejestracji i po odbiorze', () => {
    expect(DPD_NEUTRALNE.has('170310')).toBe(true)
    expect(DPD_DORECZONA.has('170310')).toBe(false)
    expect(DPD_PRZEKAZANA.has('170310')).toBe(false)
    expect(stanZdarzenDpd([z('170310', '2026-11-20T14:35', 'Powiadomienie mail')]).stan).toBe('PRZED_NADANIEM')
    expect(stanZdarzenDpd([z('030103', '2026-11-20T11:46'), z('170310', '2026-11-20T11:50')])).toMatchObject({ stan: 'PRZED_NADANIEM', status: '030103' })
    expect(stanZdarzenDpd([z('030103', '2026-11-20T11:46'), z('040101', '2026-11-20T14:32'), z('170310', '2026-11-20T14:35')])).toMatchObject({ stan: 'PRZEKAZANA', status: '040101' })
  })

  it('doręczenie tylko z kodów PARCEL_DELIVERED (190101 itd.); wydanie do doręczenia 170102 to jeszcze PRZEKAZANA', () => {
    expect(stanZdarzenDpd([z('040101', '2026-11-20T14:32'), z('170102', '2026-11-21T08:07', 'Wydanie przesyłki do doręczenia')])).toMatchObject({ stan: 'PRZEKAZANA', status: '170102' })
    // mail po doręczeniu nie zasłania statusu doręczenia
    expect(stanZdarzenDpd([z('040101', '2026-11-20T14:32'), z('190101', '2026-11-21T12:10', 'Przesyłka doręczona '), z('170310', '2026-11-21T12:11', 'Powiadomienie mail')])).toEqual({
      stan: 'DORECZONA',
      status: '190101',
      opis: 'Przesyłka doręczona',
      czas: '2026-11-21T12:10',
      stanDrogi: 'DORECZONA',
      kod: '190101',
      przekazanaO: '2026-11-20T14:32',
    })
    for (const kod of ['190101', '190102', '190104', '190201', '410135', '501300']) expect(stanZdarzenDpd([z(kod, '2026-11-21T12:10')]).stan).toBe('DORECZONA')
    // nieznany kod z przedrostkiem 19 nie jest doręczeniem
    expect(stanZdarzenDpd([z('199999', '2026-11-21T12:10')]).stan).toBe('NIEZNANY')
  })

  it('zwrot do nadawcy: doręczenie po zwrocie to nie doręczenie klientowi (PRZEKAZANA)', () => {
    expect(stanZdarzenDpd([z('040101', '2026-11-20T14:32'), z('230403', '2026-11-25T10:00'), z('190101', '2026-11-27T10:00')]).stan).toBe('PRZEKAZANA')
  })

  it('nieznany kod bez zdarzeń „u DPD” = NIEZNANY; po odbiorze nieznany kod nie cofa stanu', () => {
    expect(stanZdarzenDpd([z('030103', '2026-11-19T11:00'), z('999999', '2026-11-20T16:19')]).stan).toBe('NIEZNANY')
    expect(stanZdarzenDpd([z('040101', '2026-11-19T15:00'), z('999999', '2026-11-20T16:19')])).toMatchObject({ stan: 'PRZEKAZANA', status: '999999' })
  })

  it('170309 (powiadomienie SMS) neutralne jak 170310: po rejestracji = przed nadaniem, po odbiorze nie zasłania statusu', () => {
    expect(stanZdarzenDpd([z('030103', '2026-11-19T11:00'), z('170309', '2026-11-20T16:19')])).toMatchObject({ stan: 'PRZED_NADANIEM', status: '030103' })
    expect(stanZdarzenDpd([z('040101', '2026-11-19T15:00'), z('170309', '2026-11-20T16:19')])).toMatchObject({ stan: 'PRZEKAZANA', status: '040101', stanDrogi: 'PRZEKAZANA' })
  })

  it('opis jak w Base Courier: bez e-maila i długich ciągów cyfr, najwyżej 120 znaków', () => {
    expect(stanZdarzenDpd([z('040101', '2026-11-20T14:32', 'Odebrana, kontakt jan@example.test')]).opis).toBeNull()
    expect(stanZdarzenDpd([z('040101', '2026-11-20T14:32', 'Odebrana 1055482442661U')]).opis).toBeNull()
    expect(stanZdarzenDpd([z('040101', '2026-11-20T14:32', 'x'.repeat(300))]).opis).toHaveLength(120)
  })

  it('przy równym czasie wygrywa zdarzenie podane wcześniej w odpowiedzi (DPD: najnowsze pierwsze)', () => {
    expect(stanZdarzenDpd([z('330135', '2026-11-20T18:41'), z('330137', '2026-11-20T18:41')]).status).toBe('330135')
  })
})

describe('DPD: stan na osi ze zdarzeń (produkcyjna droga śledzenia)', () => {
  const odbior = z('040101', '2026-11-27T14:00:00', 'Przesyłka odebrana przez Kuriera')
  const oddzial = z('330137', '2026-11-27T20:00:00', 'Przyjęcie przesyłki w oddziale DPD')

  it('najnowsze 612001 (przyjęcie do punktu Pickup) = W_PUNKCIE, stan kontraktu dalej PRZEKAZANA', () => {
    const pickup = z('612001', '2026-11-28T10:15:00', 'Przyjęcie przesyłki do punktu Pickup')
    expect(stanZdarzenDpd([pickup, oddzial, odbior])).toMatchObject({ stan: 'PRZEKAZANA', stanDrogi: 'W_PUNKCIE', kod: '612001', przekazanaO: '2026-11-27T14:00:00' })
  })

  it('najnowsze 330137 (przyjęcie w oddziale) = w drodze, stan kontraktu PRZEKAZANA', () => {
    expect(stanZdarzenDpd([oddzial, odbior])).toMatchObject({ stan: 'PRZEKAZANA', stanDrogi: 'W_DRODZE', kod: '330137' })
    expect(stanZdarzenDpd([odbior])).toMatchObject({ stan: 'PRZEKAZANA', stanDrogi: 'PRZEKAZANA', kod: '040101' })
  })

  it('190101 = DORECZONA także na osi', () => {
    expect(stanZdarzenDpd([odbior, oddzial, z('190101', '2026-11-29T12:00:00', 'Przesyłka doręczona')])).toMatchObject({ stan: 'DORECZONA', stanDrogi: 'DORECZONA', kod: '190101' })
  })

  it('najnowsze zdarzenie liczone po czasie, nie po kolejności w odpowiedzi', () => {
    const pickup = z('612001', '2026-11-28T10:15:00')
    expect(stanZdarzenDpd([odbior, pickup, oddzial]).stanDrogi).toBe('W_PUNKCIE')
    expect(stanZdarzenDpd([z('612001', '2026-11-27T21:00:00'), z('190101', '2026-11-29T12:00:00'), odbior]).stanDrogi).toBe('DORECZONA')
  })

  it('droga do punktu Pickup (sekwencja z odczytu 22.12.2026): każdy etap na osi, na końcu doręczona', () => {
    const droga: [string, string, string, string][] = [
      ['040101', 'Przesyłka odebrana przez Kuriera', 'PRZEKAZANA', 'PRZEKAZANA'],
      ['330135', 'Przyjęcie przesyłki w oddziale DPD', 'PRZEKAZANA', 'W_DRODZE'],
      ['330137', 'Przyjęcie przesyłki w oddziale DPD', 'PRZEKAZANA', 'W_DRODZE'],
      ['170501', 'Przekazanie przesyłki do doręczenia w punkcie Pickup', 'PRZEKAZANA', 'W_DORECZENIU'],
      ['701201', 'Przyjęcie przesyłki do punktu Pickup', 'PRZEKAZANA', 'W_PUNKCIE'],
      ['370101', 'Paczka umieszczona w automacie paczkowym DPD Pickup Station', 'PRZEKAZANA', 'W_PUNKCIE'],
      ['170309', 'Powiadomienie SMS', 'PRZEKAZANA', 'W_PUNKCIE'],
      ['703201', 'Przechowywanie przesyłki w punkcie Pickup', 'PRZEKAZANA', 'W_PUNKCIE'],
      ['701901', 'Przesyłka doręczona w punkcie Pickup', 'DORECZONA', 'DORECZONA'],
      ['170310', 'Powiadomienie mail', 'DORECZONA', 'DORECZONA'],
    ]
    const zdarzenia: ZdarzenieDpd[] = []
    droga.forEach(([kod, opis, stan, stanDrogi], i) => {
      zdarzenia.unshift(z(kod, `2026-12-21T${String(i + 7).padStart(2, '0')}:05:00`, opis))
      expect(stanZdarzenDpd(zdarzenia), kod).toMatchObject({ stan, stanDrogi, przekazanaO: '2026-12-21T07:05:00' })
    })
    // mail po odbiorze nie zasłania doręczenia
    expect(stanZdarzenDpd(zdarzenia)).toMatchObject({ status: '701901', kod: '701901', opis: 'Przesyłka doręczona w punkcie Pickup', czas: '2026-12-21T15:05:00' })
  })

  it('600102 (oczekuje na odbiór własny) = W_PUNKCIE, potem 701901 = DORECZONA; po zwrocie 701901 to nie doręczenie', () => {
    const czeka = z('600102', '2026-11-28T12:00:00', 'Paczka oczekuje na odbiór własny w punkcie pickup')
    expect(stanZdarzenDpd([czeka, oddzial, odbior])).toMatchObject({ stan: 'PRZEKAZANA', stanDrogi: 'W_PUNKCIE', kod: '600102' })
    expect(stanZdarzenDpd([z('701901', '2026-11-28T15:56:00'), czeka, oddzial, odbior])).toMatchObject({ stan: 'DORECZONA', stanDrogi: 'DORECZONA', kod: '701901' })
    expect(stanZdarzenDpd([z('701901', '2026-12-05T10:00:00'), z('230403', '2026-12-02T10:00:00'), odbior])).toMatchObject({ stan: 'PRZEKAZANA', stanDrogi: 'ZWROT' })
  })

  it('samo przeadresowanie 230402 zostaje w drodze', () => {
    expect(stanZdarzenDpd([z('230402', '2026-11-28T08:00:00', 'Przeadresowanie przesyłki zgodnie z dyspozycją'), oddzial, odbior])).toMatchObject({ stan: 'PRZEKAZANA', stanDrogi: 'W_DRODZE', kod: '230402' })
  })

  it('czas = ostatnie zdarzenie (bez neutralnych), jak dotąd; nie czas zdarzenia osi', () => {
    const w = stanZdarzenDpd([odbior, oddzial, z('999999', '2026-11-28T08:00:00')])
    expect(w).toMatchObject({ status: '999999', czas: '2026-11-28T08:00:00', stanDrogi: 'W_DRODZE', kod: '330137' })
  })

  it('remis czasu: DPD oddaje od najnowszego, więc doręczenie przed wydaniem do doręczenia w odpowiedzi wygrywa', () => {
    const T = '2026-11-29T12:00'
    expect(stanZdarzenDpd([z('190101', T), z('170101', T)])).toMatchObject({ stan: 'DORECZONA', stanDrogi: 'DORECZONA', kod: '190101' })
    expect(stanZdarzenDpd([z('190101', T), z('330137', T), odbior])).toMatchObject({ stan: 'DORECZONA', stanDrogi: 'DORECZONA', kod: '190101' })
  })

  it('bezpiecznik: po doręczeniu późniejsze zdarzenie niekońcowe nie cofa osi', () => {
    expect(stanZdarzenDpd([odbior, z('190101', '2026-11-29T12:00:00'), z('330137', '2026-11-29T15:00:00')])).toMatchObject({
      stan: 'DORECZONA',
      stanDrogi: 'DORECZONA',
      kod: '190101',
    })
  })
})

describe('DPD: klient DPDInfoServices', () => {
  const auth = { login: 'login-testowy', haslo: 'h<a>s&lo', kanal: '99999' }

  it('adres usługi z odczytu 20.11.2026 przechodzi przez zaporę adresu; koperta z kanałem, hasło zakodowane', () => {
    expect(DPD_INFO_URL_RE.test(DPD_INFO_URL)).toBe(true)
    const k = kopertaZdarzen('1055482442661U', auth)
    expect(k).toContain('<channel>99999</channel>')
    expect(k).toContain('<password>h&lt;a&gt;s&amp;lo</password>')
    expect(k).toContain('<waybill>1055482442661U</waybill><eventsSelectType>ALL</eventsSelectType><language>PL</language>')
  })

  it('parser: zdarzenia z odpowiedzi jak na produkcji; Fault o logowaniu = błąd konta', () => {
    const xml = odpowiedzZdarzen('1055482442661U', [{ kod: '040101', opis: 'Przesyłka odebrana przez Kuriera', czas: '2026-11-20T14:32:40.534' }])
    expect(zdarzeniaZOdpowiedzi(xml)).toEqual([{ kod: '040101', opis: 'Przesyłka odebrana przez Kuriera', czas: '2026-11-20T14:32:40.534' }])
    try {
      zdarzeniaZOdpowiedzi(FAULT_LOGOWANIA)
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(DpdInfoError)
      expect((e as DpdInfoError).zakres).toBe('KONTO')
    }
  })

  it('parser: nowy numer listu tylko z 230402 i kodu danych 01; dane innych zdarzeń (telefon przy 170309) nie wychodzą', () => {
    const zd = (kod: string, dane: { kod: string; opis?: string; wartosc: string }[], opis = 'Opis') => zdarzeniaZOdpowiedzi(odpowiedzZdarzen('1000000000001U', [{ kod, opis, czas: '2026-12-01T10:00:00', dane }]))
    const baza = { opis: 'Opis', czas: '2026-12-01T10:00:00' }
    expect(zd('230402', [{ kod: '02', wartosc: '1000000000009U' }, { kod: '01', opis: 'Numer nowej paczki', wartosc: '0000010000002L' }])).toEqual([{ kod: '230402', ...baza, nowyNumer: '0000010000002L' }])
    expect(zd('230402', [{ kod: '02', wartosc: '1000000000009U' }])).toEqual([{ kod: '230402', ...baza }])
    for (const zly of ['', '12345', '00 00-1', 'x'.repeat(41)]) expect(zd('230402', [{ kod: '01', wartosc: zly }]), zly).toEqual([{ kod: '230402', ...baza }])
    // ten sam kształt danych przy powiadomieniu SMS: ani wartość, ani opis danych nie trafiają do wyniku
    expect(zd('170309', [{ kod: '01', opis: 'Dana adresata', wartosc: 'DANAADRESATA' }])).toEqual([{ kod: '170309', ...baza }])
    expect(zd('170309', [{ kod: '01', opis: 'Dana adresata', wartosc: 'DANAADRESATA' }], '')).toEqual([{ kod: '170309', ...baza, opis: null }])
  })

  it('401 = błąd konta bez hasła w komunikacie; 5xx bez Faultu = przejściowy; zły numer listu = bez żądania', async () => {
    let wywolania = 0
    const klient = (status: number) =>
      new DpdSledzenie(DPD_INFO_URL, auth, async () => {
        wywolania++
        return new Response('x', { status })
      }, 1_000, { attempts: 1, baseDelayMs: 0 })
    await expect(klient(401).zdarzenia('1055482442661U')).rejects.toMatchObject({ zakres: 'KONTO', retryable: false })
    await expect(klient(503).zdarzenia('1055482442661U')).rejects.toMatchObject({ zakres: null, retryable: true })
    const przed = wywolania
    await expect(klient(200).zdarzenia('zły numer!')).rejects.toMatchObject({ zakres: 'PRZESYLKA' })
    expect(wywolania).toBe(przed)
  })

  it('adres spoza domeny DPD odrzucony (login i hasło nie idą gdzie indziej)', () => {
    expect(() => new DpdSledzenie('https://dpd.com.pl.zly.example/x', auth)).toThrow(/Zły adres/)
  })
})
