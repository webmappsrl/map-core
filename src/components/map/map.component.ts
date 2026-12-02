import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChange,
  SimpleChanges,
  ViewChild,
  ViewEncapsulation,
  computed,
  signal,
} from '@angular/core';
import View, {FitOptions} from 'ol/View';
import {BehaviorSubject, Observable, ReplaySubject} from 'rxjs';
import {delay, filter, shareReplay, take} from 'rxjs/operators';

import {MapBrowserEvent} from 'ol';
import Collection from 'ol/Collection';
import {defaults as defaultControls, FullScreen} from 'ol/control';
import ScaleLineControl from 'ol/control/ScaleLine';
import {Extent} from 'ol/extent';
import SimpleGeometry from 'ol/geom/SimpleGeometry';
import {Interaction} from 'ol/interaction';
import {defaults as defaultInteractions} from 'ol/interaction.js';
import TileLayer from 'ol/layer/Tile';
import BaseLayer from 'ol/layer/Base';
import OlMap from 'ol/Map';
import XYZ from 'ol/source/XYZ';

import {buildTileLayers, CustomTileSource, extentFromLonLat} from '../../../src/utils/ol';
import {
  isBackgroundLayer,
  refreshBackgroundAfterZoomOut,
  USE_MAPLIBRE_BACKGROUND,
} from '../../utils/vector-background';
import {
  DATA_LAYER_CLASS_NAME,
  DEF_MAP_ROTATION_DURATION,
  initExtent,
  scaleMinWidth,
  scaleUnits,
} from '../../readonly/constants';
import {ICONTROLSBUTTON, IMAP} from '../../types/model';
import {ActivatedRoute} from '@angular/router';
import {wmMapCustomTrackDrawTrackDirective} from '@map-core/directives';
import {WmMapControls} from '../controls/controls.map';

/**
 * Densità di disegno della mappa quando fra le mappe di sfondo c'è una vettoriale (oc:9085).
 *
 * Lo sfondo vettoriale ha ~30 layer `hybrid` con un canvas per tile ciascuno, e il loro costo
 * scala con i pixel. Misurato nella webapp a densità 2 (1728x854), nelle zone mai viste: p90 del
 * frame 93-99 ms e picchi fino a 606 ms; a densità 1 p90 64 ms e picco 115 ms. Sui dispositivi
 * touch si disegna a 1, come la preview di `wm-tiles`, anche per il tetto di memoria dei canvas
 * di Safari su iPhone; altrove al massimo 1,5. L'opzione vale per tutta la mappa, quindi anche
 * tracce e POI sono un po' meno nitidi sugli schermi ad alta densità. Senza vettoriali resta la
 * densità del dispositivo, come prima.
 */
function backgroundPixelRatio(tiles: unknown): number | undefined {
  const entries = Array.isArray(tiles) ? tiles : [];
  const hasVector = entries.some((entry: {source_type?: string}) => entry?.source_type === 'vector');
  // Con MapLibre lo sfondo non usa canvas OpenLayers per tile: la densità resta quella del dispositivo.
  if (!hasVector || USE_MAPLIBRE_BACKGROUND || typeof window === 'undefined') {
    return undefined;
  }
  const dpr = window.devicePixelRatio || 1;
  const coarse = window.matchMedia?.('(pointer: coarse)')?.matches === true;
  return coarse ? 1 : Math.min(dpr, 1.5);
}

