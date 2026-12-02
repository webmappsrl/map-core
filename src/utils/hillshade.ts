import WebGLTileLayer from 'ol/layer/WebGLTile';
import DataTileSource from 'ol/source/DataTile';
import {getContext} from 'ol/webgl';

/**
 * Rilievo della mappa vettoriale (oc:9085 R7).
 *
 * Porting di `hillshadeGpu` della preview di `wm-tiles` (`src/preview/public/hillshade.js`), scritto
 * per `ol` 7 come globale `ol`: qui con gli import ESM di `ol` 10. La matematica è quella della
 * preview, tarata zona per zona sui PNG di TGen: non va toccata senza rifare la taratura là.
 *
 * Ombreggiatura calcolata sulla GPU e composta in `multiply`.
 *
 * Perché non il layer `hillshade` dello Style Spec: in OpenLayers non è regolabile.
 * `hillshade-exaggeration` viene ignorato del tutto (0,3 e 1,4 danno immagini identiche) e l'alpha
 * dei colori sposta la luminosità di due punti su diciotto che l'ombra costa. Il risultato era una
 * fascia z14-z16 scura di tredici punti senza alcuna leva per correggerla.
 *
 * Con `ol/layer/WebGLTile` la pendenza si calcola dai canali del DEM, e la composizione in
 * `multiply` si ottiene con `mix-blend-mode` sul canvas del layer: è esattamente
 * `raster-comp-op: multiply` con `raster-opacity` del riferimento, non una sua approssimazione.
 * L'opacità cambia per fascia di zoom come nel riferimento.
 *
 * NON si può usare `globalCompositeOperation` in `prerender`, che è la tecnica valida per i layer
 * Canvas: un layer WebGL riceve un contesto WebGL e la chiamata fallisce con
 * "e.context.save is not a function". OpenLayers rende ogni layer WebGL in un canvas suo, quindi la
 * composizione si governa dal CSS di quell'elemento — da qui `className`, e la regola globale in
 * `components/map/map.component.scss`.
 *
 * Il calcolo dipende da WebGL. Senza WebGL la mappa resta completa e corretta, solo piatta:
 * `buildHillshade` lancia un errore prima di creare i layer, e chi lo chiama non li aggiunge.
 */

/**
 * Una fascia di zoom di `metadata['wm:hillshade'].fasce` dello style di `wm-tiles`.
 * Le note della fascia (`set`, `nota`, `notaTaratura`, …) arrivano anch'esse ma non si leggono.
 */
export interface HillshadeBand {
  zmin: number;
  zmax: number;
  opacity: number;
  vert?: number;
  sunAzimuth?: number;
  sunElevation?: number;
  gamma?: number;
  slope?: number;
  blend?: string;
  [note: string]: unknown;
}

/** Sorgente `raster-dem` dello style (Terrarium), come la dichiara `style.sources[...]`. */
export interface DemSourceDef {
  tiles: string[];
  tileSize?: number;
  minzoom?: number;
  maxzoom?: number;
  attribution?: string;
}

export interface Hillshade {
  /** Il layer dell'ombreggiatura e, subito sopra, quello della sola pendenza. */
  layers: WebGLTileLayer[];
  /** Allinea opacità, esagerazione, luce e composizione alla fascia dello zoom della vista. */
  updateOpacity(zoom: number): void;
}

/** Proprietà dei due layer del rilievo, come nella preview. */
export const HILLSHADE_LAYER_PROP = 'wm-hillshade';
export const HILLSHADE_SLOPE_LAYER_PROP = 'wm-hillshade-slope';

const BLEND_CLASSES = ['wm-blend-multiply', 'wm-blend-overlay', 'wm-blend-soft-light', 'wm-blend-normal'];

// Le espressioni di stile di OpenLayers sono array annidati senza un tipo utile.
type Expr = any[];

