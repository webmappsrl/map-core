import {apply} from 'ol-mapbox-style';
import {CollectionEvent} from 'ol/Collection';
import OlMap from 'ol/Map';
import {ObjectEvent} from 'ol/Object';
import View from 'ol/View';
import BaseLayer from 'ol/layer/Base';
import LayerGroup from 'ol/layer/Group';
import TileLayer from 'ol/layer/Tile';
import VectorTileLayer from 'ol/layer/VectorTile';
import VectorTileSource from 'ol/source/VectorTile';
import {DEF_XYZ_URL} from '../readonly/constants';
import {ICONTROLSBUTTON} from '../types/model';
import {buildHillshade, Hillshade} from './hillshade';
import {CustomTileSource} from './ol';
import {createVectorCacheReader, getCachedVectorStyle, VectorCacheReader} from './vector-offline';

/**
 * Proprietà che marca un layer come mappa di sfondo (raster o vettoriale).
 * La portano sia le voci di `buildTileLayers` sia ogni layer foglia che finisce dentro il gruppo
 * della vettoriale: gli hit-test di OpenLayers passano al `layerFilter` i layer foglia, non il gruppo.
 */
export const BACKGROUND_LAYER_PROP = 'wm-background';

/**
 * Dice se un layer fa parte della mappa di sfondo.
 * OpenLayers non dà a un layer il riferimento al gruppo che lo contiene: per questo la proprietà
 * viene copiata su ogni layer aggiunto al gruppo (vedi `buildVectorBackgroundLayer`), e qui basta
 * leggerla sul layer stesso.
 */
export function isBackgroundLayer(layer: BaseLayer | null): boolean {
  return layer?.get?.(BACKGROUND_LAYER_PROP) === true;
}

/**
 * Costruisce la voce di sfondo per una mappa vettoriale (oc:9085 R1, R4).
 *
 * Restituisce subito un `LayerGroup` vuoto, così la voce resta un solo layer e il selettore delle
 * mappe continua a usare solo `setVisible`/`getVisible`/`getProperties`; il gruppo viene riempito
 * in modo asincrono da `ol-mapbox-style` con lo style scaricato da `tile.style_url`.
 *
 * Offline (oc:9085 R5): se la rete non dà lo style e un'area scaricata ne ha uno per lo stesso
 * `style_url`, si usa quello; tile vettoriali, sprite e DEM si leggono prima dalla cache delle aree
 * scaricate e vanno in rete solo se mancano (`createVectorCacheReader`).
 *
 * Se lo style non si può usare (manca `style_url`, il fetch fallisce senza uno style in cache, il
 * JSON non è valido o `apply` rigetta) il gruppo viene svuotato e riceve una sola raster su `tile.url`, il ripiego che
 * il backend mette nella stessa voce. La visibilità resta quella del gruppo.
 */
export function buildVectorBackgroundLayer(tile: ICONTROLSBUTTON, index: number): LayerGroup {
  const group = new LayerGroup({
    visible: index === 0,
    zIndex: index,
    properties: {...tile, [BACKGROUND_LAYER_PROP]: true},
  });
  const layers = group.getLayers();
  let fallbackLayer: TileLayer<CustomTileSource> | null = null;

  // Ogni layer che entra nel gruppo — quelli di ol-mapbox-style e il ripiego — porta la marca.
  // Dopo il ripiego, o a gruppo già eliminato (mappa distrutta), un layer che arriva in ritardo da
  // un `apply` ancora in corso viene tolto ed eliminato: la rimozione è rimandata perché la
  // Collection sta ancora notificando l'aggiunta.
  layers.on('add', (evt: CollectionEvent<BaseLayer>) => {
    const added = evt.element;
    added.set(BACKGROUND_LAYER_PROP, true);
    if ((fallbackLayer != null && added !== fallbackLayer) || isDisposed(group)) {
      Promise.resolve().then(() => {
        layers.remove(added);
        added.dispose();
      });
    }
  });

  const fallback = (err: unknown): void => {
    if (fallbackLayer != null || isDisposed(group)) {
      return;
    }
    console.error('[map-core] vector background fallback', err);
    fallbackLayer = new TileLayer({
      preload: Infinity,
      source: new CustomTileSource({
        url: tile.url || DEF_XYZ_URL,
        cacheSize: 50000,
        projection: 'EPSG:3857',
      }),
      visible: true,
      className: Object.keys(tile)[0],
      properties: {...tile, [BACKGROUND_LAYER_PROP]: true},
    });
    const previous = layers.getArray().slice();
    layers.clear();
    previous.forEach(layer => layer.dispose());
    layers.push(fallbackLayer);
  };

  if (USE_MAPLIBRE_BACKGROUND) {
    loadMapLibreBackground(tile, group, fallback);
    return group;
  }

  // Il caricamento dei font va in parallelo al fetch dello style e non fallisce mai.
  Promise.all([resolveVectorStyle(tile.style_url), loadLabelFonts()])
    .then(([{style, fromCache}]) => {
      // Il gruppo può essere stato eliminato mentre lo style era in viaggio.
      if (isDisposed(group)) {
        return;
      }
      const cacheReader = createVectorCacheReader(style, tile.style_url, fromCache);
      // Font solo da quelli già nella pagina (Noto Sans locale), mai da CDN (oc:9085 R8).
      // `ol-mapbox-style` carica comunque i CSS di `metadata['ol:webfonts']` se lo style lo
      // dichiara, anche con `webfonts: false`: la chiave si toglie perché l'opzione vinca sempre.
      if (style?.metadata != null && typeof style.metadata === 'object') {
        delete style.metadata['ol:webfonts'];
      }
      return apply(group, style, {
        styleUrl: tile.style_url,
        webfonts: false,
        transformRequest: cacheReader.transformRequest,
      }).then(() => {
        if (fallbackLayer == null && !isDisposed(group)) {
          alignTileLevels(group);
          addHillshade(group, style, cacheReader);
        }
      });
    })
    .catch(fallback);

  return group;
}

