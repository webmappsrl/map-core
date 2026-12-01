import Icon from 'ol/style/Icon';
import ImageState from 'ol/ImageState';
import Style from 'ol/style/Style';
import {createIconFeatureFromHtml, createIconFromHtmlAndGeometry} from './ol';
import {createCanvasForHtml} from './img';

// Con OpenLayers 10 un `Icon` costruito su un `<img>` non ancora caricato resta in `LOADING`
// e non viene mai disegnato: i marker di partenza e arrivo delle tracce sparivano (oc:9073).
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32">' +
  '<circle cx="16" cy="16" r="16" fill="blue"/></svg>';

/**
 * Carica l'icona come fa il renderer e aspetta che smetta di caricare, con un tempo massimo.
 *
 * @param icon icona da caricare
 * @returns lo stato dell'immagine dell'icona alla fine dell'attesa
 */
async function loadIcon(icon: Icon): Promise<number> {
  icon.load();
  const ready = new Promise<void>(resolve => {
    if (icon.getImageState() === ImageState.LOADED) {
      resolve();
      return;
    }
    icon.listenImageChange(() => resolve());
  });
  await Promise.race([ready, new Promise(resolve => setTimeout(resolve, 2000))]);
  return icon.getImageState();
}

describe('icone OpenLayers create da HTML', () => {
  let canvas: HTMLCanvasElement;

  beforeEach(() => {
    canvas = document.createElement('canvas');
    canvas.id = 'canvas';
    document.body.appendChild(canvas);
  });

  afterEach(() => canvas.remove());

  it('createIconFeatureFromHtml: l\'icona arriva in LOADED', async () => {
    const feature = createIconFeatureFromHtml(SVG, [10.4, 43.7]);
    const icon = (feature.getStyle() as Style).getImage() as Icon;

    expect(await loadIcon(icon)).toBe(ImageState.LOADED);
  });

  it('createIconFromHtmlAndGeometry: l\'icona arriva in LOADED', async () => {
    // questa funzione disegna su un canvas con id `ol-map`
    const olMapCanvas = document.createElement('canvas');
    olMapCanvas.id = 'ol-map';
    document.body.appendChild(olMapCanvas);
    const style = createIconFromHtmlAndGeometry(SVG, [0, 0]);
    const icon = style.getImage() as Icon;

    expect(await loadIcon(icon)).toBe(ImageState.LOADED);
    olMapCanvas.remove();
  });

  it('createCanvasForHtml: restituisce un\'immagine già caricata, che un Icon può disegnare', async () => {
    const img = await createCanvasForHtml('<span>1</span>', 46);
    const icon = new Icon({anchor: [0.5, 0.5], img});

    expect(img.complete).toBeTrue();
    expect(await loadIcon(icon)).toBe(ImageState.LOADED);
  });
});