/**
 * Differenza di quota fra due pixel, calcolata canale per canale.
 *
 * NON si costruiscono le due quote per poi sottrarle: la codifica Terrarium porta il canale rosso a
 * pesare 65280, e negli shader WebGL1 la precisione disponibile a quell'ordine di grandezza è molto
 * grossolana. Fra pixel vicini la quota cambia di frazioni di metro, e quella differenza viene
 * quantizzata: l'ombreggiatura mostra un tratteggio fitto e regolare, che sembra un difetto del DEM
 * e non lo è.
 *
 * Sottraendo prima i canali, i termini restano fra -1 e 1 e il calcolo conserva la precisione.
 * L'offset -32768 si annulla nella differenza.
 */
const elevationDiff = (ax: number, ay: number, bx: number, by: number): Expr => [
  '-',
  ['band', 1, ax, ay],
  ['band', 1, bx, by],
];

/**
 * Gradiente con la formula di Horn su finestra 3x3, come `gdaldem`.
 *
 *   dz/dx = ((c + 2f + i) - (a + 2d + g)) / (8 * passo)
 *
 * con a..i i nove vicini. È l'algoritmo del riferimento, e la ragione per cui l'ombreggiatura di GDAL
 * sullo stesso DEM è liscia mentre la nostra a due campioni mostrava strisce: la finestra pesata
 * media il rumore e smorza l'aliasing, che con un solo campione per lato resta tutto.
 *
 * Si combinano DIFFERENZE, mai quote: `elevationDiff` è esatta anche quando il canale blu avvolge
 * (la differenza canale per canale è lineare), mentre mediare le quote decodificate — o lasciar
 * interpolare la texture — sbaglia a ogni giro del blu e disegna strisce con il periodo di un metro
 * di dislivello.
 */
const hornDiff = (horizontal: boolean, P = 1): Expr =>
  horizontal
    ? // dz/dx: colonna SINISTRA meno colonna DESTRA
      [
        '+',
        elevationDiff(-P, -P, P, -P),
        ['*', 2, elevationDiff(-P, 0, P, 0)],
        elevationDiff(-P, P, P, P),
      ]
    : /**
       * dz/dy: riga SOPRA meno riga SOTTO (`dy` cresce verso il basso).
       *
       * I due segni vanno insieme. Invertirne uno solo SPECCHIA l'esposizione invece di ruotarla, e
       * la correlazione con `gdaldem` crolla senza diventare negativa: sembra un problema di qualità
       * quando invece è un segno. Invertirli entrambi ruota di 180 gradi — è il caso in cui le vette
       * si leggono come valli, senza alcun errore e senza scarti nelle medie.
       * `tools/ombra-vs-gdal.mjs` (in `wm-tiles`) distingue i due casi.
       */
      [
        '+',
        elevationDiff(-P, -P, -P, P),
        ['*', 2, elevationDiff(0, -P, 0, P)],
        elevationDiff(P, -P, P, P),
      ];

/**
 * Grigio dell'incidenza della luce: 1 dove il versante è illuminato, verso 0 dove è in ombra.
 * Moltiplicato sul disegno sottostante dà il rilievo.
 */