/**
 * Ridisegna i layer `hybrid` dello sfondo dopo uno zoom indietro (oc:9085, tampone).
 *
 * Dopo un fit su una traccia (fino a ~z13) e uno zoom indietro a z9, nella webapp i canvas delle
 * tile al centro restavano trasparenti con lo stato «già disegnata», e OpenLayers non li
 * ridisegnava più: restava il solo colore di fondo. La causa non è nota: nella preview di
 * `wm-tiles` con le stesse versioni di OpenLayers non si riproduce. `changed()` ricostruisce le
 * tile visibili, quindi si chiama solo quando il livello intero di zoom scende, non a ogni `moveend`.
 * Da chiamare a ogni `moveend` della mappa.
 */
export function refreshBackgroundAfterZoomOut(map: OlMap): void {
  const zoom = map.getView()?.getZoom();
  if (zoom == null) {
    return;
  }
  const level = Math.round(zoom);
  const previous = lastBackgroundLevel.get(map);
  lastBackgroundLevel.set(map, level);
  if (previous == null || level >= previous) {
    return;
  }
  map.getAllLayers().forEach(layer => {
    if (
      layer instanceof VectorTileLayer &&
      layer.getRenderMode() === 'hybrid' &&
      isBackgroundLayer(layer) &&
      layer.getVisible()
    ) {
      layer.changed();
    }
  });
}

/** Ultimo livello intero di zoom visto da `refreshBackgroundAfterZoomOut`, per mappa. */
const lastBackgroundLevel = new WeakMap<OlMap, number>();

/**
 * PROTOTIPO oc:9085: lo sfondo vettoriale disegnato da MapLibre GL dentro OpenLayers.
 *
 * Al posto dei ~64 layer `hybrid` di `ol-mapbox-style`, un solo layer di
 * `@geoblocks/ol-maplibre-layer`: MapLibre disegna tutto lo style in WebGL e legge le tile nei
 * Web Worker. A ogni frame il layer allinea la camera di MapLibre alla `View`, quindi la mappa
 * resta OpenLayers: interazioni, tracce, POI e hit-test non cambiano (lo sfondo ne è escluso da
 * `isBackgroundLayer`). Le librerie si caricano solo quando serve una mappa vettoriale.
 *
 * Lo style è quello di OpenLayers convertito da `adaptStyleForMapLibre`; il rilievo è quello della
 * preview, fra due mappe MapLibre (`addMapLibreHillshade`); tile, sprite e glifi passano dalla
 * cache delle aree scaricate (`registerMapLibreProtocol`).
 */
export const USE_MAPLIBRE_BACKGROUND = true;

