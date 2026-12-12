import { describe, expect, it } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import { harmonogramZEnv } from './harmonogram'
import { handlers } from './zadania'

const trap = new Proxy({}, { get: (_t, prop) => { throw new Error(`dostęp do bazy: ${String(prop)}`) } }) as unknown as PrismaClient
const ctx = { organizationId: 'org-test', secrets: { env: { CIEN_LUSTRO_WFIRMY: '1' }, envFallback: false } }

describe('wycofane zadania wFirmy', () => {
  it.each(['rdzen-wfirma', 'cien-wz-wfirmy', 'wfirma-towar-odczyt'])('%s: istniejący wpis wygasa, harmonogram nie planuje nowego', async (kind) => {
    expect(harmonogramZEnv(ctx.secrets.env).some((h) => h.kind === kind)).toBe(false)
    await expect(handlers[kind]!(trap, null, ctx)).resolves.toBeUndefined()
  })
})