function incidenceGray({sunAzimuth = 315}: Partial<HillshadeBand>): Expr {
  // il passo di campionamento segue la risoluzione, così la pendenza non dipende dallo zoom e il
  // rilievo non "monta" ingrandendo
  /**
   * Passo di campionamento 2, non 1.
   *
   * Gli offset di `band` sono in TEXEL della texture del DEM. Quando texel e pixel dello schermo non
   * sono allineati — e non lo sono quasi mai — un offset di 1 cade sullo stesso texel per certe
   * colonne e su quello accanto per altre: il campionamento `nearest` (obbligatorio sulle quote
   * codificate) produce allora strisce verticali regolari, ben visibili dove il rilievo è dolce. Il
   * DEM non c'entra: ombreggiato con `gdaldem` è pulito. Allargare il passo mette i due campioni
   * sempre su texel distinti.
   */
  // Horn: la somma pesata vale 8 volte il passo (vedi hornDiff)
  /**
   * Il passo è la risoluzione del DEM, non quella della vista.
   *
   * Gli offset di `band` sono in TEXEL: finché DEM e schermo sono 1:1 le due risoluzioni coincidono,
   * ma oltre il maxzoom del DEM un texel copre più pixel di vista. Dividendo per `['resolution']` il
   * gradiente cresce come l'ingrandimento, satura e disegna bande nere verticali — a z17 era
   * illeggibile. `passoDem` viene aggiornato in JS dal livello di tile realmente usato.
   */
  const dp = ['*', 8, ['var', 'passoDem']];
  // `vert` è una VARIABILE di stile, non una costante: cambia per fascia di zoom e il layer si
  // costruisce una volta sola. Scritta come costante, restava quella della prima fascia e la
  // taratura non aveva effetto.
  const vert = ['var', 'vert'];
  const dzdx = ['/', ['*', vert, hornDiff(true)], dp];
  const dzdy = ['/', ['*', vert, hornDiff(false)], dp];

  const slope = ['atan', ['^', ['+', ['^', dzdx, 2], ['^', dzdy, 2]], 0.5]];
  const aspect = ['clamp', ['atan', ['-', 0, dzdy], dzdx], -Math.PI, Math.PI];

  // Profondità delle ombre, senza toccare le zone illuminate.
  //
  // Il grigio d'incidenza vale 1 dove il versante guarda il sole e scende verso 0 dove è in ombra.
  // Elevarlo a una potenza > 1 abbassa i valori intermedi e bassi lasciando 1 invariato: le ombre si
  // approfondiscono e le luci restano dove sono. Alzare `vert` invece accentua tutto e scurisce
  // anche i versanti illuminati.
  //
  // L'elevazione del sole è una VARIABILE di stile (`sinEl`, `cosEl`), come `vert`: cambia per
  // livello. Da z14 TGen schiarisce i pianori e scurisce i versanti ripidi quasi a prescindere
  // dall'esposizione (il suo `#slope10m`), e una luce più alta è ciò che lo riproduce; scritta come
  // costante, restava quella del primo livello per tutta la scala.
  // L'azimut è GEOGRAFICO (0 = Nord, in senso orario), come in gdaldem e nel riferimento: -az 315
  // significa luce da Nord-Ovest. L'esposizione qui sopra è invece un angolo matematico (0 = Est,
  // antiorario), quindi va convertito. Passando 315 direttamente la luce arriva da Sud-Est e il
  // rilievo si legge in negativo: le vette sembrano valli.
  const az = ((90 - sunAzimuth) * Math.PI) / 180;
  const incidence = [
    '+',
    ['*', ['var', 'sinEl'], ['cos', slope]],
    ['*', ['var', 'cosEl'], ['sin', slope], ['cos', ['-', az, aspect]]],
  ];
  // il clamp serve prima della potenza: sui versanti opposti al sole l'incidenza è negativa e una
  // potenza su un negativo non è definita
  const light = ['^', ['clamp', incidence, 0, 1], ['var', 'gamma']];

  /**
   * Componente di pendenza, indipendente dalla direzione della luce.
   *
   * Il riferimento da z14 somma all'ombreggiatura un secondo strato (`#slope10m`, opacity 0,15,
   * comp-op overlay) che scurisce i versanti ripidi ovunque siano orientati. Senza, il rilievo
   * risulta piatto: a z16 la deviazione standard del riferimento è 30 contro la nostra 19, e la
   * differenza non si recupera con la sola luce radente.
   */
  return ['*', light, ['-', 1, ['*', ['var', 'slope'], ['sin', slope]]]];
}

/**
 * Grigio della sola pendenza, centrato sul neutro.
 *
 * Composto in `overlay`, un valore sopra la metà SCHIARISCE e sotto SCURISCE: i pianori si alzano e
 * i versanti ripidi si abbassano, e l'escursione dei toni cresce senza spostare la luminosità media.
 * È ciò che il riferimento ottiene con `#slope10m` in `comp-op: overlay`.
 */
