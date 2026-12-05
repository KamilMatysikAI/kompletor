// Blok „Faktura KSeF (podgląd, nic nie zostało wysłane)” w ekranie zamówienia. Tylko dla firm bez wFirmy
// (`settings.faktury.program = ksef`): status szkicu, sumy, problemy i przycisk „Przygotuj” (uprawnienie
// `zamowienia.anuluj_po_fakturze`, jedyne uprawnienie faktur). „Wyślij do KSeF” / „Ponów” (uprawnienie
// `zamowienia.faktury`, bramka wysyłki z lib/ksef/api/bramka.ts jako powód nieaktywnego przycisku), numer KSeF, błąd i PDF.
// Osoba prywatna przy wyłączonym „Konsumenci do KSeF”: „Wystaw fakturę” (numer z serii w Kompletorze, bez KSeF, bramka
// bez warunku środowiska) i „Pobierz PDF” po wystawieniu, jak dla faktury przyjętej w KSeF.
import { Odznaka } from '@/app/ui'
import type { Ton } from '@/lib/panel/statusy'
import { STATUS_KSEF_LABEL, podgladKsef, type StatusKsef } from '@/lib/ksef/szkice'
import { STATUSY_KSEF_WYSTAWIONE } from '@/lib/rdzen/dokument-sprzedazy'
import { money, when } from '@/lib/panel/format'
import type { PanelContext } from '@/lib/panel/kontekst'
import { PrzygotujKsef } from './przygotuj-ksef'
import { fakturyDoKorekty, opisDoKorekty } from '@/lib/ksef/do-korekty'
import { powodBrakuWysylki } from '@/lib/ksef/wysylka'
import { PonowDokument } from '../../faktury/przyciski'

export const TON_KSEF: Record<StatusKsef, Ton> = { ZLOZONA: 'info', ODLOZONA: 'sukces', POZA_KSEF: 'neutralny', BLAD_WALIDACJI: 'blad', WYSYLANA: 'info', WYSLANA: 'info', PRZYJETA: 'sukces', ODRZUCONA: 'blad', BLAD_WYSYLKI: 'blad', WYSTAWIONA_POZA_KSEF: 'sukces' }