function loadMapLibreBackground(
  tile: ICONTROLSBUTTON,
  group: LayerGroup,
  fallback: (err: unknown) => void,
): void {
  const styleUrl = tile.style_url;
  if (styleUrl == null || styleUrl === '') {
    fallback(new Error('style_url mancante'));
    return;
  }
  const devicePixelRatio = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  // MapLibre cerca il suo worker accanto al proprio bundle (`import.meta.url`), che il bundler
  // dell'app non conserva: il file è copiato fra gli asset (`angular.json`, cartella `maplibre`).
  // Lo style come nel percorso `ol-mapbox-style`: dalla rete, o dalla cache delle aree scaricate
  // quando la rete non risponde.
  Promise.all([
    import('maplibre-gl'),
    import('@geoblocks/ol-maplibre-layer'),
    resolveVectorStyle(styleUrl),
  ])
    .then(([maplibre, {MapLibreLayer}, {style: styleOl, fromCache}]) => {
      maplibre.setWorkerUrl(new URL('maplibre/maplibre-gl-worker.mjs', document.baseURI).href);
      if (isDisposed(group)) {
        return;
      }
      const cacheReader = createVectorCacheReader(styleOl, styleUrl, fromCache);
      registerMapLibreProtocol(maplibre, cacheReader);
      const style = adaptStyleForMapLibre(styleOl);
      // A pixel ratio dimezzato MapLibre sceglierebbe lo sprite @1x anche su uno schermo @2x, e
      // ingrandirebbe le icone: lo sprite si sceglie sulla densità dello schermo. È anche la
      // variante che il download delle aree salva (`downloadSprite`).
      if (typeof style.sprite === 'string' && devicePixelRatio >= 1.5 && devicePixelRatio / 2 <= 1) {
        style.sprite = `${style.sprite}@2x`;
      }
      routeThroughCache(style, styleUrl);
      const createLayer = (layers: any[]) => {
        const layer = new MapLibreLayer({
          className: 'ol-layer wm-maplibre',
          // MapLibre allo zoom di OpenLayers: con tile da 512 lo stesso zoom vale il doppio della
          // scala, quindi il contenitore è grande il doppio e ridotto a metà in CSS, e il pixel
          // ratio è dimezzato. I pixel del canvas restano quelli dello schermo.
          translateZoom: (zoom: number) => zoom + 1,
          mapLibreOptions: {
            style: {...style, layers},
            pixelRatio: devicePixelRatio / 2,
            // Cache delle tile fuori schermo dimensionata su 2 livelli di zoom invece dei 5 di
            // default (oc:9104). Le tile in cache tengono i loro buffer in GPU, e quelle degli
            // zoom bassi di wm-tiles pesano 1-2 MB ciascuna: con il default, su iPhone la pagina
            // superava ~1,4 GB e Safari o la WebView la ricaricavano. Misurato nel simulatore,
            // picco agli zoom bassi: ~1360 MB col default, 1070 MB con 2 livelli, 825 MB con 1.
            // 2 è il compromesso con la fluidità: tornando sul livello appena lasciato le tile
            // sono ancora pronte; oltre si rielaborano.
            maxTileCacheZoomLevels: 2,
          },
        });
        // Il layer crea la mappa MapLibre (e il suo contenitore) in `loadMapLibreMap`, chiamato
        // quando entra nella mappa e quando cambia il target: lì si ingrandisce il contenitore.
        const anyLayer = layer as any;
        const loadMapLibreMap = anyLayer.loadMapLibreMap.bind(layer);
        anyLayer.loadMapLibreMap = () => {
          loadMapLibreMap();
          const mapLibreMap = layer.mapLibreMap;
          if (mapLibreMap == null) {
            return;
          }
          const container = mapLibreMap.getContainer();
          container.style.width = '200%';
          container.style.height = '200%';
          container.style.transform = 'scale(0.5)';
          container.style.transformOrigin = '0 0';
          mapLibreMap.on('error', evt => console.error('[map-core] MapLibre', evt?.error ?? evt));
        };
        return layer;
      };
      // Il rilievo della preview (`hillshade.ts`) si compone in `multiply`/`overlay` sul disegno
      // sottostante, e va sopra le superfici e sotto le curve di livello: lo style si divide lì in
      // due mappe MapLibre, con i layer WebGL del rilievo in mezzo. La prima disegna solo sfondo e
      // superfici, quindi costa poco.
      const allLayers: any[] = style.layers ?? [];
      const contourIndex = allLayers.findIndex(l => typeof l.id === 'string' && l.id.startsWith('contour'));
      if (contourIndex <= 0) {
        group.getLayers().push(createLayer(allLayers));
        return;
      }
      group.getLayers().push(createLayer(allLayers.slice(0, contourIndex)));
      addMapLibreHillshade(group, styleOl, cacheReader);
      group.getLayers().push(createLayer(allLayers.slice(contourIndex)));
    })
    .catch(fallback);
}

