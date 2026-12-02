> Ticket: oc:9085
> Stato: chiusa il 2026-12-02 · approvata il 2026-12-01

# Mappa di sfondo vettoriale (wm-tiles) selezionabile nelle app — map-core

Questa è la parte di `map-core`, che arriva a entrambi i prodotti. Il backend è nell'overview con lo
stesso slug in `wm-package`, il download offline dell'app in `webmapp-app`, la dipendenza della
webapp in `wm-webapp`.

## Cosa cambia

`<wm-map>` sa disegnare una mappa di sfondo vettoriale: quando una mappa del `config.json` è
dichiarata vettoriale, la si disegna dal suo style JSON di `wm-tiles` con `ol-mapbox-style`, più il
rilievo calcolato sul client come fa la preview di `wm-tiles`. Dal bottone delle mappe si passa fra
la vettoriale e le raster come oggi fra Webmapp e Satellite, e lo sfondo non interferisce con i
click su tracce e POI. Il download offline sa salvare anche la mappa vettoriale.

## Perché

La release 4 porta lo stack aggiornato (oc:9073) e le mappe vettoriali di `wm-tiles`; il primo rilascio
è sulla webapp, poi l'app.

*Fonte:* scrum del 2026-12-01 ore 08:23 — Giuseppe Bonfanti: «nella release 4 avremo tutto lo stack
aggiornato e le mappe vettoriali», «Devi usare quella di map libre … quella che uso già nel tile
server», «puoi anche riutilizzare il codice che è lì», «primo rilascio lo facciamo sulla web»,
«quella che scarichi in un certo punto la mappa e offline ti deve funzionare, ma con il vettoriale».

## Punto di partenza

- `buildTileLayers` (`src/utils/ol.ts`) crea un `TileLayer` con `CustomTileSource` — un `XYZ` con cache
  in localForage — per ogni voce di `MAP.controls.tiles` con `type: 'button'`; solo la prima è
  visibile. Un `url` che non è un template di immagini dà una mappa vuota, senza errori.
- `ICONTROLSBUTTON` (`src/types/model.ts`, duplicato in `wm-core`) non ha nessun campo che distingua
  raster e vettoriale.
- Diversi hit-test non escludono la mappa di sfondo, perché oggi è un'immagine e non ha feature:
  `forEachFeatureAtPixel` del click e `getFeaturesAtPixel` del `pointermove` in
  `components/map/map.component.ts`, il controllo delle «altre feature» al click su una traccia in
  `directives/layer.directive.ts`, il click in `directives/custom-tracks.draw.directive.ts`.
- La cache delle tile usa come chiave solo `z/x/y`, in un solo store `tiles`, e la legge solo se
  `!navigator.onLine` (`src/utils/ol.ts`, `src/utils/localForage.ts`). `downloadTiles` e
  `downloadTilesByBoundingBox` sostituiscono `{z}/{x}/{y}` in un solo template.
- `ol-mapbox-style` non è fra le dipendenze; `ol` è alla 10.11.0 (oc:9073).
- Lo style di `wm-tiles` (`https://tiles.maphub.it/style-openlayers.json`) ha molte sorgenti
  vettoriali, ognuna con URL versionati `/t/<versione>/<set>/<archivio>/{z}/{x}/{y}.pbf` e
  `tileSize: 256`, più lo sprite. Il rilievo non è un layer dello style: i parametri per zoom stanno
  in `metadata['wm:hillshade']`, e la preview lo disegna con due `WebGLTile` sul DEM
  (`wm-tiles/src/preview/public/hillshade.js`, `hillshadeGpu()`). I nomi usano `Noto Sans` Regular,
  Italic e Bold; `ol-mapbox-style` non legge i glyph PBF e, senza `metadata['ol:webfonts']`, scarica i
  font da Fontsource su jsdelivr.

## Requisiti

- <a id="r1"></a>**R1** — Una mappa con `source_type: 'vector'` nel `config.json` si disegna dallo style JSON di `style_url`, usato così com'è, query string compresa. Le mappe raster si comportano come prima.
  - Verifica: a mano — Claude con il dev, 2026-12-02: webapp locale sull'App 1 di MapHub locale, mappa «Vector tile» (`source_type: 'vector'`, `style_url` di `wm-tiles`) disegnata da MapLibre, attribuzione «Vector tile»; la raster «Webmapp» della stessa App si vede come prima
- <a id="r2"></a>**R2** — Dal bottone delle mappe si passa fra la vettoriale e ognuna delle raster, nei due sensi, e ne resta visibile una sola. Se la vettoriale è la prima mappa dell'App, è quella che si vede all'avvio.
  - Verifica: a mano — Claude con il dev, 2026-12-02: webapp locale, App 1 di MapHub con «Vector tile» prima mappa: all'avvio si vede la vettoriale; dal bottone delle mappe vettoriale → Webmapp → vettoriale, ogni volta una sola mappa visibile (attribuzione «© Webmapp» e poi «Vector tile»)
