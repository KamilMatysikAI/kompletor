// `allegro.wysylam.zapis.v1` na atrapie HTTP: utworzenie przesyłki komendą asynchroniczną z odpytywaniem,
// jedna przesyłka przy powtórkach i zgubionej odpowiedzi, próba po odrzuceniu na nowym commandId, odszukanie po
// referencji, etykieta, numer nadania, anulowanie, wyłącznik i zakres. Dane fikcyjne (PII_SENTINELS), zero połączeń.
import { describe, expect, it, vi } from 'vitest'
import { API, AUTH, deliveryProposal, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeAllegroZapis, SHIPMENTS_WRITE, UA } from '@/tests/allegro-zapis-atrapa'
import { defaultOption } from '@/tests/allegro-wysylam-atrapa'
import { ALLEGRO_SECRETS as S } from './allegro'
import { ALLEGRO_WYSYLAM_KEY } from './allegro-wysylam'
import { klasaBledu } from '../integracje/oslona'
import { ALLEGRO_WYSYLAM_ZAPIS_KEY, AllegroWysylamZapisAdapter, BLAD_PRZEWOZNIKA, BLAD_PRZEWOZNIKA_PUNKT, commandIdUtworzenia, CZEKAJ_MS, FUNKCJA_WYSYLAM, NADAWANIE_WYLACZONE, odbiorcaAllegro, stanAllegro, telefonyAllegro } from './allegro-wysylam-zapis'
import { defaultRegistry } from './domyslne'
import { hasReferenceFinder, hasShipmentCanceller, hasShipmentCreator, hasShipmentTracker, type PreparedParcel, type RecipientAddress, type ShipmentCreateRequest } from './kontrakt'
import { PII_SENTINELS } from './suita-kontraktowa'
import { executeWrite } from './zapis'

const NOW = new Date('2026-11-06T10:00:00.000Z')
const iso = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString()
const ORDER = '29a8e3c0-7f1b-11ef-9d6f-0d1c5b7a1e01'
const REF = 'b3c1d9a2-1111-5222-8333-444455556666'
const integration = { organizationId: 'org', kind: 'carrier' as const, id: 'ALLEGRO/71045', name: 'Allegro', channel: 'ALLEGRO' as const, channelAccountId: '71045' }

const parcel: PreparedParcel = {
  courierCode: null,
  gabaryt: 'ALLEGRO_A',
  sideXCm: 8,
  sideYCm: 38,
  sideZCm: 64,
  weightKg: 1,
  codAmount: null,
  pickupPoint: null,
  problems: [{ kod: 'wymiary_domyslne', poziom: 'OSTRZEZENIE', tekst: 'robocze' }],
}
const recipient: RecipientAddress = { imieNazwisko: 'Odbiorca Poprawiony', firma: null, ulica: 'ul. Nowa 2', numerDomu: null, numerLokalu: null, kodPocztowy: '60-001', miasto: 'Poznań', kraj: 'PL', telefon: '600100200', email: null }
const req = (o: Partial<ShipmentCreateRequest> = {}): ShipmentCreateRequest => ({ parcel, carrier: 'ALLEGRO', recipient, potwierdzoneOstrzezenia: ['wymiary_domyslne'], orderExternalId: ORDER, ...o })

function make(fake: FakeAllegroZapis, config: Record<string, unknown> = { zapisWlaczony: true, kontoPobran: '00000000000000000000000000' }): AllegroWysylamZapisAdapter {
  const pair = fake.base.issuePair()
  const a = defaultRegistry().create(ALLEGRO_WYSYLAM_ZAPIS_KEY, {
    integration,
    rawConfig: { apiUrl: API, authUrl: AUTH, userAgent: UA, ...config },
    rawSecrets: { [S.clientId]: FAKE_CLIENT_ID, [S.clientSecret]: FAKE_CLIENT_SECRET, [S.access]: pair.access, [S.refresh]: pair.refresh, [S.expiresAt]: iso(600) },
    fetch: fake.fetch,
    now: () => NOW,
    http: { retry: { attempts: 1, baseDelayMs: 0 }, minIntervalMs: 0, pollDelayMs: 0 },
    persistSecrets: async () => {},
  })
  if (!(a instanceof AllegroWysylamZapisAdapter)) throw new Error('zły adapter')
  return a
}

function fakeNow(): FakeAllegroZapis {
  const f = new FakeAllegroZapis()
  f.base.clock = () => NOW.getTime()
  f.wys.proposals.set(ORDER, deliveryProposal(ORDER))
  return f
}

const TEST_IBAN = 'PL48109024022441789739167589'

function propozycjaPobrania({ kwota = '59.90', waluta = 'PLN', nadanie = 'PL', odbior = 'PL', iban = false, limit = '5000.00' } = {}) {
  const opcja = defaultOption()
  const body = deliveryProposal(ORDER, [{
    ...opcja, originCountry: nadanie, destinationCountry: odbior, paymentType: 'POSTPAID',
    limits: { ...opcja.limits as object, cashOnDelivery: { amount: limit, currency: waluta }, insurance: { amount: 5000, currency: waluta } },
  }])
  const input = body.suggestedInput as Record<string, unknown>
  input.sender = { ...input.sender as object, countryCode: nadanie, ...(nadanie === 'CZ' ? { phone: '+420777123456' } : {}) }
  input.receiver = { ...input.receiver as object, countryCode: odbior, ...(odbior === 'CZ' ? { phone: '+420777123456' } : {}) }
  input.cashOnDelivery = { amount: kwota, currency: waluta, ...(iban ? { ownerName: 'Sprzedawca Fikcyjny', iban: TEST_IBAN } : {}) }
  return body
}

describe('manifest', () => {
  it('zdolności nadawania obok podglądu; podgląd allegro.wysylam.v1 bez zmian (tylko odczyt)', () => {
    const r = defaultRegistry()
    const a = make(fakeNow())
    expect(hasShipmentCreator(a) && hasShipmentCanceller(a) && hasReferenceFinder(a)).toBe(true)
    expect(r.get(ALLEGRO_WYSYLAM_KEY)!.manifest.readOnly).toBe(true)
    expect(r.get(ALLEGRO_WYSYLAM_KEY)!.manifest.capabilities).not.toContain('shipment.create')
  })
})