/**
 * PROTOTIPO oc:9085: il rilievo della preview fra le due mappe MapLibre.
 *
 * Gli stessi layer WebGL di OpenLayers del percorso `ol-mapbox-style` (`buildHillshade`), con le
 * fasce di `metadata['wm:hillshade']` dello style OpenLayers, in coda al gruppo. Senza WebGL o con
 * un errore la mappa resta piatta. Le tile del DEM passano dalla cache delle aree scaricate.
 */
function addMapLibreHillshade(group: LayerGroup, styleOl: any, cacheReader: VectorCacheReader): void {
  const meta = styleOl?.metadata?.['wm:hillshade'];
  const demSource = meta != null ? styleOl.sources?.[meta.source] : null;
  if (demSource == null) {
    return;
  }
  try {
    const hillshade = buildHillshade(
      demSource,
      Array.isArray(meta.fasce) ? meta.fasce : [],
      cacheReader.demTileResolver(meta.source),
    );
    hillshade.layers.forEach(layer => {
      layer.set(BACKGROUND_LAYER_PROP, true);
      group.getLayers().push(layer);
    });
    followViewZoom(hillshade);
  } catch (err) {
    console.warn('[map-core] hillshade disattivato', err);
  }
}

/** Il protocollo con cui MapLibre chiede tile, sprite e glifi a `registerMapLibreProtocol`. */
const MAPLIBRE_PROTOCOL = 'wmvector';

/** Il lettore della cache dello style in uso: il protocollo di MapLibre è globale, lo style no. */
let mapLibreCacheReader: VectorCacheReader | null = null;

/** I glifi negli asset di map-core (`assets/glyphs`): i font dello style e gli intervalli dei testi italiani. */
const LOCAL_GLYPH_FONTS = new Set(['Noto Sans Regular', 'Noto Sans Italic', 'Noto Sans Bold']);
const LOCAL_GLYPH_RANGES = new Set(['0-255', '256-511', '8192-8447']);

/** Il template dei glifi sul server, per i caratteri fuori dagli intervalli locali. */
let mapLibreRemoteGlyphs: string | null = null;

/**
 * PROTOTIPO oc:9085: tile, sprite e glifi di MapLibre passano dalla cache delle aree scaricate.
 *
 * `routeThroughCache` riscrive gli URL dello style come `wmvector://<tipo>/<url>`, e qui ognuno
 * va allo stesso lettore cache-first del percorso `ol-mapbox-style` (`createVectorCacheReader`):
 * le tile sono quelle salvate da `downloadVectorArea`, con le stesse chiavi. I glifi non stanno
 * nelle aree: si leggono dagli asset di map-core (Noto Sans, gli intervalli dei testi italiani),
 * poi dal server di wm-tiles, e senza rete diventano un intervallo vuoto invece di un errore.
 */
function registerMapLibreProtocol(maplibre: any, cacheReader: VectorCacheReader): void {
  mapLibreCacheReader = cacheReader;
  if (maplibre.getProtocol?.(MAPLIBRE_PROTOCOL) != null) {
    return;
  }
  const toData = async (response: Response, type: string): Promise<{data: unknown}> =>
    type === 'json' ? {data: await response.json()} : {data: await response.arrayBuffer()};
  const fromNetwork = async (url: string, type: string, signal: AbortSignal): Promise<{data: unknown}> => {
    const response = await fetch(url, {signal});
    if (response.status === 204 || response.status === 404) {
      return {data: new ArrayBuffer(0)};
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${url}`);
    }
    return toData(response, type);
  };
  maplibre.addProtocol(MAPLIBRE_PROTOCOL, async (params: any, abortController: AbortController) => {
    const rest: string = params.url.slice(`${MAPLIBRE_PROTOCOL}://`.length);
    const slash = rest.indexOf('/');
    const kind = rest.slice(0, slash);
    const target = rest.slice(slash + 1);
    const signal = abortController.signal;
    if (kind === 'glyphs') {
      const [fontstack, range] = decodeURIComponent(target).split('/');
      // Solo gli intervalli che ci sono: un hosting con fallback sulla SPA risponderebbe a un
      // asset mancante con `index.html` e 200, e MapLibre lo leggerebbe come glifi.
      if (LOCAL_GLYPH_FONTS.has(fontstack) && LOCAL_GLYPH_RANGES.has(range)) {
        try {
          const local = await fetch(new URL(`map-core/assets/glyphs/${fontstack}/${range}.pbf`, document.baseURI));
          if (local.ok) {
            return {data: await local.arrayBuffer()};
          }
        } catch {
          // asset non raggiungibile: si prova il server
        }
      }
      if (mapLibreRemoteGlyphs != null) {
        try {
          const remote = mapLibreRemoteGlyphs
            .replace('{fontstack}', encodeURIComponent(fontstack))
            .replace('{range}', range);
          return await fromNetwork(remote, 'arrayBuffer', signal);
        } catch {
          // senza rete: intervallo vuoto, quei caratteri non si disegnano
        }
      }
      return {data: new ArrayBuffer(0)};
    }
    const reader = mapLibreCacheReader;
    const type = kind === 'tile' ? 'Tiles' : target.endsWith('.json') ? 'Sprite' : 'SpriteImage';
    const resolved = await reader?.transformRequest(target, type);
    if (resolved instanceof Response) {
      return toData(resolved, params.type);
    }
    return fromNetwork(typeof resolved === 'string' ? resolved : target, params.type, signal);
  });
}

