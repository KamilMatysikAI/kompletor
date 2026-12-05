'use server'
// Ustawienia → Komunikacja i poczta → Produkty cyfrowe: zapis włącznika modułu, ważności linku i limitu pobrań.
// Tylko z uprawnieniem `ustawienia`; walidacja `walidujUstawieniaCyfrowe`, zapis `zapiszUstawieniaCyfrowe` pod blokadą
// wiersza firmy, wpis w historii zmian (AuditLog). Wynik jako toast z adresu (kod, nie dowolny tekst poza walidacją).
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { ALERT_ZNAK_WODNY, ustawieniaFirmy } from '@/lib/cyfrowe/dostarczenia'
import { walidujUstawieniaCyfrowe, zapiszUstawieniaCyfrowe } from '@/lib/cyfrowe/ustawienia'
import { requirePermission } from '@/lib/panel/kontekst'

const PATH = '/ustawienia/produkty-cyfrowe'

export async function zapiszProduktyCyfrowe(form: FormData): Promise<void> {
  const ctx = await requirePermission('ustawienia')
  const w = walidujUstawieniaCyfrowe({ wlaczone: form.get('wlaczone') ?? undefined, waznoscDni: form.get('waznoscDni') ?? undefined, limitPobran: form.get('limitPobran') ?? undefined, znakWodny: form.get('znakWodny') ?? undefined })
  let q: Record<string, string>
  if (!w.ok) q = { blad: w.bledy.join(' ') }
  else {
    try {
      const organizationId = ctx.organization.organizationId
      const zmiana = await ctx.db.$transaction(async (tx) => {
        const przed = await ustawieniaFirmy(tx)
        if (przed.wlaczone === w.wartosc.wlaczone && przed.waznoscDni === w.wartosc.waznoscDni && przed.limitPobran === w.wartosc.limitPobran && przed.znakWodny === w.wartosc.znakWodny) return false
        // data włączenia ustawia zapis (przejście wyłączony → włączony), formularz jej nie niesie
        const po = await zapiszUstawieniaCyfrowe(tx, organizationId, w.wartosc)
        const doHistorii = (u: typeof po) => ({ ...u, wlaczoneOd: u.wlaczoneOd?.toISOString() ?? null })
        await tx.auditLog.create({ data: { entity: 'Organization', entityId: organizationId, actorId: ctx.user.id, before: { produktyCyfrowe: doHistorii(przed) }, after: { produktyCyfrowe: doHistorii(po) } } })
        // znak wyłączony: „plik idzie bez znaku wodnego” przestaje być sprawą do załatwienia; klucz deduplikacji
        // czyszczony, żeby po ponownym włączeniu kolejne nieudane oznaczenie mogło założyć alert od nowa
        if (przed.znakWodny && !po.znakWodny) await tx.alert.updateMany({ where: { organizationId, kind: ALERT_ZNAK_WODNY, closedAt: null }, data: { closedAt: new Date(), dedupeKey: null } })
        return true
      })
      q = { zapisano: zmiana ? '1' : 'bez-zmian' }
    } catch {
      q = { blad: 'Nie udało się zapisać — spróbuj ponownie' }
    }
  }
  revalidatePath(PATH)
  redirect(`${PATH}?${new URLSearchParams(q)}`)
}