export async function BlokFakturyKsef({ ctx, orderId }: { ctx: PanelContext; orderId: string }) {
  const p = await podgladKsef(ctx.db, orderId)
  if (!p) return null
  const z = p.zapisany
  const moze = ctx.permissions.has('zamowienia.anuluj_po_fakturze')
  const now = new Date()
  // „Wyślij do KSeF” tylko dla szkicu do wysyłki albo po błędzie/odrzuceniu; przyjęta nie ma czego ponawiać
  const wyslij = !!z && ['ZLOZONA', 'ODLOZONA', 'BLAD_WYSYLKI', 'ODRZUCONA', 'WYSLANA'].includes(z.status)
  // osoba prywatna poza KSeF: szkic czeka na wystawienie w Kompletorze (numer z serii, bez wysyłki do KSeF)
  const pozaKsef = z?.status === 'POZA_KSEF' || z?.status === 'WYSTAWIONA_POZA_KSEF'
  const wystaw = z?.status === 'POZA_KSEF'
  const powodWysylki = wyslij ? await powodBrakuWysylki(ctx.db, orderId) : wystaw ? await powodBrakuWysylki(ctx.db, orderId, process.env, { pozaKsef: true }) : null
  const brakUprawnienia = !ctx.permissions.has('zamowienia.faktury') ? 'Brak uprawnienia „Faktura na karcie zamówienia”' : null
  const wystawiona = !!z && (STATUSY_KSEF_WYSTAWIONE as readonly string[]).includes(z.status)
  // szkic poza KSeF z problemami danych (brak nazwy albo adresu nabywcy itp.): wystawienie i tak odmówi, więc przycisk
  // od razu nieaktywny z powodem (po poprawie danych „Przygotuj ponownie” zdejmuje problemy)
  const powodProblemow = wystaw && z && z.problemy.length ? `Uzupełnij dane do faktury i przygotuj ją ponownie: ${z.problemy.map((x) => x.tekst).join(' ')}` : null
  // faktura do korekty: po wystawieniu doszedł brak z rozliczeniem albo zamówienie anulowano
  const doKorekty = z?.numer && wystawiona ? (await fakturyDoKorekty(ctx.db, { ids: [z.id] }))[0] ?? null : null
  const tytul = pozaKsef ? (z?.numer ? 'Faktura (poza KSeF)' : 'Faktura poza KSeF: szkic, nic nie zostało wystawione') : z?.numer ? 'Faktura KSeF' : 'Faktura KSeF: szkic, nic nie zostało wysłane'
  return (
    <div className="kz-przesylka" role="group" aria-labelledby="h-ksef">
      <h3 id="h-ksef">{tytul}</h3>
      {p.nieDotyczy ? (
        <p className="muted small">Nie dotyczy. {p.nieDotyczy}</p>
      ) : z ? (
        <>
          <dl className="dl">
            <dt>Status</dt>
            <dd>
              <Odznaka ton={TON_KSEF[z.status]}>{STATUS_KSEF_LABEL[z.status]}</Odznaka>
            </dd>
            <dt>Numer</dt>
            <dd>{z.numer ?? <span className="muted">{pozaKsef ? 'szkic, numer dopiero przy wystawieniu' : 'szkic, numer dopiero przy wysyłce'}</span>}</dd>
            <dt>Brutto</dt>
            <dd className="num">{money(z.bruttoGr / 100)}</dd>
            <dt>Netto</dt>
            <dd className="num">{money(z.nettoGr / 100)}</dd>
            {/* faktura poza KSeF wystawiona: liczy się data wystawienia, nie schemat ani chwila przygotowania szkicu */}
            {z.status === 'WYSTAWIONA_POZA_KSEF' && z.dataWystawienia ? (
              <>
                <dt>Data wystawienia</dt>
                <dd>{z.dataWystawienia.split('-').reverse().join('.')}</dd>
              </>
            ) : (
              <>
                {z.walidacja && (
                  <>
                    <dt>Schemat FA(3)</dt>
                    <dd className="small">{z.walidacja}</dd>
                  </>
                )}
                <dt>Przygotowano</dt>
                <dd>{when(z.przygotowano, now)}</dd>
              </>
            )}
            {z.ksefNumer && (
              <>
                <dt>Numer KSeF</dt>
                <dd className="mono">{z.ksefNumer}</dd>
              </>
            )}
            {z.srodowisko && (
              <>
                <dt>Środowisko</dt>
                <dd>{z.srodowisko === 'PROD' ? 'produkcyjne' : z.srodowisko === 'DEMO' ? 'przedprodukcyjne' : 'testowe'}{z.proby > 1 ? ` · próba ${z.proby}` : ''}</dd>
              </>
            )}
            {z.lastError && (
              <>
                <dt>Powód</dt>
                <dd className="small">{z.lastError}</dd>
              </>
            )}
          </dl>
          {doKorekty && (
            <div className="kz-poz-znaczniki kz-odstep-gora">
              <Odznaka ton="ostrzezenie" className="kz-zawijaj">
                Do korekty: {opisDoKorekty(doKorekty)}
              </Odznaka>
            </div>
          )}
          {z.problemy.length > 0 && (
            <div className="kz-poz-znaczniki kz-odstep-gora">
              {z.problemy.map((pr, i) => (
                <Odznaka key={i} ton="blad" className="kz-zawijaj">
                  {pr.tekst}
                </Odznaka>
              ))}
            </div>
          )}
        </>
      ) : (
        <p className="muted small">Jeszcze nie przygotowano.</p>
      )}
      {/* div, nie p: przycisk „Przygotuj” ma własny div (błąd hydracji „div w p”) */}
      <div className="pl-akcje-wiersza">
        {moze && !p.nieDotyczy && !z?.numer && <PrzygotujKsef orderId={orderId} ponownie={!!z} zablokowany={!!z?.numer} />}
        {z && !p.nieDotyczy && wyslij && (
          <PonowDokument klucz={`k:${z.id}`} etykieta={z.numer ? 'Ponów wysyłkę' : 'Wyślij do KSeF'} powodWylaczenia={brakUprawnienia ?? powodWysylki} />
        )}
        {z && !p.nieDotyczy && wystaw && <PonowDokument klucz={`k:${z.id}`} etykieta="Wystaw fakturę" powodWylaczenia={brakUprawnienia ?? powodWysylki ?? powodProblemow} />}
        {wystawiona && ctx.permissions.has('zamowienia.faktury') && ctx.permissions.has('klienci.dane') && (
          <a className="btn small" href={`/api/faktury/pdf?d=${z!.id}`} target="_blank" rel="noopener">
            Pobierz PDF
          </a>
        )}
      </div>
    </div>
  )
}