/** Gli URL di tile vettoriali, sprite e glifi dello style passano da `registerMapLibreProtocol`. */
function routeThroughCache(style: any, styleUrl: string): void {
  const absolute = (url: string): string => decodeURI(new URL(url, styleUrl).href);
  Object.values<any>(style.sources ?? {}).forEach(source => {
    if (source?.type === 'vector' && Array.isArray(source.tiles)) {
      source.tiles = source.tiles.map((t: string) => `${MAPLIBRE_PROTOCOL}://tile/${absolute(t)}`);
    }
  });
  if (typeof style.sprite === 'string') {
    style.sprite = `${MAPLIBRE_PROTOCOL}://sprite/${absolute(style.sprite)}`;
  }
  if (typeof style.glyphs === 'string') {
    mapLibreRemoteGlyphs = absolute(style.glyphs);
    style.glyphs = `${MAPLIBRE_PROTOCOL}://glyphs/{fontstack}/{range}`;
  }
}

/** Proprietà espresse in pixel CSS: a pixel ratio dimezzato raddoppiano. */
const MAPLIBRE_PIXEL_PROPERTIES = new Set([
  'circle-radius',
  'circle-stroke-width',
  'circle-translate',
  'icon-size',
  'icon-padding',
  'line-offset',
  'line-width',
  'line-gap-width',
  'line-blur',
  'symbol-spacing',
  'text-halo-width',
  'text-halo-blur',
  'text-padding',
  'text-size',
  'fill-translate',
]);

/** Layer di superficie: senza il contorno sfumato che MapLibre disegna attorno ai poligoni. */
const MAPLIBRE_SURFACE_LAYERS = new Set(['landcover-fill', 'landcover-osm', 'clc-fill']);

const isZoomStepOrInterpolate = (v: any): boolean =>
  Array.isArray(v) &&
  ((v[0] === 'step' && JSON.stringify(v[1]) === '["zoom"]') ||
    (v[0] === 'interpolate' && JSON.stringify(v[2]) === '["zoom"]'));

/** Le soglie di zoom di un'espressione salgono di `delta`. */
function shiftZoomStops(v: any, delta: number): any {
  if (!isZoomStepOrInterpolate(v)) {
    return v;
  }
  return v.map((x: any, i: number) => (i >= 3 && i % 2 === 1 ? x + delta : x));
}

/** Moltiplica per `factor` il valore, o le uscite di un'espressione di zoom. */
function scaleValue(v: any, factor: number): any {
  if (typeof v === 'number') {
    return v * factor;
  }
  if (isZoomStepOrInterpolate(v)) {
    const isOutput = (i: number) => (v[0] === 'step' ? i === 2 || (i >= 4 && i % 2 === 0) : i >= 4 && i % 2 === 0);
    return v.map((x: any, i: number) => (isOutput(i) ? scaleValue(x, factor) : x));
  }
  if (Array.isArray(v) && typeof v[0] === 'number') {
    return v.map((x: number) => x * factor);
  }
  if (Array.isArray(v)) {
    return ['*', factor, v];
  }
  throw new Error(`valore non numerico: ${JSON.stringify(v)}`);
}

