import type {DemTileResolver} from './hillshade';
import {hasVectorAreas, resetVectorAreasMemo, updateStatus, vectorTileLocalForage} from './localForage';

/**
 * Offline della mappa di sfondo vettoriale (oc:9085 R5).
 *
 * Tutto vive in `vectorTileLocalForage` (store `vector-tiles`), separato dallo store `tiles` delle
 * aree raster, che non si tocca e non si migra. Le chiavi:
 *
 * - `${sourceId}/${z}/${x}/${y}` — una tile di una sorgente dello style (vettoriale o DEM del
 *   rilievo), valore `VectorTileRecord`: l'URL da cui è stata scaricata, i byte e le aree che la usano;
 * - `style/${areaId}` — lo style scaricato con l'area, con le sorgenti TileJSON già risolte;
 * - `sprite/${areaId}/json` e `sprite/${areaId}/png` — lo sprite, con l'URL esatto da cui viene;
 * - `keys/${areaId}` — le chiavi di tile che l'area usa, per toglierla senza scorrere tutto lo store;
 * - `area/${areaId}` — l'esito del download (`VectorAreaStatus`).
 */

/** Esito del download di un'area, in `area/${areaId}`. */
export interface VectorAreaStatus {
  /** `true` solo se tutte le richieste (style, sprite, tile) sono riuscite. */
  complete: boolean;
  /** Byte scaricati da questo download (le tile già presenti, condivise con altre aree, non contano). */
  size: number;
  /** Lo `style_url` della voce di mappa, così come arriva dal config (chiave di `getCachedVectorStyle`). */
  styleUrl: string;
  /** Istante del download (ms): fra più aree dello stesso `styleUrl` vince lo style più recente. */
  updatedAt?: number;
  /**
   * Versione dello style di rete al momento del download: gli URL delle tile e dello sprite, che
   * portano la versione dei dati (`styleVersion`). La confronta `isVectorAreaOutdated`.
   */
  version?: string;
}

/** Una tile salvata. `data` è `null` quando il server dice che la tile non esiste (204/404). */
interface VectorTileRecord {
  url: string;
  data: ArrayBuffer | null;
  areas: string[];
}

/** Sprite salvato: l'URL esatto chiesto da `ol-mapbox-style` e il contenuto. */
interface CachedSprite<T> {
  url: string;
  data: T;
}

/** Una sorgente da scaricare: template delle tile già assoluto e intervallo di zoom. */
interface OfflineSource {
  id: string;
  template: string;
  minzoom: number;
  maxzoom: number;
}

type StatusFn = typeof updateStatus;

const DOWNLOAD_CONCURRENCY = 6;
/** Tempo massimo di una tile in download: una richiesta appesa non deve fermare una corsia. */
const DOWNLOAD_TIMEOUT_MS = 30000;
/**
 * Tempo massimo di una tile chiesta dalla mappa. Una richiesta appesa tiene la tile in caricamento
 * e la coda delle tile di OpenLayers ne carica al più 16 insieme (8 durante un'animazione): poche
 * richieste appese fuori dall'area bastano a lasciare in coda anche le tile che stanno in cache.
 */
const MAP_TILE_TIMEOUT_MS = 8000;
/** Come sopra, ma con lo style dell'area: la rete non ha appena risposto, non vale la pena aspettarla. */
const MAP_TILE_TIMEOUT_FROM_CACHE_MS = 2000;

const tileKey = (sourceId: string, z: number, x: number, y: number): string =>
  `${sourceId}/${z}/${x}/${y}`;
const styleKey = (areaId: string): string => `style/${areaId}`;
const spriteKey = (areaId: string, kind: 'json' | 'png'): string => `sprite/${areaId}/${kind}`;
const keysKey = (areaId: string): string => `keys/${areaId}`;
const areaKey = (areaId: string): string => `area/${areaId}`;

// ---------------------------------------------------------------------------------------------
// Stato condiviso
// ---------------------------------------------------------------------------------------------

// `hasVectorAreas` (memo di «c'è almeno un'area?») sta in `localForage.ts`, accanto allo store,
// perché anche `clearMapCoreData` deve poterlo azzerare.

/**
 * Download e rimozioni girano uno alla volta: i riferimenti delle aree stanno dentro le tile
 * condivise (lettura-modifica-scrittura), e due operazioni in parallelo si perderebbero un'area.
 */
let queue: Promise<unknown> = Promise.resolve();
function serialize<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => undefined);
  return run;
}

// ---------------------------------------------------------------------------------------------
// API per l'app
// ---------------------------------------------------------------------------------------------

