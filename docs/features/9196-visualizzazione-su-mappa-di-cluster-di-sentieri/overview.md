> Ticket: oc:9196
> Stato: approvata il 2026-12-18

# Visualizzazione su mappa dei sentieri della ricerca: filtro per id sul layer delle tracce

## Cosa cambia

La direttiva `wmMapLayer` accetta un elenco di id di tracce. Quando c'è, `styleFn` disegna solo le
tracce del layer MVT con quegli id e nasconde le altre, anche nei tile già disegnati: l'elenco, che
`wm-core` ricava dalle hit di Elastic (overview con lo stesso slug in `wm-core`), sostituisce il
filtro client su `filterTracks` e la sottostringa su `inputTyped`. Quando non c'è, tutto resta come
prima. Le tracce nascoste, da qualunque filtro, non si disegnano più con uno stroke trasparente:
non si disegnano affatto, così non prendono click né hover.

## Perché

Su https://map.sardegnasentieri.it/?search=nuoro la lista dei risultati mostra 310 tracce, le hit
di Elastic, mentre la mappa ne mostra quasi nessuna, perché le sceglie con una regola diversa: la
sottostringa sul `name`/`searchable` del tile. Il dev vuole che la mappa coincida sempre con la
lista.

## Punto di partenza

- `styleFn` (`src/utils/styles.ts`) nasconde con lo stroke `noColor` le tracce il cui
  `name`/`searchable` non contiene `inputTyped`, le tracce dei layer esclusi da
  `filters.routeFilteredLayerIds` (oc:8414) e quelle fuori da `currentLayer`. Nessun filtro per id.
- La direttiva legge `inputTyped` da `wmMapInputTyped` (`src/directives/layer.directive.ts`).
- `_updateMap()` (`src/components/map/map.component.ts`) chiama già `layer.changed()` su tutti i
  layer, così i tile già disegnati prendono lo stile nuovo senza un pan o uno zoom (oc:8414).
- L'id della traccia nel tile è `properties.id`, lo stesso che `wm-core` usa come `trackIds` nella
  query a Elastic.

## Requisiti

- <a id="r1"></a>**R1** — Con un elenco di id decide solo quello: il layer delle tracce mostra solo le tracce con quegli id, anche nei tile già disegnati, e con un elenco vuoto nessuna. Il filtro client su `filterTracks` e la sottostringa su `inputTyped` non si applicano.
- <a id="r2"></a>**R2** — Senza elenco (`null`) il layer delle tracce si comporta come prima del lavoro, filtro client su `filterTracks` e sottostringa su `inputTyped` compresi.
- <a id="r3"></a>**R3** — Il filtro per id si combina con quelli che ci sono già, `currentLayer` e `routeFilteredLayerIds`, senza cambiarli. Il filtro dei POI per `inputTyped` resta com'è.
- <a id="r4"></a>**R4** — Una traccia nascosta da qualunque filtro non si disegna: non si vede e non prende né click né hover.

## Rischi

- **Un consumer che non passa gli id resta col comportamento di oggi** ([R2](#r2)): così un bump di
  `map-core` senza il `wm-core` nuovo non peggiora la mappa. Gli unici consumer sono `wm-geobox-map`
  (webapp e app) e la demo di questo repo.
- **[R4](#r4) cambia anche gli altri filtri**: oggi le tracce nascoste da layer aperto, filtri
  taxonomy o slider sono cliccabili (confermato a mano dal dev con la ricerca), domani no. Va provato
  a mano con ciascun filtro.
- **Prestazioni**: `styleFn` gira per ogni feature a ogni ridisegno, con fino a ~800 id su forestas.
  La ricerca dell'id deve costare poco, per esempio con un `Set` costruito una volta sola quando
  arriva l'elenco.

## Out of scope

- Lo zoom automatico sulle tracce filtrate.
- Il filtro dei POI.

## Moduli toccati

Previsti, in `map-core`: `src/utils/styles.ts`, `src/utils/styles.spec.ts`,
`src/directives/layer.directive.ts`.
