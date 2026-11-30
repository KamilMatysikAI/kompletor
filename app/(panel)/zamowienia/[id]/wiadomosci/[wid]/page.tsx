// Treść jednej wiadomości do klienta wysłanej z karty zamówienia. Tylko z uprawnieniem `klienci.dane`: treść niesie
// dane klienta, więc odczyt odszyfrowuje ją lib/klienci/wiadomosc.ts i zostawia ślad w dzienniku podglądów.
import { notFound } from 'next/navigation'
import { Baner, Karta, NaglowekStrony, PrzyciskLink } from '@/app/ui'
import { ID_RE } from '@/lib/karta/bramka'
import { trescWiadomosci } from '@/lib/klienci/wiadomosc'
import { requirePermission } from '@/lib/panel/kontekst'
import { when } from '@/lib/panel/format'
import { OPIS_STANU, stanWiadomosci } from '@/lib/wiadomosci/lista'

export const metadata = { title: 'Wiadomość do klienta' }

type Props = { params: Promise<{ id: string; wid: string }> }

export default async function WiadomoscDoKlienta({ params }: Props) {
  const ctx = await requirePermission('klienci.dane')
  const { id, wid } = await params
  if (!ID_RE.test(id) || !ID_RE.test(wid)) notFound()
  const m = await ctx.db.orderMessage.findFirst({ where: { id: wid, orderId: id }, select: { createdAt: true, templateName: true, subject: true, recipient: true, state: true } })
  if (!m) notFound()
  const t = await trescWiadomosci(ctx.db, { orderId: id, messageId: wid, userId: ctx.user.id })
  return (
    <>
      <NaglowekStrony
        tytul="Wiadomość do klienta"
        podtytul={`${when(m.createdAt, new Date())} · ${m.templateName ? `szablon „${m.templateName}”` : 'własna treść'} · ${OPIS_STANU[stanWiadomosci(m.state, m.createdAt, new Date())] ?? m.state}${m.recipient ? ` · ${m.recipient}` : ''}`}
        akcje={
          <PrzyciskLink href={`/zamowienia/${id}#wiadomosci`} wariant="cichy">
            Wróć do zamówienia
          </PrzyciskLink>
        }
      />
      <Karta tytul={m.subject ?? '(temat usunięty)'} id="tresc">
        {t.stan === 'OK' ? (
          <pre className="snippet kz-wiad-tresc">{t.tresc}</pre>
        ) : t.stan === 'USUNIETE' ? (
          <Baner ton="info">Treść usunięta razem z danymi klienta (okres przechowywania).</Baner>
        ) : t.stan === 'BRAK_KLUCZA' ? (
          <Baner ton="ostrzezenie">Treść niedostępna: brak klucza szyfrowania danych klientów na tej instalacji.</Baner>
        ) : t.stan === 'BLAD_SZYFRU' ? (
          <Baner ton="ostrzezenie">Nie udało się odczytać treści (inny klucz szyfrowania).</Baner>
        ) : (
          <Baner ton="info">Treść niedostępna.</Baner>
        )}
      </Karta>
    </>
  )
}