describe('utworzenie przesyłki', () => {
  it('komenda z gabarytem i adresem z karty, odpytywanie do SUCCESS, id przesyłki; punkt z propozycji Allegro', async () => {
    const fake = fakeNow()
    fake.pendingPolls = 2
    const out = await make(fake).createShipment(req(), REF)
    expect(out.kind).toBe('OK')
    expect(fake.created).toHaveLength(1)
    if (out.kind === 'OK') expect(out.externalRef).toBe(fake.created[0])
    const cmd = fake.createCommands.get(commandIdUtworzenia(REF, 1))!
    expect(cmd.input['packages']).toEqual([{ type: 'PACKAGE', length: { value: 64, unit: 'CENTIMETER' }, width: { value: 38, unit: 'CENTIMETER' }, height: { value: 8, unit: 'CENTIMETER' }, weight: { value: 1, unit: 'KILOGRAMS' } }])
    expect(cmd.input['receiver']).toMatchObject({ name: 'Odbiorca Poprawiony', street: 'ul. Nowa 2', postalCode: '60-001', city: 'Poznań', point: 'WAW01A' })
    expect(cmd.input).not.toHaveProperty('deliveryMethodId')
  })

  it('metoda z mniejszą skrytką: wymiary gabarytu przycięte do limitu z propozycji Allegro', async () => {
    const fake = fakeNow()
    fake.wys.proposals.set(ORDER, deliveryProposal(ORDER, [defaultOption({ limits: { dimensions: { length: { value: 50, unit: 'CENTIMETER' }, width: { value: 30, unit: 'CENTIMETER' }, height: { value: 45, unit: 'CENTIMETER' } } } })]))
    const out = await make(fake).createShipment(req(), REF)
    expect(out.kind).toBe('OK')
    const cmd = fake.createCommands.get(commandIdUtworzenia(REF, 1))!
    expect(cmd.input['packages']).toEqual([{ type: 'PACKAGE', length: { value: 50, unit: 'CENTIMETER' }, width: { value: 8, unit: 'CENTIMETER' }, height: { value: 38, unit: 'CENTIMETER' }, weight: { value: 1, unit: 'KILOGRAMS' } }])
    // ślad dla obsługi: przycięte wymiary i polecenie sprawdzenia kartonu, bez danych osobowych
    if (out.kind === 'OK') {
      expect(out.info).toBe('Wymiary przycięte do limitu metody dostawy: 64×38×8 → 50×8×38 cm. Paczka musi się zmieścić w 50×8×38 cm: sprawdź karton, zanim go nadasz.')
      for (const s of PII_SENTINELS) expect(out.info).not.toContain(s)
    }
  })

  it('paczka w limicie: bez informacji o przycięciu', async () => {
    const out = await make(fakeNow()).createShipment(req(), REF)
    expect(out).toMatchObject({ kind: 'OK' })
    if (out.kind === 'OK') expect(out.info).toBeUndefined()
  })

  it('wymiary bez ostrzeżenia wymiary_domyslne (nie robocze): nie są przycinane', async () => {
    const fake = fakeNow()
    fake.wys.proposals.set(ORDER, deliveryProposal(ORDER, [defaultOption({ limits: { dimensions: { length: { value: 50, unit: 'CENTIMETER' }, width: { value: 30, unit: 'CENTIMETER' }, height: { value: 45, unit: 'CENTIMETER' } } } })]))
    const out = await make(fake).createShipment(req({ parcel: { ...parcel, problems: [] }, potwierdzoneOstrzezenia: [] }), REF)
    expect(out.kind).toBe('OK')
    if (out.kind === 'OK') expect(out.info).toBeUndefined()
    const cmd = fake.createCommands.get(commandIdUtworzenia(REF, 1))!
    expect(cmd.input['packages']).toEqual([{ type: 'PACKAGE', length: { value: 64, unit: 'CENTIMETER' }, width: { value: 38, unit: 'CENTIMETER' }, height: { value: 8, unit: 'CENTIMETER' }, weight: { value: 1, unit: 'KILOGRAMS' } }])
  })

  describe('odmowa DIMENSIONS_VALIDATION_ERROR: komunikat z wysłanymi wymiarami i limitem', () => {
    const dims = (l: unknown, w: unknown, h: unknown) => ({ length: l, width: w, height: h })
    const odmowa = async (options: unknown[]) => {
      const fake = fakeNow()
      fake.wys.proposals.set(ORDER, deliveryProposal(ORDER, options))
      fake.nextCreateOutcome = ['ERROR']
      fake.createErrorCode = 'DIMENSIONS_VALIDATION_ERROR'
      const out = await make(fake).createShipment(req(), REF)
      expect(out.kind).toBe('TRWALY')
      const message = out.kind === 'OK' ? '' : out.message
      for (const s of PII_SENTINELS) expect(message).not.toContain(s)
      return message
    }

    it('limit jest (ułamkowy, z milimetrów): wysłane przycięte wymiary i limit z przecinkiem', async () => {
      const m = await odmowa([defaultOption({ limits: { dimensions: dims({ value: 505, unit: 'MILLIMETER' }, { value: 30, unit: 'CENTIMETER' }, { value: 45, unit: 'CENTIMETER' }) } })])
      expect(m).toContain('DIMENSIONS_VALIDATION_ERROR')
      expect(m).toContain('Wysłane wymiary: 50,5×8×38 cm; limit tej metody dostawy wg Allegro: 50,5×30×45 cm')
    })

    it('limitu brak: wymiary gabarytu i „Allegro nie podało”', async () => {
      const m = await odmowa([defaultOption({ limits: undefined })])
      expect(m).toContain('Wysłane wymiary: 64×38×8 cm; limit tej metody dostawy wg Allegro: Allegro nie podało')
    })

    it('propozycja nieczytelna: „nieczytelny”, nie „nie podało”', async () => {
      const m = await odmowa([defaultOption({ limits: { weight: { value: 1, unit: 'POUNDS' } } })])
      expect(m).toContain('limit tej metody dostawy wg Allegro: nieczytelny w propozycji Allegro')
    })

    it('kilka opcji z różnymi limitami: „niejednoznaczny”, wymiary gabarytu bez przycięcia', async () => {
      const m = await odmowa([defaultOption(), defaultOption({ limits: { dimensions: dims(50, 30, 45) } })])
      expect(m).toContain('Wysłane wymiary: 64×38×8 cm; limit tej metody dostawy wg Allegro: niejednoznaczny (kilka metod z różnymi limitami)')
    })
  })

  describe('odmowa z nazwą pola (errors[].path), bez wartości pola', () => {
    const FIRMA = 'Żłobek Atrapka Fikcyjna Testowo Sp'
    it('FIELD_TOO_LONG receiver.company (przypadek z produkcji): pole Firma, gdzie poprawić, kod; wartości nie ma', async () => {
      const fake = fakeNow()
      fake.nextCreateOutcome = ['ERROR']
      fake.createErrorCode = 'FIELD_TOO_LONG'
      fake.createErrorPath = 'input.receiver.company'
      const out = await make(fake).createShipment(req({ recipient: { ...recipient, firma: FIRMA } }), REF)
      expect(out.kind).toBe('TRWALY')
      const m = out.kind === 'OK' ? '' : out.message
      expect(m).toContain('Wysyłam z Allegro: Allegro nie przyjęło przesyłki: pole Firma jest za długie. Skróć je w „Popraw adres albo punkt odbioru przed nadaniem”')
      expect(m).toContain('(FIELD_TOO_LONG receiver.company)')
      // atrapa powtarza wartość w message/userMessage/details jak prawdziwe Allegro: nie może wyjść
      expect(JSON.stringify(out)).not.toContain('Atrapka')
      expect(JSON.stringify(out)).not.toContain('Odbiorca Poprawiony')
    })
    it('błąd bez ścieżki: kody i treść Allegro (bez niej VALIDATION_ERROR nic nie mówi)', async () => {
      const fake = fakeNow()
      fake.nextCreateOutcome = ['ERROR']
      fake.createErrorCode = 'FIELD_TOO_LONG'
      const out = await make(fake).createShipment(req(), REF)
      expect(out.kind === 'OK' ? '' : out.message).toBe('Wysyłam z Allegro: Allegro odrzuciło przesyłkę (FIELD_TOO_LONG): atrapa')
    })
    it('błąd przewoźnika (*_TRANSACTION_ERROR): kod w nawiasie, co zrobić, rodzaj TRWALY, bez treści z Allegro', async () => {
      const fake = fakeNow()
      fake.nextCreateOutcome = ['ERROR']
      fake.createErrorCode = 'INPOST_TRANSACTION_ERROR'
      const out = await make(fake).createShipment(req(), REF)
      expect(out.kind).toBe('TRWALY')
      expect(out.kind === 'OK' ? '' : out.message).toBe(`Wysyłam z Allegro: Allegro odrzuciło przesyłkę (INPOST_TRANSACTION_ERROR). ${BLAD_PRZEWOZNIKA} ${BLAD_PRZEWOZNIKA_PUNKT}`)
      expect(BLAD_PRZEWOZNIKA).toMatch(/spróbuj ponownie za kilka minut/)
      expect(BLAD_PRZEWOZNIKA).toMatch(/zmień sposób wysyłki.*albo zgłoś to do biura/)
      // przesyłka do punktu (propozycja z `receiver.point`): niedostępny punkt jako częsta przyczyna, bez obietnicy, i dwie drogi
      expect(BLAD_PRZEWOZNIKA_PUNKT).toMatch(/częsta przyczyna to niedostępny punkt \(wyłączony, pełny albo nie przyjmuje tego gabarytu\)/)
      expect(BLAD_PRZEWOZNIKA_PUNKT).toMatch(/Allegro jej nie podało/)
      expect(BLAD_PRZEWOZNIKA_PUNKT).toMatch(/poproś kupującego przez Allegro o wybranie innego punktu/)
      expect(BLAD_PRZEWOZNIKA_PUNKT).toMatch(/„Zmień sposób wysyłki przed nadaniem”\) na własnego przewoźnika z kodem punktu/)
    })
    it('błąd przewoźnika przy przesyłce na adres (propozycja bez punktu): bez dopisku o punkcie', async () => {
      const fake = fakeNow()
      const pr = deliveryProposal(ORDER)
      const si = pr['suggestedInput'] as Record<string, unknown>
      const bezPunktu = { ...(si['receiver'] as Record<string, unknown>) }
      delete bezPunktu['point']
      si['receiver'] = bezPunktu
      fake.wys.proposals.set(ORDER, pr)
      fake.nextCreateOutcome = ['ERROR']
      fake.createErrorCode = 'DPD_TRANSACTION_ERROR'
      const out = await make(fake).createShipment(req(), REF)
      expect(out.kind === 'OK' ? '' : out.message).toBe(`Wysyłam z Allegro: Allegro odrzuciło przesyłkę (DPD_TRANSACTION_ERROR). ${BLAD_PRZEWOZNIKA}`)
    })
    it('błąd przewoźnika: żaden opis z Allegro (message, userMessage) nie trafia do komunikatu', async () => {
      for (const [userMessage, message] of [
        ['Usługa przewoźnika chwilowo niedostępna.', null],
        ['Nie można nadać przesyłki dla Ewy Fikcyjnej', 'Odbiorca Poprawiony'],
        ['Błędny telefon 600100200', 'Nieznany adres e-mail x@example.invalid'],
      ] as const) {
        const fake = fakeNow()
        fake.nextCreateOutcome = ['ERROR']
        fake.createErrorCode = 'INPOST_TRANSACTION_ERROR'
        fake.createErrorUserMessage = userMessage
        fake.createErrorMessage = message
        const out = await make(fake).createShipment(req(), REF)
        expect(out.kind === 'OK' ? '' : out.message).toBe(`Wysyłam z Allegro: Allegro odrzuciło przesyłkę (INPOST_TRANSACTION_ERROR). ${BLAD_PRZEWOZNIKA} ${BLAD_PRZEWOZNIKA_PUNKT}`)
        for (const s of ['chwilowo', 'Fikcyjnej', 'Poprawiony', '600100200', 'example', 'atrapa', ...PII_SENTINELS]) expect(JSON.stringify(out)).not.toContain(s)
      }
    })
    it('VALIDATION_ERROR bez ścieżki: userMessage Allegro w komunikacie, dane odbiorcy i nadawcy zamaskowane', async () => {
      const fake = fakeNow()
      fake.nextCreateOutcome = ['ERROR']
      fake.createErrorCode = 'VALIDATION_ERROR'
      fake.createErrorUserMessage = 'Waluta nie jest wspierana przez metodę dostawy'
      const out = await make(fake).createShipment(req(), REF)
      expect(out.kind).toBe('TRWALY')
      expect(out.kind === 'OK' ? '' : out.message).toBe('Wysyłam z Allegro: Allegro odrzuciło przesyłkę (VALIDATION_ERROR): Waluta nie jest wspierana przez metodę dostawy')
      // treść powtarzająca dane z żądania: wartości odbiorcy (karta i propozycja), e-mail i długie numery wycięte, długość przycięta
      for (const userMessage of [`Nie można nadać dla Odbiorca Poprawiony, ul. Nowa 2, tel. 600 100 200, x@example.invalid, ${PII_SENTINELS.join(' ')}`, 'x'.repeat(400)]) {
        const f2 = fakeNow()
        f2.nextCreateOutcome = ['ERROR']
        f2.createErrorCode = 'VALIDATION_ERROR'
        f2.createErrorUserMessage = userMessage
        const o2 = await make(f2).createShipment(req(), REF)
        const m = o2.kind === 'OK' ? '' : o2.message
        expect(m).toMatch(/^Wysyłam z Allegro: Allegro odrzuciło przesyłkę \(VALIDATION_ERROR\): /)
        expect(m.length).toBeLessThan(260)
        for (const x of ['Poprawiony', 'Nowa 2', '600 100 200', 'example', ...PII_SENTINELS]) expect(JSON.stringify(o2)).not.toContain(x)
      }
    })
    it('odmowa synchroniczna 4xx z path: nazwa pola i HTTP; wartości nie ma', async () => {
      const fake = fakeNow()
      fake.writeFailures.push({ status: 422, code: 'FIELD_TOO_LONG', path: 'input.receiver.name' })
      const out = await make(fake).createShipment(req({ recipient: { ...recipient, firma: FIRMA } }), REF)
      expect(out.kind).toBe('TRWALY')
      const m = out.kind === 'OK' ? '' : out.message
      expect(m).toContain('Allegro nie przyjęło przesyłki: pole Imię i nazwisko jest za długie. Skróć je w „Popraw adres albo punkt odbioru przed nadaniem”')
      expect(m).toContain('(FIELD_TOO_LONG receiver.name) (HTTP 422)')
      for (const s of ['Atrapka', 'Odbiorca Poprawiony', ...PII_SENTINELS]) expect(JSON.stringify(out)).not.toContain(s)
    })
    it('odmowa synchroniczna 4xx bez path z treścią: kod, HTTP i treść bez danych z żądania', async () => {
      const fake = fakeNow()
      fake.writeFailures.push({ status: 422, code: 'VALIDATION_ERROR', message: 'Kwota pobrania przekracza limit', userMessage: `Kwota pobrania przekracza limit dla ${PII_SENTINELS[0]}` })
      const out = await make(fake).createShipment(req(), REF)
      const m = out.kind === 'OK' ? '' : out.message
      expect(m).toBe('Wysyłam z Allegro: Allegro odrzuciło komendę (HTTP 422 (VALIDATION_ERROR)): Kwota pobrania przekracza limit dla …')
    })
    it('odmowa synchroniczna 4xx bez path: stary komunikat z kodem', async () => {
      const fake = fakeNow()
      fake.writeFailures.push({ status: 422 })
      const out = await make(fake).createShipment(req(), REF)
      expect(out.kind === 'OK' ? '' : out.message).toBe('Wysyłam z Allegro: Allegro odrzuciło komendę (HTTP 422 (ATRAPA))')
    })
  })

  describe('pobranie w walucie zamówienia', () => {
    const zPobraniem: PreparedParcel = { ...parcel, codAmount: 1234.5, problems: [...parcel.problems, { kod: 'pobranie_konto', poziom: 'OSTRZEZENIE', tekst: 'konto' }] }
    const potw = ['wymiary_domyslne', 'pobranie_konto']
    const wyslane = (fake: FakeAllegroZapis) => fake.createCommands.get(commandIdUtworzenia(REF, 1))!.input

    it('CZK za pobraniem: kwota w koronach bez polskiego rachunku i zaniżonej ochrony', async () => {
      const fake = fakeNow()
      const pr = propozycjaPobrania({ kwota: '1234.50', waluta: 'CZK', odbior: 'CZ', iban: true })
      const si = pr.suggestedInput as Record<string, unknown>
      si.insurance = { amount: '1100.00', currency: 'CZK' }
      fake.wys.proposals.set(ORDER, pr)
      const out = await make(fake).createShipment(req({ parcel: zPobraniem, potwierdzoneOstrzezenia: potw, waluta: 'CZK', recipient: { ...recipient, kraj: 'CZ', telefon: '+420777123456' } }), REF)
      expect(out.kind).toBe('OK')
      expect(wyslane(fake).cashOnDelivery).toEqual({ amount: '1234.50', currency: 'CZK' })
      expect(wyslane(fake)).not.toHaveProperty('insurance')
    })

    it('opłacone: bez pobrania i bez niepotwierdzonej ochrony z propozycji', async () => {
      const fake = fakeNow()
      const pr = deliveryProposal(ORDER)
      const si = pr.suggestedInput as Record<string, unknown>
      si.insurance = { amount: '1100.00', currency: 'CZK' }
      fake.wys.proposals.set(ORDER, pr)
      expect((await make(fake).createShipment(req({ waluta: 'CZK' }), REF)).kind).toBe('OK')
      expect(wyslane(fake)).not.toHaveProperty('cashOnDelivery')
      expect(wyslane(fake)).not.toHaveProperty('insurance')
    })

    it('PLN za pobraniem: bez waluty w zleceniu obowiązuje PLN', async () => {
      const zadania: string[] = []
      for (const waluta of [undefined, 'PLN']) {
        const fake = fakeNow()
        fake.wys.proposals.set(ORDER, propozycjaPobrania({ kwota: '1234.50' }))
        const out = await make(fake).createShipment(req({ parcel: zPobraniem, potwierdzoneOstrzezenia: potw, waluta }), REF)
        expect(out.kind).toBe('OK')
        zadania.push(JSON.stringify(wyslane(fake)))
      }
      expect(zadania[1]).toBe(zadania[0])
      expect(JSON.parse(zadania[0]!).cashOnDelivery).toEqual({ amount: '1234.50', currency: 'PLN' })
    })

    it.each([
      ['kwota lub waluta', propozycjaPobrania({ kwota: '1234.50', waluta: 'CZK' }), /Kwota lub waluta/],
      ['wysokość pobrania', propozycjaPobrania({ kwota: '1234.49' }), /Kwota lub waluta/],
      ['przekroczenie limitu', propozycjaPobrania({ kwota: '1234.50', limit: '1000.00' }), /przekracza limit/],
      ['brak propozycji', deliveryProposal(ORDER), /Brak propozycji pobrania/],
    ] as const)('odmawia bez zapisu, gdy %s nie pozwala nadać', async (_nazwa, pr, blad) => {
      const fake = fakeNow()
      fake.wys.proposals.set(ORDER, pr)
      const out = await make(fake).createShipment(req({ parcel: zPobraniem, potwierdzoneOstrzezenia: potw }), REF)
      expect(out).toMatchObject({ kind: 'TRWALY', message: expect.stringMatching(blad) })
      expect(fake.createCommands.size).toBe(0)
    })

    it('odrzuca propozycję pobrania dla przedpłaconego zamówienia', async () => {
      const fake = fakeNow()
      fake.wys.proposals.set(ORDER, propozycjaPobrania())
      expect(await make(fake).createShipment(req(), REF)).toMatchObject({ kind: 'TRWALY', message: expect.stringContaining('którego nie ma w zamówieniu') })
      expect(fake.createCommands.size).toBe(0)
    })

    it('odmowa zapisu nie ujawnia właściciela ani rachunku do wypłaty pobrania', async () => {
      const fake = fakeNow()
      const pr = propozycjaPobrania({ kwota: '1234.50', iban: true })
      fake.wys.proposals.set(ORDER, pr)
      fake.writeFailures.push({ status: 422, code: 'VALIDATION_ERROR', userMessage: `Wypłata: Sprzedawca Fikcyjny, ${TEST_IBAN}` })
      const out = await make(fake, { zapisWlaczony: true, kontoPobran: TEST_IBAN }).createShipment(req({ parcel: zPobraniem, potwierdzoneOstrzezenia: potw }), REF)
      expect(out).toMatchObject({ kind: 'TRWALY', message: expect.stringContaining('Wypłata: …, …') })
      expect(JSON.stringify(out)).not.toContain(TEST_IBAN)
      expect(JSON.stringify(out)).not.toContain('Sprzedawca Fikcyjny')
    })
  })

  it('wynik bez danych osobowych (wartownicy nie wychodzą w wyniku)', async () => {
    const fake = fakeNow()
    const out = JSON.stringify(await make(fake).createShipment(req(), REF))
    for (const s of PII_SENTINELS) expect(out).not.toContain(s)
  })

  it('powtórka tej samej referencji i zgubiona odpowiedź: jedna przesyłka', async () => {
    const fake = fakeNow()
    const a = make(fake)
    fake.writeFailures.push('NIEJEDNOZNACZNY_WYKONANY')
    const first = await executeWrite(a, REF, () => a.createShipment(req(), REF))
    expect(first.kind).toBe('OK')
    const again = await executeWrite(a, REF, () => a.createShipment(req(), REF))
    expect(again).toMatchObject({ kind: 'OK', externalRef: fake.created[0] })
    expect(fake.created).toHaveLength(1)
    expect(fake.createCommands.size).toBe(1)
  })

  it('odrzucenie przez Allegro: TRWALY; ponowienie tą samą referencją idzie nowym commandId i tworzy jedną przesyłkę', async () => {
    const fake = fakeNow()
    fake.nextCreateOutcome = ['ERROR']
    const a = make(fake)
    const out = await a.createShipment(req(), REF)
    expect(out.kind).toBe('TRWALY')
    if (out.kind !== 'OK') expect(out.message).toContain('INVALID_DIMENSIONS')
    expect(fake.created).toEqual([])
    expect(await a.findByReference(REF)).toEqual({ found: false })
    expect((await a.createShipment(req(), REF)).kind).toBe('OK')
    expect([...fake.createCommands.keys()]).toEqual([commandIdUtworzenia(REF, 1), commandIdUtworzenia(REF, 2)])
    expect(fake.created).toHaveLength(1)
  })

  it('Allegro wciąż tworzy po odpytywaniu: NIEJEDNOZNACZNY, odszukanie rzuca; po zakończeniu odszukanie znajduje', async () => {
    const fake = fakeNow()
    fake.pendingPolls = 50
    const a = make(fake)
    const out = await executeWrite(a, REF, () => a.createShipment(req(), REF))
    expect(out.kind).toBe('NIEJEDNOZNACZNY')
    fake.createCommands.get(commandIdUtworzenia(REF, 1))!.polls = 0
    expect(await a.findByReference(REF)).toEqual({ found: true, externalRef: fake.created[0] })
  })

  it('Allegro zapomniało próbę 1 (404), przesyłka jest pod próbą 2 → OK bez POST, odszukanie found:true', async () => {
    const fake = fakeNow()
    const id = '00000000-0000-4000-9000-0000000000a2'
    fake.created.push(id)
    fake.createCommands.set(commandIdUtworzenia(REF, 2), { polls: 0, outcome: 'SUCCESS', shipmentId: id, input: {} })
    const a = make(fake)
    expect(await a.createShipment(req(), REF)).toMatchObject({ kind: 'OK', externalRef: id })
    expect(await a.findByReference(REF)).toEqual({ found: true, externalRef: id })
    expect(fake.writes()).toEqual([])
    expect(fake.created).toEqual([id])
  })

  it('próba 1 nieznana, próba 3 w toku → czekamy na nią (bez POST); odszukanie rzuca, nie found:false', async () => {
    const fake = fakeNow()
    fake.createCommands.set(commandIdUtworzenia(REF, 3), { polls: 100, outcome: 'SUCCESS', shipmentId: '00000000-0000-4000-9000-0000000000a3', input: {} })
    const a = make(fake)
    expect((await a.createShipment(req(), REF)).kind).toBe('NIEJEDNOZNACZNY')
    await expect(a.findByReference(REF)).rejects.toThrow(/jeszcze tworzy/)
    expect(fake.writes()).toEqual([])
  })

  it('same odrzucone i nieznane → found:false; pierwsza wolna próba dostaje komendę', async () => {
    const fake = fakeNow()
    fake.createCommands.set(commandIdUtworzenia(REF, 2), { polls: 0, outcome: 'ERROR', shipmentId: null, input: {} })
    const a = make(fake)
    expect(await a.findByReference(REF)).toEqual({ found: false })
    expect((await a.createShipment(req(), REF)).kind).toBe('OK')
    expect(fake.createCommands.get(commandIdUtworzenia(REF, 1))?.outcome).toBe('SUCCESS')
    expect(fake.created).toHaveLength(1)
  })

  it('Allegro przyjęło komendę (201), ale jej nie pokazuje → PRZEJSCIOWY z prośbą o ponowienie', async () => {
    const fake = fakeNow()
    fake.hideCreateCommands = true
    const out = await make(fake).createShipment(req(), REF)
    expect(out.kind).toBe('PRZEJSCIOWY')
    if (out.kind !== 'OK') expect(out.message).toContain('przyjęło komendę, ale jeszcze jej nie pokazuje')
  })

  it('odpytywanie po wysłaniu ma deadline ścienny (nie trzyma akcji serwera ponad CZEKAJ_MS)', async () => {
    const fake = fakeNow()
    fake.pendingPolls = 1_000
    const a = defaultRegistry().create(ALLEGRO_WYSYLAM_ZAPIS_KEY, {
      integration,
      rawConfig: { apiUrl: API, authUrl: AUTH, userAgent: UA, zapisWlaczony: true },
      rawSecrets: (() => {
        const pair = fake.base.issuePair()
        return { [S.clientId]: FAKE_CLIENT_ID, [S.clientSecret]: FAKE_CLIENT_SECRET, [S.access]: pair.access, [S.refresh]: pair.refresh, [S.expiresAt]: iso(600) }
      })(),
      fetch: fake.fetch,
      now: () => NOW,
      // 6 odpytań co 10 s = 60 s bez deadline'u; z deadline'em (30 s) najwyżej 3
      http: { retry: { attempts: 1, baseDelayMs: 0 }, minIntervalMs: 0, pollDelayMs: 10_000 },
      persistSecrets: async () => {},
    }) as AllegroWysylamZapisAdapter
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    try {
      const p = a.createShipment(req(), REF)
      await vi.advanceTimersByTimeAsync(CZEKAJ_MS + 15_000)
      expect((await p).kind).toBe('NIEJEDNOZNACZNY')
    } finally {
      vi.useRealTimers()
    }
    const odczyty = fake.requests.filter((r) => r.startsWith('GET /shipment-management/shipments/create-commands/')).length
    // 5 odczytów prób przed wysłaniem + najwyżej 3 odpytania po
    expect(odczyty).toBeLessThanOrEqual(5 + 3)
  })

  it('odszukanie bez żadnej komendy = dowód, że przesyłki nie ma', async () => {
    expect(await make(fakeNow()).findByReference(REF)).toEqual({ found: false })
  })

  it('bez numeru formularza, bez propozycji dostawy, niepotwierdzone ostrzeżenie: TRWALY bez komendy', async () => {
    const fake = fakeNow()
    const a = make(fake)
    expect((await a.createShipment(req({ orderExternalId: undefined }), REF)).kind).toBe('TRWALY')
    expect((await a.createShipment(req({ orderExternalId: '00000000-0000-4000-8000-0000000000bb' }), REF)).kind).toBe('TRWALY')
    expect((await a.createShipment(req({ potwierdzoneOstrzezenia: [] }), REF)).kind).toBe('TRWALY')
    expect(fake.createCommands.size).toBe(0)
  })

  it('wyłącznik: TRWALY, zero żądań', async () => {
    const fake = fakeNow()
    const out = await make(fake, {}).createShipment(req(), REF)
    expect(out).toMatchObject({ kind: 'TRWALY', message: NADAWANIE_WYLACZONE })
    expect(fake.requests).toEqual([])
  })

  it('brak zakresu zapisu przesyłek: TRWALY z nazwą funkcji', async () => {
    const fake = fakeNow()
    fake.scopes.delete(SHIPMENTS_WRITE)
    const out = await make(fake).createShipment(req(), REF)
    expect(out.kind).toBe('TRWALY')
    if (out.kind !== 'OK') expect(out.message).toContain(FUNKCJA_WYSYLAM)
    expect(fake.created).toEqual([])
  })
})