- <a id="r3"></a>**R3** — Alla stessa posizione e allo stesso zoom, la mappa vettoriale nella webapp è uguale alla preview di `wm-tiles` (`https://tiles.maphub.it/preview/`) almeno a z8, z12 e z15, rilievo e nomi compresi.
  - Verifica: a mano — Claude con il dev, 2026-12-02: confronto a vista della webapp con `https://tiles.maphub.it/preview/` alla stessa posizione, durante lo sviluppo: stessi livelli di tile, stessa scala dello style, stesso rilievo. Restano due differenze, scritte in [notes.md](notes.md#follow-up): la collisione delle etichette e, fra N − 0,585 e N, i dati di N − 1 invece che di N
- <a id="r4"></a>**R4** — [UX] Se lo style non si carica (rete assente, server non raggiungibile), la mappa non resta vuota: si mostra la raster di ripiego che il `config.json` porta nell'`url` della stessa mappa, e il fallimento finisce in console.
  - Verifica: [vector-background.ts](../../../src/utils/vector-background.ts) › `loadMapLibreBackground`: un fallimento di `resolveVectorStyle` (rete, risposta non riuscita, JSON senza `layers`, timeout `STYLE_NETWORK_TIMEOUT_MS`) o dell'import di MapLibre finisce in `.catch(fallback)`, che mostra la raster dell'`url` e scrive in console. Non provato a vista con MapLibre
- <a id="r5"></a>**R5** — Il download offline di un'area salva anche la mappa vettoriale — style, sprite, tile di tutte le sorgenti e del DEM — e offline la mappa vettoriale scaricata si disegna da quei dati. La vettoriale scaricata vive in uno spazio suo, con chiavi che comprendono la sorgente e lo style salvato con l'area: le aree raster già scaricate restano intatte e non vanno migrate. Per un'area scaricata la vettoriale legge prima dalla cache e va in rete solo per ciò che manca, senza dipendere da `navigator.onLine`. Un download fallito in parte non risulta completato.
  - Verifica: a mano — Claude con il dev, 2026-12-02: app locale (porta 8100) con un'area scaricata; dopo il ricaricamento le richieste di tile partono solo per le tile fuori dall'area, e con le richieste a `tiles.maphub.it` bloccate la mappa a z14,6 si disegna intera dalla cache. Non provato su un dispositivo (vedi [notes.md](notes.md#follow-up))
- <a id="r6"></a>**R6** — Lo sfondo vettoriale non partecipa mai ai click e al passaggio del mouse: tracce e POI restano cliccabili come con una raster, e funzionano come prima anche il click a vuoto, il disegno dei percorsi e il cursore.
  - Verifica: a mano — Claude con il dev, 2026-12-02: webapp locale con la vettoriale, click su una traccia → si apre il suo dettaglio (`track=38`); gli hit-test escludono i layer con `BACKGROUND_LAYER_PROP`, che i `MapLibreLayer` ricevono dal listener `add` del gruppo
- <a id="r7"></a>**R7** — La mappa vettoriale ha il rilievo, disegnato come nella preview di `wm-tiles` dai parametri di `metadata['wm:hillshade']`, sopra le superfici e sotto le curve di livello.
  - Verifica: a mano — Claude con il dev, 2026-12-02: webapp locale, nel DOM il canvas `wm-hillshade` sta fra i due canvas di MapLibre (superfici sotto, curve di livello e nomi sopra); [vector-background.ts](../../../src/utils/vector-background.ts) › `addMapLibreHillshade`
- <a id="r8"></a>**R8** — I font dei nomi della mappa vettoriale sono distribuiti con l'applicazione: la mappa non chiama mai jsdelivr né altri CDN di font, e i nomi si vedono anche offline.
  - Verifica: a mano — Claude con il dev, 2026-12-02: webapp locale con la vettoriale, nessuna richiesta a `jsdelivr` né a Fontsource; i glifi vengono da `src/assets/glyphs/` (le richieste a `fonts.googleapis.com` sono i font del tema dell'istanza, non della mappa)

## Rischi

Superati tutti e quattro. La versione di `ol-mapbox-style` è fissata (13.10.0, poi sostituita da MapLibre GL 6.20.0, anch'essa esatta); lo style in cache e l'offline sono risolti dalle decisioni del 2026-12-01 in [notes.md](notes.md#decisioni); senza WebGL MapLibre non si crea e scatta il ripiego raster. Ciò che resta aperto sta in «Follow-up» di [notes.md](notes.md#follow-up).

## Out of scope

- Un test automatico della resa: la verifica di [R3](#r3) la fa il dev a vista.
- Scegliere i gruppi di livelli di `wm-tiles` per App: si usa l'URL dello style che arriva dal backend.

## Moduli toccati

- `map-core`: `package.json`, `src/assets/glyphs/` (glifi Noto Sans), `src/components/buttons/btn-tiles/btn-tiles.ts`,
  `src/components/controls/controls.map.ts`, `src/components/map/map.component.scss`,
  `src/components/map/map.component.ts`, `src/components/save-custom-track/save-custom-track.map.ts`,
  le direttive `custom-tracks`, `custom-tracks.draw`, `feature-collection`, `geojson`, `hit-map`, `layer`,
  `pois`, `position`, `tiles-download`, `track`, `track.highlight`, `track.record`, `ugc-pois`,
  `ugc-tracks`, `src/readonly/constants.ts`, `src/types/model.ts`, `src/utils/hillshade.ts`,
  `src/utils/index.ts`, `src/utils/localForage.ts`, `src/utils/ol.spec.ts`, `src/utils/ol.ts`,
  `src/utils/styles.ts`, `src/utils/vector-background.ts`, `src/utils/vector-offline.ts`
- `wm-core`: `projects/wm-core/src/types/config.ts` (`ICONTROLSBUTTON` duplicato) e la pulizia dell'area
  vettoriale offline, nel suo branch del ticket
