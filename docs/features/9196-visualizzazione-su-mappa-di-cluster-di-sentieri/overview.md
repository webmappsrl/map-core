> Ticket: oc:9196
> Stato: chiusa il 2026-12-18 · approvata il 2026-12-18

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
  - Verifica: [styles.spec.ts](../../../src/utils/styles.spec.ts) › `styleFn: with trackIds hides a track whose id is not in the set (oc:9196)`, `styleFn: with an empty trackIds set hides every track (oc:9196)`, `styleFn: with trackIds ignores inputTyped (oc:9196)`, `styleFn: with trackIds ignores the client filterTracks (oc:9196)`
- <a id="r2"></a>**R2** — Senza elenco (`null`) il layer delle tracce si comporta come prima del lavoro, filtro client su `filterTracks` e sottostringa su `inputTyped` compresi.
  - Verifica: [styles.spec.ts](../../../src/utils/styles.spec.ts) › `styleFn: without trackIds the substring on inputTyped still hides a track (oc:9196)`
- <a id="r3"></a>**R3** — Il filtro per id si combina con quelli che ci sono già, `currentLayer` e `routeFilteredLayerIds`, senza cambiarli. Il filtro dei POI per `inputTyped` resta com'è.
  - Verifica: [styles.spec.ts](../../../src/utils/styles.spec.ts) › `styleFn: trackIds does not override routeFilteredLayerIds (oc:9196)`
- <a id="r4"></a>**R4** — Una traccia nascosta da qualunque filtro non si disegna: non si vede e non prende né click né hover.
  - Verifica: [styles.spec.ts](../../../src/utils/styles.spec.ts) › `styleFn: a hidden track returns no styles, so it is neither drawn nor hit-detected (oc:9196)`; a mano — dev, 2026-12-18: con `nuoro` attivo un click vicino a una traccia nascosta non apre nulla

## Rischi

- **[R4](#r4) cambia anche gli altri filtri**: le tracce nascoste da layer aperto, filtri taxonomy o
  slider non sono più cliccabili. Provato a mano solo con la ricerca; resta da osservare con gli
  altri filtri, annotato fra i punti non provati in `notes.md` di `wm-core`.
- Superati: il consumer che non passa gli id resta col comportamento di prima ([R2](#r2), coperto da
  test); le prestazioni di `styleFn`, risolte con un `Set` costruito solo quando l'elenco cambia.

## Out of scope

- Lo zoom automatico sulle tracce filtrate.
- Il filtro dei POI.

## Moduli toccati

In `map-core`: `src/utils/styles.ts`, `src/utils/styles.spec.ts`,
`src/directives/layer.directive.ts`.
