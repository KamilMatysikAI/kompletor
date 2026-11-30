import { describe, expect, it } from 'vitest'
import { ostrzezenieCiasteczka } from './sesja-ciasteczko'

describe('ostrzeżenie: HTTPS bez ciasteczka Secure', () => {
  it('https od serwera przed panelem i ciasteczko bez Secure = ostrzeżenie z nazwą zmiennej; inaczej null', () => {
    expect(ostrzezenieCiasteczka('https', false)).toMatch(/KOMPLETOR_COOKIE_SECURE=true/)
    expect(ostrzezenieCiasteczka('https, http', false)).not.toBeNull()
    expect(ostrzezenieCiasteczka('HTTPS', false)).not.toBeNull()
    expect(ostrzezenieCiasteczka('https', true)).toBeNull()
    expect(ostrzezenieCiasteczka('http', false)).toBeNull()
    expect(ostrzezenieCiasteczka(null, false)).toBeNull()
  })
})
