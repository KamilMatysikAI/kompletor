import { describe, expect, it } from 'vitest'
import { BladXml, bezElementow, drzewoOdpowiedzi, elementy, escXml, liscie, maFault, parsujXml, tekstCaly, XML_MAKS_GLEBOKOSC } from './xml'

describe('parsujXml', () => {
  it('odrzuca DOCTYPE i ENTITY (bez rozwijania encji)', () => {
    expect(() => parsujXml('<!DOCTYPE a [<!ENTITY e "xx">]><a>&e;</a>')).toThrow(BladXml)
    expect(() => parsujXml('<a><!ENTITY e SYSTEM "file:///etc/passwd"></a>')).toThrow(BladXml)
  })

  it('odpowiedź z DTD czytana jako pusta (brak pól, bez wyjątku)', () => {
    const d = drzewoOdpowiedzi('<!DOCTYPE r [<!ENTITY x SYSTEM "http://example.test/">]><r><id>&x;</id></r>')
    expect(d.dzieci).toEqual([])
    expect(liscie('<!DOCTYPE r><r><id>1</id></r>', 'id')).toEqual([])
  })

  it('limit rozmiaru wejścia', () => {
    expect(() => parsujXml(`<a>${'x'.repeat(100)}</a>`, { maksZnakow: 50 })).toThrow(/większy niż 50/)
  })

  it('limit głębokości zagnieżdżeń', () => {
    const n = XML_MAKS_GLEBOKOSC + 5
    expect(() => parsujXml('<a>'.repeat(n) + '</a>'.repeat(n))).toThrow(BladXml)
  })

  it('wartości zostają tekstem (zera na początku, wykładniki, true)', () => {
    const d = parsujXml('<r a="007"><n>000123</n><k>01e5</k><b>true</b><x>0x1F</x></r>')
    expect(liscie(d, 'n')[0]!.tekst).toBe('000123')
    expect(liscie(d, 'k')[0]!.tekst).toBe('01e5')
    expect(liscie(d, 'b')[0]!.tekst).toBe('true')
    expect(liscie(d, 'x')[0]!.tekst).toBe('0x1F')
    expect(elementy(d, 'r')[0]!.atrybuty['a']).toBe('007')
  })

  it('przedrostki zdejmowane domyślnie, zachowane na żądanie', () => {
    expect(liscie('<s:E xmlns:s="u"><s:B><ns1:id>5</ns1:id></s:B></s:E>', 'id').map((e) => e.tekst)).toEqual(['5'])
    expect(elementy(parsujXml('<f><g:id>1</g:id><id>2</id></f>', { przedrostki: true }), 'g:id').map((e) => e.tekst)).toEqual(['1'])
  })

  it('tekst w kolejności dokumentu z CDATA i elementami w środku', () => {
    const d = parsujXml('<t>a <b>x</b> <![CDATA[<c>]]> &amp; d</t>')
    expect(tekstCaly(elementy(d, 't')[0]!)).toBe('a x <c> & d')
  })

  it('elementy: bez wnętrza znalezionych i pominiętych; bezElementow kopiuje bez poddrzewa', () => {
    const xml = '<r><p><w>1</w><p><w>2</w></p></p><s><w>3</w></s><w>4</w></r>'
    expect(elementy(xml, 'p')).toHaveLength(1)
    expect(liscie(xml, 'w', 's').map((e) => e.tekst)).toEqual(['1', '2', '4'])
    expect(liscie(bezElementow(xml, 'p'), 'w').map((e) => e.tekst)).toEqual(['3', '4'])
  })

  it('Fault z dowolnym przedrostkiem', () => {
    expect(maFault('<soap:Envelope><soap:Body><soap:Fault><faultcode>x</faultcode></soap:Fault></soap:Body></soap:Envelope>')).toBe(true)
    expect(maFault('<r><FaultCode>1</FaultCode></r>')).toBe(false)
  })
})

describe('escXml', () => {
  it('ucieczka pięciu znaków i usunięcie znaków spoza XML 1.0', () => {
    expect(escXml(`a&b<c>d"e'f`)).toBe('a&amp;b&lt;c&gt;d&quot;e&apos;f')
    expect(escXml('x\u0001￾￿\uD800y\u{1F375}')).toBe('xy\u{1F375}')
    expect(escXml(12)).toBe('12')
    expect(escXml(true)).toBe('true')
  })
})