describe('etykieta, numer, anulowanie', () => {
  it('etykieta PDF i numer nadania z przesyłki', async () => {
    const fake = fakeNow()
    const a = make(fake)
    const out = await a.createShipment(req(), REF)
    if (out.kind !== 'OK' || !out.externalRef) throw new Error('brak przesyłki')
    const l = await a.getLabel(out.externalRef, 'PDF')
    expect(l.contentType).toBe('application/pdf')
    expect(Buffer.from(l.base64, 'base64').toString()).toContain('%PDF')
    expect(await a.getTrackingNumber(out.externalRef)).toBe('AL000111222PL')
  })

  it('anulowanie: jedna komenda także przy powtórce; nieistniejąca przesyłka = TRWALY', async () => {
    const fake = fakeNow()
    fake.carrierForNew = 'INPOST'
    const a = make(fake)
    const out = await a.createShipment(req(), REF)
    if (out.kind !== 'OK' || !out.externalRef) throw new Error('brak przesyłki')
    expect((await a.cancelShipment(out.externalRef, 'anul-1')).kind).toBe('OK')
    expect((await a.cancelShipment(out.externalRef, 'anul-1')).kind).toBe('OK')
    expect(fake.cancelCommands.size).toBe(1)
    expect(fake.cancelled).toEqual([out.externalRef])
    expect((await a.cancelShipment('00000000-0000-4000-9000-00000000ffff', 'anul-2')).kind).toBe('TRWALY')
    expect((await make(fake, {}).cancelShipment(out.externalRef, 'anul-3')).kind).toBe('TRWALY')
  })

  it('zachowuje starą etykietę przy komendzie SUCCESS bez potwierdzenia anulowania', async () => {
    const fake = fakeNow()
    fake.carrierForNew = 'INPOST'
    fake.cancelWithoutConfirmation = true
    const a = make(fake)
    const out = await a.createShipment(req(), REF)
    if (out.kind !== 'OK' || !out.externalRef) throw new Error('brak przesyłki')
    for (let i = 0; i < 2; i++) expect((await a.cancelShipment(out.externalRef, 'anul-1')).kind).toBe('PRZEJSCIOWY')
    expect(fake.cancelCommands.size).toBe(1)
    expect(fake.cancelled).toHaveLength(0)
  })

  it('odmawia anulowania usługi z carrierId ALLEGRO bez wysyłania komendy', async () => {
    const fake = fakeNow()
    const a = make(fake)
    const out = await a.createShipment(req(), REF)
    if (out.kind !== 'OK' || !out.externalRef) throw new Error('brak przesyłki')
    expect((await a.cancelShipment(out.externalRef, 'anul-1')).kind).toBe('TRWALY')
    expect(fake.cancelCommands.size).toBe(0)
  })
})

