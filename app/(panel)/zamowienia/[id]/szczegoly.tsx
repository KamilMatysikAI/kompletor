import Link from 'next/link'
import { Sekcja } from '@/app/ui'
import { NumerZamowienia } from '../_lista/numer'
import type { DaneKarty } from '@/lib/karta/dane'
import { CHANNEL_LABEL, when } from '@/lib/panel/format'

export function Szczegoly({ d }: { d: DaneKarty }) {
  const { o } = d
  const now = new Date()
  const liczbaPaczek = d.paczki.length
  return (
    <Sekcja id="szczegoly" tytul="Informacje o zamówieniu">
      <dl className="dl">
        <dt>Kanał</dt>
        <dd>
          {d.nazwaKonta}
          {d.nazwaKonta !== CHANNEL_LABEL[o.channel] ? <span className="muted"> ({CHANNEL_LABEL[o.channel]})</span> : null}
        </dd>
        <dt>{o.channel === 'WOO' ? 'Numer w sklepie' : 'Numer w źródle'}</dt>
        <dd>
          <NumerZamowienia numer={o.channelNumber ?? o.externalId} />{' '}
          {d.linkKanalu && (
            <a href={d.linkKanalu} target="_blank" rel="noopener noreferrer">Otwórz w kanale</a>
          )}
        </dd>
        {/* numer BL jest raz, małą linią pod tytułem karty (naglowek.tsx) */}
        {liczbaPaczek > 1 && (
          <>
            <dt>Paczka</dt>
            <dd>
              {o.packageNo} z {liczbaPaczek}
              {d.paczki
                .filter((p) => !p.biezaca)
                .map((p) => (
                  <span key={p.id}>
                    , <Link href={`/zamowienia/${p.id}`}>paczka {p.packageNo}</Link>
                  </span>
                ))}
            </dd>
          </>
        )}
        <dt>Złożone</dt>
        <dd>{when(o.createdAtChannel, now)}</dd>
        <dt>W statusie od</dt>
        <dd>{when(d.wStatusieOd, now)}</dd>
        {d.ostatniaZmiana && (
          <>
            <dt>Ostatnia zmiana</dt>
            <dd>{when(d.ostatniaZmiana, now)}</dd>
          </>
        )}
        {o.sourceLabel && (
          <>
            <dt>Źródło</dt>
            <dd>{o.sourceLabel}</dd>
          </>
        )}
      </dl>
    </Sekcja>
  )
}
