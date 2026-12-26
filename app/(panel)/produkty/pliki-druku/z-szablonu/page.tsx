// Produkty → Pliki do druku → „Etykiety z szablonu” (/produkty/pliki-druku/z-szablonu): hurtowe generowanie etykiet
// z datą przydatności dla rodzajów „z szablonu” i przypięcie ich do produktów (poprzedni plik do archiwum). Bez pozycji
// w menu: wejście z Ustawienia → Pliki do druku (odnośnik przy rodzaju z szablonu), a w cz. 2b-2 także z listy
// produktów. Parametry adresu: `rodzaj` (opcjonalnie) i powtarzane `p` (produkty zaznaczone na liście).
// Uprawnienie `produkty.dodawanie` (jak „Wygeneruj i przypnij” na karcie produktu).
import Link from "next/link";
import { requirePermission } from "@/lib/panel/kontekst";
import { listaRodzajow } from "@/lib/produkty/pliki-druku";
import { stanEtykiet } from "@/lib/produkty/pliki-druku-szablon";
import { idZAdresu, WZOR_ID } from "@/lib/produkty/pliki-druku-szablon-hurt";
import { GenerujEtykietyZSzablonu } from "./formularz";

export const metadata = { title: "Etykiety z szablonu" };

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function EtykietyZSzablonu({ searchParams }: Props) {
  const ctx = await requirePermission("produkty.dodawanie");
  const sp = await searchParams;
  const rodzaje = (await listaRodzajow(ctx.db)).filter(
    (r) => r.source === "SZABLON",
  );
  const ustawienia = ctx.permissions.has("ustawienia");

  const zPlikiem = rodzaje.length
    ? await ctx.db.productPrintFile.groupBy({
        by: ["kindId"],
        where: { active: true, kindId: { in: rodzaje.map((r) => r.id) } },
        _count: { _all: true },
      })
    : [];
  const ile = new Map(zPlikiem.map((g) => [g.kindId, g._count._all]));
  // S4: ile z nich ma plik wgrany ręcznie; „Tylko nieaktualne”: stan wszystkich etykiet rodzajów jednym zapytaniem
  const reczneGr = rodzaje.length
    ? await ctx.db.productPrintFile.groupBy({
        by: ["kindId"],
        where: {
          active: true,
          generated: false,
          kindId: { in: rodzaje.map((r) => r.id) },
        },
        _count: { _all: true },
      })
    : [];
  const reczne = new Map(reczneGr.map((g) => [g.kindId, g._count._all]));
  const nieaktualne = new Map<string, number>();
  if (rodzaje.length)
    for (const s of await stanEtykiet(ctx.db, {
      kindIds: rodzaje.map((r) => r.id),
    }))
      if (s.stan === "nieaktualna")
        nieaktualne.set(s.kindId, (nieaktualne.get(s.kindId) ?? 0) + 1);

  const ids = idZAdresu(sp.p);
  const zaznaczone = ids.length
    ? await ctx.db.product.findMany({
        where: { id: { in: ids } },
        select: { id: true, sku: true, title: true },
      })
    : [];
  const kolejnosc = new Map(ids.map((id, i) => [id, i]));
  zaznaczone.sort(
    (a, b) => (kolejnosc.get(a.id) ?? 0) - (kolejnosc.get(b.id) ?? 0),
  );

  const rodzajZAdresu =
    typeof sp.rodzaj === "string" &&
    WZOR_ID.test(sp.rodzaj) &&
    rodzaje.some((r) => r.id === sp.rodzaj)
      ? sp.rodzaj
      : undefined;

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Etykiety z szablonu</h1>
          <div className="sub">
            <Link href="/produkty">← Produkty</Link> · nowa data na etykietach
            wielu produktów naraz; gotowe pliki od razu są przypięte do
            produktów
          </div>
        </div>
      </header>

      <section className="card" aria-labelledby="h-z-szablonu">
        <div className="card-head">
          <h2 id="h-z-szablonu">Generowanie</h2>
          {ustawienia && (
            <Link className="small" href="/ustawienia/pliki-druku">
              Ustawienia szablonów
            </Link>
          )}
        </div>
        <ul className="small" style={{ marginTop: 0 }}>
          <li>
            Etykieta powstaje z danych produktu: tytuł na etykiecie (albo
            nazwa), skład, sposób przygotowania i masa netto. Produkt bez składu
            jest pominięty.
          </li>
          <li>
            Produkt ma już etykietę tego rodzaju: nowa ją zastępuje, a
            poprzednia trafia do archiwum. Ponowne generowanie jest bezpieczne.
          </li>
          <li>
            Gdy tekst nie mieści się na etykiecie, produkt zostaje z poprzednią
            etykietą (ze starą datą). Raport pokaże takie produkty na górze.
          </li>
          <li>
            Generowanie trwa chwilę przy wielu produktach: nie zamykaj karty
            i nie przechodź na inny ekran, dopóki raport się nie pokaże.
          </li>
        </ul>
        {rodzaje.length ? (
          <GenerujEtykietyZSzablonu
            rodzaje={rodzaje.map((r) => ({
              id: r.id,
              nazwa: r.name,
              dataMiesiac: r.templateDateFormat === "MIESIAC",
              partia: r.templateShowBatch,
              zPlikiem: ile.get(r.id) ?? 0,
              recznie: reczne.get(r.id) ?? 0,
              nieaktualne: nieaktualne.get(r.id) ?? 0,
            }))}
            rodzajStartowy={rodzajZAdresu}
            zaznaczone={zaznaczone.map((p) => ({
              id: p.id,
              sku: p.sku,
              nazwa: p.title,
            }))}
            niedostepne={ids.length - zaznaczone.length}
          />
        ) : (
          <p className="small muted" style={{ margin: 0 }} data-bez-rodzajow="">
            Firma nie ma jeszcze rodzaju pliku „z szablonu (z datą)”.{" "}
            {ustawienia ? (
              <>
                Ustawisz go w{" "}
                <Link className="w-zdaniu" href="/ustawienia/pliki-druku">
                  Ustawienia → Wysyłka i druk → Pliki do druku
                </Link>
                : przy rodzaju wybierz „Z szablonu (z datą)”.
              </>
            ) : (
              "Poproś właściciela konta o ustawienie rodzaju z szablonu w Ustawieniach."
            )}
          </p>
        )}
      </section>
    </>
  );
}