/**
 * Scarica per l'uso offline la mappa vettoriale di un'area (oc:9085 R5).
 *
 * Legge lo style da rete e salva: lo style (`style/${areaId}`), lo sprite, e per ogni sorgente
 * `type: 'vector'` e per il DEM del rilievo (`metadata['wm:hillshade'].source`) le tile di
 * `tileIds` (formato `z/x/y`, come `getTilesByGeometry`) dentro il `minzoom`/`maxzoom` della
 * sorgente; sotto il livello più basso di `tileIds` aggiunge i genitori fino al `minzoom`.
 *
 * Una tile fallita si riprova fino a due volte (`fetchTileWithRetry`). Un errore che resta non ferma
 * le altre richieste, ma lascia `area/${areaId}` con `complete: false`.
 * Riscaricare la stessa area completa ciò che manca: le tile già presenti con lo stesso URL non si
 * riscaricano. L'avanzamento arriva a `callBackStatusFn` come per `downloadTiles` (`map` da 0 a 1,
 * `size` in byte); come `downloadTiles` non manda `finish: true`, che resta a chi orchestra.
 *
 * @returns i byte scaricati.
 */
export function downloadVectorArea(
  areaId: string,
  tileIds: string[],
  styleUrl: string,
  callBackStatusFn: StatusFn = updateStatus,
): Promise<number> {
  return serialize(() => runDownload(areaId, tileIds, styleUrl, callBackStatusFn));
}

/**
 * Lo style salvato con un'area scaricata per questo `styleUrl`, o `null`. Fra più aree preferisce
 * quelle complete e, a parità, la più recente. Non rigetta mai.
 */
export async function getCachedVectorStyle(styleUrl: string): Promise<object | null> {
  try {
    if (!styleUrl || !(await hasVectorAreas())) {
      return null;
    }
    const keys = await vectorTileLocalForage.keys();
    const candidates: {areaId: string; status: VectorAreaStatus}[] = [];
    for (const key of keys) {
      if (!key.startsWith('area/')) {
        continue;
      }
      const status = await vectorTileLocalForage.getItem<VectorAreaStatus>(key);
      if (status?.styleUrl === styleUrl) {
        candidates.push({areaId: key.slice('area/'.length), status});
      }
    }
    candidates.sort(
      (a, b) =>
        Number(b.status.complete) - Number(a.status.complete) ||
        (b.status.updatedAt ?? 0) - (a.status.updatedAt ?? 0),
    );
    for (const {areaId} of candidates) {
      const style = await vectorTileLocalForage.getItem<any>(styleKey(areaId));
      if (isValidStyle(style)) {
        return style;
      }
    }
    return null;
  } catch (error) {
    console.error('[map-core] lettura dello style offline fallita', error);
    return null;
  }
}

/**
 * L'esito del download di un'area (`area/${areaId}`), o `null` se non c'è o lo storage non risponde.
 * `downloadVectorArea` non rigetta sulle richieste fallite: chi orchestra legge qui se l'area è
 * `complete`. Non rigetta mai.
 */
export async function getVectorAreaStatus(areaId: string): Promise<VectorAreaStatus | null> {
  try {
    return (await vectorTileLocalForage.getItem<VectorAreaStatus>(areaKey(areaId))) ?? null;
  } catch (error) {
    console.error('[map-core] lettura dell\'esito dell\'area vettoriale fallita', areaId, error);
    return null;
  }
}

/**
 * Toglie un'area vettoriale: style, sprite, esito, e le tile che nessun'altra area usa ancora.
 * Le tile condivise perdono solo il riferimento a questa area. Un errore dello storage si
 * registra e si rilancia: l'area può essere rimasta a metà, e chi chiama deve saperlo.
 */
export function removeVectorArea(areaId: string): Promise<void> {
  return serialize(async () => {
    try {
      const keys = (await vectorTileLocalForage.getItem<string[]>(keysKey(areaId))) ?? [];
      for (const key of keys) {
        const record = await vectorTileLocalForage.getItem<VectorTileRecord>(key);
        if (record == null) {
          continue;
        }
        const areas = (record.areas ?? []).filter(a => a !== areaId);
        if (areas.length === 0) {
          await vectorTileLocalForage.removeItem(key);
        } else if (areas.length !== record.areas.length) {
          await vectorTileLocalForage.setItem(key, {...record, areas});
        }
      }
      await Promise.all(
        [styleKey(areaId), spriteKey(areaId, 'json'), spriteKey(areaId, 'png'), keysKey(areaId), areaKey(areaId)].map(
          k => vectorTileLocalForage.removeItem(k),
        ),
      );
    } catch (error) {
      console.error('[map-core] rimozione dell\'area vettoriale fallita', areaId, error);
      throw error;
    } finally {
      resetVectorAreasMemo();
    }
  });
}

