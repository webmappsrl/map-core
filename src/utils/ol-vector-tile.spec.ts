import MVT from 'ol/format/MVT';
import TileState from 'ol/TileState';
import VectorTile from 'ol/VectorTile';
import {initVectorTileLayer} from './ol';

// I pbf delle tracce esistono solo dal livello 5 al 13 (wm-package, `PBF_MIN_ZOOM`/`PBF_MAX_ZOOM`),
// e un pbf senza tracce risponde 404. Con OpenLayers 10 un tile di rendering con anche un solo pbf
// in errore non viene disegnato: alla prima apertura della mappa le tracce non comparivano finché
// un pan o uno zoom non provocava un altro rendering (oc:9073).
describe('initVectorTileLayer', () => {
  const url = 'https://example.com/{z}/{x}/{y}.pbf';

  it('la sorgente non chiede pbf sotto il livello 5', () => {
    const source = initVectorTileLayer(url, () => undefined, undefined).getSource();
    // la griglia della sorgente decide quali pbf si scaricano
    const grid = source.getTileGrid();
    // risoluzione della vista a zoom 5,96 (tile da 256 px), dove si ferma l'apertura della mappa
    const resolution = 156543.03392804097 / Math.pow(2, 5.96);

    expect(grid.getMinZoom()).toBe(5);
    expect(grid.getZForResolution(resolution, source.zDirection)).toBeGreaterThanOrEqual(5);
  });

  it('la sorgente non chiede pbf sopra il livello 13', () => {
    const source = initVectorTileLayer(url, () => undefined, undefined).getSource();

    expect(source.getTileGrid().getMaxZoom()).toBe(13);
  });

  describe('caricamento dei pbf', () => {
    /**
     * Carica un pbf con il loader della sorgente e aspetta che esca dal caricamento.
     *
     * @param status codice HTTP della risposta finta
     * @returns il tile dopo il caricamento
     */
    async function loadTile(status: number): Promise<VectorTile<any>> {
      spyOn(window, 'fetch').and.returnValue(
        Promise.resolve(new Response(status === 200 ? new ArrayBuffer(0) : null, {status})),
      );
      const source = initVectorTileLayer(url, () => undefined, undefined).getSource();
      const coord: [number, number, number] = [5, 16, 10];
      const tile = new VectorTile<any>(
        coord,
        TileState.IDLE,
        'https://example.com/5/16/10.pbf',
        new MVT(),
        source.getTileLoadFunction(),
      );
      tile.extent = source.getTileGrid().getTileCoordExtent(coord);
      tile.projection = source.getProjection();
      tile.load();
      for (let i = 0; i < 50 && tile.getState() === TileState.LOADING; i++) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      return tile;
    }

    it('un 404 è un pbf vuoto, non un errore', async () => {
      const tile = await loadTile(404);

      expect(tile.getState()).toBe(TileState.LOADED);
      expect(tile.getFeatures()).toEqual([]);
    });

    // S3, da cui la webapp legge i pbf, risponde 403 AccessDenied per un pbf che non esiste.
    it('un 403 è un pbf vuoto, non un errore', async () => {
      const tile = await loadTile(403);

      expect(tile.getState()).toBe(TileState.LOADED);
      expect(tile.getFeatures()).toEqual([]);
    });

    it('un errore del server resta un errore', async () => {
      const tile = await loadTile(500);

      expect(tile.getState()).toBe(TileState.ERROR);
    });
  });
});
