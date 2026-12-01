import {apply} from 'ol-mapbox-style';
import {CollectionEvent} from 'ol/Collection';
import OlMap from 'ol/Map';
import {ObjectEvent} from 'ol/Object';
import View from 'ol/View';
import BaseLayer from 'ol/layer/Base';
import LayerGroup from 'ol/layer/Group';
import TileLayer from 'ol/layer/Tile';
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