describe('odbiorcaAllegro', () => {
  it('nadpisuje tylko podane pola, punkt odbioru zostaje', () => {
    expect(odbiorcaAllegro({ name: 'A', point: 'P1', email: 'x@example.invalid' }, { ...recipient, numerDomu: '5', numerLokalu: '3', ulica: 'Długa' })).toEqual({
      name: 'Odbiorca Poprawiony',
      point: 'P1',
      email: 'x@example.invalid',
      street: 'Długa 5/3',
      postalCode: '60-001',
      city: 'Poznań',
      countryCode: 'PL',
      phone: '600100200',
    })
  })
})

describe('telefon z prefiksem kraju (Allegro od 01.10.2026)', () => {
  it('komenda na atrapie: telefon odbiorcy z karty i nadawcy z propozycji z prefiksem +48', async () => {
    const fake = fakeNow()
    const out = await make(fake).createShipment(req({ recipient: { ...recipient, telefon: '600 100 200' } }), REF)
    expect(out.kind).toBe('OK')
    const cmd = fake.createCommands.get(commandIdUtworzenia(REF, 1))!
    expect((cmd.input['receiver'] as Record<string, unknown>)['phone']).toBe('+48600100200')
    expect((cmd.input['sender'] as Record<string, unknown>)['phone']).toBe('+48600100200')
  })

  it('numer zagraniczny odbiorcy zostaje ze swoim prefiksem', async () => {
    const fake = fakeNow()
    expect((await make(fake).createShipment(req({ recipient: { ...recipient, telefon: '+49 151 12345678' } }), REF)).kind).toBe('OK')
    expect((fake.createCommands.get(commandIdUtworzenia(REF, 1))!.input['receiver'] as Record<string, unknown>)['phone']).toBe('+4915112345678')
  })

  it('telefon odbiorcy bez prefiksu i nie polski albo śmieci: TRWALY z polem do poprawy, bez komendy, bez numeru w komunikacie', async () => {
    for (const telefon of ['015112345678', 'tel. 600100200', 'abc']) {
      const fake = fakeNow()
      const out = await make(fake).createShipment(req({ recipient: { ...recipient, telefon } }), REF)
      expect(out.kind, telefon).toBe('TRWALY')
      if (out.kind === 'TRWALY') {
        expect(out.message).toContain('telefon odbiorcy')
        expect(out.message).not.toContain('600100200')
        expect(out.message).not.toContain('015112345678')
      }
      expect(fake.createCommands.size).toBe(0)
    }
  })

  it('telefon nadawcy z propozycji bez prefiksu i nieczytelny: TRWALY „telefon nadawcy”, bez komendy', async () => {
    const fake = fakeNow()
    const pr = deliveryProposal(ORDER)
    const si = pr['suggestedInput'] as Record<string, unknown>
    si['sender'] = { ...(si['sender'] as Record<string, unknown>), phone: '12 34' }
    fake.wys.proposals.set(ORDER, pr)
    const out = await make(fake).createShipment(req(), REF)
    expect(out.kind).toBe('TRWALY')
    if (out.kind === 'TRWALY') expect(out.message).toContain('telefon nadawcy')
    expect(fake.createCommands.size).toBe(0)
  })

  it('odbiorca z CZ bez prefiksu = TRWALY bez komendy; z +420 = OK z prefiksem czeskim', async () => {
    const zly = fakeNow()
    const out = await make(zly).createShipment(req({ recipient: { ...recipient, kraj: 'CZ', telefon: '601 123 456' } }), REF)
    expect(out.kind).toBe('TRWALY')
    if (out.kind === 'TRWALY') {
      expect(out.message).toContain('telefon odbiorcy')
      expect(out.message).not.toContain('601')
    }
    expect(zly.createCommands.size).toBe(0)
    const dobry = fakeNow()
    expect((await make(dobry).createShipment(req({ recipient: { ...recipient, kraj: 'CZ', telefon: '+420 601 123 456' } }), REF)).kind).toBe('OK')
    expect((dobry.createCommands.get(commandIdUtworzenia(REF, 1))!.input['receiver'] as Record<string, unknown>)['phone']).toBe('+420601123456')
  })

  it('atrapa odrzuca (422) obecny telefon bez „+” — komenda z surowym numerem nie przechodzi', async () => {
    const fake = fakeNow()
    const r = await fake.fetch(`${API}/shipment-management/shipments/create-commands`, {
      method: 'POST',
      headers: { authorization: `Bearer ${fake.base.issuePair().access}`, 'content-type': 'application/vnd.allegro.public.v1+json' },
      body: JSON.stringify({ commandId: '00000000-0000-4000-8000-0000000000aa', input: { sender: { phone: '+48600100200' }, receiver: { phone: '600100200' }, packages: [] } }),
    })
    expect(r.status).toBe(422)
    const ok = await fake.fetch(`${API}/shipment-management/shipments/create-commands`, {
      method: 'POST',
      headers: { authorization: `Bearer ${fake.base.issuePair().access}`, 'content-type': 'application/vnd.allegro.public.v1+json' },
      body: JSON.stringify({ commandId: '00000000-0000-4000-8000-0000000000ab', input: { sender: { phone: '+48600100200' }, receiver: { phone: '+48600100200' }, packages: [] } }),
    })
    expect(ok.status).toBe(201)
  })

  it('telefonyAllegro: brak telefonu zostaje bez zmian, liczba jako numer, inne pola nietknięte', () => {
    expect(telefonyAllegro({ sender: { name: 'A' }, receiver: { phone: '', point: 'P' } })).toEqual({ input: { sender: { name: 'A' }, receiver: { phone: '', point: 'P' } } })
    expect(telefonyAllegro({ sender: { phone: 600100200 }, receiver: { phone: '+48 600 100 200' }, packages: [] })).toEqual({ input: { sender: { phone: '+48600100200' }, receiver: { phone: '+48600100200' }, packages: [] } })
    expect(telefonyAllegro({ receiver: { phone: { x: 1 } } })).toHaveProperty('blad')
  })
})