/**
 * PROTOTIPO oc:9085: lo style OpenLayers di wm-tiles pronto per MapLibre allo zoom di OpenLayers
 * con pixel ratio dimezzato.
 *
 * È la copia di `adattaStile` di wm-tiles (`src/raster/stile-nativo.js`) con
 * `soglieIntere: false`, la stessa conversione che wm-tiles usa per i PNG: soglie e
 * `minzoom`/`maxzoom` salgono di uno, le grandezze in pixel raddoppiano, la spaziatura del testo
 * lungo le linee raddoppia ancora (OpenLayers lo ripete ogni `symbol-spacing x 2`), le superfici
 * perdono il bordo sfumato. Va tolta quando wm-tiles pubblica `/style-maplibre-ol.json`, che
 * serve lo stesso risultato.
 */
function adaptStyleForMapLibre(styleOl: any): any {
  const style = structuredClone(styleOl);
  Object.values<any>(style.sources ?? {}).forEach(source => {
    if (source?.type === 'vector') {
      delete source.tileSize;
    }
  });
  (style.layers ?? []).forEach((l: any) => {
    if (MAPLIBRE_SURFACE_LAYERS.has(l.id)) {
      (l.paint ??= {})['fill-antialias'] = false;
    }
    if (l.minzoom !== undefined) {
      l.minzoom = l.minzoom + 1;
    }
    if (l.maxzoom !== undefined) {
      l.maxzoom = l.maxzoom + 1;
    }
    if (l.type === 'line') {
      (l.paint ??= {})['line-width'] ??= 1;
    }
    if (l.type === 'circle') {
      (l.paint ??= {})['circle-radius'] ??= 5;
    }
    if (l.type === 'symbol') {
      l.layout ??= {};
      if (l.layout['icon-image'] !== undefined) {
        l.layout['icon-size'] ??= 1;
        l.layout['icon-padding'] ??= 2;
      }
      if (l.layout['text-field'] !== undefined) {
        l.layout['text-size'] ??= 16;
        l.layout['text-padding'] ??= 2;
        if (Array.isArray(l.layout['text-padding']) && l.layout['text-padding'][0] === '-') {
          l.layout['text-padding'] = 0;
        }
      }
      if (l.layout['symbol-placement'] === 'line') {
        l.layout['symbol-spacing'] ??= 250;
      }
      const textOnLine =
        l.layout['symbol-placement'] === 'line' &&
        l.layout['text-field'] !== undefined &&
        l.layout['icon-image'] === undefined;
      if (textOnLine) {
        l.layout['symbol-spacing'] = scaleValue(l.layout['symbol-spacing'], 2);
      }
    }
    ['paint', 'layout'].forEach(group => {
      Object.entries<any>(l[group] ?? {}).forEach(([key, value]) => {
        let adapted = shiftZoomStops(value, 1);
        if (MAPLIBRE_PIXEL_PROPERTIES.has(key)) {
          adapted = scaleValue(adapted, 2);
        }
        l[group][key] = adapted;
      });
    });
  });
  return style;
}

/**
 * Sceglie le tile vettoriali come le tile raster: il livello con la risoluzione più vicina
 * (`zDirection: 0`), cioè N da N - 0,585 (oc:9085 R3).
 *
 * Di serie una `VectorTile` ha `zDirection: 1` e passa al livello N solo a N. La preview di
 * `wm-tiles` (`allineaLivelli` in `preview.js`) le porta tutte a 0, gli stili dello style cambiano
 * alla stessa soglia, e le fasce del rilievo pure (`levelOf` in `hillshade.ts`): senza, fra N - 0,585
 * e N la mappa mostrerebbe i dati di N - 1 con stili e ombra di N, diversa dalla preview.
 * `ol-mapbox-style` crea le sorgenti da sé: si sistemano dopo `apply`, quando sono tutte nel gruppo.
 */
function alignTileLevels(group: LayerGroup): void {
  group.getLayers().forEach(layer => {
    const source = (layer as {getSource?: () => unknown}).getSource?.();
    if (source instanceof VectorTileSource && source.zDirection !== 0) {
      source.zDirection = 0;
      source.changed();
    }
  });
}

/**
 * Aggiunge al gruppo il rilievo descritto da `metadata['wm:hillshade']` (oc:9085 R7).
 *
 * Posizione: sopra le superfici e sotto le curve di livello, cioè subito prima del primo layer di
 * `ol-mapbox-style` che contiene un layer di stile `contour*` — la stessa regola di `posizionaOmbra`
 * nella preview di `wm-tiles`. Senza curve di livello il rilievo va in cima al gruppo.
 *
 * La preview ordina con `zIndex` perché i layer di `ol-mapbox-style` le arrivano anche dopo `apply`.
 * Qui non serve e non si deve: `apply` aggiunge tutti i layer del gruppo in modo sincrono, prima che
 * la sua Promise si risolva, e uno `zIndex` sui figli li farebbe uscire dal gruppo nell'ordine di
 * disegno della mappa (OpenLayers ordina tutti i layer foglia per `zIndex`, e il gruppo lo passa
 * solo a chi non ne ha uno), mescolando lo sfondo con tracce e POI. Si inserisce quindi una volta
 * sola nella Collection, nella posizione giusta, senza mai spostare un layer WebGL (rimuoverlo lo
 * smonta e la mappa lampeggia).
 *
 * Errori e assenza di WebGL non portano al ripiego raster: la vettoriale c'è già, resta piatta.
 */
