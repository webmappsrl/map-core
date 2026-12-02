> Ticket: oc:9085
> Overview approvata il 2026-12-01 · impronta `55eca80cbe879ed72720bbac325c85f2bf85bd93`

# Notes — Mappa di sfondo vettoriale (wm-tiles) selezionabile nelle app — map-core

## Modifiche ai requisiti

## Divergenze dal piano, task per task

### Task 1: dipendenza e versione di `ol-mapbox-style`

Lo Step 2 («prova minima» con `apply(group, styleUrl)` guardata in una pagina) non è stato fatto a vista: non c'era un browser a disposizione. È stato verificato sui sorgenti e sui tipi installati in `node_modules/ol-mapbox-style` (vedi «Decisioni», 2026-12-01). La prova visiva resta da fare a mano a fine feature.

### Task 3: layer di sfondo vettoriale con ripiego

- **Ripiego senza `url`.** Se la voce vettoriale non ha nemmeno `url`, il ripiego usa `DEF_XYZ_URL` (la raster Webmapp di default) invece di una sorgente vuota, così [R4](overview.md#r4) regge anche con un config incompleto. Con il contratto del backend (`url` sempre presente) non cambia nulla.
- **`isBackgroundLayer` legge solo il layer.** OpenLayers non dà a un layer il riferimento al gruppo che lo contiene, quindi la risalita agli antenati non si può fare: la proprietà viene copiata su ogni layer che entra nel gruppo (listener `add` sulla `Collection` del gruppo), che è quanto il brief chiede allo Step 1 e basta agli hit-test del Task 5.
- **Anche le due raster di default** (config senza `tiles` o senza voci `button`) portano `BACKGROUND_LAYER_PROP`, non solo quelle costruite dalle voci del config.
- **`src/utils/ol.spec.ts` toccato** (non era nella lista dei file): il test di `buildTileLayers` chiama `getPreload`/`getClassName`/`getSource`, che `BaseLayer` non ha; con il nuovo tipo di ritorno lo spec — che gira in CI — non compilerebbe più. Aggiunto un cast a `TileLayer<XYZ>[]`, nessuna asserzione cambiata.
- **Style scaricato da noi e passato come oggetto** ad `apply(group, style, {styleUrl})`: il fetch usa `cache: 'no-cache'` (rivalidazione col server a ogni avvio, nessuna copia nostra), controlla `response.ok` e che il JSON abbia un array `layers`; `styleUrl` serve a `ol-mapbox-style` per risolvere gli URL relativi di sorgenti e sprite.

- **Superato il 2026-12-02 dal passaggio a MapLibre GL** (vedi «Decisioni», «Lo sfondo vettoriale lo disegna MapLibre GL dentro OpenLayers»): con `USE_MAPLIBRE_BACKGROUND` a `true` il gruppo dello sfondo contiene i `MapLibreLayer` e i layer del rilievo, non i layer di `ol-mapbox-style`. Ripiego raster, marca `BACKGROUND_LAYER_PROP` e fetch dello style restano quelli descritti sopra.

### Task 4: rilievo

- **Posizione con `insertAt`, non con `zIndex`.** La preview (`posizionaOmbra`) assegna `zIndex` a tutti i layer perché i suoi arrivano anche dopo `apply`. Qui i layer stanno in un `LayerGroup`, e in OpenLayers un figlio con `zIndex` proprio esce dall'ordine del gruppo: la mappa ordina tutti i layer foglia per `zIndex`, e il gruppo passa il suo solo a chi non ne ha. Con `zIndex` 0, 10, 20… lo sfondo si mescolerebbe a tracce e POI. Verificato sui sorgenti di `ol-mapbox-style` 13.10.0 (`processStyle` → `finalizeLayer`) che `apply` aggiunge tutti i layer in modo sincrono prima che la sua Promise si risolva: basta quindi inserire i due layer del rilievo una volta sola, prima del primo layer con un id `contour*` (stessa regola della preview), senza spostarli mai.
- **Zoom della `View` dal layer, non dal gruppo.** Il gruppo non sa a quale mappa appartiene; ogni layer foglia sì (`Map` chiama `setMapInternal` anche dentro i gruppi). Ci si aggancia alla proprietà `map` del primo layer del rilievo, poi a `change:view` della mappa e a `change:resolution` della `View`. Listener creati una volta, staccati quando il layer esce dalla mappa (ripiego o rimozione del gruppo). La preview ascoltava `change` della `View` (anche il centro): il rilievo dipende solo dallo zoom.
- **Due layer, non uno.** Il brief dà `layers: WebGLTileLayer[]`: sono l'ombreggiatura (`wm-hillshade`) e la sola pendenza (`wm-hillshade-slope`, in `overlay`, opacità 0 finché nessuna fascia ha `slope > 0`, come oggi in tutte le fasce dello style live). Entrambi portano `BACKGROUND_LAYER_PROP`.
- **Senza WebGL.** In `ol` 10 `getContext` restituisce `null` invece di lanciare, e il `WebGLHelper` fallirebbe dentro il ciclo di render della mappa intera. `buildHillshade` prova prima un contesto (`isWebGLAvailable`, memorizzato, contesto di prova rilasciato con `WEBGL_lose_context`) e lancia se manca; `addHillshade` lo cattura con un `console.warn` e la vettoriale resta piatta, **senza** ripiego raster. Sorgente nominata ma non dichiarata: `console.warn`, nessun rilievo (la preview mostrava un errore).
- **CSS nel foglio di `<wm-map>`** (`components/map/map.component.scss`, `ViewEncapsulation.None`, annidato sotto `wm-map`): `map-core` non ha un foglio globale proprio, ma questo è globale di fatto ed è caricato da entrambi i prodotti con la mappa. Regole identiche alla preview (`index.html` di `wm-tiles`), `!important` compreso.
- **Portato anche `allineaLivelli`** (`alignTileLevels` in `vector-background.ts`, deciso dal coordinatore durante il task): dopo un `apply` riuscito, prima di inserire il rilievo, ogni sorgente `VectorTile` del gruppo passa a `zDirection: 0`, cioè al livello N da N − 0,585 come la preview, gli stili dello style e le fasce del rilievo (`levelOf`). Motivo: [R3](overview.md#r3) chiede la mappa uguale alla preview, e con il `zDirection: 1` di serie fra N − 0,585 e N si vedrebbero i dati di N − 1 con stili e ombra di N. Non serve riascoltare gli `add` come la preview: qui `apply` ha già messo tutti i layer nel gruppo.
- **Caricamento del DEM isolato in `loadDemTile`**: oggi `new Image()` dalla rete; il Task 7 (offline, [R5](overview.md#r5)) dovrà farlo leggere prima dalla cache.
- **Fix dopo la review (giro 1).** (a) Tutto `addHillshade` — costruzione, inserimento e `followViewZoom`, che chiama subito `updateOpacity` — sta in un solo `try/catch`: gira nel `.then` di `apply`, e un errore lì finiva nel `.catch(fallback)` sostituendo la vettoriale con la raster. In caso d'errore i layer del rilievo già inseriti si tolgono e si eliminano. In più `buildHillshade` scarta le fasce senza `zmin`/`zmax`/`opacity` numerici (opacità fra 0 e 1) e lancia se non ne resta nessuna: `setOpacity(undefined)` fallisce l'assert di `ol/layer/Base`. (b) `WmMapComponent.ngOnDestroy()` elimina (`dispose()`) i layer foglia dello sfondo (`isBackgroundLayer`): `map.dispose()` non tocca i layer, e i due `WebGLTile` del rilievo tenevano due contesti nella cache dei canvas di OpenLayers per ogni mappa, fino a «Too many active WebGL contexts» dopo pochi rimontaggi. I layer si raccolgono prima di `map.dispose()` e si eliminano dopo, così nessun frame li ridisegna già eliminati (la review suggeriva «prima»: l'effetto sui contesti è lo stesso). Guardia su `this.map != null`, che prima mancava.

### Task 5: lo sfondo fuori dagli hit-test

- `isBackgroundLayer` non è esportata dal barrel `utils/index.ts`: nelle direttive è importata da `../utils/vector-background` (come già fa `map.component.ts`), per non toccare il barrel.
- Le chiamate che filtrano già a un solo layer (`tiles-download`, `feature-collection`, `layer.directive` ~271 e ~599) sono rimaste invariate: lo sfondo è già escluso.
- `track.highlight.directive.ts` (pointermove) non era nell'elenco del brief per riga ma è stato filtrato come le altre.

### Task 6: font dei nomi senza CDN

- **`ol:webfonts` assente nello style reale (verificato dal coordinatore il 2026-12-01).** In `https://tiles.maphub.it/style-openlayers.json` `metadata` ha solo chiavi `wm:*`. Il rischio che resta: in `ol-mapbox-style` 13.10.0 (`apply.js`) il template `metadata['ol:webfonts']` ha la precedenza su `options.webfonts`, quindi se in futuro wm-tiles lo aggiungesse i font tornerebbero a caricarsi da CDN nonostante `webfonts: false`.
- **Nessuna attesa dei font con `webfonts: false` (corretto, vedi report «Fix round 1»).** `getFonts` esce subito e lo style non ridisegna: per questo `vector-background.ts` ora attende `document.fonts.load` dei tre font (`loadLabelFonts`, in parallelo al fetch dello style, timeout 3 s, mai in errore: `console.warn` e si prosegue, senza ripiego raster).
- **Mappatura verificata** con `mapbox-to-css-font`: `Noto Sans Regular` → `normal 400 "Noto Sans"`, `Noto Sans Italic` → `italic 400`, `Noto Sans Bold` → `normal 700`.
- La stringa `cdn.jsdelivr.net/npm/@fontsource/...` resta nel bundle (`vendor.js`) come template di default di `ol-mapbox-style`, ma con `webfonts: false` non viene usata.
- Step 2 (verifica a vista in DevTools) non fatto: nessun browser.

### Task 7: offline della mappa vettoriale (ultimo blocco)

- **Chiavi in più oltre a quelle del brief.** `keys/${areaId}` tiene l'elenco delle chiavi di tile usate dall'area, così `removeVectorArea` non deve scorrere (e caricare) tutto lo store. Il valore di una tile non è il solo `ArrayBuffer` ma `{url, data, areas}`: l'URL da cui viene (per riconoscere una versione dei dati diversa), i byte (`null` se il server dice che la tile non esiste) e le aree che la usano (vedi «Decisioni»). Gli sprite sono `{url, data}`, con l'URL esatto chiesto da `ol-mapbox-style`.
- **`area/${areaId}` ha anche `updatedAt`** oltre a `{complete, size, styleUrl}`: con più aree per lo stesso `styleUrl` `getCachedVectorStyle` sceglie la completa più recente.
- **Interfaccia in più, `createVectorCacheReader(style, styleUrl, fromCache)`**: è il «loader di tile cache-first» del brief, esportato da `vector-offline.ts`. Dà il `transformRequest` per `apply` (tile `'Tiles'`, `'Sprite'`, `'SpriteImage'`) e `demTileResolver(sourceId)` per il rilievo.
- **`hillshade.ts`: `buildHillshade` ha un terzo parametro opzionale** `resolveTile: DemTileResolver` (di serie la rete); `loadDemTile` accetta anche i byte del PNG in cache (object URL revocato dopo il caricamento). Nessun cambio per chi non lo passa.
- **Livelli sotto quelli di `tileIds`.** `getTilesByGeometry` parte da z5; per ogni sorgente si scaricano anche i genitori dei tile del livello più basso fino al `minzoom` della sorgente (z0–z4 per `openmaptiles`: pochi tile), così offline anche lo zoom lontano ha una mappa. Sopra il `maxzoom` della sorgente non si scarica nulla (overzoom).
- **204 e 404 sono un esito riuscito** («la tile non esiste», salvata con `data: null`): il server di `wm-tiles` risponde 204 alle tile vettoriali vuote e 404 al DEM fuori copertura (verificato con `curl` il 2026-12-01). Errori di rete, altri 4xx/5xx e scritture fallite lasciano `complete: false`.
- **Download e rimozioni in coda** (una alla volta, in `vector-offline.ts`): i riferimenti delle aree stanno dentro le tile condivise e due operazioni in parallelo se ne perderebbero uno. Dentro un download le richieste vanno 6 alla volta (le raster vanno una alla volta).
- **Avanzamento come `downloadTiles`**: `callBackStatusFn({finish: false, map, size})`, mai `finish: true`, che resta a chi orchestra (in `wm-core` è `downloadEcTrack`). La firma di default è `updateStatus`.
- **Limiti noti**: sprite multipli (array di più sprite) non salvati, l'area resta `complete: false`; sorgenti `scheme: 'tms'` o con segnaposto diversi da `{z}/{x}/{y}` non salvate (idem); con lo style di **rete** le sorgenti TileJSON (`url` senza `tiles`) vanno sempre in rete perché il loro template non è noto prima del fetch del TileJSON — nello style salvato il TileJSON è già risolto in `tiles`, quindi offline funzionano. Lo style live di `wm-tiles` non ha nessuno dei tre casi.
- **`clearMapCoreData` svuota anche `vector-tiles`**: è il «cancella tutti i dati di mappa», e lasciare lì la vettoriale sarebbe incoerente. Le funzioni raster e lo store `tiles` non sono toccati.
- **`vector-offline.ts` esportato dal barrel `utils/index.ts`**: l'app lo importerà da lì come `downloadTiles` (in `wm-core` si importa `../../../../../map-core/src/utils`). Importa da `hillshade.ts` solo un tipo (`import type`), quindi il barrel non trascina WebGL.
- **Commento di `loadVectorStyle` spostato** sopra la sua funzione: era finito sopra `LABEL_FONTS` con il Task 6.
- **Fix dopo la review (giro 1).** (a) Timeout su tutte le richieste di rete della mappa vettoriale: tile vettoriali e DEM 8 s (2 s con lo style dell'area), `loadDemTile` per URL 8 s, download 30 s per richiesta; `AbortController` e non `AbortSignal.timeout`, assente nelle WebView iOS più vecchie. Il DEM della vettoriale ora si scarica con `fetch` (byte a `loadDemTile`), non più con `img.src`. (b) Se la rete fallisce o scade si usa la tile salvata di qualunque versione (ruling del coordinatore). (c) `keys/${areaId}` si scrive prima di scaricare, con tutte le chiavi previste, e si stringe a fine download; `area/${areaId}` si scrive subito con `complete: false`. Al primo `QuotaExceededError` il pool non parte più con nuove richieste. (d) Nuova `isVectorAreaOutdated(areaId, styleUrl)`, con il campo `version` in `VectorAreaStatus` (URL di tile e sprite dello style di rete al download). (e) Il memo «c'è almeno un'area» è passato in `localForage.ts` (`hasVectorAreas`, `resetVectorAreasMemo`, esportati) perché `clearMapCoreData` lo azzeri senza import circolari. (f) `removeVectorArea` registra e rilancia gli errori.
- **Step 4 (verifica a vista sul dispositivo) non fatto**: nessun dispositivo; l'elenco dei controlli sta nel report del task.

- **Fix round 1 (app).** `getVectorAreaStatus(areaId)` è esportata da `vector-offline.ts`: legge `area/${areaId}` (o `null`) così l'app sa se il download è `complete`, senza cambiare la firma di `downloadVectorArea` (che non rigetta sulle richieste fallite). `deleteBoundingBox` (`localForage.ts`) chiama anche `removeVectorArea(boundingBoxId)` dopo aver tolto tile raster e bounding box: l'areaId vettoriale di un bounding box è il suo `uuid`; un errore si registra e non blocca la cancellazione.

## Bug trovati

Dalla review finale dell'intero branch (2026-12-01).

- 2026-12-01: **Etichette e icone dello sfondo sopra tracce e POI.** I layer di `ol-mapbox-style` hanno la `className` di serie `ol-layer` e `declutter: true`, come i layer di dati di map-core; OpenLayers 10.11 disegna un layer nel canvas del precedente quando la `className` coincide (`useContainer`, `canvas/Layer.js`) e il testo e le icone del declutter si disegnano dopo tutti i layer, su quel canvas condiviso. Corretto dando ai layer di dati di map-core la `className` `ol-layer wm-data` (`DATA_LAYER_CLASS_NAME` in `readonly/constants.ts`): tracce PBF (`initVectorTileLayer`), `createLayer`, `createCluster` (`AnimatedCluster`), il layer animato di `styles.ts` e tutti i `VectorLayer`/`TileLayer` creati nelle direttive (POI, cluster hull, tracce, highlight, posizione, ugc, custom track, geojson, feature collection, hitmap, bounding box del download, `addTileLayer` di `WmMapComponent`). Così prendono un canvas loro sopra lo sfondo. `ol-layer` resta nella classe; nessun CSS di map-core, wm-core, webapp, app o dei temi per istanza punta alla `className` di quei layer (cercati `ol-layer` e `getClassName`: l'unico uso, `btn-tiles`, legge le voci di sfondo, non toccate).
- 2026-12-01: **Cache del DEM fino a ~79 MB sul mobile.** `elevationSource` teneva fino a 300 tile decodificate, più le cache da 512 tile dei due layer WebGL. Corretto: limite a 64 (`DEM_CACHE_MAX_TILES`), `cacheSize: 128` sui due layer WebGL (`HILLSHADE_LAYER_CACHE_SIZE`), e quando entrambi i layer sono eliminati (ripiego, mappa distrutta) la cache si svuota e la sorgente condivisa si elimina (`change:source` emesso da `Layer.disposeInternal`).
- 2026-12-01: **Download vettoriale tutto o niente.** Una tile fallita portava `complete: false` e il pannello dell'app buttava l'area intera. Corretto in map-core: `saveTile` riprova la tile fino a due volte (`fetchTileWithRetry`, attese 1 s e 3 s, ciascun tentativo con `DOWNLOAD_TIMEOUT_MS`, nessun nuovo tentativo dopo la quota esaurita). Verificata la ripresa: con lo stesso areaId `saveTile` salta le tile già salvate con lo stesso URL; ora le conta nella dimensione, altrimenti l'area completata al secondo tentativo risultava più piccola. Il lato app (la traccia non butta l'area parziale) sta nei notes dell'app. [R5](overview.md#r5) resta: l'area è `complete: false` finché un tentativo non la completa.
- 2026-12-01: **Regressione dei nuovi tentativi: download appeso a rete caduta.** Con tre tentativi da 30 s una tile fallita costa fino a ~94 s: se la rete cade a metà, una traccia di centinaia di tile teneva il pannello aperto per decine di minuti prima dell'errore. Corretto in `runDownload` con lo stesso `shouldStop` della quota esaurita: il download si ferma dopo `MAX_CONSECUTIVE_TILE_FAILURES` (10) tile fallite di fila — una tile conta solo dopo i suoi tentativi, una riuscita azzera il contatore — e subito se `navigator.onLine === false` (anche fra un tentativo e l'altro). Un download fermato prima della fine resta `complete: false` e si riprende come gli altri.
- 2026-12-01: **`metadata['ol:webfonts']` vinceva su `webfonts: false`.** Verificato in `apply.js` di `ol-mapbox-style` 13.10.0: un template nello style ha la precedenza sull'opzione. Si toglie la chiave dallo style prima di `apply` ([R8](overview.md#r8)).
- 2026-12-01: **Style di rete senza timeout quando non c'è copia in cache.** Una richiesta appesa lasciava la mappa senza sfondo per sempre. Ora c'è `STYLE_NETWORK_TIMEOUT_MS` (20 s), dopo cui scatta il ripiego raster ([R4](overview.md#r4)). Sostituisce il «senza timeout» della decisione «Style dell'area quando la rete non risponde».
- 2026-12-01: **Gruppi dello sfondo non eliminati alla distruzione della mappa.** `ngOnDestroy` di `WmMapComponent` elimina ora anche le voci di `tileLayers`, dopo le foglie: un `apply` in corso vede il gruppo eliminato e si ferma; i layer che arrivano comunque al gruppo eliminato vengono tolti ed eliminati dal listener `add`.
- 2026-12-01: Prefisso `[map-core]` sui tre `console.warn` di `loadLabelFonts`.

- 2026-12-02: **Nell'app i layer MapLibre non si disegnavano.** Il submodule `map-core` dell'app aveva una `node_modules` propria con un'altra copia di `ol`: `setLayerMapProperty` di OpenLayers usa `instanceof Layer`, con due classi `Layer` il `MapLibreLayer` non riceveva mai `setMapInternal` e la mappa MapLibre non nasceva. Nessun errore in console. Riguarda solo chi ha installato le dipendenze dentro il submodule: in CI e nelle build il submodule non ha `node_modules`. Risolto in locale rinominando quella cartella.

## Decisioni

### 2026-12-01 — `ol-mapbox-style` 13.10.0, versione esatta

Installata `ol-mapbox-style@13.10.0` (ultima, `npm view`) con `--save-exact` in `wm-webapp`, e stessa versione esatta in `dependencies` di `map-core/package.json`. `npm ls ol`: una sola copia, `ol@10.11.0` (deduped anche sotto `ol-ext` e `ol-mapbox-style`). Il pacchetto è ESM (`"type": "module"`, `module: src/index.js`, `types: dist/index.d.ts`).

Verifica sui sorgenti (`node_modules/ol-mapbox-style/dist/apply.d.ts`, `src/apply.js`, al posto della prova visiva):

- `apply(mapOrGroupOrElement: Map | HTMLElement | string | LayerGroup, style: string | any, options?: Options): Promise<Map | LayerGroup>` accetta un `LayerGroup` (`ol/layer/Group`): `src/apply.js` lo gestisce in `apply()` e in `processStyle(glStyle, mapOrGroup, ...)`, che con un gruppo salta la parte di `View`. Quindi non serve `applyStyle` per sorgente.
- `Options.transformRequest?: (url: string, type: ResourceType) => Request | string | Response | Promise<Request | string | Response> | void`: può restituire una Promise; senza valore di ritorno la richiesta non cambia.
- `Options.webfonts?: string | false`: template dei web font quando lo stile non ha il metadata `ol:webfonts`; `false` disattiva il caricamento.
- Altre opzioni utili: `styleUrl`, `accessToken`, `projection`, `resolutions`, `getImage`.
- La Promise di `apply` si risolve quando tutti i layer sono aggiunti e gli stili applicati; se il JSON di stile non si carica va in reject con `Could not load <url>: ...`.

Scartato: `applyStyle` per sorgente, perché `apply` sul gruppo basta.

Build: `npm run build` di `wm-webapp` passa; bundle `main.js` 3.23 MB prima e dopo (la libreria non è ancora importata da nessun file).

### 2026-12-01 — Tipi della voce di mappa

Aggiunti `source_type?: 'raster' | 'vector'` e `style_url?: string` a `ICONTROLSBUTTON` in `map-core/src/types/model.ts` e in `wm-core/projects/wm-core/src/types/config.ts`, opzionali, con commento che rimanda al contratto `wm-package` oc:9085 [R4](../../../../../../../../../BackEnd/maphub/wm-package/docs/features/9085-mappa-di-sfondo-vettoriale-wm-tiles-selezionabile-nelle-app/overview.md#r4). Nessun campo esistente toccato.

### 2026-12-01 — Tile condivise fra aree: riferimenti nella tile

Una tile usata da più aree sovrapposte porta nel suo valore l'elenco `areas`; `removeVectorArea` toglie l'area dall'elenco e cancella la tile solo quando resta vuoto. L'area tiene a sua volta l'elenco delle sue chiavi (`keys/${areaId}`).

Scartato: un registro separato per chiave (`ref/...`, come `tileHandlerLocalForage` per le raster), perché raddoppia le scritture per tile; e il non cancellare mai le tile condivise, perché lo spazio non tornerebbe mai libero.

### 2026-12-01 — Quando una tile in cache vale

Le tile si cercano sempre prima nella cache, senza guardare `navigator.onLine`. Con lo style di rete una tile vale solo se il suo URL coincide con quello chiesto: lo style porta la versione dei dati negli URL, e dopo un aggiornamento dei dati la rete dà la versione nuova invece di mescolare tile vecchie con uno style nuovo. Con lo style dell'area (la rete non ha risposto) vale qualunque tile salvata per quella sorgente e coordinata, anche se scaricata con un'altra versione da un'area sovrapposta: meglio di una mappa bianca.

Scartato: servire sempre per chiave, anche online, perché dopo un aggiornamento dei dati mostrerebbe tile vecchie sotto uno style nuovo finché l'area non si riscarica.

### 2026-12-01 — Style dell'area quando la rete non risponde

`resolveVectorStyle` lancia il fetch dello style di rete e intanto cerca uno style salvato per lo stesso `style_url`. Se c'è, la rete ha 6 s: se fallisce o tarda si usa la copia. Se non c'è, si aspetta la rete come prima, senza timeout.

Scartato: un timeout sempre attivo, perché senza copia una rete solo lenta farebbe scattare il ripiego raster dove oggi la vettoriale arriva; e usare la copia per prima quando esiste, perché [R5](overview.md#r5) la vuole solo «quando la rete non risponde» e la copia può essere di una versione vecchia.

### 2026-12-01 — Sprite e tile attraverso `transformRequest`

Verificato sui sorgenti di `ol-mapbox-style` 13.10.0: le tile passano da `transformRequest(src, 'Tiles')` (in `getTileJson`, `util.js`), che può restituire una Promise di `Response` o di stringa; il JSON dello sprite da `fetchResource('Sprite', …)` (accetta una `Response`); l'immagine da `transformRequest(url, 'SpriteImage')`, usata solo se è una `Request` o una `Promise` — riconosciuta con `instanceof Promise`. Con zone.js il `Promise` globale non è quello nativo delle funzioni `async`: le Promise restituite sono avvolte in `Promise.resolve(...)`. Passare `transformRequest` sostituisce il loader delle tile vettoriali con quello di `ol-mapbox-style`, che non controlla `response.ok`: per le tile di rete il fetch lo facciamo noi e una risposta non riuscita diventa una tile vuota.

Scartato: impostare dopo `apply` un `tileLoadFunction` nostro sulle sorgenti, perché le prime tile possono partire prima che la Promise di `apply` si risolva e andrebbero in rete senza passare dalla cache.

### 2026-12-01 — Tile di un'altra versione quando la rete non risponde

Ruling del coordinatore dopo la review del Task 7: con lo style di rete e una nuova versione dei dati di `wm-tiles`, nessuna tile dell'area combacia per URL e tutto va in rete; se la rete fallisce o scade si usa la tile salvata per la stessa sorgente e coordinata, anche di un'altra versione. Lo stesso vale per il DEM. Per dire all'utente che l'area è vecchia c'è `isVectorAreaOutdated`, che l'app potrà usare per proporre di riscaricarla (non ancora usata).

Scartato: servire la tile salvata subito anche se l'URL è diverso, per la ragione della decisione «Quando una tile in cache vale»; e nessun timeout, perché richieste appese saturano la coda delle tile di OpenLayers e lasciano in coda anche le tile in cache.

### 2026-12-01 — Elenco delle chiavi scritto prima del download

`keys/${areaId}` si scrive prima di scaricare con tutte le chiavi previste, così un download interrotto non lascia tile orfane; a fine download si stringe a quelle salvate. Una chiave in più è innocua: `removeVectorArea` salta le tile che non portano l'area.

Scartato: scrivere l'elenco a blocchi durante il download, perché lascia comunque scoperte le tile dell'ultimo blocco e costa più scritture.

### 2026-12-02 — Lo sfondo vettoriale lo disegna MapLibre GL dentro OpenLayers

Deciso dallo sviluppatore dopo lo scrum del 2026-12-02 (Giuseppe Bonfanti: «il tuo obiettivo deve essere almeno provarci a essere identici», riferito alla preview di `wm-tiles`). Lo sfondo non è più fatto dai ~64 layer `hybrid` di `ol-mapbox-style`: `loadMapLibreBackground` (`vector-background.ts`) crea dei `MapLibreLayer` di `@geoblocks/ol-maplibre-layer` 2.0.0 con `maplibre-gl` 6.20.0, entrambi a versione esatta nei due prodotti. La mappa resta OpenLayers: tracce, POI, hit-test, controlli e download non cambiano. Misurato in sviluppo, a parità di vista: un frame costa 8–9 ms (p50/p90) contro 32–41 e 93–99 ms del percorso `ol-mapbox-style`.

La scelta passa da `USE_MAPLIBRE_BACKGROUND`, una costante a `true` in `vector-background.ts`: vale per webapp e app insieme. Il percorso `ol-mapbox-style` resta nel codice, raggiungibile cambiando la costante, finché MapLibre non ha girato sui dispositivi (vedi «Follow-up»).

Scartato: restare su `ol-mapbox-style`, perché a ogni zoom frazionario e nelle etichette restava lontano dalla preview e costava 4–10 volte di più per frame; lasciare la mappa fuori dalla zona di Angular (`runOutsideAngular`, `runInZone` per gli output), provato il 2026-12-02 per lo stesso problema di performance e messo da parte quando MapLibre l'ha risolto alla radice — il codice è nello stash `oc:9085 mappa fuori zone (prova di isolamento)` di map-core.

### 2026-12-02 — MapLibre allo zoom di OpenLayers, con la scala ×2

MapLibre e OpenLayers numerano gli zoom con tile di 512 e 256 pixel: a parità di numero MapLibre mostra un'area doppia. Per avere gli stessi livelli di tile della preview, lo stesso trucco che `wm-tiles` usa per i PNG di maplibre-native (`adattaStile`, `src/raster/stile-nativo.js`): `translateZoom: z => z + 1` (la libreria passa lo zoom di OL meno uno), contenitore di MapLibre al 200% ridotto con `transform: scale(0.5)`, `pixelRatio: devicePixelRatio / 2`. Lo style OpenLayers di `wm-tiles` si adatta nel browser con `adaptStyleForMapLibre`, copia di `adattaStile` con le soglie di zoom +1 esatte (non arrotondate: lo zoom è continuo), le grandezze in pixel ×2, lo `symbol-spacing` delle etichette lungo le linee ×2 in più, `fill-antialias: false` sulle superfici, `text-padding` negativo a 0, e senza `tileSize` sulle sorgenti vettoriali.

Scartato: `tileSize: 256` nello style, perché MapLibre accetta solo 512 per le sorgenti vettoriali e scarta lo style senza errori; `calculateTileZoom`, perché MapLibre lo usa solo con la mappa inclinata; pubblicare subito su `wm-tiles` uno `/style-maplibre-ol.json` già adattato, rimandato a un lavoro successivo per non toccare oggi il server della preview (vedi «Follow-up»).

### 2026-12-02 — Il rilievo fra due mappe MapLibre

Il rilievo della preview (gradiente di Horn, gamma, pendenza, composizione con `mix-blend-mode`) non si ottiene con l'`hillshade` nativo di MapLibre. Lo style si divide quindi al primo layer `contour*`, la stessa regola di `posizionaOmbra`: un `MapLibreLayer` con le superfici, poi i due layer WebGL di `buildHillshade`, poi un secondo `MapLibreLayer` con curve di livello, strade e nomi. [R7](overview.md#r7) resta come approvato.

Scartato: l'`hillshade` nativo di MapLibre, provato e confrontato a vista con la preview: toni e contrasto diversi a ogni zoom.

### 2026-12-02 — Offline con MapLibre: protocollo `wmvector://` e glifi negli asset

MapLibre carica le risorse nel worker, quindi `transformRequest` non basta per leggere dalla cache. `registerMapLibreProtocol` registra `wmvector://` con `maplibre.addProtocol`, e `routeThroughCache` riscrive nello style gli URL di tile, sprite e glifi su quel protocollo. Tile e sprite vanno allo stesso lettore cache-first del percorso precedente (`createVectorCacheReader`), quindi le aree scaricate dall'app valgono per entrambi i percorsi senza scaricare nulla di nuovo. I glifi PBF di Noto Sans Regular, Italic e Bold, intervalli 0-255, 256-511 e 8192-8447 (i testi italiani), sono negli asset di map-core (`src/assets/glyphs/`, scaricati da `https://tiles.maphub.it/glyphs/`); gli altri intervalli si chiedono al server dei glifi dello style, e se non risponde si restituisce un glifo vuoto. Dagli asset si chiedono solo font e intervalli noti, perché un file mancante tornerebbe `index.html` con stato 200. Il DEM del rilievo passa da `demTileResolver` come prima. [R8](overview.md#r8) resta: nessun CDN di font.

Scartato: scaricare i glifi con l'area, perché sono gli stessi per tutte le aree e pesano meno di 1 MB in tutto.

## Follow-up

- **Cast sul membro protetto di OpenLayers** (dal Task 4, da proporre come trappola in `.claude/rules/`): `hillshade.ts` raggiunge il canvas WebGL con `layer.getRenderer().helper.getCanvas()`, `helper` protetto in `ol/renderer/webgl/Layer`. Se un aggiornamento di `ol` lo rinomina o sposta, `alignBlend` non trova il canvas e non lancia: la classe di composizione resta quella della prima fascia (`multiply`) anche da z14, dove dovrebbe essere `normal`, e la mappa risulta più scura senza errori. Chi aggiorna `ol` deve verificare in DevTools che a z14 il canvas `wm-hillshade` abbia `wm-blend-normal`.
- **Togliere il percorso `ol-mapbox-style`** quando MapLibre ha girato sui dispositivi: con `USE_MAPLIBRE_BACKGROUND` a `true` sono codice morto l'import statico di `apply` (la libreria resta nel bundle), `loadLabelFonts`, `alignTileLevels`, `addHillshade`, `backgroundPixelRatio` e il listener `moveend` → `refreshBackgroundAfterZoomOut` di `WmMapComponent`, più `@fontsource/noto-sans` nei due prodotti. Nello stesso lavoro: dichiarare `maplibre-gl` e `@geoblocks/ol-maplibre-layer` nel `package.json` di map-core, raccogliere in una costante il fattore 2 sparso fra `translateZoom`, pixel ratio, contenitore e adattamento dello style, togliere la guardia `maplibre.getProtocol?.()`, che in `maplibre-gl` 6.20 non esiste.
- **`/style-maplibre-ol.json` su `wm-tiles`**: pubblicare lo style già adattato (la modifica a `stile-nativo.js` e `server.js` è pronta in locale, non committata), poi far puntare la mappa vettoriale a quello e togliere `adaptStyleForMapLibre`.
- **Override di `loadMapLibreMap`** di `@geoblocks/ol-maplibre-layer` 2.0.0, un metodo privato: va ricontrollato a ogni aggiornamento della libreria.
- **Prova sul dispositivo in modalità aereo** di un'area scaricata, con MapLibre.
- **Una vettoriale che non è la prima mappa dell'App** crea comunque le sue due mappe MapLibre all'avvio, anche nascosta: due contesti WebGL in più, da tenere d'occhio su iOS.
- **Differenze residue dalla preview** ([R3](overview.md#r3)): la collisione delle etichette di MapLibre non è quella di OpenLayers, e fra N − 0,585 e N la preview mostra già i dati di N, MapLibre quelli di N − 1. Il miglioramento del rilievo va in un ticket a parte (scrum del 2026-12-02).