/** Pola śledzenia sprzed osi statusów (stan, status, opis); pola osi sprawdzane osobno. */
const rdzen = (t: { stan: unknown; status: unknown; opis?: unknown }) => ({ stan: t.stan, status: t.status, opis: t.opis })

describe('śledzenie przesyłki Wysyłam z Allegro (shipment.track)', () => {
  const WAYBILL = 'AL000111222PL'
  const st = (code: string, occurredAt: string, description?: string) => ({ code, occurredAt, ...(description ? { description } : {}) })

  async function utworzona(fake: FakeAllegroZapis, config?: Record<string, unknown>) {
    const a = make(fake)
    const out = await a.createShipment(req(), REF)
    if (out.kind !== 'OK' || !out.externalRef) throw new Error('brak przesyłki')
    return { a: config ? make(fake, config) : a, id: out.externalRef }
  }

  it('manifest: shipment.track i doręczenie (host pyta dalej po „Wysłane”); podgląd allegro.wysylam.v1 bez śledzenia', () => {
    const a = make(fakeNow())
    expect(hasShipmentTracker(a)).toBe(true)
    expect(a.manifest.capabilities).toContain('shipment.track')
    expect(a.manifest.trackReportsDelivered).toBe(true)
    expect(defaultRegistry().get(ALLEGRO_WYSYLAM_KEY)!.manifest.capabilities).not.toContain('shipment.track')
  })

  it('w drodze: GET przesyłki, potem historia u przewoźnika z pola carrier; PRZEKAZANA z polskim opisem; zero zapisów', async () => {
    const fake = fakeNow()
    const { a, id } = await utworzona(fake)
    fake.wys.tracking.set(`ALLEGRO:${WAYBILL}`, [st('PENDING', '2026-11-20T08:00:00Z'), st('IN_TRANSIT', '2026-11-20T15:00:00Z')])
    const przed = fake.writes().length
    expect(rdzen(await a.trackShipment(id))).toEqual({ stan: 'PRZEKAZANA', status: 'IN_TRANSIT', opis: 'W drodze' })
    expect(fake.writes().length).toBe(przed)
    expect(fake.requests.slice(-2)).toEqual([`GET /shipment-management/shipments/${id}`, `GET /order/carriers/ALLEGRO/tracking?waybill=${WAYBILL}`])
    // pola osi statusów (czytane tylko przy włączonym „Śledź paczki aż do doręczenia”)
    expect(await a.trackShipment(id)).toMatchObject({ stanDrogi: 'PRZEKAZANA', kod: 'IN_TRANSIT', przekazanaO: '2026-11-20T15:00:00Z' })
  })

  it('bez wyłącznika nadawania śledzenie działa (sam odczyt paczek już nadanych)', async () => {
    const fake = fakeNow()
    const { a, id } = await utworzona(fake, {})
    fake.wys.tracking.set(`ALLEGRO:${WAYBILL}`, [st('IN_TRANSIT', '2026-11-20T15:00:00Z')])
    expect((await a.trackShipment(id)).stan).toBe('PRZEKAZANA')
  })

  it('doręczona: DORECZONA; kolejność tablicy bez znaczenia (najnowszy wpis wg occurredAt); opis Allegro nie wychodzi', async () => {
    const fake = fakeNow()
    const { a, id } = await utworzona(fake)
    fake.wys.tracking.set(`ALLEGRO:${WAYBILL}`, [st('DELIVERED', '2026-11-21T10:00:00Z', PII_SENTINELS[0]), st('IN_TRANSIT', '2026-11-20T15:00:00Z'), st('PENDING', '2026-11-20T08:00:00Z')])
    const t = await a.trackShipment(id)
    expect(rdzen(t)).toEqual({ stan: 'DORECZONA', status: 'DELIVERED', opis: 'Doręczona' })
    expect(t).toMatchObject({ stanDrogi: 'DORECZONA', kod: 'DELIVERED', czas: '2026-11-21T10:00:00Z' })
    for (const s of PII_SENTINELS) expect(JSON.stringify(t)).not.toContain(s)
  })

  it('samo PENDING, pusta historia i trackingDetails null (numer nieznany) = PRZED_NADANIEM', async () => {
    const fake = fakeNow()
    const { a, id } = await utworzona(fake)
    expect(rdzen(await a.trackShipment(id))).toEqual({ stan: 'PRZED_NADANIEM', status: null, opis: null })
    fake.wys.tracking.set(`ALLEGRO:${WAYBILL}`, [])
    expect(rdzen(await a.trackShipment(id))).toEqual({ stan: 'PRZED_NADANIEM', status: null, opis: null })
    fake.wys.tracking.set(`ALLEGRO:${WAYBILL}`, [st('PENDING', '2026-11-20T08:00:00Z')])
    expect(rdzen(await a.trackShipment(id))).toEqual({ stan: 'PRZED_NADANIEM', status: 'PENDING', opis: 'Przygotowana, czeka na nadanie' })
  })

  it('brak numeru nadania: PRZED_NADANIEM bez pytania o historię', async () => {
    const fake = fakeNow()
    fake.waybillForNew = null
    const { a, id } = await utworzona(fake)
    expect(rdzen(await a.trackShipment(id))).toEqual({ stan: 'PRZED_NADANIEM', status: null, opis: null })
    expect(fake.requests.some((r) => r.includes('/tracking'))).toBe(false)
  })

  it('nieznany kod, ISSUE i RETURNED bez wcześniejszego „w drodze” = NIEZNANY; zły kod nie trafia do statusu', async () => {
    const fake = fakeNow()
    const { a, id } = await utworzona(fake)
    fake.wys.tracking.set(`ALLEGRO:${WAYBILL}`, [st('PENDING', '2026-11-20T08:00:00Z'), st('NOWY_KOD', '2026-11-20T09:00:00Z')])
    expect(rdzen(await a.trackShipment(id))).toEqual({ stan: 'NIEZNANY', status: 'NOWY_KOD', opis: null })
    fake.wys.tracking.set(`ALLEGRO:${WAYBILL}`, [st('ISSUE', '2026-11-20T09:00:00Z')])
    expect((await a.trackShipment(id)).stan).toBe('NIEZNANY')
    fake.wys.tracking.set(`ALLEGRO:${WAYBILL}`, [st('RETURNED', '2026-11-20T09:00:00Z')])
    expect((await a.trackShipment(id)).stan).toBe('NIEZNANY')
    fake.wys.tracking.set(`ALLEGRO:${WAYBILL}`, [st('IN_TRANSIT', '2026-11-20T09:00:00Z'), st(PII_SENTINELS[1]!, '2026-11-20T10:00:00Z')])
    expect(rdzen(await a.trackShipment(id))).toEqual({ stan: 'PRZEKAZANA', status: null, opis: null })
  })

  it('ISSUE po „w drodze” = PRZEKAZANA (przewoźnik miał paczkę), status = najnowszy kod', async () => {
    const fake = fakeNow()
    const { a, id } = await utworzona(fake)
    fake.wys.tracking.set(`ALLEGRO:${WAYBILL}`, [st('IN_TRANSIT', '2026-11-20T09:00:00Z'), st('ISSUE', '2026-11-21T09:00:00Z')])
    expect(rdzen(await a.trackShipment(id))).toEqual({ stan: 'PRZEKAZANA', status: 'ISSUE', opis: 'Problem z przesyłką' })
  })

  it('5xx = PRZEJSCIOWY, 4xx = TRWALY, 403 = PRZEJSCIOWY bez klasy błędu konta, odpowiedź bez waybills = TRWALY', async () => {
    const fake = fakeNow()
    const { a, id } = await utworzona(fake)
    fake.wys.trackingFailures.push({ status: 503 })
    await expect(a.trackShipment(id)).rejects.toMatchObject({ kind: 'PRZEJSCIOWY' })
    fake.wys.trackingFailures.push({ status: 400 })
    await expect(a.trackShipment(id)).rejects.toMatchObject({ kind: 'TRWALY', message: expect.stringContaining('HTTP 400') })
    fake.wys.trackingFailures.push({ status: 403 })
    const e403 = await a.trackShipment(id).catch((e: unknown) => e)
    expect(e403).toMatchObject({ kind: 'PRZEJSCIOWY' })
    expect(klasaBledu(e403 as Error)).toBeNull()
    fake.wys.trackingFailures.push({ status: 200, body: { carrierId: 'ALLEGRO' } })
    await expect(a.trackShipment(id)).rejects.toMatchObject({ kind: 'TRWALY', message: expect.stringContaining('waybills') })
  })

  it('przesyłka nieznana (404), anulowana albo bez przewoźnika: TRWALY bez pytania o historię', async () => {
    const fake = fakeNow()
    const { a, id } = await utworzona(fake)
    await expect(a.trackShipment('00000000-0000-4000-9000-00000000ffff')).rejects.toMatchObject({ kind: 'TRWALY', message: expect.stringContaining('404') })
    fake.wys.shipments.get(id)!['carrier'] = null
    await expect(a.trackShipment(id)).rejects.toMatchObject({ kind: 'TRWALY', message: expect.stringContaining('carrier') })
    fake.wys.shipments.get(id)!['carrier'] = '../x'
    await expect(a.trackShipment(id)).rejects.toMatchObject({ kind: 'TRWALY' })
    fake.wys.shipments.get(id)!['carrier'] = 'ALLEGRO'
    fake.wys.shipments.get(id)!['canceledDate'] = '2026-11-20T10:00:00Z'
    await expect(a.trackShipment(id)).rejects.toMatchObject({ kind: 'TRWALY', message: expect.stringContaining('anulowana') })
    expect(fake.requests.some((r) => r.includes('/tracking'))).toBe(false)
    await expect(a.trackShipment('../org')).rejects.toMatchObject({ kind: 'TRWALY' })
  })

  it('przewoźnik z pola carrier trafia do ścieżki (dokumentacja: {carrierId} = carrier przesyłki)', async () => {
    const fake = fakeNow()
    const { a, id } = await utworzona(fake)
    fake.wys.shipments.get(id)!['carrier'] = 'INPOST'
    fake.wys.tracking.set(`INPOST:${WAYBILL}`, [st('AVAILABLE_FOR_PICKUP', '2026-11-20T09:00:00Z')])
    expect(rdzen(await a.trackShipment(id))).toEqual({ stan: 'PRZEKAZANA', status: 'AVAILABLE_FOR_PICKUP', opis: 'Czeka w punkcie odbioru' })
  })
})

