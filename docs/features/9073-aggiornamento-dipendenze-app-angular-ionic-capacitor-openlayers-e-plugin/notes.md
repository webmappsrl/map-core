> Ticket: oc:9073
> Overview approvata il 2026-11-30 · impronta `09be6d265276e3011dbfe5015ba212e3068ed390`

# Notes — Aggiornamento dipendenze app: Angular, Ionic, Capacitor, OpenLayers e plugin — map-core

Il piano e le decisioni comuni stanno nel repo dell'app,
`webmapp-app/docs/features/9073-aggiornamento-dipendenze-app-angular-ionic-capacitor-openlayers-e-plugin/`. Qui solo ciò che riguarda questo repo.

## Modifiche ai requisiti

Nessuna, per ora.

## Divergenze dal piano, task per task

Nessuna, per ora.

## Bug trovati

### 2026-12-01 — Con OpenLayers 10 le icone create da un `<img>` non venivano disegnate
Trovato dalla review finale. Un `Icon` costruito con `img` su un'immagine con
`complete === false` nasce in `LOADING` (`ol/style/Icon.js`), e niente lo porta più a `LOADED`:
`IconImage.load()` esce se lo stato non è `IDLE`, nessuno ascolta il `load` dell'immagine, e il
renderer disegna solo le icone in `LOADED` (`ol/renderer/vector.js`). In OpenLayers 7, con
`imgSize`, l'icona nasceva già `LOADED`. Tolto `imgSize`, sparivano i marker di partenza e arrivo
(`createIconFeatureFromHtml`, chiamata da `track.directive.ts` e `custom-tracks.directive.ts`) e i
marker dei POI correlati costruiti con `createCanvasForHtml`. Corretto: `createIconFeatureFromHtml`
e `createIconFromHtmlAndGeometry` passano l'SVG come `src` (data URL, `svgDataUrl()`), che
OpenLayers carica da sé; `createCanvasForHtml` restituisce l'immagine già caricata. Test in
`src/utils/ol-icons.spec.ts`, aggiunto a `configurations.ci.include`.

### 2026-12-01 — Le tracce mancavano alla prima apertura della mappa
Segnalato dal dev: aprendo la tab Mappa le tracce comparivano solo dopo un pan o uno zoom.
Riprodotto con Cypress e misurato: alla fine dell'animazione iniziale la vista è a zoom 5,96, e
OpenLayers chiede i pbf al livello 4, che il server non ha (wm-package genera i pbf dal livello 5
al 13, `PBF_MIN_ZOOM`/`PBF_MAX_ZOOM`); in più il server risponde 404 per i pbf delle zone senza
tracce. OpenLayers mette in `ERROR` un tile di rendering appena uno dei suoi pbf fallisce, e da
OpenLayers 10 un tile in errore non viene disegnato e non tiene aperto il rendering: la mappa si
considera completa e le tracce restano fuori finché un altro rendering non chiede altri tile. In
OpenLayers 7 il ripiego `useInterimTilesOnError` lo nascondeva. Corretto in `initVectorTileLayer`:
`loadPbfTile` tratta il 404 come pbf vuoto, la sorgente dichiara `minZoom: 5`. Test in
`ol-vector-tile.spec.ts` (rosso prima della correzione), verificato sull'app con Cypress: le
tracce compaiono a 6 secondi dall'apertura senza toccare la mappa.

Riprovato dal dev sulla webapp, le tracce mancavano ancora: lì i pbf arrivano da S3, che per un pbf
inesistente risponde 403 AccessDenied invece di 404 (12 pbf su 16 all'apertura). `loadPbfTile`
tratta come vuoti sia il 404 sia il 403; gli altri errori restano errori. Nuovo test «un 403 è un
pbf vuoto» (rosso prima della correzione), verificato sulla webapp con Cypress: i tile di
rendering passano da `ERROR` a caricati e le tracce compaiono a 9 secondi dall'apertura.

## Decisioni

### 2026-11-30 — Rotture di OpenLayers 7 → 10
- **Decide:** agente
- Lette le upgrade notes dalla 7.2 alla 10.11. Correzioni nel codice: `imgSize` tolto da `Icon`
  (`track.related-pois.directive.ts`, tre volte in `utils/ol.ts`); `getFeaturesInExtent()` passato
  da `ol/source/VectorTile` a `ol/layer/VectorTile` (`layer.directive.ts`); `VectorSource` vuole il
  tipo della feature (`VectorSource<Feature<Geometry>>`); `MapBrowserEvent` non accetta più
  `UIEvent` (`MapBrowserEvent<PointerEvent>`); `GeoJSON.readFeature()` può restituire un array
  (`custom-tracks.directive.ts` usa `new Feature(readGeometry(…))`); `ComponentFactoryResolver`
  non esiste più in Angular 22 (`track.directive.ts` usa `createComponent(WmMapPopover)`).
- **Scartato:** submodule compatibili con OpenLayers 7 e 10 insieme, troppo costoso.

### 2026-12-01 — `@types/jasmine` 6
- **Decide:** agente, dalla review finale
- `jasmine-core` resta alla 6.3 (la 7 rompe `zone.js/testing`, vedi le note dell'app): anche i
  tipi restano alla 6, perché quelli della 7 descrivono API che a runtime non ci sono.

## Follow-up

- `createIconFromHtmlAndGeometry` cerca un canvas con id `ol-map`, che nella mappa è un `div`: non
  la usa nessuno fuori dal suo spec.
- `@angular/animations` è dichiarato fra le peerDependencies ma nessun file lo importa, e gli host
  non lo installano. `surge` (devDependency, `surge-doc`/`surge-cov`) è alla 0.23, l'ultima è la
  0.58.