function addHillshade(group: LayerGroup, style: any, cacheReader: VectorCacheReader): void {
  const meta = style?.metadata?.['wm:hillshade'];
  if (meta == null) {
    return;
  }
  const demSource = style.sources?.[meta.source];
  if (demSource == null) {
    console.warn(`[map-core] hillshade: sorgente '${meta.source}' non dichiarata nello style`);
    return;
  }
  // Tutto il rilievo sta dentro il try: questa funzione gira nel `.then` di `apply`, e un errore
  // che ne uscisse finirebbe nel `.catch(fallback)`, smontando una vettoriale che funziona per
  // sostituirla con la raster. Se qualcosa va storto i layer già inseriti si tolgono.
  const layers = group.getLayers();
  let hillshade: Hillshade | null = null;
  try {
    hillshade = buildHillshade(
      demSource,
      Array.isArray(meta.fasce) ? meta.fasce : [],
      cacheReader.demTileResolver(meta.source),
    );

    const arr = layers.getArray();
    let limit = arr.findIndex(l =>
      ((l.get('mapbox-layers') as string[] | undefined) ?? []).some(id => id.startsWith('contour')),
    );
    if (limit < 0) {
      limit = arr.length;
    }
    hillshade.layers.forEach((layer, i) => {
      layer.set(BACKGROUND_LAYER_PROP, true);
      layers.insertAt(limit + i, layer);
    });

    followViewZoom(hillshade);
  } catch (err) {
    console.warn('[map-core] hillshade disattivato', err);
    hillshade?.layers.forEach(layer => {
      layers.remove(layer);
      layer.dispose();
    });
  }
}

/**
 * Tiene le fasce del rilievo allineate allo zoom della `View`.
 *
 * Il gruppo non sa a quale mappa appartiene, ma ogni layer foglia sì: OpenLayers imposta la
 * proprietà `map` di un layer quando entra in una mappa (anche dentro un gruppo) e la azzera quando
 * ne esce. Ci si aggancia quindi al cambio di `map` del primo layer del rilievo: da lì si arriva alla
 * `View` e si ascolta `change:resolution`; se la mappa cambia `View` si segue `change:view`. I
 * listener sono creati una volta sola e tolti quando il layer esce dalla mappa (ripiego, gruppo
 * rimosso), così non resta nulla agganciato a una `View` che sopravvive allo sfondo.
 */
function followViewZoom(hillshade: Hillshade): void {
  const anchor = hillshade.layers[0];
  let map: OlMap | null = null;
  let view: View | null = null;

  const onResolution = (): void => {
    const zoom = view?.getZoom();
    if (zoom != null) {
      hillshade.updateOpacity(zoom);
    }
  };
  const bindView = (): void => {
    if (view != null) {
      view.un('change:resolution', onResolution);
    }
    view = map?.getView() ?? null;
    if (view != null) {
      view.on('change:resolution', onResolution);
      onResolution();
    }
  };
  const bindMap = (): void => {
    const next = (anchor.getMapInternal() as OlMap | null) ?? null;
    if (next === map) {
      return;
    }
    if (map != null) {
      map.un('change:view', bindView);
    }
    map = next;
    if (map != null) {
      map.on('change:view', bindView);
    }
    bindView();
  };

  anchor.on('propertychange', (evt: ObjectEvent) => {
    if (evt.key === 'map') {
      bindMap();
    }
  });
  bindMap();
}

/** Font dei nomi dello style di wm-tiles (`text-font`), come famiglia/peso/stile CSS. */
const LABEL_FONTS = ['400 16px "Noto Sans"', 'italic 400 16px "Noto Sans"', '700 16px "Noto Sans"'];
const LABEL_FONTS_TIMEOUT_MS = 3000;