@Component({
  standalone: false,
  selector: 'wm-map',
  templateUrl: './map.component.html',
  styleUrls: ['./map.component.scss'],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WmMapComponent implements OnChanges, AfterViewInit, OnDestroy {
  private _centerExtent: Extent;
  private _customDrawDirective: wmMapCustomTrackDrawTrackDirective;
  private _directiveRegistry = new Map();
  private _view: View;

  @Input() set wmMapCloseTopRightBtns(selector: string) {
    this.wmMapCloseTopRightBtnsEVT$.emit(selector);
  }

  @Input() set wmMapConf(conf: IMAP) {
    this.wmMapConf$.next(conf);
  }

  @Input('wmMapFilters') filters: any;
  private _translationCallbackSig = signal<(any) => string>(value => {
    if (value == null) return '';
    if (typeof value === 'string') return value;
    for (const val in value) {
      if (value[val]) {
        return value[val];
      }
    }
  });

  @Input('wmMapTranslationCallback')
  set translationCallback(value: (any) => string) {
    this._translationCallbackSig.set(value ?? (v => v));
  }

  get translationCallback(): (any) => string {
    return this._translationCallbackSig();
  }
  @Input() wmMapFullscreen: boolean = false;
  @Input() wmMapOnly: boolean = false;
  @Input() wmMapEnableMapControls: boolean = false;
  @Input() wmMapPadding: number[] | null;
  @Output() clickEVT$: EventEmitter<MapBrowserEvent<PointerEvent>> = new EventEmitter<
    MapBrowserEvent<PointerEvent>
  >();
  @Output() wmMapCloseTopRightBtnsEVT$: EventEmitter<string> = new EventEmitter();
  @Output() wmMapEmptyClickEVT$ = new ReplaySubject<MapBrowserEvent<PointerEvent>>(1);
  @Output() wmMapOverlayEVT$: EventEmitter<string | null> = new EventEmitter(null);
  @Output() wmMapRotateEVT$: EventEmitter<number> = new EventEmitter();
  @Output() wmMapToggleDataEVT$: EventEmitter<{type: 'layers' | 'pois' | 'ugc'; toggle: boolean}> =
    new EventEmitter();
  @ViewChild('mapContainer') mapContainer: ElementRef;
  @ViewChild('scaleLineContainer') scaleLineContainer: ElementRef;
  @ViewChild(WmMapControls) wmMapControls: WmMapControls;

  customTrackEnabled$: Observable<boolean>;
  isInit$: BehaviorSubject<boolean> = new BehaviorSubject(false);
  map: OlMap;
  map$: BehaviorSubject<OlMap> = new BehaviorSubject<OlMap>(null as OlMap);
  mapDegrees: number;
  queryParams$ = this._route.queryParams.pipe(shareReplay(1));
  tileLayers: BaseLayer[] = [];
  private _selectedTileSig = signal<ICONTROLSBUTTON | null>(null);

  currentTileLabel = computed(() => {
    const tile = this._selectedTileSig();
    const translated = this._translationCallbackSig()(tile?.label ?? null);
    return translated || null;
  });

  currentTileLink = computed(() => {
    const tile = this._selectedTileSig();
    return tile?.link ?? null;
  });
  wmMapConf$: BehaviorSubject<IMAP | null> = new BehaviorSubject<IMAP>(null);

  constructor(private _route: ActivatedRoute) {}

  /**
   * @description
   * Method that gets called whenever there are changes to the input properties.
   * This method is used to detect changes in the input properties of the component.
   * If the reset property changes and its new value is not null, the _reset method is called.
   * If the wmMapPadding property changes and _view is not null, the _view.fit() method is called to fit the centerExtent with the specified padding and maxZoom.
   *
   * @param changes An object containing all input property changes.
   * @returns void.
   */
  ngOnChanges(changes: SimpleChanges): void {
    this._handleResetChange(changes.reset);
    this._handleWmMapPaddingChange(changes.wmMapPadding);
    this._handleFiltersChange(changes.filters);
  }

  /**
   * @description
   * Executes initialization of the map after view initialization.
   * This function subscribes to the _wmMapConf$ observable and initializes the map with the given configuration
   * after view initialization. If the observable emits a value that is null, then nothing happens.
   *
   * @returns void
   */
  ngAfterViewInit(): void {
    this.wmMapConf$
      .pipe(
        filter(f => f != null),
        take(1),
        delay(250),
      )
      .subscribe(conf => {
        this._initMap(conf);
      });
  }

  ngOnDestroy(): void {
    // `map.dispose()` non tocca i layer, e un `LayerGroup` non smonta i figli: i layer WebGL del
    // rilievo (oc:9085) trattengono il loro contesto nella cache dei canvas di OpenLayers finché non
    // vengono eliminati, e dopo pochi rimontaggi di `<wm-map>` il browser rifiuta nuovi contesti
    // («Too many active WebGL contexts»). Si eliminano quindi i layer foglia dello sfondo, dopo la
    // mappa, così nessun frame li disegna più. La mappa può mancare se `_initMap` non è mai partito.
    // Dopo le foglie si eliminano anche le voci dello sfondo (i gruppi della vettoriale): un `apply`
    // di `ol-mapbox-style` ancora in corso vede il gruppo eliminato e si ferma, senza riempirlo né
    // aggiungere il rilievo a una mappa che non c'è più.
    if (this.map != null) {
      const backgroundLayers = this.map.getAllLayers().filter(layer => isBackgroundLayer(layer));
      this.map.dispose();
      backgroundLayers.forEach(layer => layer.dispose());
    }
    this.tileLayers.forEach(layer => layer.dispose());
    this.tileLayers = [];
    this.map = null;
    this._view = null;
    this.isInit$.next(false);
  }

  /**
   * Sets the base tile layer source for the map.
   * @param tile The URL template for the tile layer.
   * @returns The XYZ source object for the tile layer.
   */
  @Input() initBaseSource(tile: string): XYZ {
    if (tile === '') {
      return null;
    }
    return new XYZ({
      url: tile,
      cacheSize: 50000,
    });
  }

  /**
   * @description
   * Fits the map view to a given geometry or extent.
   * // Fit the map view to a polygon feature
   * const polygonFeature = new Feature(new Polygon([[[0,0], [1,1], [2,0]]]));
   * map.fitView(polygonFeature.getGeometry());
   * // Fit the map view to an extent with a duration of 1 second
   * const extent = [0, 0, 100, 100];
   * map.fitView(extent, { duration: 1000 });
   *
   * @param {SimpleGeometry | Extent} geometryOrExtent - The geometry or extent to fit the map view to.
   * @param {FitOptions} [optOptions] - Optional options to use for the fit operation, such as duration.
   * @returns {void}
   */
  fitView(geometryOrExtent: SimpleGeometry | Extent, optOptions?: FitOptions): void {
    if (this.map != null) {
      if (optOptions == null) {
        optOptions = {
          duration: 500,
        };
      }

      this._view.fit(geometryOrExtent, optOptions);
    }
  }

  getDirective(olUUID: string): any {
    return this._directiveRegistry.get(olUUID);
  }

  getZoom(): number {
    if (this.map != null) {
      const view = this.map.getView();
      return view.getZoom();
    }
    return 10;
  }

  /**
   * @description
   * Resets the rotation of the map to north.
   * @returns {void}
   */
  orientNorth(): void {
    this._view.animate({
      duration: DEF_MAP_ROTATION_DURATION,
      rotation: 0,
    });
  }

  registerDirective(olUUID: string, directive: any): void {
    this._directiveRegistry.set(olUUID, directive);
  }

  /**
   * Resets the map rotation to 0.
   * @returns void
   */
  resetRotation(): void {
    this._view.animate({
      duration: 0,
      rotation: 0,
    });
  }

  resetView(): void {
    this._view.fit(this._centerExtent, {
      padding: this.wmMapPadding,
      maxZoom: this._view.getZoom(),
      duration: 1500,
    });
  }

  setCustomDrawDirective(directive: wmMapCustomTrackDrawTrackDirective): void {
    this._customDrawDirective = directive;
  }

  addTileLayer(tile: string): TileLayer<CustomTileSource> {
    const tileLayer = new TileLayer({
      className: DATA_LAYER_CLASS_NAME,
      source: new CustomTileSource({
        url: tile,
        cacheSize: 50000,
        projection: 'EPSG:3857',
      }),
      visible: true,
      opacity: 1,
      zIndex: 1,
    });
    this.map.addLayer(tileLayer);
    this._updateMap();
    return tileLayer;
  }

  /**
   * Sets the map overlay.
   * @param overlay The overlay to set.
   */
  setOverlay(overlay: any | null): void {
    this.wmMapOverlayEVT$.emit(overlay);
  }

  /**
   * Toggles map data visibility.
   * @param data Object specifying the type of data to toggle and its new visibility state.
   */
  toggleData(data: {type: 'layers' | 'pois' | 'ugc'; toggle: boolean}): void {
    this.wmMapToggleDataEVT$.emit(data);
  }

  setTileLayerLabel(tile: ICONTROLSBUTTON | null): void {
    this._selectedTileSig.set(tile);
  }

  private _disableInteractions(): Collection<Interaction> {
    return defaultInteractions({
      doubleClickZoom: false,
      dragPan: false,
      mouseWheelZoom: false,
      pinchRotate: false,
      altShiftDragRotate: false,
    });
  }

  /**
   * Handles changes to the map's filters.
   * @param filtersChange The change object for the filters property.
   */
  private _handleFiltersChange(filtersChange: SimpleChange): void {
    if (filtersChange && this.map) {
      this._updateMap();
    }
  }

  /**
   * Handles changes to the map's reset state.
   * @param resetChange The change object for the reset property.
   */
  private _handleResetChange(resetChange: SimpleChange): void {
    if (resetChange?.currentValue != null) {
      this._reset();
    }
  }

  /**
   * Handles changes to the map's reset state.
   * @param resetChange The change object for the reset property.
   */
  private _handleWmMapPaddingChange(wmMapPaddingChange: SimpleChange): void {
    if (wmMapPaddingChange && this._view) {
      this._view.fit(this._centerExtent, {
        padding: this.wmMapPadding,
        maxZoom: this._view.getZoom(),
      });
    }
  }

  /**
   * @description
   * Initializes the default interactions for the map.
   *
   * @returns A collection of default map interactions.
   */
  private _initDefaultInteractions(): Collection<Interaction> {
    return defaultInteractions({
      doubleClickZoom: false,
      dragPan: true,
      mouseWheelZoom: true,
      pinchRotate: true,
      altShiftDragRotate: false,
    });
  }

  /**
   * @description
   * Initializes the map with the given configuration object
   *
   * @param conf The configuration object to use for map initialization
   * @returns void
   */
  private _initMap(conf: IMAP): void {
    this._centerExtent = extentFromLonLat(conf.bbox ?? initExtent);
    const extendControl = [];
    if (!this.wmMapOnly) {
      extendControl.push(
        new ScaleLineControl({
          units: scaleUnits,
          minWidth: scaleMinWidth,
          target: this.scaleLineContainer.nativeElement,
        }),
      );
      if (this.wmMapFullscreen) {
        extendControl.push(new FullScreen());
      }
    }
    this._view = new View({
      maxZoom: conf.maxZoom,
      zoom: conf.defZoom || 10,
      minZoom: conf.minZoom,
      projection: 'EPSG:3857',
      constrainOnlyCenter: true,
      padding: this.wmMapPadding,
      extent: this._centerExtent,
      showFullExtent: true,
    });

    const confTiles = conf?.controls?.tiles || null;
    this.tileLayers = buildTileLayers(confTiles);
    this._setCurrentTileLabelFromLayers();
    this.map = new OlMap({
      view: this._view,
      controls: defaultControls({
        rotate: false,
        attribution: false,
        zoom: !this.wmMapOnly,
      }).extend(extendControl),
      interactions: this.wmMapOnly ? this._disableInteractions() : this._initDefaultInteractions(),
      layers: this.tileLayers,
      // La mappa vettoriale di wm-tiles chiede una tile per ogni sorgente (16 più il DEM): con il
      // default di OpenLayers, 16 tile in caricamento alla volta, una vista resta in coda per
      // secondi. Il server risponde in HTTP/2, quindi le richieste parallele costano poco (oc:9085).
      maxTilesLoading: 64,
      moveTolerance: 3,
      pixelRatio: backgroundPixelRatio(confTiles),
      target: this.mapContainer.nativeElement,
    });

    this.map.once('rendercomplete', () => {
      document.body.setAttribute('e2e-map-ready', 'true');
    });
    this.map.on('moveend', () => refreshBackgroundAfterZoomOut(this.map));
    this.map.on('postrender', () => {
      this._updateDegrees();
    });
    this.map.on('pointermove', evt => {
      try {
        let cursor = '';
        const pixel = this.map.getEventPixel(evt.originalEvent);
        const features = this.map.getFeaturesAtPixel(pixel, {
          layerFilter: layer => !isBackgroundLayer(layer),
        });
        if (features.length > 0) {
          const feature = features[0];
          const geometry = feature.getGeometry();
          const prop = feature.getProperties();
          const type = geometry.getType();
          if (type === 'Point' || prop['clickable'] === true) {
            cursor = 'pointer';
          }
        }
        if (this.map.getViewport().style.cursor != cursor) {
          this.map.getViewport().style.cursor = cursor;
        }
      } catch (_) {}
    });
    this.map$.next(this.map);
    this._view.setZoom(conf.defZoom);
    if (conf.bbox) {
      this._view.fit(this._centerExtent, {
        maxZoom: conf.defZoom,
      });
    }
    this.map.on('click', (evt: MapBrowserEvent<PointerEvent>) => {
      const layersAtPixel: {olUID: string; zIndex: number}[] = [];
      try {
        this.map.forEachFeatureAtPixel(
          evt.pixel,
          (_, layer) => {
            if (layer == null) return;
            const olUID = layer['ol_uid'];
            const zIndex = layer.getZIndex();
            layersAtPixel.push({olUID, zIndex});
          },
          {layerFilter: layer => !isBackgroundLayer(layer)},
        );
        layersAtPixel.sort((a, b) => b.zIndex - a.zIndex);
        try {
          const topLayer = layersAtPixel[0] ?? null;
          if (topLayer != null) {
            const directive = this.getDirective(topLayer.olUID);
            if (directive && directive.onClick) {
              directive.onClick(evt);
            } else {
              console.warn('No directive or onClick method found for layer:', topLayer.olUID);
            }
          } else {
            const otherFeatures = this.map.getFeaturesAtPixel(evt.pixel, {
              hitTolerance: 100,
              layerFilter: layer => !isBackgroundLayer(layer),
            });
            if (otherFeatures.length === 0) {
              this.wmMapEmptyClickEVT$.next(evt);
            }
          }
        } catch (_) {
          console.log(_);
        }
      } catch (_) {
        console.log(_);
      }
    });

    this.map.render();
    this.map.changed();
    this.map.updateSize();
    this.isInit$.next(true);
  }

  private _setCurrentTileLabelFromLayers(): void {
    const selected = this.tileLayers.find(l => l?.getVisible?.() === true) ?? null;
    const props = selected?.getProperties?.() ?? null;
    const tileFromProps: ICONTROLSBUTTON | null =
      props != null ? ({...props, type: 'button'} as ICONTROLSBUTTON) : null;
    this._selectedTileSig.set(tileFromProps);
  }

  /**
   * @description
   * Resets the map to its initial state.
   */
  private _reset(): void {
    if (this._view != null) {
      this._view.animate({
        duration: 0,
        rotation: 0,
      });
      this._view.fit(this._centerExtent);
    }
  }

  /**
   * @description
   * Updates the rotation degrees of the map and emits the new value through the `wmMapRotateEVT$` observable.
   */
  private _updateDegrees(): void {
    const degree = (this.map.getView().getRotation() / (2 * Math.PI)) * 360;
    if (degree != this.mapDegrees) {
      this.wmMapRotateEVT$.emit(degree);
    } else {
      this.map?.updateSize(); // This is a hack to fix the map not updating after resize
    }
    this.mapDegrees = degree;
  }

  /**
   * Updates the map to reflect any changes in its state.
   */
  private _updateMap(): void {
    setTimeout(() => {
      this.map?.getAllLayers().forEach(layer => layer.changed());
      this.map?.changed();
      this.map?.renderSync();
      this.map?.render();
      this.map?.updateSize();
      this.map?.dispatchEvent('over');
    }, 300);
  }
}