/**
 * Dice se i dati di un'area scaricata sono di una versione diversa da quella dello style di rete
 * attuale (gli URL di tile e sprite di `wm-tiles` portano la versione): l'app può proporre di
 * riscaricarla. `false` se l'area non c'è, se fu scaricata prima che si salvasse la versione, o se
 * la rete non risponde (non si può sapere: si registra un `console.warn`). Non rigetta mai.
 */
export async function isVectorAreaOutdated(areaId: string, styleUrl: string): Promise<boolean> {
  try {
    const status = await vectorTileLocalForage.getItem<VectorAreaStatus>(areaKey(areaId));
    if (status?.version == null) {
      return false;
    }
    const style = await fetchJson(styleUrl, 'no-cache', DOWNLOAD_TIMEOUT_MS);
    if (!isValidStyle(style)) {
      throw new Error(`Invalid style JSON from ${styleUrl}`);
    }
    return styleVersion(style) !== status.version;
  } catch (error) {
    console.warn('[map-core] versione dell\'area vettoriale non verificabile', areaId, error);
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Lettura cache-first, per `buildVectorBackgroundLayer`
// ---------------------------------------------------------------------------------------------

export interface VectorCacheReader {
  /** Da passare come `transformRequest` ad `apply` di `ol-mapbox-style`. */
  transformRequest: (url: string, type: string) => Promise<Response | string> | undefined;
  /** Loader cache-first delle tile DEM della sorgente `sourceId`, per `buildHillshade`. */
  demTileResolver: (sourceId: string) => DemTileResolver;
}

/**
 * Lettore cache-first per lo style che si sta applicando.
 *
 * Le tile si cercano sempre prima in `vectorTileLocalForage`, senza guardare `navigator.onLine`, e
 * si va in rete solo se mancano. Con lo style di rete (`fromCache: false`) una tile salvata vale
 * subito solo se il suo URL coincide con quello chiesto: lo style porta la versione dei dati negli
 * URL, e dopo un aggiornamento dei dati la rete dà la versione nuova invece di mescolare le due. Con
 * lo style della cache (`fromCache: true`, cioè la rete non ha risposto) vale subito qualunque tile
 * salvata per quella sorgente e coordinata.
 *
 * La rete ha un timeout (`MAP_TILE_TIMEOUT_MS`, più corto con lo style della cache). Se la richiesta
 * fallisce o scade, si usa comunque la tile salvata per quella sorgente e coordinata, anche di
 * un'altra versione: meglio dati vecchi di una mappa bianca proprio nell'area scaricata.
 *
 * Sprite JSON e immagine si servono dalla cache quando l'URL chiesto coincide con quello salvato
 * (lo sprite è versionato nell'URL); altrimenti rete.
 */
export function createVectorCacheReader(style: any, styleUrl: string, fromCache: boolean): VectorCacheReader {
  const matchers = buildTileMatchers(style, styleUrl);

  const networkTimeout = fromCache ? MAP_TILE_TIMEOUT_FROM_CACHE_MS : MAP_TILE_TIMEOUT_MS;

  /** La tile salvata per `key`: con `anyVersion` anche se viene da un altro URL. */
  const lookupTile = async (key: string, url: string, anyVersion: boolean): Promise<VectorTileRecord | null> => {
    if (!(await hasVectorAreas())) {
      return null;
    }
    try {
      const record = await vectorTileLocalForage.getItem<VectorTileRecord>(key);
      if (record != null && (anyVersion || record.url === url)) {
        return record;
      }
    } catch (error) {
      console.warn('[map-core] lettura tile offline fallita', key, error);
    }
    return null;
  };

  /**
   * Una tile: cache, poi rete con timeout, poi la cache di qualunque versione. `empty` è il valore
   * di «la tile non esiste» (204/404); se rete e cache mancano entrambe, rigetta.
   */
  const resolveTile = async <T>(
    key: string,
    url: string,
    fromNetwork: (response: Response) => Promise<T>,
    fromRecord: (record: VectorTileRecord) => T,
    empty: T,
  ): Promise<T> => {
    const cached = await lookupTile(key, url, fromCache);
    if (cached != null) {
      return fromRecord(cached);
    }
    try {
      const response = await fetchWithTimeout(url, networkTimeout);
      if (response.ok && response.status !== 204) {
        return await fromNetwork(response);
      }
      if (response.status === 204 || response.status === 404) {
        return empty;
      }
      throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      const stale = await lookupTile(key, url, true);
      if (stale != null) {
        return fromRecord(stale);
      }
      throw error;
    }
  };

  const loadTile = async (url: string): Promise<Response | string> => {
    const match = matchTile(matchers, url);
    if (match == null) {
      return url;
    }
    const key = tileKey(match.sourceId, match.z, match.x, match.y);
    if (!match.vector) {
      const record = await lookupTile(key, url, fromCache);
      return record != null ? new Response(record.data ?? new ArrayBuffer(0)) : url;
    }
    // Il loader delle tile vettoriali di `ol-mapbox-style` non guarda `response.ok`: un 404 arriverebbe
    // al parser MVT come HTML, per questo la rete la chiede `resolveTile` e una tile che non esiste
    // diventa una tile vuota. Senza rete né cache rigetta, e `ol-mapbox-style` mette la tile in errore.
    // Il body si legge qui e non nel loader di `ol-mapbox-style`, che non ha `catch` su
    // `arrayBuffer()`: un body interrotto lascerebbe la tile in caricamento per sempre. Letto qui,
    // l'errore passa dal `catch` di `resolveTile` (copia in cache, se c'è, o tile in errore).
    return resolveTile<Response>(
      key,
      url,
      response => response.arrayBuffer().then(data => new Response(data)),
      record => new Response(record.data ?? new ArrayBuffer(0)),
      new Response(new ArrayBuffer(0)),
    );
  };

  const loadSprite = async (url: string, kind: 'json' | 'png'): Promise<Response | string> => {
    const cached = await findCachedSprite(url, kind);
    if (cached == null) {
      return url;
    }
    return kind === 'json'
      ? new Response(JSON.stringify(cached.data), {headers: {'Content-Type': 'application/json'}})
      : new Response(cached.data as ArrayBuffer, {headers: {'Content-Type': 'image/png'}});
  };

  return {
    // `Promise.resolve` attorno all'async: con zone.js il `Promise` globale non è quello nativo, e
    // `ol-mapbox-style` riconosce la Promise dell'immagine dello sprite con `instanceof Promise`.
    transformRequest: (url: string, type: string) => {
      switch (type) {
        case 'Tiles':
          return Promise.resolve(loadTile(url));
        case 'Sprite':
          return Promise.resolve(loadSprite(url, 'json').catch(() => url));
        case 'SpriteImage':
          return Promise.resolve(loadSprite(url, 'png').catch(() => url));
        default:
          return undefined;
      }
    },
    // Il DEM passa dallo stesso percorso, con i byte del PNG al posto dell'URL: così anche le sue
    // richieste hanno il timeout. Senza rete né cache la tile vale «assente» (quota 0 ai bordi).
    demTileResolver: (sourceId: string) => (z, x, y, url) =>
      resolveTile<ArrayBuffer | null>(
        tileKey(sourceId, z, x, y),
        url,
        response => response.arrayBuffer(),
        record => record.data,
        null,
      ).catch(() => null),
  };
}

// ---------------------------------------------------------------------------------------------
// Download
// ---------------------------------------------------------------------------------------------

async function runDownload(
  areaId: string,
  tileIds: string[],
  styleUrl: string,
  callBackStatusFn: StatusFn,
): Promise<number> {
  let size = 0;
  let complete = true;
  let version: string | undefined;
  try {
    const previousKeys = (await vectorTileLocalForage.getItem<string[]>(keysKey(areaId))) ?? [];
    // L'esito si scrive subito come incompleto: se l'app si chiude a metà, l'area risulta tale
    // invece di conservare il `complete: true` di un download precedente.
    await writeStatus(areaId, {complete: false, size: 0, styleUrl, updatedAt: Date.now()});

    const style = await fetchJson(styleUrl, 'no-cache', DOWNLOAD_TIMEOUT_MS);
    if (!isValidStyle(style)) {
      throw new Error(`Invalid style JSON from ${styleUrl}`);
    }
    // prima di `collectOfflineSources`, che risolve le TileJSON e cambia lo style
    version = styleVersion(style);

    const {sources, ok: sourcesOk} = await collectOfflineSources(style, styleUrl);
    complete = complete && sourcesOk;

    await vectorTileLocalForage.setItem(styleKey(areaId), style);
    size += byteLength(JSON.stringify(style));

    const sprite = await downloadSprite(areaId, style.sprite, styleUrl);
    complete = complete && sprite.ok;
    size += sprite.size;

    const tasks = buildTileTasks(sources, tileIds);
    // Le chiavi si registrano PRIMA di scaricare, comprese quelle che forse non si salveranno: se il
    // download si interrompe (app chiusa, quota esaurita) `removeVectorArea` trova comunque ogni tile
    // che porta questa area. Una chiave in più è innocua: la rimozione salta le tile che non la usano.
    await vectorTileLocalForage.setItem(keysKey(areaId), [
      ...new Set([...previousKeys, ...tasks.map(t => t.key)]),
    ]);
    const savedKeys = new Set<string>(previousKeys);
    let done = 0;
    let quotaExceeded = false;
    // Interruttore di rete (oc:9085, review finale): con i nuovi tentativi una tile fallita costa
    // fino a ~94 s, e se la rete cade a metà un download di centinaia di tile terrebbe il pannello
    // aperto per decine di minuti. Ci si ferma dopo `MAX_CONSECUTIVE_TILE_FAILURES` tile fallite di
    // fila (una tile conta solo dopo i suoi tentativi, una riuscita azzera) o subito se il browser
    // si dichiara offline. L'area resta incompleta e riprendibile.
    let consecutiveFailures = 0;
    let networkDown = false;
    const shouldStop = (): boolean =>
      quotaExceeded ||
      networkDown ||
      (typeof navigator !== 'undefined' && navigator.onLine === false);
    await runPool(
      tasks,
      DOWNLOAD_CONCURRENCY,
      async task => {
        const result = await saveTile(areaId, task.key, task.url, shouldStop);
        if (result.ok) {
          savedKeys.add(task.key);
          size += result.size;
          consecutiveFailures = 0;
        } else {
          complete = false;
          quotaExceeded = quotaExceeded || result.quotaExceeded === true;
          consecutiveFailures++;
          networkDown = networkDown || consecutiveFailures >= MAX_CONSECUTIVE_TILE_FAILURES;
        }
        done++;
        callBackStatusFn({finish: false, map: done / tasks.length, size});
      },
      shouldStop,
    );
    if (done < tasks.length) {
      // download fermato prima della fine: le tile non tentate mancano
      complete = false;
    }
    if (quotaExceeded) {
      console.error('[map-core] spazio esaurito: download della mappa vettoriale interrotto', areaId);
    } else if (done < tasks.length) {
      console.error('[map-core] rete non disponibile: download della mappa vettoriale interrotto', areaId);
    }
    if (tasks.length === 0 || done < tasks.length) {
      callBackStatusFn({finish: false, map: 1, size});
    }

    // a download finito l'elenco si stringe alle chiavi davvero salvate (a meno che la scrittura
    // fallisca: resta quello largo, che è comunque sicuro)
    await vectorTileLocalForage.setItem(keysKey(areaId), [...savedKeys]).catch(() => undefined);
  } catch (error) {
    console.error('[map-core] download della mappa vettoriale fallito', areaId, error);
    complete = false;
    callBackStatusFn({finish: false, map: 1, size});
  }

  await writeStatus(areaId, {complete, size, styleUrl, updatedAt: Date.now(), version});
  return size;
}

async function writeStatus(areaId: string, status: VectorAreaStatus): Promise<void> {
  try {
    await vectorTileLocalForage.setItem(areaKey(areaId), status);
  } catch (error) {
    console.error('[map-core] salvataggio dell\'esito del download fallito', areaId, error);
  } finally {
    resetVectorAreasMemo();
  }
}

/**
 * La versione di uno style di rete: per ogni sorgente i suoi `tiles` (o l'`url` TileJSON), più lo
 * sprite. In `wm-tiles` sono gli URL a portare la versione dei dati e dello sprite.
 */
function styleVersion(style: any): string {
  const sources = Object.entries<any>(style.sources ?? {})
    .map(([id, def]) => [id, def?.tiles ?? def?.url ?? null])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify({sources, sprite: style.sprite ?? null});
}

/**
 * Le sorgenti da scaricare: le vettoriali e quella del rilievo. Una sorgente con `url` (TileJSON)
 * viene risolta e scritta nello style da salvare (`tiles`, `minzoom`, `maxzoom`), così offline lo
 * style salvato basta a sé. Le altre raster non si scaricano: lo style di `wm-tiles` non ne ha.
 */
async function collectOfflineSources(
  style: any,
  styleUrl: string,
): Promise<{sources: OfflineSource[]; ok: boolean}> {
  const demId = style.metadata?.['wm:hillshade']?.source;
  const sources: OfflineSource[] = [];
  let ok = true;
  for (const [id, def] of Object.entries<any>(style.sources ?? {})) {
    if (def?.type !== 'vector' && id !== demId) {
      continue;
    }
    if (!Array.isArray(def.tiles) && typeof def.url === 'string') {
      try {
        const tileJsonUrl = resolveUrl(def.url, styleUrl);
        const tileJson = await fetchJson(tileJsonUrl, 'no-cache', DOWNLOAD_TIMEOUT_MS);
        def.tiles = (tileJson?.tiles ?? []).map((t: string) => resolveUrl(t, tileJsonUrl));
        def.minzoom = def.minzoom ?? tileJson?.minzoom;
        def.maxzoom = def.maxzoom ?? tileJson?.maxzoom;
        def.scheme = def.scheme ?? tileJson?.scheme;
        delete def.url;
      } catch (error) {
        console.warn(`[map-core] TileJSON della sorgente '${id}' non scaricato`, error);
        ok = false;
        continue;
      }
    }
    const template = Array.isArray(def.tiles) && def.tiles.length > 0 ? resolveUrl(def.tiles[0], styleUrl) : null;
    if (template == null || def.scheme === 'tms' || !isSupportedTemplate(template)) {
      console.warn(`[map-core] sorgente '${id}' non scaricabile offline (template non supportato)`, template);
      ok = false;
      continue;
    }
    sources.push({
      id,
      template,
      minzoom: Number.isFinite(def.minzoom) ? def.minzoom : 0,
      maxzoom: Number.isFinite(def.maxzoom) ? def.maxzoom : 22,
    });
  }
  return {sources, ok};
}

/**
 * Le richieste di tile, una per chiave. Per ogni sorgente si tengono i `tileIds` dentro il suo
 * intervallo di zoom; sotto il livello più basso di `tileIds` (di solito 5) si aggiungono i
 * genitori fino al `minzoom` della sorgente, perché offline anche lo zoom lontano abbia una mappa.
 */
function buildTileTasks(sources: OfflineSource[], tileIds: string[]): {key: string; url: string}[] {
  const coords = (tileIds ?? [])
    .map(id => id.split('/').map(Number))
    .filter(c => c.length === 3 && c.every(Number.isInteger));
  if (coords.length === 0) {
    return [];
  }
  const lowest = Math.min(...coords.map(([z]) => z));
  const tasks = new Map<string, string>();
  for (const source of sources) {
    const add = (z: number, x: number, y: number): void => {
      if (z < source.minzoom || z > source.maxzoom) {
        return;
      }
      const key = tileKey(source.id, z, x, y);
      if (!tasks.has(key)) {
        tasks.set(
          key,
          source.template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y)),
        );
      }
    };
    for (const [z, x, y] of coords) {
      add(z, x, y);
      if (z === lowest) {
        for (let pz = z - 1; pz >= source.minzoom; pz--) {
          const shift = z - pz;
          add(pz, x >> shift, y >> shift);
        }
      }
    }
  }
  return [...tasks].map(([key, url]) => ({key, url}));
}