describe('stanAllegro', () => {
  it('mapowanie każdego kodu z dokumentacji', () => {
    const jeden = (code: string) => stanAllegro([{ code, occurredAt: '2026-11-20T09:00:00Z' }]).stan
    expect(jeden('PENDING')).toBe('PRZED_NADANIEM')
    for (const k of ['IN_TRANSIT', 'RELEASED_FOR_DELIVERY', 'AVAILABLE_FOR_PICKUP', 'NOTICE_LEFT']) expect(jeden(k), k).toBe('PRZEKAZANA')
    expect(jeden('DELIVERED')).toBe('DORECZONA')
    for (const k of ['ISSUE', 'RETURNED', 'COS_NOWEGO']) expect(jeden(k), k).toBe('NIEZNANY')
  })

  it('śmieci na wejściu: brak tablicy = PRZED_NADANIEM, wpis bez kodu = NIEZNANY, remis czasu = późniejszy w tablicy', () => {
    expect(stanAllegro(null)).toEqual({ stan: 'PRZED_NADANIEM', status: null, opis: null })
    expect(stanAllegro([{ occurredAt: 'x' }])).toEqual({ stan: 'NIEZNANY', status: null, opis: null })
    expect(stanAllegro([{ code: 'PENDING', occurredAt: '2026-11-20T09:00:00Z' }, { code: 'IN_TRANSIT', occurredAt: '2026-11-20T09:00:00Z' }]).status).toBe('IN_TRANSIT')
  })
})