function slopeGray(): Expr {
  /**
   * La pendenza si calcola su una finestra più larga della luce (P = 3).
   *
   * È il MODULO del gradiente: non avendo la direzionalità della luce a mascherare le
   * irregolarità, e composta in `overlay` con un peso alto, le amplifica. Con la stessa finestra
   * della luce disegnava strisce diagonali parallele alle curve di livello, ben visibili con i soli
   * layer d'ombra accesi — mentre la luce, da sola, era già liscia. Il passo è la risoluzione del
   * DEM, non quella della vista, per la stessa ragione di `incidenceGray`.
   */
  const P = 3;
  const dp = ['*', 8 * P, ['var', 'passoDem']];
  const vert = ['var', 'vert'];
  const dzdx = ['/', ['*', vert, hornDiff(true, P)], dp];
  const dzdy = ['/', ['*', vert, hornDiff(false, P)], dp];
  const slope = ['atan', ['^', ['+', ['^', dzdx, 2], ['^', dzdy, 2]], 0.5]];
  // 0,35 è la pendenza attorno a cui il contributo si annulla
  return ['clamp', ['+', 0.5, ['*', ['var', 'slope'], ['-', 0.35, ['sin', slope]]]], 0, 1];
}

/**
 * Dato di una tile del DEM: l'URL da cui scaricarla, i byte del PNG già in cache, o `null` se si sa
 * che la tile non esiste.
 */
export type DemTileData = string | ArrayBuffer | null;

/**
 * Dice da dove prendere una tile del DEM. Di serie la rete; la mappa vettoriale passa il loader
 * cache-first delle aree scaricate (oc:9085 R5, `vector-offline.ts`).
 */
export type DemTileResolver = (z: number, x: number, y: number, url: string) => Promise<DemTileData>;

const networkDemTile: DemTileResolver = (_z, _x, _y, url) => Promise.resolve(url);

/**
 * Oltre questo tempo una tile del DEM chiesta per URL vale «assente». Una richiesta appesa terrebbe
 * la tile in caricamento, e la coda delle tile di OpenLayers ne carica al più 16 insieme.
 */
const DEM_TILE_TIMEOUT_MS = 8000;

/**
 * Carica una tile Terrarium del DEM e la decodifica in quote. `null` se la tile manca (404, rete).
 *
 * Accetta un URL o i byte del PNG già in cache ([R5]): in quel caso passa da un object URL, tolto
 * appena l'immagine è caricata o fallita. Per URL c'è un timeout (`DEM_TILE_TIMEOUT_MS`).
 */
function loadDemTile(data: DemTileData, size: number, ctx2d: CanvasRenderingContext2D): Promise<Float32Array | null> {
  if (data == null) {
    return Promise.resolve(null);
  }
  return new Promise(resolve => {
    const img = new Image();
    const objectUrl = typeof data === 'string' ? null : URL.createObjectURL(new Blob([data], {type: 'image/png'}));
    let timer: ReturnType<typeof setTimeout> | null = null;
    const release = (): void => {
      if (timer != null) {
        clearTimeout(timer);
      }
      if (objectUrl != null) {
        URL.revokeObjectURL(objectUrl);
      }
    };
    if (objectUrl == null) {
      timer = setTimeout(() => {
        img.onload = img.onerror = null;
        img.src = '';
        resolve(null);
      }, DEM_TILE_TIMEOUT_MS);
    }
    img.crossOrigin = 'anonymous';
    img.onerror = () => {
      release();
      resolve(null);
    };
    img.onload = () => {
      release();
      ctx2d.clearRect(0, 0, size, size);
      ctx2d.drawImage(img, 0, 0, size, size);
      const px = ctx2d.getImageData(0, 0, size, size).data;
      const elevations = new Float32Array(size * size);
      for (let i = 0, p = 0; i < elevations.length; i++, p += 4) {
        elevations[i] = px[p] * 256 + px[p + 1] + px[p + 2] / 256 - 32768;
      }
      resolve(elevations);
    };
    img.src = objectUrl ?? (data as string);
  });
}