/**
 * Scarica e salva una tile, aggiungendo l'area ai suoi riferimenti. Se c'è già con lo stesso URL
 * si aggiunge solo il riferimento. Se c'è con un URL diverso (dati di una versione precedente) si
 * sovrascrive con la nuova, tenendo i riferimenti delle altre aree.
 */
async function saveTile(
  areaId: string,
  key: string,
  url: string,
  shouldStop: () => boolean = () => false,
): Promise<{ok: boolean; size: number; quotaExceeded?: boolean}> {
  try {
    const existing = await vectorTileLocalForage.getItem<VectorTileRecord>(key);
    if (existing != null && existing.url === url) {
      if (!existing.areas.includes(areaId)) {
        await vectorTileLocalForage.setItem(key, {...existing, areas: [...existing.areas, areaId]});
        return {ok: true, size: 0};
      }
      // Ripresa di un download interrotto della stessa area: la tile non si riscarica, ma conta
      // nella dimensione, altrimenti l'area completata al secondo tentativo risulterebbe più piccola.
      return {ok: true, size: existing.data?.byteLength ?? 0};
    }
    const fetched = await fetchTileWithRetry(url, shouldStop);
    if (!fetched.ok) {
      return {ok: false, size: 0};
    }
    const areas = existing?.areas?.includes(areaId) ? existing.areas : [...(existing?.areas ?? []), areaId];
    const record: VectorTileRecord = {url, data: fetched.data, areas};
    await vectorTileLocalForage.setItem(key, record);
    return {ok: true, size: fetched.data?.byteLength ?? 0};
  } catch (error) {
    console.warn('[map-core] tile offline non salvata', key, error);
    return {ok: false, size: 0, quotaExceeded: isQuotaExceeded(error)};
  }
}

