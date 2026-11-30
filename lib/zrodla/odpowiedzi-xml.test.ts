// Odczyt odpowiedzi XML/SOAP przewoźników: encje i sekcje CDATA w polach (serwery Java i PHP owijają nimi tekst).
import { describe, expect, it } from 'vitest'
import { zdarzeniaZOdpowiedzi } from './dpd-sledzenie'
import { kodFaultu, wartosci, wynik } from './gls'
import { blad, pole, rekordy } from './orlenpaczka'
import { bledy, bloki, wartosc } from './pocztapolska'
import { prestaXml, xmlEscape } from './prestashop'

describe('GLS: wartości pól', () => {
  it('dekoduje encje w tekście (nazwa i ulica z „&”)', () => {
    const xml = '<ns1:resp><rname1>M&amp;M Sp. z o.o.</rname1><rstreet>Polna &#8222;A&#8221; &lt;2&gt;</rstreet></ns1:resp>'
    expect(wartosci(xml, 'rname1')).toEqual(['M&M Sp. z o.o.'])
    expect(wartosci(xml, 'rstreet')).toEqual(['Polna „A” <2>'])
  })

  it('czyta sekcję CDATA', () => {
    const xml = '<resp><rstreet><![CDATA[Długa 5 & <lok. 2>]]></rstreet><items>11</items><items><![CDATA[12]]></items></resp>'
    expect(wartosci(xml, 'rstreet')).toEqual(['Długa 5 & <lok. 2>'])
    expect(wartosci(xml, 'items')).toEqual(['11', '12'])
    expect(wynik('<return><![CDATA[sesja-123]]></return>', 'session')).toBe('sesja-123')
  })

  it('numery z zerami na początku zostają tekstem', () => {
    expect(wartosci('<r><number>000123456789</number><rzipcode>01-234</rzipcode></r>', 'number')).toEqual(['000123456789'])
    expect(wartosci('<r><rzipcode>00950</rzipcode></r>', 'rzipcode')).toEqual(['00950'])
  })

  it('Fault z kodem w CDATA', () => {
    expect(kodFaultu('<x:Fault><faultcode><![CDATA[SOAP-ENV:err_sess_expired]]></faultcode></x:Fault>')).toBe('err_sess_expired')
  })
})

describe('Orlen Paczka: pola i rekordy', () => {
  it('pole w CDATA', () => {
    expect(pole('<Resp><LabelData><![CDATA[QUJD]]></LabelData></Resp>', 'LabelData')).toBe('QUJD')
  })

  it('rekord z polem w CDATA', () => {
    const xml = '<diffgr:diffgram><NewDataSet><Table><Err>0</Err><ErrDes><![CDATA[OK & <dalej>]]></ErrDes><PackCode>00001234</PackCode></Table></NewDataSet></diffgr:diffgram>'
    expect(rekordy(xml)).toEqual([{ Err: '0', ErrDes: 'OK & <dalej>', PackCode: '00001234' }])
  })

  it('opis Faultu w CDATA', () => {
    expect(blad('<soap:Fault><faultcode>soap:Client</faultcode><faultstring><![CDATA[Zła koperta]]></faultstring></soap:Fault>')).toBe('Zła koperta')
  })
})

describe('Poczta Polska: wartości i błędy', () => {
  it('wartość w CDATA i atrybut z encją', () => {
    const xml = '<przesylka guid="AB&amp;12"><numerNadania><![CDATA[00659007734210000000]]></numerNadania></przesylka>'
    expect(wartosc(xml, 'numerNadania')).toBe('00659007734210000000')
    expect(wartosc(xml, 'guid')).toBe('AB&12')
  })

  it('błąd z opisem w CDATA', () => {
    const xml = '<retval><error><errorNumber>-1</errorNumber><errorDesc><![CDATA[Niepoprawny <kod> pocztowy]]></errorDesc></error></retval>'
    expect(bledy(xml)).toEqual([{ numer: -1, opis: 'Niepoprawny <kod> pocztowy', guid: null }])
  })

  it('bloki z CDATA zawierającym znacznik zamykający tej samej nazwy', () => {
    const xml = '<r><przesylka><opis><![CDATA[x</przesylka>y]]></opis><guid>G1</guid></przesylka><przesylka><guid>G2</guid></przesylka></r>'
    expect(bloki(xml, 'przesylka').map((b) => wartosc(b, 'guid'))).toEqual(['G1', 'G2'])
  })
})

describe('DPD InfoServices: zdarzenia', () => {
  it('opis zdarzenia w CDATA', () => {
    const xml =
      '<soap:Envelope><soap:Body><ns2:getEventsForWaybillV1Response><return><eventsList><businessCode>190101</businessCode>' +
      '<description><![CDATA[Przesyłka doręczona & odebrana]]></description><eventTime>2026-11-30 10:00:00</eventTime></eventsList></return>' +
      '</ns2:getEventsForWaybillV1Response></soap:Body></soap:Envelope>'
    expect(zdarzeniaZOdpowiedzi(xml)).toEqual([{ kod: '190101', opis: 'Przesyłka doręczona & odebrana', czas: '2026-11-30 10:00:00' }])
  })
})

describe('PrestaShop: znaki niedozwolone w XML 1.0', () => {
  it('usuwa U+FFFE, U+FFFF i osierocone surogaty, zostawia U+FFFD i znaki spoza BMP', () => {
    expect(xmlEscape('a￾b￿c\uD800d\uDC00e')).toBe('abcde')
    expect(xmlEscape('�\u{1F375}퟿')).toBe('�\u{1F375}퟿')
    expect(xmlEscape('x\u0000\u0008\u000By\tz')).toBe('xy\tz')
    expect(prestaXml('stock_available', [['quantity', '5￿']])).toContain('<quantity>5</quantity>')
  })
})
