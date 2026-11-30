// rząd kafli sprzedaży na Pulpicie (Zamówienia, Przychód brutto, Sprzedane sztuki, Aktywne oferty) ze zmianą
// wobec okresu odniesienia. Model liczy lib/panel/kafle-sprzedazy.ts (te same sumy co Raporty); tu sam widok i
// rozwijane ustawienie kafli (tylko z uprawnieniem `ustawienia`). Każdy kafel prowadzi do Raportów z tym samym zakresem.
import Link from 'next/link'
import { Przycisk } from '@/app/ui'
import { int } from '@/lib/panel/format'
import { type KafelSprzedazy, type KafleSprzedazy, ODNIESIENIA_KAFLI, OPIS_ODNIESIENIA_KAFLI, OPIS_ZAKRESU_KAFLI, ZAKRESY_KAFLI } from '@/lib/panel/kafle-sprzedazy'
import { kwotaZObcymi, obceZApi } from '@/lib/panel/sumy-walut'
import { zapiszKafleSprzedazy } from './akcje-kafli'

function procent(z: number): string {
  // jak w Raportach: „+36,6 %” (znak i spacja nierozdzielająca przed %)
  return `${z > 0 ? '+' : z < 0 ? '−' : ''}${Math.abs(z).toLocaleString('pl-PL', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`
}

function wartosc(k: KafelSprzedazy): string {
  if (k.klucz === 'przychod') return kwotaZObcymi(k.wartosc, obceZApi(k.inneWaluty))
  return int(k.wartosc)
}

function Kafel({ k, href }: { k: KafelSprzedazy; href: string }) {
  const kierunek = k.stan !== 'zmiana' || k.zmiana === null || k.zmiana === 0 ? 'zero' : k.zmiana > 0 ? 'up' : 'down'
  return (
    <li data-kierunek={kierunek} data-stan={k.stan} data-kafel={k.klucz}>
      <Link href={href} title={k.objasnienie ?? undefined}>
        <span className="ps-t">{k.tytul}</span>
        <span className="ps-v num">{wartosc(k)}</span>
        <span className="ps-d">
          {k.stan === 'zmiana' && k.zmiana !== null && (
            <span className={`ps-zmiana ${kierunek}`}>
              <span aria-hidden="true">{k.zmiana > 0 ? '▲' : k.zmiana < 0 ? '▼' : '='}</span>
              <span className="sr">{k.zmiana > 0 ? 'wzrost o' : k.zmiana < 0 ? 'spadek o' : 'bez zmiany'}</span> {procent(k.zmiana)}
            </span>
          )}{' '}
          <span className={k.stan === 'brak-danych' || k.stan === 'niepelne' ? 'ps-uwaga' : undefined}>{k.podpis}</span>
        </span>
        {/* kg pod linią z procentem, żeby procent stał w tej samej linii co w sąsiednich kaflach */}
        {k.klucz === 'sztuki' && k.kg > 0 && <span className="ps-d">i {k.kg.toLocaleString('pl-PL', { maximumFractionDigits: 3 })} kg na wagę</span>}
      </Link>
    </li>
  )
}

export function KafleSprzedazyPulpitu({ m, ustawienia }: { m: KafleSprzedazy; ustawienia: boolean }) {
  const u = m.ustawienia
  return (
    <section className="pulpit-praca pulpit-sprzedaz" aria-labelledby="h-sprzedaz">
      <div className="card-head">
        <h2 id="h-sprzedaz">Sprzedaż</h2>
        <span className="muted small">
          {m.naglowek} · <Link href={m.adresRaportu}>Raport</Link>
        </span>
      </div>
      <ul className="ps-kafle">
        {m.kafle.map((k) => (
          <Kafel key={k.klucz} k={k} href={k.klucz === 'oferty' ? '/produkty' : m.adresRaportu} />
        ))}
      </ul>
      {/* wyjaśnienie danych niepełnych raz pod kaflami, widoczne też na telefonie i dla czytnika ekranu */}
      {m.objasnienie && <p className="muted small ps-objasnienie">{m.objasnienie}</p>}
      {ustawienia && (
        <details className="ps-ustaw">
          <summary className="btn small">Ustaw kafle sprzedaży</summary>
          <form action={zapiszKafleSprzedazy} className="ps-ustaw-form">
            <div className="field">
              <label htmlFor="ps-zakres">Zakres</label>
              <select id="ps-zakres" name="zakres" className="input" defaultValue={u.zakres}>
                {ZAKRESY_KAFLI.map((z) => (
                  <option key={z} value={z}>
                    {OPIS_ZAKRESU_KAFLI[z].charAt(0).toUpperCase() + OPIS_ZAKRESU_KAFLI[z].slice(1)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ps-odniesienie">Porównanie z</label>
              <select id="ps-odniesienie" name="odniesienie" className="input" defaultValue={u.odniesienie}>
                {ODNIESIENIA_KAFLI.map((o) => (
                  <option key={o} value={o}>
                    {OPIS_ODNIESIENIA_KAFLI[o].charAt(0).toUpperCase() + OPIS_ODNIESIENIA_KAFLI[o].slice(1)}
                  </option>
                ))}
              </select>
            </div>
            <Przycisk type="submit" wariant="glowny" rozmiar="sm">
              Zapisz
            </Przycisk>
          </form>
          <p className="muted ps-ustaw-opis">Ustawienie całej firmy. Kafle liczą pełne dni do wczoraj (dzisiejszą sprzedaż widać w bloku „Dziś”). Bieżący miesiąc z poprzednim okresem porównuje te same dni miesiąc wcześniej. Gdy okres odniesienia sięga przed początek danych w Kompletorze, kafel pisze to wprost zamiast pokazywać wzrost.</p>
        </details>
      )}
    </section>
  )
}