/** Tile fallite di fila (dopo i loro tentativi) oltre le quali il download si ferma. */
const MAX_CONSECUTIVE_TILE_FAILURES = 10;

/** Attese prima dei nuovi tentativi di una tile fallita: un elemento per tentativo. */
const TILE_RETRY_DELAYS_MS = [1000, 3000];

/**
 * `fetchTile` con fino a `TILE_RETRY_DELAYS_MS.length` nuovi tentativi (oc:9085, review finale):
 * su una rete mobile un errore isolato è frequente, e una sola tile mancante lascia l'area
 * incompleta. Ogni tentativo ha il suo `DOWNLOAD_TIMEOUT_MS`. Se nel frattempo il download si è
 * fermato (`shouldStop`: quota esaurita, rete caduta o offline) non si riprova.
 */
async function fetchTileWithRetry(
  url: string,
  shouldStop: () => boolean,
): Promise<{ok: true; data: ArrayBuffer | null} | {ok: false}> {
  let fetched = await fetchTile(url);
  for (const delay of TILE_RETRY_DELAYS_MS) {
    if (fetched.ok || shouldStop()) {
      break;
    }
    await new Promise(resolve => setTimeout(resolve, delay));
    if (shouldStop()) {
      break;
    }
    fetched = await fetchTile(url);
  }
  return fetched;
}

