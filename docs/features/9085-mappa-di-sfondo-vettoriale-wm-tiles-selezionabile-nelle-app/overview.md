> Ticket: oc:9085
> Stato: approvata il 2026-12-01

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
- <a id="r2"></a>**R2** — Dal bottone delle mappe si passa fra la vettoriale e ognuna delle raster, nei due sensi, e ne resta visibile una sola. Se la vettoriale è la prima mappa dell'App, è quella che si vede all'avvio.
- <a id="r3"></a>**R3** — Alla stessa posizione e allo stesso zoom, la mappa vettoriale nella webapp è uguale alla preview di `wm-tiles` (`https://tiles.maphub.it/preview/`) almeno a z8, z12 e z15, rilievo e nomi compresi.
- <a id="r4"></a>**R4** — [UX] Se lo style non si carica (rete assente, server non raggiungibile), la mappa non resta vuota: si mostra la raster di ripiego che il `config.json` porta nell'`url` della stessa mappa, e il fallimento finisce in console.
- <a id="r5"></a>**R5** — Il download offline di un'area salva anche la mappa vettoriale — style, sprite, tile di tutte le sorgenti e del DEM — e offline la mappa vettoriale scaricata si disegna da quei dati. La vettoriale scaricata vive in uno spazio suo, con chiavi che comprendono la sorgente e lo style salvato con l'area: le aree raster già scaricate restano intatte e non vanno migrate. Per un'area scaricata la vettoriale legge prima dalla cache e va in rete solo per ciò che manca, senza dipendere da `navigator.onLine`. Un download fallito in parte non risulta completato.
- <a id="r6"></a>**R6** — Lo sfondo vettoriale non partecipa mai ai click e al passaggio del mouse: tracce e POI restano cliccabili come con una raster, e funzionano come prima anche il click a vuoto, il disegno dei percorsi e il cursore.
- <a id="r7"></a>**R7** — La mappa vettoriale ha il rilievo, disegnato come nella preview di `wm-tiles` dai parametri di `metadata['wm:hillshade']`, sopra le superfici e sotto le curve di livello.
- <a id="r8"></a>**R8** — I font dei nomi della mappa vettoriale sono distribuiti con l'applicazione: la mappa non chiama mai jsdelivr né altri CDN di font, e i nomi si vedono anche offline.

## Rischi

- **Versione di `ol-mapbox-style`.** Nessuna versione è verificata con `ol` 10.11.0. Mitigazione: la
  versione si sceglie e si verifica per prima, con il confronto di [R3](#r3), e si fissa esatta,
  senza `^`, uguale in `wm-webapp` e `webmapp-app`.
- **Style in cache.** Lo style contiene la versione dei dati negli URL delle tile: una copia vecchia
  fa chiedere tile che il server non serve più, e la mappa esce bianca senza errori. Online come
  trattarlo si decide nel piano, dopo una ricerca dedicata; offline lo risolve [R5](#r5), che salva
  lo style con l'area.
- **Offline più grande di come sembra.** Più sorgenti, sprite, DEM, e `ol-mapbox-style` che deve
  leggere dalla cache invece che dalla rete. Per questo [R5](#r5) è l'ultimo blocco del lavoro: se si
  rivela troppo grande, il resto resta rilasciabile.
- **Rilievo in WebGL.** [R7](#r7) porta in `map-core` codice WebGL scritto per `ol` 7 e una regola CSS
  di composizione; senza WebGL la mappa resta completa ma piatta.

## Out of scope

- Un test automatico della resa: la verifica di [R3](#r3) la fa il dev a vista.
- Scegliere i gruppi di livelli di `wm-tiles` per App: si usa l'URL dello style che arriva dal backend.

## Moduli toccati

Previsti:

- `map-core`: `src/utils/ol.ts` (`buildTileLayers`), `src/types/model.ts` (`ICONTROLSBUTTON`),
  `src/utils/localForage.ts` (download offline), un file nuovo per il rilievo,
  `src/components/map/map.component.ts`, `src/directives/layer.directive.ts`,
  `src/directives/custom-tracks.draw.directive.ts` e gli altri hit-test della mappa,
  i componenti del bottone delle mappe, `package.json` (`ol-mapbox-style`)
- `wm-core`: `projects/wm-core/src/types/config.ts` (`ICONTROLSBUTTON` duplicato), se il tipo deve
  attraversare lo store della configurazione
