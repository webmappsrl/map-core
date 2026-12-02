> Ticket: oc:9085
> Stato: seguito, con 6 divergenze annotate in notes.md · approvato il 2026-12-01

# Mappa di sfondo vettoriale — piano di map-core

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `<wm-map>` disegna la mappa di sfondo vettoriale di `wm-tiles` con rilievo, nomi in font locali e ripiego raster, senza disturbare i click su tracce e POI, e la scarica per l'offline.

**Architecture:** ogni voce dei bottoni delle mappe resta **un** layer di sfondo: per una vettoriale è un `LayerGroup` che si riempie in modo asincrono con i layer di `ol-mapbox-style` e con il rilievo, oppure, se lo style non si carica, con il `TileLayer` raster di ripiego. I componenti che commutano le mappe usano solo `setVisible`/`getVisible`/`getProperties`, che un `LayerGroup` ha: il selettore resta coerente anche col ripiego. Ogni layer di sfondo porta la proprietà `wm-background: true`, e gli hit-test la escludono.

**Tech Stack:** Angular 22, OpenLayers 10.11.0, `ol-mapbox-style` (versione da fissare nel Task 1), localForage.

**Spec:** [overview.md](overview.md). Contratto del `config.json`: [R4](../../../../../../../../../BackEnd/maphub/wm-package/docs/features/9085-mappa-di-sfondo-vettoriale-wm-tiles-selezionabile-nelle-app/overview.md#r4) dell'overview di wm-package — in `MAP.controls.tiles` ogni bottone ha `source_type` (`'raster'|'vector'`); le vettoriali hanno `style_url` e un `url` raster di ripiego.

**Branch:** `feature/oc-9085-mappa-di-sfondo-vettoriale-wm-tiles-selezionabile-nelle-app` da `develop` di `map-core` (stesso nome in `wm-core`). Si prova montato in `wm-webapp`.

## Global Constraints

- Nessun commit durante l'esecuzione: i commit qui sotto sono testo.
- Identificatori in inglese; commenti e documentazione in italiano.
- `map-core` non importa mai da `wm-core`.
- Import di Ionic da `@ionic/angular/lazy`.
- Nessun test automatico nuovo: il dev verifica a vista (decisione del 2026-12-01). Le verifiche sono in `wm-webapp` con `npm start` sull'app di test di Maphub, con la vettoriale associata in Nova.
- `ol-mapbox-style` a versione **esatta** (senza `^`), la stessa in `wm-webapp` e `webmapp-app`.
- Riferimento visivo: `https://tiles.maphub.it/preview/` alla stessa posizione e zoom.

## Review Focus

- Style che risponde 200 ma con JSON non valido, o `style_url` assente su una voce `vector`: si deve vedere il ripiego raster, non una mappa vuota.
- Commutare mappa **mentre** lo style si sta ancora caricando: alla fine deve restare visibile una sola mappa, quella scelta per ultima.
- App con la vettoriale come unica mappa: all'avvio la si vede; se lo style fallisce si vede la raster di ripiego.
- Click su una traccia che passa sopra un'etichetta o un'icona dello sfondo: si apre la traccia.
- Webapp aperta senza consenso privacy: nessuna richiesta a jsdelivr o ad altri CDN di font (tab Network).

---

### Task 1: dipendenza e versione di `ol-mapbox-style`

> ⚠️ L'implementazione ha deviato da questo task: [notes.md](notes.md#task-1-dipendenza-e-versione-di-ol-mapbox-style)

Prepara [R1](overview.md#r1) e [R3](overview.md#r3).

**Files:**
- Modify: `package.json` di `map-core` (dichiarativo), e in `wm-webapp` `package.json`/`package-lock.json` (piano della webapp, Task 1)

- [ ] **Step 1:** installare in `wm-webapp` l'ultima `ol-mapbox-style` (oggi 13.10.0, `peerDependencies: { ol: "*" }`) a versione esatta; verificare `npm ls ol` → una sola copia di `ol`, 10.11.0.
- [ ] **Step 2: prova minima.** In una pagina di prova locale (non committata) o in `buildTileLayers` dietro un `if` temporaneo, `apply(group, styleUrl)` su un `LayerGroup` di `ol/layer/Group` aggiunto alla mappa. Atteso: la vettoriale compare senza errori in console. Se `apply` non accetta un `LayerGroup` in quella versione, annotarlo in `notes.md` (divergenza) e usare `applyStyle` per sorgente.
- [ ] **Step 3:** fissare la versione scelta in `map-core/package.json` (`dependencies`) e annotarla in `notes.md`, «Decisioni».
- [ ] **Step 4: commit (testo).** `chore(oc:9085): ol-mapbox-style a versione esatta`

### Task 2: tipi della voce di mappa

Realizza la parte di tipo di [R1](overview.md#r1).

**Files:**
- Modify: `src/types/model.ts` (`ICONTROLSBUTTON`)
- Modify: `wm-core`: `projects/wm-core/src/types/config.ts` (`ICONTROLSBUTTON` duplicato)

**Interfaces:**
- Produces: in entrambe le `ICONTROLSBUTTON` i campi opzionali `source_type?: 'raster' | 'vector'` e `style_url?: string`. Nessun campo esistente cambia.

- [ ] **Step 1:** aggiungere i due campi nei due file, con un commento che rimanda al contratto di `wm-package` [R4](../../../../../../../../../BackEnd/maphub/wm-package/docs/features/9085-mappa-di-sfondo-vettoriale-wm-tiles-selezionabile-nelle-app/overview.md#r4).
- [ ] **Step 2: verifica.** `npm run build` in `wm-webapp` passa.
- [ ] **Step 3: commit (testo).** `feat(oc:9085): source_type e style_url sulla voce di mappa`

### Task 3: layer di sfondo vettoriale con ripiego

> ⚠️ L'implementazione ha deviato da questo task: [notes.md](notes.md#task-3-layer-di-sfondo-vettoriale-con-ripiego)

Realizza [R1](overview.md#r1), [R2](overview.md#r2), [R4](overview.md#r4).

**Files:**
- Create: `src/utils/vector-background.ts`
- Modify: `src/utils/ol.ts` (`buildTileLayers`)
- Modify: `src/components/map/map.component.ts` (tipo di `tileLayers`), `src/components/buttons/btn-tiles/btn-tiles.ts`, `src/components/controls/controls.map.ts`, `src/components/save-custom-track/save-custom-track.map.ts` (tipi da `TileLayer<XYZ>` a `BaseLayer`)

**Interfaces:**
- Produces:
  - `BACKGROUND_LAYER_PROP = 'wm-background'` e `isBackgroundLayer(layer: BaseLayer | null): boolean` in `src/utils/vector-background.ts`.
  - `buildVectorBackgroundLayer(tile: ICONTROLSBUTTON, index: number): LayerGroup` — restituisce subito un gruppo vuoto con `visible: index === 0`, `zIndex: index`, `properties: {...tile, [BACKGROUND_LAYER_PROP]: true}`; poi lo riempie in modo asincrono.
  - `buildTileLayers(tiles): BaseLayer[]` — per `source_type === 'vector'` chiama `buildVectorBackgroundLayer`, altrimenti il `TileLayer` di oggi, a cui si aggiunge `[BACKGROUND_LAYER_PROP]: true` nelle `properties`.

- [ ] **Step 1:** `buildVectorBackgroundLayer` scarica lo style da `tile.style_url` così com'è (query string compresa) e lo applica al gruppo con `ol-mapbox-style`; ogni layer aggiunto al gruppo riceve `BACKGROUND_LAYER_PROP`.
- [ ] **Step 2: ripiego.** Se `style_url` manca, il fetch fallisce, il JSON non è valido o `apply` rigetta: il gruppo viene svuotato e riceve un solo `TileLayer` con `CustomTileSource` su `tile.url`; `console.error('[map-core] vector background fallback', err)`. La visibilità è quella del gruppo: il selettore non cambia stato.
- [ ] **Step 3:** cambiare i tipi da `TileLayer<XYZ>[]` a `BaseLayer[]` nei componenti elencati; nessuna logica cambia (usano `setVisible`, `getVisible`, `getProperties`).
- [ ] **Step 4: verifica a vista.** Con la vettoriale prima mappa: all'avvio si vede la vettoriale; da bottone Webmapp → Satellite → vettoriale → Webmapp, una sola mappa visibile ogni volta. Con `style_url` puntato a un indirizzo inesistente (DevTools → override del config, o blocco della richiesta): si vede la raster Webmapp e l'errore in console.
- [ ] **Step 5: commit (testo).** `feat(oc:9085): mappa di sfondo vettoriale con ripiego raster`

### Task 4: rilievo

> ⚠️ L'implementazione ha deviato da questo task: [notes.md](notes.md#task-4-rilievo)

Realizza [R7](overview.md#r7) e completa [R3](overview.md#r3).

**Files:**
- Create: `src/utils/hillshade.ts` — porting di `wm-tiles/src/preview/public/hillshade.js` (`hillshadeGpu`)
- Modify: `src/utils/vector-background.ts`
- Modify: il foglio di stile globale di `map-core` o del consumer per la regola di composizione (`mix-blend-mode` con `!important`, come `wm-tiles/src/preview/public/index.html:84` e la nota sullo `ol.css`)

**Interfaces:**
- Produces: `buildHillshade(demSource: object, bands: HillshadeBand[]): {layers: WebGLTileLayer[], updateOpacity(zoom: number): void}`; `HillshadeBand` ricalca un elemento di `metadata['wm:hillshade'].fasce` (`zmin`, `zmax`, `opacity`, `vert`, `sunAzimuth`, `sunElevation`, `gamma`, `slope`, `blend`).

- [ ] **Step 1:** portare `hillshadeGpu` in TypeScript con gli import ESM di `ol` 10 (`ol/layer/WebGLTile`, `ol/source/…`), senza cambiare la matematica; i layer portano `BACKGROUND_LAYER_PROP`.
- [ ] **Step 2:** in `buildVectorBackgroundLayer`, se lo style ha `metadata['wm:hillshade']` e la sorgente che nomina, inserire i layer del rilievo nel gruppo **sopra le superfici e sotto le curve di livello**, con la stessa regola della preview (`posizionaOmbra` in `wm-tiles/src/preview/public/preview.js`), e chiamare `updateOpacity` a ogni cambio di zoom della `View`.
- [ ] **Step 3: verifica a vista.** Webapp e preview affiancate su Monte Pisano e Gran Sasso a z8, z12, z15: rilievo presente e di tono simile; curve di livello sopra l'ombra. Senza WebGL (flag del browser) la mappa resta completa e piatta.
- [ ] **Step 4: commit (testo).** `feat(oc:9085): rilievo della mappa vettoriale dai metadata dello style`

### Task 5: lo sfondo fuori dagli hit-test

> ⚠️ L'implementazione ha deviato da questo task: [notes.md](notes.md#task-5-lo-sfondo-fuori-dagli-hit-test)

Realizza [R6](overview.md#r6). Priorità del dev: tracce e POI.

**Files:**
- Modify: `src/components/map/map.component.ts` (click ~riga 441 e `otherFeatures` ~458; `pointermove` ~416)
- Modify: `src/directives/layer.directive.ts` (~278, e ~599)
- Modify: `src/directives/custom-tracks.draw.directive.ts` (~188)
- Modify: gli altri `forEachFeatureAtPixel`/`getFeaturesAtPixel` della libreria: `feature-collection.directive.ts`, `hit-map.directive.ts`, `tiles-download.directive.ts`, `track.highlight.directive.ts`

**Interfaces:**
- Consumes: `isBackgroundLayer` (Task 3).

- [ ] **Step 1:** in ogni hit-test aggiungere un `layerFilter` che esclude `isBackgroundLayer(layer)`, combinandolo con quello esistente dove c'è (`layer => layer != this._vectorTileLayer && !isBackgroundLayer(layer)`).
- [ ] **Step 2: verifica a vista, prima tracce e POI.** Con la vettoriale attiva: click su una traccia (anche sopra un nome o un'icona dello sfondo) → si apre; click su un POI → si apre; click nel vuoto con un dettaglio aperto → si chiude; cursore a manina solo su tracce e POI; disegno di un percorso: i punti si aggiungono dove si clicca. Ripetere con una raster: tutto come prima.
- [ ] **Step 3: commit (testo).** `fix(oc:9085): lo sfondo vettoriale non intercetta click e cursore`

### Task 6: font dei nomi senza CDN

> ⚠️ L'implementazione ha deviato da questo task: [notes.md](notes.md#task-6-font-dei-nomi-senza-cdn)

Realizza [R8](overview.md#r8).

**Files:**
- Modify: `src/utils/vector-background.ts` (opzione `webfonts` di `ol-mapbox-style`)
- I file dei font li porta ciascun prodotto (piano di `wm-webapp`, Task 2, e di `webmapp-app`)

**Interfaces:**
- Produces: il requisito per i consumer — i tre font `Noto Sans` 400, 400 italic e 700 devono essere disponibili nella pagina come famiglia `Noto Sans` prima del rendering (pacchetto `@fontsource/noto-sans`, CSS importato nello stile globale).

- [ ] **Step 1:** passare a `ol-mapbox-style` `webfonts: false` (nessun caricamento automatico), così i font vengono solo da quelli già presenti nella pagina.
- [ ] **Step 2: verifica a vista.** Con la cache svuotata, DevTools → Network filtrato per `jsdelivr`/`fontsource`/`fonts.`: zero richieste; i nomi di paesi, cime e rifugi si vedono in Noto Sans (corsivo per acque e parchi, grassetto dove la preview lo ha).
- [ ] **Step 3: commit (testo).** `feat(oc:9085): font della mappa vettoriale senza CDN`

### Task 7: offline della mappa vettoriale (ultimo blocco)

> ⚠️ L'implementazione ha deviato da questo task: [notes.md](notes.md#task-7-offline-della-mappa-vettoriale-ultimo-blocco)

Realizza [R5](overview.md#r5).

**Files:**
- Create: `src/utils/vector-offline.ts`
- Modify: `src/utils/localForage.ts` (nuova istanza), `src/utils/vector-background.ts` (lettura dalla cache)

**Interfaces:**
- Produces:
  - `vectorTileLocalForage` — `localforage.createInstance({name: 'map-core', storeName: 'vector-tiles'})`; chiavi `${sourceId}/${z}/${x}/${y}` per le tile, `style/${areaId}` per lo style, `sprite/${areaId}/json` e `sprite/${areaId}/png`, `area/${areaId}` per l'esito (`{complete: boolean, size: number, styleUrl: string}`).
  - `downloadVectorArea(areaId: string, tileIds: string[], styleUrl: string, callBackStatusFn): Promise<number>` — salva style, sprite, e per ogni sorgente vettoriale e per il DEM del rilievo le tile in `tileIds` entro il `minzoom`/`maxzoom` della sorgente; restituisce i byte salvati. Scrive `area/${areaId}` con `complete: true` solo se tutte le richieste sono riuscite.
  - `getCachedVectorStyle(styleUrl: string): Promise<object | null>` e un loader di tile cache-first usato da `buildVectorBackgroundLayer`.
  - `removeVectorArea(areaId: string): Promise<void>`.

- [ ] **Step 1:** `downloadVectorArea` legge lo style da rete, ne ricava le sorgenti (`type: 'vector'` e quella del rilievo), salva tutto come sopra; un errore su una richiesta non interrompe le altre ma lascia `complete: false`.
- [ ] **Step 2: lettura cache-first.** In `buildVectorBackgroundLayer`: se esiste uno style salvato per quello `styleUrl` lo si usa quando la rete non risponde; i `tileLoadFunction` delle sorgenti vettoriali e del DEM leggono prima `vectorTileLocalForage` e vanno in rete solo se la tile manca, senza guardare `navigator.onLine`. Sprite dallo storage tramite la funzione di trasformazione delle richieste di `ol-mapbox-style` (verificata nel Task 1).
- [ ] **Step 3:** le aree raster e lo store `tiles` non si toccano.
- [ ] **Step 4: verifica a vista** (nell'app, piano di `webmapp-app`): scaricare una traccia in Appennino con la vettoriale prima mappa; modalità aereo; riaprire l'app: mappa vettoriale con nomi e rilievo nell'area scaricata. Un'area raster scaricata prima del lavoro si vede ancora offline.
- [ ] **Step 5: commit (testo).** `feat(oc:9085): download offline della mappa vettoriale`