describe('kartony Allegro: konfiguracja i numery', () => {
  it('PDF A6, opis z numerem Kompletora i źródła', async () => {
    const fake = fakeNow()
    const a = make(fake, { zapisWlaczony: true, formatEtykiety: 'PDF' })
    const out = await a.createShipment(req({ kompletorNo: 123, orderNumber: 'ALLEGRO-98765432109876543210' }), REF)
    expect(out.kind).toBe('OK')
    const input = fake.createCommands.get(commandIdUtworzenia(REF, 1))!.input
    expect(input.labelFormat).toBe('PDF')
    expect(input.referenceNumber).toBe('K123 / ALLEGRO-98765')
    expect(input.packages).toEqual([expect.objectContaining({ textOnLabel: input.referenceNumber })])
    if (out.kind !== 'OK' || !out.externalRef) throw new Error('brak przesyłki')
    expect((await a.getLabel(out.externalRef, 'PDF')).contentType).toBe('application/pdf')
  })

  it('rachunek do COD pochodzi wyłącznie z konfiguracji', async () => {
    const fake = fakeNow()
    fake.wys.proposals.set(ORDER, propozycjaPobrania({ iban: true }))
    const a = make(fake, { zapisWlaczony: true, kontoPobran: TEST_IBAN })
    expect((await a.createShipment(req({ parcel: { ...parcel, codAmount: 59.9 } }), REF)).kind).toBe('OK')
    expect(fake.createCommands.get(commandIdUtworzenia(REF, 1))!.input.cashOnDelivery).toEqual({ amount: '59.90', currency: 'PLN', ownerName: 'Sprzedawca Fikcyjny', iban: TEST_IBAN })
  })

  it('COD bez konta w konfiguracji: odmowa przed POST; przedpłata nie wymaga konta', async () => {
    const fake = fakeNow()
    const a = make(fake, { zapisWlaczony: true })
    fake.wys.proposals.set(ORDER, propozycjaPobrania({ iban: true }))
    expect(await a.createShipment(req({ parcel: { ...parcel, codAmount: 59.9 } }), REF)).toMatchObject({ kind: 'TRWALY', message: expect.stringContaining('kontoPobran') })
    expect(fake.createCommands.size).toBe(0)
    fake.wys.proposals.set(ORDER, deliveryProposal(ORDER))
    expect((await a.createShipment(req(), REF)).kind).toBe('OK')
    expect(fake.createCommands.get(commandIdUtworzenia(REF, 1))!.input).not.toHaveProperty('cashOnDelivery')
  })

  it('wielopaczka nadawana z Polski: zrozumiała odmowa, bez POST i bez dzielenia nadań', async () => {
    const fake = fakeNow()
    expect(await make(fake).createShipment(req({ additionalParcels: [{ ...parcel }] }), REF)).toMatchObject({ kind: 'TRWALY', message: expect.stringContaining('z Polski') })
    expect(fake.createCommands.size).toBe(0)
  })

  it('wspierana wielopaczka DPD z Czech: jeden POST, osobne wymiary, pobranie raz', async () => {
    const fake = fakeNow()
    const body = propozycjaPobrania({ nadanie: 'CZ' })
    const input = body.suggestedInput as Record<string, unknown>
    input.sender = { ...input.sender as object, countryCode: 'CZ', phone: '+420777123456' }
    input.deliveryMethodId = '1c0e7023-76d8-4fd0-b5bf-de8eb3fec6ac'
    fake.wys.proposals.set(ORDER, body)
    const out = await make(fake).createShipment(req({ parcel: { ...parcel, codAmount: 59.9 }, additionalParcels: [{ ...parcel, sideXCm: 15, weightKg: 2, codAmount: null }] }), REF)
    expect(out.kind).toBe('OK')
    expect(fake.createCommands.size).toBe(1)
    const wyslane = fake.createCommands.get(commandIdUtworzenia(REF, 1))!.input
    expect(wyslane.packages).toHaveLength(2)
    expect(wyslane.packages).toEqual([expect.objectContaining({ weight: { value: 1, unit: 'KILOGRAMS' } }), expect.objectContaining({ weight: { value: 2, unit: 'KILOGRAMS' } })])
    expect(wyslane.cashOnDelivery).toMatchObject({ amount: '59.90' })
    expect((wyslane.packages as Record<string, unknown>[]).every((p) => !('cashOnDelivery' in p))).toBe(true)
  })

  it('niższy limit wagi metody pozostaje wiążący dla pojedynczej paczki', async () => {
    const fake = fakeNow()
    expect(await make(fake).createShipment(req({ parcel: { ...parcel, weightKg: 26 } }), REF)).toMatchObject({ kind: 'TRWALY', message: expect.stringContaining('25 kg') })
    expect(fake.createCommands.size).toBe(0)
  })

  it.each([
    [{ ...parcel, weightKg: 26 }, 'wagi'],
    [{ ...parcel, sideXCm: 100 }, 'wymiarów'],
  ])('wspierana wielopaczka: waliduje drugi karton przed POST (%s)', async (dodatkowa, pole) => {
    const fake = fakeNow()
    const body = deliveryProposal(ORDER, [defaultOption({ originCountry: 'CZ' })])
    const input = body.suggestedInput as Record<string, unknown>
    input.sender = { ...input.sender as object, countryCode: 'CZ', phone: '+420777123456' }
    input.deliveryMethodId = '1c0e7023-76d8-4fd0-b5bf-de8eb3fec6ac'
    fake.wys.proposals.set(ORDER, body)
    const out = await make(fake).createShipment(req({ additionalParcels: [dodatkowa] }), REF)
    expect(out).toMatchObject({ kind: 'TRWALY', message: expect.stringMatching(new RegExp(`Paczka 2.*limit ${pole}`)) })
    expect(fake.createCommands.size).toBe(0)
  })

  it('zachowuje kolejność kartonów z packages, także przy pustym numerze i powtórkach', async () => {
    const fake = fakeNow()
    const a = make(fake)
    const out = await a.createShipment(req(), REF)
    if (out.kind !== 'OK' || !out.externalRef) throw new Error('brak przesyłki')
    fake.wys.shipments.get(out.externalRef)!.packages = [
      { waybill: 'AL000111222PL' },
      { transportingInfo: [{ carrierId: 'INPOST', carrierWaybill: '610000000000000000000001' }, { carrierId: 'ALLEGRO', carrierWaybill: 'AL000111223PL' }] },
      { transportingInfo: [{ carrierId: 'ALLEGRO', carrierWaybill: '' }] },
      { waybill: 'AL000111222PL' },
    ]
    expect(await a.getTrackingNumbers(out.externalRef)).toEqual(['AL000111222PL', 'AL000111223PL', '', 'AL000111222PL'])
    expect(await a.getTrackingNumber(out.externalRef)).toBe('AL000111222PL')
  })
})