/**
 * Sorgente del DEM con le quote GIÀ DECODIFICATE, in virgola mobile.
 *
 * Il PNG Terrarium codifica la quota come `R*256 + G + B/256`, e il canale blu avvolge a ogni METRO
 * di dislivello. La GPU però interpola le texture, e a ogni giro del blu l'interpolazione produce un
 * valore privo di senso: su un versante regolare quei giri cadono a distanza regolare e disegnano
 * strisce parallele alle curve di livello. Non si può nemmeno spegnere l'interpolazione — l'opzione
 * `interpolate` non ha effetto su `WebGLTile`, verificato misurando: acceso o spento, gli stessi
 * numeri.
 *
 * La cura è decodificare in JS, una volta per tile: nel `Float32Array` che ne esce la quota è un
 * numero solo, monotono, e interpolarlo è lecito. Lo shader legge `['band', 1]` e non deve più
 * ricomporre nulla.
 */
function elevationSource(
  sourceDef: DemSourceDef,
  resolveTile: DemTileResolver,
): {source: DataTileSource; clearCache: () => void} {
  const size = sourceDef.tileSize ?? 256;
  const url = sourceDef.tiles[0];
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx2d = canvas.getContext('2d', {willReadFrequently: true});

  /**
   * Il bordo (gutter): ogni tile arriva allo shader con GUTTER texel delle tile vicine attorno.
   * Senza, al bordo di una tile lo shader non vede le quote accanto, il gradiente si appiattisce e
   * l'ombra disegna linee chiare dritte lungo la griglia delle tile (con le quote fino a z14 e la
   * vista a z16 i bordi diventano lunghi e ben visibili). Lo shader legge fino a 3 texel di distanza
   * (la pendenza, P = 3): 4 bastano.
   */
  const GUTTER = 4;
  const side = size + 2 * GUTTER;
  // z/x/y -> Promise<Float32Array|null>: le vicine servono a più tile. Ogni voce è un
  // Float32Array di size × size (256 KB a 256 px): il limite resta basso perché sul mobile la
  // memoria si somma alla cache dei layer WebGL e alle texture della GPU (oc:9085, review finale).
  const cache = new Map<string, Promise<Float32Array | null>>();
  const elevationsOf = (z: number, x: number, y: number): Promise<Float32Array | null> => {
    const n = 2 ** z;
    if (y < 0 || y >= n) {
      return Promise.resolve(null);
    }
    x = ((x % n) + n) % n;
    const key = `${z}/${x}/${y}`;
    if (!cache.has(key)) {
      if (cache.size >= DEM_CACHE_MAX_TILES) {
        cache.delete(cache.keys().next().value);
      }
      const tileUrl = url
        .replace('{z}', String(z))
        .replace('{x}', String(x))
        .replace('{y}', String(y));
      // un errore del loader cache-first ripiega sulla rete
      cache.set(
        key,
        resolveTile(z, x, y, tileUrl)
          .catch(() => tileUrl)
          .then(data => loadDemTile(data, size, ctx2d)),
      );
    }
    return cache.get(key);
  };

  const source = new DataTileSource({
    minZoom: sourceDef.minzoom ?? 0,
    maxZoom: sourceDef.maxzoom ?? 14,
    tileSize: size,
    gutter: GUTTER,
    bandCount: 1,
    /**
     * Ora l'interpolazione è LECITA, ed è quella che serve in overzoom.
     *
     * Sulla texture RGB non lo era: il canale blu avvolge a ogni metro e interpolarlo produceva
     * strisce. Qui i valori sono quote in virgola mobile, monotone, e mediarne due adiacenti dà una
     * quota sensata. Serve oltre il maxzoom del DEM, dove un texel copre più pixel: senza, i suoi
     * bordi diventano un reticolo (a z17 metà delle righe e delle colonne).
     */
    interpolate: true,
    attributions: sourceDef.attribution,
    loader: async (z: number, x: number, y: number) => {
      // la tile e le 8 vicine; fuori copertura (404) la tile vale quota 0, così il bordo dell'area
      // generata non diventa un muro nell'ombra
      // riga per riga, come legge `band(j) * 3 + band(i)`; niente `flatMap`, che la lib di
      // TypeScript degli spec (prima di es2019) non conosce
      const neighbours: ReturnType<typeof elevationsOf>[] = [];
      for (const dy of [-1, 0, 1]) {
        for (const dx of [-1, 0, 1]) {
          neighbours.push(elevationsOf(z, x + dx, y + dy));
        }
      }
      const t = await Promise.all(neighbours);
      const center = t[4] ?? new Float32Array(size * size);
      const out = new Float32Array(side * side);
      const band = (v: number) => (v < 0 ? 0 : v < size ? 1 : 2);
      for (let j = -GUTTER; j < size + GUTTER; j++) {
        for (let i = -GUTTER; i < size + GUTTER; i++) {
          const neighbour = t[band(j) * 3 + band(i)];
          let q: number;
          if (neighbour) {
            q = neighbour[((j + size) % size) * size + ((i + size) % size)];
          } else {
            // vicina assente: si ripete il bordo della tile stessa
            const ci = Math.min(size - 1, Math.max(0, i));
            const cj = Math.min(size - 1, Math.max(0, j));
            q = center[cj * size + ci];
          }
          out[(j + GUTTER) * side + (i + GUTTER)] = q;
        }
      }
      return out;
    },
  });
  return {source, clearCache: () => cache.clear()};
}