/**
 * Una tile dalla rete. 204 e 404 valgono come «la tile non esiste» (il server di `wm-tiles` dà 204
 * per le vettoriali vuote e 404 per il DEM fuori copertura): sono un esito riuscito con `data: null`.
 */
async function fetchTile(url: string): Promise<{ok: true; data: ArrayBuffer | null} | {ok: false}> {
  try {
    const response = await fetchWithTimeout(url, DOWNLOAD_TIMEOUT_MS, {cache: 'no-store'});
    if (response.status === 204 || response.status === 404) {
      return {ok: true, data: null};
    }
    if (!response.ok) {
      return {ok: false};
    }
    return {ok: true, data: await response.arrayBuffer()};
  } catch {
    return {ok: false};
  }
}

/**
 * Scarica lo sprite con gli stessi URL che chiederà `ol-mapbox-style` (`apply.js`): base risolta
 * sullo style, `@2x` se `devicePixelRatio >= 1.5`, e per il JSON il ripiego senza `@2x`. L'immagine
 * `ol-mapbox-style` la chiede sempre con il fattore del dispositivo, anche dopo il ripiego del JSON.
 * Si supporta uno sprite solo (stringa, o array di un elemento): le chiavi ne prevedono uno.
 */
async function downloadSprite(
  areaId: string,
  sprite: unknown,
  styleUrl: string,
): Promise<{ok: boolean; size: number}> {
  if (sprite == null) {
    await vectorTileLocalForage.removeItem(spriteKey(areaId, 'json'));
    await vectorTileLocalForage.removeItem(spriteKey(areaId, 'png'));
    return {ok: true, size: 0};
  }
  let spriteUrl: string | null = null;
  if (typeof sprite === 'string') {
    spriteUrl = sprite;
  } else if (Array.isArray(sprite) && sprite.length === 1 && typeof sprite[0]?.url === 'string') {
    spriteUrl = sprite[0].url;
  }
  if (spriteUrl == null) {
    console.warn('[map-core] sprite multipli non supportati offline', sprite);
    return {ok: false, size: 0};
  }
  try {
    const base = new URL(decodeURI(new URL(spriteUrl, styleUrl).href));
    const sizeFactor = typeof window !== 'undefined' && window.devicePixelRatio >= 1.5 ? '@2x' : '';
    const variant = (factor: string, ext: string): string =>
      base.origin + base.pathname + factor + ext + base.search;

    let jsonUrl = variant(sizeFactor, '.json');
    let json = await fetchJson(jsonUrl, 'no-store', DOWNLOAD_TIMEOUT_MS).catch(() => null);
    if (json == null && sizeFactor !== '') {
      jsonUrl = variant('', '.json');
      json = await fetchJson(jsonUrl, 'no-store', DOWNLOAD_TIMEOUT_MS).catch(() => null);
    }
    if (json == null) {
      return {ok: false, size: 0};
    }
    const pngUrl = variant(sizeFactor, '.png');
    const pngResponse = await fetchWithTimeout(pngUrl, DOWNLOAD_TIMEOUT_MS, {cache: 'no-store'});
    if (!pngResponse.ok) {
      return {ok: false, size: 0};
    }
    const png = await pngResponse.arrayBuffer();
    await vectorTileLocalForage.setItem<CachedSprite<object>>(spriteKey(areaId, 'json'), {url: jsonUrl, data: json});
    await vectorTileLocalForage.setItem<CachedSprite<ArrayBuffer>>(spriteKey(areaId, 'png'), {url: pngUrl, data: png});
    return {ok: true, size: byteLength(JSON.stringify(json)) + png.byteLength};
  } catch (error) {
    console.warn('[map-core] sprite offline non scaricato', error);
    return {ok: false, size: 0};
  }
}