/**
 * Scarica i font dei nomi prima di `apply`: con `webfonts: false` `ol-mapbox-style` non aspetta
 * `document.fonts` e non ridisegna, quindi un font non ancora pronto al primo `fillText` lascerebbe
 * le etichette in `sans-serif` (oc:9085 R3). Non rigetta mai e non supera `LABEL_FONTS_TIMEOUT_MS`:
 * un font mancante non deve far scattare il ripiego raster, si prosegue con un `console.warn`.
 */
function loadLabelFonts(): Promise<void> {
  const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
  if (fonts == null || typeof fonts.load !== 'function') {
    console.warn('[map-core] document.fonts non disponibile: le etichette potrebbero usare un font di ripiego.');
    return Promise.resolve();
  }
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<void>(resolve => {
    timer = setTimeout(() => {
      console.warn('[map-core] Font delle etichette non pronti entro il tempo previsto: si prosegue.');
      resolve();
    }, LABEL_FONTS_TIMEOUT_MS);
  });
  const loading = Promise.all(LABEL_FONTS.map(font => fonts.load(font)))
    .then(() => undefined)
    .catch(error => {
      console.warn('[map-core] Caricamento dei font delle etichette fallito: si prosegue.', error);
    });
  return Promise.race([loading, timeout]).then(() => clearTimeout(timer));
}

/** Oltre questo tempo, se c'è uno style dell'area scaricata, non si aspetta più la rete. */
const STYLE_TIMEOUT_MS = 6000;

/**
 * Oltre questo tempo, senza uno style in cache, si rinuncia alla rete e scatta il ripiego raster
 * (oc:9085 R4). È lungo apposta: una rete lenta deve poter rispondere.
 */
const STYLE_NETWORK_TIMEOUT_MS = 20000;

/**
 * Lo style da applicare (oc:9085 R5). Di serie quello di rete. Se un'area scaricata ha uno style
 * per lo stesso `styleUrl`, la rete ha `STYLE_TIMEOUT_MS` per rispondere: se fallisce o tarda si
 * usa la copia dell'area (`fromCache: true`). Senza copia si aspetta la rete fino a
 * `STYLE_NETWORK_TIMEOUT_MS`, abbastanza per una rete lenta: oltre, la Promise rigetta e scatta il
 * ripiego raster, invece di lasciare la mappa senza sfondo per sempre.
 */
async function resolveVectorStyle(styleUrl: string | undefined): Promise<{style: any; fromCache: boolean}> {
  const network = loadVectorStyle(styleUrl);
  // la rete si aspetta più sotto: qui si evita solo l'avviso di Promise rigettata non gestita
  network.catch(() => undefined);
  const cached = styleUrl ? await getCachedVectorStyle(styleUrl) : null;
  if (cached == null) {
    let networkTimer: ReturnType<typeof setTimeout>;
    const networkTimeout = new Promise<never>((_, reject) => {
      networkTimer = setTimeout(
        () => reject(new Error(`style oltre ${STYLE_NETWORK_TIMEOUT_MS} ms`)),
        STYLE_NETWORK_TIMEOUT_MS,
      );
    });
    try {
      return {style: await Promise.race([network, networkTimeout]), fromCache: false};
    } finally {
      clearTimeout(networkTimer);
    }
  }
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`style oltre ${STYLE_TIMEOUT_MS} ms`)), STYLE_TIMEOUT_MS);
  });
  try {
    return {style: await Promise.race([network, timeout]), fromCache: false};
  } catch (err) {
    console.warn('[map-core] style di rete non disponibile: uso quello dell\'area scaricata', err);
    return {style: cached, fromCache: true};
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Scarica lo style così com'è, query string compresa, ogni volta dalla rete: lo style contiene la
 * versione dei dati negli URL delle tile e una copia vecchia darebbe una mappa bianca senza errori.
 */
async function loadVectorStyle(styleUrl: string | undefined): Promise<object> {
  if (styleUrl == null || styleUrl === '') {
    throw new Error('style_url mancante');
  }
  const response = await fetch(styleUrl, {cache: 'no-cache'});
  if (!response.ok) {
    throw new Error(`Could not load ${styleUrl}: ${response.status} ${response.statusText}`);
  }
  const style = await response.json();
  if (style == null || typeof style !== 'object' || !Array.isArray(style.layers)) {
    throw new Error(`Invalid style JSON from ${styleUrl}`);
  }
  return style;
}

/** `disposed` è protetto in `ol/Disposable`: lo si legge senza tipo per sapere se il gruppo è morto. */
function isDisposed(layer: BaseLayer): boolean {
  return (layer as unknown as {disposed?: boolean}).disposed === true;
}