/** Quante tile del DEM decodificate tiene in memoria `elevationSource` (circa 16 MB). */
const DEM_CACHE_MAX_TILES = 64;

/**
 * Tile rappresentate da ciascuno dei due layer WebGL del rilievo (dati e texture della GPU). Il
 * default di OpenLayers, 512, con il bordo vale fino a ~140 MB per layer: troppi per un telefono.
 * 128 coprono comunque i due livelli di zoom che OpenLayers chiede di poter tenere.
 */
const HILLSHADE_LAYER_CACHE_SIZE = 128;

/** Seno e coseno dell'elevazione del sole di una fascia, per le variabili dello shader. */
const sunElevationVars = (b: Partial<HillshadeBand>) => {
  const el = ((b.sunElevation ?? 45) * Math.PI) / 180;
  return {sinEl: Math.sin(el), cosEl: Math.cos(el)};
};

/**
 * Il livello di zoom che OpenLayers usa per le tile raster alla vista `zoom`: quello con la
 * risoluzione più vicina in valore assoluto (`linearFindNearest`), cioè il livello N da N - 0,585.
 * È il livello a cui cambiano gli stili del vettoriale in `wm-tiles`: con `Math.round` l'ombra
 * passava di fascia a N - 0,5.
 */
export const levelOf = (zoom: number): number => Math.floor(zoom + 0.585);

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Una fascia utilizzabile: intervallo di zoom e opacità numerici, opacità fra 0 e 1. */
function isValidBand(b: unknown): b is HillshadeBand {
  const band = b as HillshadeBand | null;
  return (
    band != null &&
    isFiniteNumber(band.zmin) &&
    isFiniteNumber(band.zmax) &&
    isFiniteNumber(band.opacity) &&
    band.opacity >= 0 &&
    band.opacity <= 1
  );
}

let webglAvailable: boolean | null = null;

/**
 * Dice se il browser dà un contesto WebGL. Senza, `WebGLHelper` di OpenLayers fallirebbe dentro il
 * ciclo di render della mappa intera: il rilievo va saltato prima di creare i layer. Il contesto di
 * prova si rilascia subito, perché i browser ne tengono aperti pochi; l'esito resta in memoria.
 */
export function isWebGLAvailable(): boolean {
  if (webglAvailable == null) {
    try {
      const gl = getContext(document.createElement('canvas')) as WebGLRenderingContext | null;
      webglAvailable = gl != null;
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      webglAvailable = false;
    }
  }
  return webglAvailable;
}

/**
 * Costruisce i due layer del rilievo dalla sorgente DEM dello style e dalle fasce di
 * `metadata['wm:hillshade']`. Lancia un errore se WebGL non c'è: chi chiama lascia la mappa piatta.
 * `resolveTile` sceglie da dove leggere le tile del DEM (di serie la rete).
 */
