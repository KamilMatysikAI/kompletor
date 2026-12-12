// @vitest-environment jsdom
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { NumerZamowienia } from './numer'

it('karta wyświetla i kopiuje oba pełne numery bez prefiksów', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const kontener = document.createElement('div')
  const root = createRoot(kontener)
  const uuid = '8a253250-f60c-11f1-b548-fb1bbe8355ec'
  try {
    act(() => root.render(h('div', null,
      h(NumerZamowienia, { numer: '201001' }),
      h(NumerZamowienia, { numer: uuid }),
    )))
    const przyciski = [...kontener.querySelectorAll('button')]
    expect(przyciski.map((p) => p.textContent)).toEqual(['201001', uuid])
    for (const przycisk of przyciski) {
      await act(async () => przycisk.click())
      expect(przycisk.textContent).toContain('Skopiowano')
    }
    expect(writeText.mock.calls).toEqual([['201001'], [uuid]])
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})