async function findCachedSprite(url: string, kind: 'json' | 'png'): Promise<CachedSprite<unknown> | null> {
  if (!(await hasVectorAreas())) {
    return null;
  }
  const suffix = `/${kind}`;
  const keys = await vectorTileLocalForage.keys();
  for (const key of keys) {
    if (key.startsWith('sprite/') && key.endsWith(suffix)) {
      const cached = await vectorTileLocalForage.getItem<CachedSprite<unknown>>(key);
      if (cached?.url === url) {
        return cached;
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Corrispondenza URL → sorgente
// ---------------------------------------------------------------------------------------------

interface TileMatcher {
  sourceId: string;
  vector: boolean;
  regex: RegExp;
}

/**
 * Da ogni template di tile dello style una regex che riconosce l'URL chiesto da `ol-mapbox-style`
 * (che risolve i template sullo style con `decodeURI(new URL(t, styleUrl).href)`, come qui) e ne
 * estrae `z`, `x`, `y`. Le sorgenti TileJSON dello style di rete non hanno template noti: le loro
 * tile vanno sempre in rete; nello style salvato sono già risolte.
 */
function buildTileMatchers(style: any, styleUrl: string): TileMatcher[] {
  const matchers: TileMatcher[] = [];
  for (const [id, def] of Object.entries<any>(style?.sources ?? {})) {
    if (!Array.isArray(def?.tiles) || def.scheme === 'tms') {
      continue;
    }
    for (const t of def.tiles) {
      let template: string;
      try {
        template = resolveUrl(t, styleUrl);
      } catch {
        continue;
      }
      if (!isSupportedTemplate(template)) {
        continue;
      }
      const pattern = template
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace('\\{z\\}', '(?<z>\\d+)')
        .replace('\\{x\\}', '(?<x>\\d+)')
        .replace('\\{y\\}', '(?<y>\\d+)');
      matchers.push({sourceId: id, vector: def.type === 'vector', regex: new RegExp(`^${pattern}$`)});
    }
  }
  return matchers;
}

function matchTile(
  matchers: TileMatcher[],
  url: string,
): {sourceId: string; vector: boolean; z: number; x: number; y: number} | null {
  for (const m of matchers) {
    const groups = m.regex.exec(url)?.groups;
    if (groups != null) {
      return {sourceId: m.sourceId, vector: m.vector, z: +groups.z, x: +groups.x, y: +groups.y};
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Utilità
// ---------------------------------------------------------------------------------------------

/** Un template con `{z}`, `{x}`, `{y}` e nessun altro segnaposto (`{-y}`, `{quadkey}`, `{bbox-…}`). */
function isSupportedTemplate(template: string): boolean {
  const rest = template.replace('{z}', '').replace('{x}', '').replace('{y}', '');
  return template.includes('{z}') && template.includes('{x}') && template.includes('{y}') && !/\{[^}]*\}/.test(rest);
}

function resolveUrl(url: string, base: string): string {
  return decodeURI(new URL(url, base).href);
}

function isValidStyle(style: any): boolean {
  return style != null && typeof style === 'object' && Array.isArray(style.layers);
}

async function fetchJson(url: string, cache: RequestCache, timeoutMs: number): Promise<any> {
  const response = await fetchWithTimeout(url, timeoutMs, {cache});
  if (!response.ok) {
    throw new Error(`Could not load ${url}: ${response.status} ${response.statusText}`);
  }
  return response.json();
}

/**
 * `fetch` che rigetta dopo `timeoutMs`, interrompendo la richiesta. Con `AbortController` e non con
 * `AbortSignal.timeout`, che le WebView iOS più vecchie non hanno.
 */
async function fetchWithTimeout(url: string, timeoutMs: number, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {...init, signal: controller.signal});
  } finally {
    clearTimeout(timer);
  }
}

/** Spazio dello storage esaurito: IndexedDB lo segnala come `QuotaExceededError` (codice 22). */
function isQuotaExceeded(error: unknown): boolean {
  const e = error as {name?: string; code?: number} | null;
  return e?.name === 'QuotaExceededError' || e?.code === 22;
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * Esegue `worker` su ogni elemento con al più `limit` operazioni in corso. Non rigetta per un
 * elemento. Quando `shouldStop` diventa vero non parte più nulla (le operazioni in corso finiscono).
 */
async function runPool<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
  shouldStop: () => boolean = () => false,
): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length && !shouldStop()) {
      const item = items[next++];
      try {
        await worker(item);
      } catch (error) {
        console.warn('[map-core] download offline: richiesta fallita', error);
      }
    }
  };
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, lane));
}