export function buildHillshade(
  demSource: object,
  allBands: HillshadeBand[],
  resolveTile: DemTileResolver = networkDemTile,
): Hillshade {
  if (!isWebGLAvailable()) {
    throw new Error('WebGL non disponibile: rilievo disattivato');
  }
  const sourceDef = demSource as DemSourceDef;
  if (!Array.isArray(sourceDef.tiles) || sourceDef.tiles.length === 0) {
    throw new Error('sorgente del DEM senza tiles');
  }
  // Una fascia senza `opacity` numerica farebbe fallire `setOpacity` (assert di `ol/layer/Base`)
  // dentro un listener della `View`, a mappa già disegnata: si scartano qui, e senza nessuna fascia
  // valida il rilievo non si costruisce.
  const bands = (Array.isArray(allBands) ? allBands : []).filter(isValidBand);
  if (bands.length === 0) {
    throw new Error('nessuna fascia valida in wm:hillshade');
  }
  const first: Partial<HillshadeBand> = bands[0];
  const gray = incidenceGray(first);

  const dem = elevationSource(sourceDef, resolveTile);
  const layer = new WebGLTileLayer({
    source: dem.source,
    cacheSize: HILLSHADE_LAYER_CACHE_SIZE,
    style: {
      variables: {
        vert: first.vert ?? 1,
        gamma: first.gamma ?? 1,
        slope: first.slope ?? 0,
        passoDem: 1,
        ...sunElevationVars(first),
      },
      color: ['color', ['*', 255, gray], ['*', 255, gray], ['*', 255, gray]],
    },
    opacity: first.opacity,
    // La classe decide come il layer si compone: `multiply` scurisce soltanto, `overlay` scurisce le
    // zone scure e SCHIARISCE quelle chiare — che è quello che fa il riferimento da z14 con
    // `#slope10m`. Con il solo multiply, alzare l'ombra per avere contrasto affonda la luminosità:
    // a z16 il contrasto passava da -9,6 a -5,8 ma la luminosità da -5 a -19.
    className: `ol-layer wm-hillshade wm-blend-${first.blend ?? 'multiply'}`,
    properties: {[HILLSHADE_LAYER_PROP]: true},
  });

  /**
   * Metri per texel del DEM al livello di tile realmente usato.
   *
   * Oltre il maxzoom del DEM la vista continua a ingrandire ma i texel restano quelli dell'ultimo
   * livello disponibile: il passo di campionamento si ferma lì. Senza questo, a z17 il gradiente
   * raddoppiava a ogni livello e saturava in bande nere.
   */
  const demStep = (zoom: number): number => {
    const tg = layer.getSource().getTileGrid();
    const zMax = tg.getMaxZoom();
    const z = Math.min(Math.max(levelOf(zoom), tg.getMinZoom()), zMax);
    return tg.getResolution(z);
  };

  /**
   * La fascia del livello; fuori dalle fasce, la più vicina. Prima si cadeva sempre sull'ULTIMA,
   * quella pensata per z17+: sotto z8 la mappa prendeva l'ombra di z16 (composizione normale a
   * 0,3), un velo grigio al posto del `multiply` di TGen, senza errori.
   */
  const bandOf = (z: number): Partial<HillshadeBand> =>
    bands.find(b => z >= b.zmin && z <= b.zmax) ??
    (bands.length && z < bands[0].zmin ? bands[0] : bands[bands.length - 1]) ??
    first;

  /**
   * La classe di composizione va sul canvas del layer, che esiste solo dopo il primo disegno.
   * Quando la vista nasce già al livello giusto la prima chiamata non trova il canvas: se si segnasse
   * la composizione come applicata senza riprovare, da z14 l'ombra resterebbe in `multiply` invece
   * che `normal` senza alcun errore. Per questo la classe si riallinea dopo ogni disegno finché non
   * coincide. In OpenLayers il canvas di un layer WebGL si raggiunge dall'helper del renderer.
   */
  const alignBlend = (): void => {
    const blend = layer.get('wm-blend') ?? 'multiply';
    const renderer = layer.getRenderer() as unknown as {helper?: {getCanvas?: () => HTMLCanvasElement}} | null;
    const target = renderer?.helper?.getCanvas?.() ?? null;
    if (!target || target.classList.contains(`wm-blend-${blend}`)) {
      return;
    }
    target.classList.remove(...BLEND_CLASSES);
    target.classList.add(`wm-blend-${blend}`);
  };
  layer.on('postrender', alignBlend);

  /** Opacità, esagerazione, luce e modo di composizione seguono le fasce. */
  const updateShade = (zoom: number): void => {
    const b = bandOf(levelOf(zoom));
    if (layer.getOpacity() !== b.opacity) {
      layer.setOpacity(b.opacity);
    }
    const vert = b.vert ?? 1;
    const gamma = b.gamma ?? 1;
    const slope = b.slope ?? 0;
    const passoDem = demStep(zoom);
    const el = b.sunElevation ?? 45;
    if (
      layer.get('wm-vert') !== vert ||
      layer.get('wm-gamma') !== gamma ||
      layer.get('wm-slope') !== slope ||
      layer.get('wm-passo') !== passoDem ||
      layer.get('wm-el') !== el
    ) {
      layer.set('wm-vert', vert);
      layer.set('wm-gamma', gamma);
      layer.set('wm-slope', slope);
      layer.set('wm-passo', passoDem);
      layer.set('wm-el', el);
      layer.updateStyleVariables({vert, gamma, slope, passoDem, ...sunElevationVars(b)});
    }
    layer.set('wm-blend', b.blend ?? 'multiply');
    alignBlend();
  };

  /**
   * Secondo layer, per la sola pendenza, composto in `overlay`.
   *
   * Serve un layer a parte perché il modo di composizione sta nel CSS della classe e non si cambia a
   * runtime: assegnarlo dopo la creazione non ha effetto (provato: la luminosità crollava perché
   * restava `multiply`).
   */
  const sg = slopeGray();
  const slopeLayer = new WebGLTileLayer({
    source: dem.source,
    cacheSize: HILLSHADE_LAYER_CACHE_SIZE,
    style: {
      variables: {vert: first.vert ?? 1, slope: first.slope ?? 0, passoDem: 1},
      color: ['color', ['*', 255, sg], ['*', 255, sg], ['*', 255, sg]],
    },
    opacity: first.slope ? 1 : 0,
    className: 'ol-layer wm-blend-overlay',
    properties: {[HILLSHADE_SLOPE_LAYER_PROP]: true},
  });

  const updateSlope = (zoom: number): void => {
    const b = bandOf(levelOf(zoom));
    const slope = b.slope ?? 0;
    const passoDem = demStep(zoom);
    slopeLayer.setOpacity(slope > 0 ? 1 : 0);
    if (slopeLayer.get('wm-slope') !== slope || slopeLayer.get('wm-passo') !== passoDem) {
      slopeLayer.set('wm-slope', slope);
      slopeLayer.set('wm-passo', passoDem);
      slopeLayer.updateStyleVariables({vert: b.vert ?? 1, slope, passoDem});
    }
  };

  /**
   * Quando entrambi i layer sono eliminati (ripiego raster, gruppo tolto, mappa distrutta) si
   * liberano le quote decodificate e la sorgente condivisa. `dispose()` di un layer chiama
   * `setSource(null)` prima di togliere i listener, quindi `change:source` arriva ancora.
   */
  let demReleased = false;
  const releaseDem = (): void => {
    if (demReleased || layer.getSource() != null || slopeLayer.getSource() != null) {
      return;
    }
    demReleased = true;
    dem.clearCache();
    dem.source.dispose();
  };
  layer.on('change:source', releaseDem);
  slopeLayer.on('change:source', releaseDem);

  return {
    layers: [layer, slopeLayer],
    updateOpacity: (zoom: number) => {
      updateShade(zoom);
      updateSlope(zoom);
    },
  };
}
