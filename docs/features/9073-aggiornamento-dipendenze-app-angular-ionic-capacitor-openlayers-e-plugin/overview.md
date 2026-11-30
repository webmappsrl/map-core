> Ticket: oc:9073
> Stato: approvata il 2026-11-30

# Aggiornamento dipendenze app: Angular, Ionic, Capacitor, OpenLayers e plugin — map-core

## Cosa cambia

`map-core` passa a OpenLayers 10 e dichiara Angular 22 e Ionic 9 come `peerDependencies`. Il codice
della mappa si adatta alle API cambiate, senza cambiare comportamento. È il repo dove il lavoro su
OpenLayers pesa di più.

L'overview completa del ticket è nel repo dell'app,
`webmapp-app/docs/features/9073-aggiornamento-dipendenze-app-angular-ionic-capacitor-openlayers-e-plugin/overview.md`.

## Perché

Deciso allo scrum del 2026-11-30: l'aggiornamento prepara l'uso delle mappe vettoriali in app e
webapp, e OpenLayers 10 è la versione centrata sulle mappe vettoriali.

## Punto di partenza

- `package.json`: `ol` 7.1.0 e `ol-ext` ^4.0.11 fra le `dependencies`, `@types/ol` ^6.5.3,
  TypeScript ~5.8.0, `peerDependencies` `@angular/*` ^20.3.16 / ~20.3.16 e `@ionic/angular` ^8.7.16.
- 42 file importano `ol`, 7 usano `ol-ext` (FlowLine, Popup, AnimatedCluster, SelectCluster,
  ConvexHull).
- Punti più esposti: le vector tile in `src/utils/ol.ts`, `toFeature` di `ol/render/Feature` in
  `layer.directive.ts` e `track.highlight.directive.ts`, `ol/Overlay.js` in
  `tiles-download.directive.ts`, `map.getRenderer()` in `ugc-tracks.directive.ts`,
  `useSpatialIndex: false` in `track.record.directive.ts`, i tipi generici di `Feature` e
  `VectorSource`.
- La CI dell'app esegue `ng test` dalla directory di `map-core`.

## Requisiti

- <a id="r1"></a>**R1** — `map-core` dichiara l'ultima versione di `ol` e `ol-ext`, non dichiara più
  `@types/ol`, e le sue `peerDependencies` chiedono le versioni di Angular e Ionic usate da app e
  webapp.
- <a id="r2"></a>**R2** — La mappa si comporta come prima in app e webapp: layer, tracce, POI,
  cluster, registrazione, evidenziazione, download dei tile.
- <a id="r3"></a>**R3** — I test di `map-core` passano dalla sua directory, sia il sottoinsieme
  che gira in CI (`configurations.ci.include`) sia la suite completa in locale.
- <a id="r4"></a>**R4** — Nessun `tsconfig` di `map-core` usa opzioni che TypeScript 6 depreca, e
  nessuno le silenzia con `ignoreDeprecations`; nessun `as any` o cast forzato nuovo per far tacere
  i tipi di OpenLayers 10.

## Rischi

- Un'API di OpenLayers rimossa senza errore di compilazione (comportamento cambiato a runtime) si
  vede solo alla prova a vista. Mitigazione: [R2](#r2) in app e webapp.
- `ol-ext` dichiara peer `ol >= 5.3.0`, ma il range non garantisce che funzioni con OpenLayers 10.

## Out of scope

- Le mappe vettoriali.

## Moduli toccati

Previsti: `package.json`, `package-lock.json` se presente, `tsconfig*.json`, `src/**` dove le API cambiano.
