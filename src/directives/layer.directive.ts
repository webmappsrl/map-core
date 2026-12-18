import {
  Directive,
  EventEmitter,
  Host,
  Input,
  OnChanges,
  Output,
  SimpleChanges,
} from '@angular/core';

import MapBrowserEvent from 'ol/MapBrowserEvent';
import VectorTileLayer from 'ol/layer/VectorTile';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import GeoJSON from 'ol/format/GeoJSON';
import RenderFeature, {toFeature} from 'ol/render/Feature';

import {debounceTime, filter, take} from 'rxjs/operators';
import {Subject, Subscription} from 'rxjs';

// NB: import diretto e non dal barrel '@map-core/directives': il barrel
// ri-esporta custom-tracks.draw.directive → graphhopper-js-api-client (UMD),
// che rompe l'esecuzione dei test Karma. L'extends qui sotto è un uso a
// runtime, non elidibile dal bundler come nel caso di map.component.ts.
import {WmMapBaseDirective} from './base.directive';
import {
  clearPbfDB,
  convertFeatureToEpsg3857,
  fromNameToHEX,
  getColorFromLayer,
  initInteractions,
  initVectorTileLayer,
  loadVectorTileFeaturesForLocation,
  lowTileLoadFn,
  styleFn,
} from '@map-core/utils';
import {WmMapComponent} from '@map-core/components';
import {isBackgroundLayer} from '../utils/vector-background';
import {IDATALAYER, ILAYER} from '@map-core/types/layer';
import {IMAP} from '@map-core/types/model';
import {
  DATA_LAYER_CLASS_NAME,
  DEF_ZOOM_ON_CLICK,
  MAP_ZOOM_ON_CLICK_TRESHOLD,
  FEATURES_IN_VIEWPORT_ZOOM_MIN,
  FEATURES_IN_VIEWPORT_ZOOM_MAX,
  LOCATION_RANGE_RADIUS_M,
  MIN_ZOOM_FOR_HOVER,
} from '@map-core/readonly/constants';
import {ZoomFeaturesInViewport} from '@wm-types/config';
import {Location} from '@wm-types/feature';
import {FeatureLike} from 'ol/Feature';

@Directive({
  standalone: false,
  selector: '[wmMapLayer]',
})
export class WmMapLayerDirective extends WmMapBaseDirective implements OnChanges {

  private _animatedVectorLayer: VectorLayer<VectorSource> = new VectorLayer({
    className: DATA_LAYER_CLASS_NAME,
    source: new VectorSource({
      format: new GeoJSON(),
    }),
    zIndex: 410,
    updateWhileAnimating: true,
    updateWhileInteracting: true,
  });
  private _currentLayer: ILAYER;
  private _dataLayerUrls: IDATALAYER;
  private _disabled = false;
  private _opacity = 1;
  private _minZoomFeaturesInViewport: number;
  private _maxZoomFeaturesInViewport: number;
  private _vectorTileLayer: VectorTileLayer;
  private _moveEndSubject$: Subject<void> = new Subject<void>();
  private _moveEndListener: () => void;
  private _moveEndListenerRegistered = false;
  private _featuresInViewportSubscription: Subscription;
  private _hoveredFeatureId: number | null = null;
  private _hoverHandlerInitialized = false;
  private _pointerMoveListener: (e: any) => void;
  private _resolutionChangeListenerInitialized = false;

  /**
   * @description
   * The input property for the JIDO update time.
   * It sets the JIDO update time in localStorage and clears the storage if the time has changed.
   */
  @Input() set jidoUpdateTime(time: number) {
    const storedJidoVersion = localStorage.getItem(`JIDO_UPDATE_TIME`);
    if (time != undefined && time != +storedJidoVersion) {
      clearPbfDB();
      localStorage.setItem(`JIDO_UPDATE_TIME`, `${time}`);
    }
  }

  /**
   * @description
   * The input property for the data layer URLs.
   * It sets the data layer URLs used in the map.
   */
  @Input() set wmMapLayerDataLayerUrls(urls: IDATALAYER) {
    this._dataLayerUrls = urls;
  }

  /**
   * @description
   * The input property to enable or disable the map layers.
   * When set to `true`, it disables the map layers. When set to `false`, it enables the map layers.
   */
  @Input() set wmMapLayerDisableLayers(disable: boolean) {
    this._disabled = disable;
    if (this._vectorTileLayer != null) {
      this._vectorTileLayer.setVisible(!this._disabled);
    }
  }

  /**
   * @description
   * The input property to set the current map layer.
   * When a new layer is set, it updates the current layer and fits the map view to the bounding box of the layer if available.
   */
  @Input() set wmMapLayerLayer(l: ILAYER) {
    this._currentLayer = l;
    if (l != null && l.bbox != null) {
      this.mapCmp.queryParams$.pipe(take(1)).subscribe(params => {
        if (params.track == null) {
          this.mapCmp.isInit$
            .pipe(
              filter(f => f),
              take(1),
            )
            .subscribe(() => {
              this.fitViewFromLonLat(l.bbox);
            });
        }
      });
    }
    this._updateMap();
  }

  @Input() set wmMapLayerZoomFeaturesInViewport(zoom: ZoomFeaturesInViewport) {
    this._minZoomFeaturesInViewport =
      zoom.minZoomFeaturesInViewport ?? FEATURES_IN_VIEWPORT_ZOOM_MIN;
    this._maxZoomFeaturesInViewport =
      zoom.maxZoomFeaturesInViewport ?? FEATURES_IN_VIEWPORT_ZOOM_MAX;
  }

  /**
   * @description
   * The input property to set the opacity of the map layer.
   * If `opacity` is `true`, it sets the opacity of the layer to 0.3; otherwise, it sets it to 1.
   * After updating the opacity, it triggers the `_resolutionLayerSwitcher` method.
   */
  @Input() set wmMapLayerOpacity(opacity: boolean) {
    this._opacity = opacity ? 0.3 : 1;
  }

  /**
   * @description
   * The output event emitter for selecting a color from the layer.
   * It emits the selected color value as a string.
   */
  @Input() set wmMapLayerRefresh(_: any) {
    this._updateMap();
  }

  @Input() track;
  /**
   * Traduzione del `ref` disegnato sulle tracce (oc:9044). È lo stesso binding
   * `wmMapTranslationCallback` che `<wm-map>` passa già alle altre direttive: il consumer non
   * aggiunge nulla. Senza consumer resta `value => value` e il `ref` si vede com'è.
   * Nessun setter: al cambio dell'input `ngOnChanges` chiama già `_updateMap()`.
   */
  @Input('wmMapTranslationCallback') translationCallback: (value: any) => string = value => value;
  @Input() wmMapInputTyped: string;
  /**
   * Elenco degli id delle tracce da mostrare (oc:9196), di solito le hit di Elastic.
   * `null` vuol dire «nessun filtro per id»: `styleFn` si comporta come prima. Con un elenco,
   * l'appartenenza decide da sola e le tracce fuori elenco non vengono disegnate.
   * Nessuna chiamata di ridisegno: al cambio dell'input `ngOnChanges` chiama già `_updateMap()`.
   */
  @Input() set wmMapLayerTrackIds(ids: (number | string)[] | null) {
    this._trackIds = ids == null ? null : new Set(ids.map(Number).filter(Number.isFinite));
  }
  private _trackIds: Set<number> | null = null;
  @Input() set wmMapLayerEnableFeaturesInViewport(enable: boolean) {
    this.mapCmp.isInit$
      .pipe(
        filter(f => f === true),
        take(1),
      )
      .subscribe(() => {
        if (enable) {
          this._featuresInViewportSubscription?.unsubscribe();
          this._featuresInViewportSubscription = this._moveEndSubject$
            .pipe(debounceTime(100))
            .subscribe(() => {
              this._featuresInViewport();
            });
          // La closure chiude solo su _moveEndSubject$ (stabile per tutta la vita
          // della directive): non va mai ricreata. OpenLayers deduplica le
          // registrazioni per riferimento, quindi mantenere lo stesso riferimento
          // tra riattivazioni successive evita sia listener orfani sulla mappa
          // sia il "buco" in cui, tra una riattivazione e la successiva chiamata
          // reale di _enableFeaturesInViewportCallback() (innescata solo da un
          // cambio di zoom), nessun listener risulterebbe registrato.
          if (this._moveEndListener == null) {
            this._moveEndListener = () => this._moveEndSubject$.next();
          }
          this._initResolutionChangeListener();
        } else {
          this._removeMoveEndListenerIfExists(false);
        }
      });
  }
  @Input() wmMapLayerShowFeaturesInViewport: boolean = false;

  /**
   * Ricalcola le tracce nel viewport e le emette su featuresInViewportEVT.
   */
  refreshFeaturesInViewport(): void {
    this._featuresInViewport();
  }

  /**
   * Ricalcola le tracce entro il raggio GPS e le emette su featuresInLocationRangeEVT.
   * Carica tile PBF a zoom fisso basso: non dipende dallo zoom corrente della mappa.
   *
   * @param location posizione GPS corrente
   */
  refreshFeaturesInLocationRange(location: Location): void {
    void this._featuresInLocationRange(location);
  }

  @Output()
  colorSelectedFromLayerEVT: EventEmitter<string> = new EventEmitter<string>();
  /**
   * @description
   * The output event emitter for selecting a track from the layer.
   * It emits the ID of the selected track as a number.
   */
  @Output()
  trackSelectedFromLayerEVT: EventEmitter<number> = new EventEmitter<number>();

  @Output()
  featuresInViewportEVT: EventEmitter<any[]> = new EventEmitter<any[]>();

  @Output()
  featuresInLocationRangeEVT: EventEmitter<{features: FeatureLike[]; location: Location}> =
    new EventEmitter();

  constructor(@Host() mapCmp: WmMapComponent) {
    super(mapCmp);
    this.mapCmp.isInit$
      .pipe(
        filter(f => f === true),
        take(1),
      )
      .subscribe(() => {
        this.mapCmp.map.once('precompose', () => {
          this._initLayer(this.wmMapConf);
        });
      });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (
      changes.track != null &&
      changes.track.currentValue != null &&
      changes.track.previousValue != null &&
      changes.track.currentValue != changes.track.previousValue
    ) {
      if (this._animatedVectorLayer != null) {
        this._animatedVectorLayer.getSource().clear();
      }
    }
    this._updateMap();
  }

  onClick(evt: MapBrowserEvent<PointerEvent>): void {
    const zoom = this.mapCmp.map.getView().getZoom();
    const features = this.mapCmp.map.getFeaturesAtPixel(evt.pixel, {
      hitTolerance: 100,
      layerFilter: layer => layer === this._vectorTileLayer,
    });
    if (features.length === 0) {
      return;
    }
    const otherFeatures = this.mapCmp.map.getFeaturesAtPixel(evt.pixel, {
      hitTolerance: 10,
      layerFilter: layer => layer != this._vectorTileLayer && !isBackgroundLayer(layer),
    });
    if (otherFeatures.length > 0) {
      return;
    }

    const clickedFeature = features[0];
    const properties = clickedFeature?.getProperties() ?? {};

    if (zoom <= MAP_ZOOM_ON_CLICK_TRESHOLD) {
      this._zoomOnClick(evt);
    } else {
      try {
        const isPbfLayer = properties?.name == null;
        if (isPbfLayer) {
          this._zoomOnClick(evt);
        }
        const clickedFeatureId: number = properties?.id ?? undefined;
        const clickedLayerId = JSON.parse(properties?.layers ?? '[]')[0] ?? undefined;
        if (clickedFeatureId > -1 && !isPbfLayer) {
          this.trackSelectedFromLayerEVT.emit(clickedFeatureId);
          const color = getColorFromLayer(clickedLayerId, this.wmMapConf.layers);

          this.colorSelectedFromLayerEVT.emit(fromNameToHEX[color] ?? color);
        }
      } catch (_) {}
    }
  }

  /**
   *  @format
   * @description
   * This code is used to initialize the layers of a map.
   * It takes in an IMAP object and initializes the data layers, adds interactions, and sets up a resolution layer switcher.
   * Finally, it updates the size of the map.
   * @private
   * @param {IMAP} map
   * @memberof WmMapLayerDirective
   */
  private _initLayer(map: IMAP) {
    clearPbfDB();
    if (this._dataLayerUrls != null) {
      this.wmMapStateEvt.emit('rendering:layer_start');
      this._initializeDataLayers(map);
      initInteractions().forEach(interaction => {
        this.mapCmp.map.addInteraction(interaction);
      });
      this.mapCmp.map.updateSize();
      this.wmMapStateEvt.emit('rendering:layer_done');
    }
  }

  /**
   * @description
   * This code is used to initialize data layers on a map.
   * It creates two vector tile layers, one low and one high, using the functions initVectorTileLayer and styleFn.
   * The low layer is given the property 'high' set to false, while the high layer is given the property 'high' set to true.
   * Finally, both layers are added to the map and the resolution layer switcher is called.
   * @private
   * @param {IMAP} map
   * @memberof WmMapLayerDirective
   */
  private _initializeDataLayers(map: IMAP): void {
    if (this._dataLayerUrls != null) {
      // Crea un oggetto wrapper per mantenere il riferimento alla direttiva
      // così styleFn può accedere sempre allo stato aggiornato (hover, filtri, ecc.)
      const directiveRef = this;
      const styleFnContext = {
        get currentLayer() {
          return directiveRef._currentLayer;
        },
        get conf() {
          return directiveRef.wmMapConf;
        },
        get map() {
          return directiveRef.mapCmp.map;
        },
        get opacity() {
          return directiveRef._opacity;
        },
        get filters() {
          return directiveRef.mapCmp.filters;
        },
        tileLayer: null as VectorTileLayer, // Verrà aggiornato dopo
        get inputTyped() {
          return directiveRef.wmMapInputTyped;
        },
        // Letto da styleFn: con un Set decide la visibilità per id (oc:9196).
        get trackIds() {
          return directiveRef._trackIds;
        },
        get currentTrack() {
          return convertFeatureToEpsg3857(directiveRef.track);
        },
        get hoveredFeatureId() {
          return directiveRef._hoveredFeatureId;
        },
        // Letta da buildRefStyle per tradurre il ref (oc:9044).
        get translationCallback() {
          return directiveRef.translationCallback;
        },
      };

      this._vectorTileLayer = initVectorTileLayer(
        this._dataLayerUrls.low,
        f => styleFn.bind(styleFnContext)(f, true),
        lowTileLoadFn,
      );

      // Aggiorna il riferimento al tileLayer nel contesto
      styleFnContext.tileLayer = this._vectorTileLayer;

      this.mapCmp.map.addLayer(this._vectorTileLayer);
      this._vectorTileLayer.setVisible(!this._disabled);
      this.mapCmp.map.on('click', (evt: any) => {
        this.onClick(evt);
      });
      this._initHoverHandler();

      // Inizializza il listener unificato per i cambiamenti di zoom
      this._initResolutionChangeListener();
      // Controlla lo zoom iniziale
      this._onResolutionChange();
    }
  }

  /**
   * @description
   * This code is a private method called _updateMap() that is used to update the map.
   * It does this by calling the changed() method on two vector tile layers,
   * this._lowVectorTileLayer and this._highVectorTileLayer.
   * @private
   * @memberof WmMapLayerDirective
   */
  private _updateMap(): void {
    if (this._vectorTileLayer != null) {
      this._vectorTileLayer.getSource().refresh();
      this._vectorTileLayer.changed();
    }
  }

  private _zoomOnClick(evt): void {
    const view = this.mapCmp.map.getView();
    const clickedCoordinate = evt.coordinate;
    view.animate({
      center: clickedCoordinate,
      zoom: DEF_ZOOM_ON_CLICK,
      duration: 500,
    });
    this.mapCmp.map.once('moveend', () => {
      this._updateMap();
    });
  }

  private _featuresInViewport(): void {
    const features = [];
    if (this._vectorTileLayer) {
      const extent = this.mapCmp.map.getView().calculateExtent(this.mapCmp.map.getSize());
      this._vectorTileLayer.getFeaturesInExtent(extent).forEach(feature => {
        if (feature.getGeometry().getType() === 'LineString') {
          features.push(feature);
        }
      });
    }
    this.featuresInViewportEVT.emit(features);
  }

  /**
   * Carica tracce VectorTile a zoom fisso basso e le emette per la pre-selezione layer.
   *
   * @param location posizione GPS corrente
   */
  private async _featuresInLocationRange(location: Location): Promise<void> {
    const tileUrl = this._dataLayerUrls?.low;
    if (tileUrl == null || location == null) {
      this.featuresInLocationRangeEVT.emit({features: [], location});
      return;
    }

    const features = await loadVectorTileFeaturesForLocation(
      location,
      LOCATION_RANGE_RADIUS_M,
      tileUrl,
    );
    this.featuresInLocationRangeEVT.emit({features, location});
  }

  /**
   * @description
   * Inizializza il listener unificato per i cambiamenti di risoluzione (zoom).
   * Questo listener gestisce sia il features in viewport che l'hover handler.
   * @private
   * @memberof WmMapLayerDirective
   */
  private _initResolutionChangeListener(): void {
    if (this._resolutionChangeListenerInitialized) {
      return;
    }

    const view = this.mapCmp.map.getView();
    view.on('change:resolution', this._onResolutionChange);
    this._resolutionChangeListenerInitialized = true;
  }

  /**
   * @description
   * Callback unificato chiamato quando cambia la risoluzione (zoom).
   * Gestisce sia il features in viewport che l'hover handler.
   * @private
   * @memberof WmMapLayerDirective
   */
  private _onResolutionChange = () => {
    // Gestisce il features in viewport
    this._enableFeaturesInViewportCallback();
    // Gestisce l'hover handler
    this._enableHoverHandlerCallback();
  };

  /**
   * @description
   * Callback che abilita/disabilita il features in viewport in base allo zoom.
   * @private
   * @memberof WmMapLayerDirective
   */
  private _enableFeaturesInViewportCallback = () => {
    try {
      const view = this.mapCmp.map.getView();
      const zoom = view.getZoom();
      if (
        this.wmMapLayerShowFeaturesInViewport &&
        zoom >= this._minZoomFeaturesInViewport &&
        zoom <= this._maxZoomFeaturesInViewport
      ) {
        if (this._moveEndListener != null) {
          this.mapCmp.map.on('moveend', this._moveEndListener);
          this._moveEndListenerRegistered = true;
        }
      } else {
        this._removeMoveEndListenerIfExists(false);
      }
    } catch (e) {
      console.warn(e);
    }
  };

  /**
   * @description
   * Callback che abilita/disabilita il gestore del mouseover in base allo zoom.
   * Il hover handler è attivo solo quando lo zoom è >= 8.
   * @private
   * @memberof WmMapLayerDirective
   */
  private _enableHoverHandlerCallback = () => {
    if (!this._vectorTileLayer) {
      return;
    }

    const view = this.mapCmp.map.getView();
    const zoom = view.getZoom();

    if (zoom >= MIN_ZOOM_FOR_HOVER) {
      // Zoom sufficiente: aggiungi il listener se non è già presente
      if (!this._hoverHandlerInitialized) {
        this._initHoverHandler();
      }
    } else {
      // Zoom insufficiente: rimuovi il listener se presente
      if (this._hoverHandlerInitialized && this._pointerMoveListener) {
        this.mapCmp.map.un('pointermove', this._pointerMoveListener);
        this._hoverHandlerInitialized = false;
        // Reset dello stato hover
        if (this._hoveredFeatureId !== null) {
          this._hoveredFeatureId = null;
          this._vectorTileLayer.changed();
        }
        const viewport = this.mapCmp.map.getViewport();
        if (viewport.style.cursor !== '') {
          viewport.style.cursor = '';
        }
      }
    }
  };

  private _removeMoveEndListenerIfExists(clearFeatures = true): void {
    if (this._moveEndListener != null && this._moveEndListenerRegistered) {
      this.mapCmp.map.un('moveend', this._moveEndListener);
      this._moveEndListenerRegistered = false;
    }
    if (clearFeatures) {
      this.featuresInViewportEVT.emit([]);
    }
  }
  /**
   * @description
   * Inizializza il gestore del mouseover per le tracce.
   * Rileva quando il mouse è sopra una traccia e aggiorna _hoveredFeatureId per attivare il bordo bianco.
   * Ottimizzato per evitare listener duplicati e chiamate inutili a changed().
   * @private
   * @memberof WmMapLayerDirective
   */
  private _initHoverHandler(): void {
    if (!this._vectorTileLayer || this._hoverHandlerInitialized) {
      return;
    }

    this._hoverHandlerInitialized = true;
    const viewport = this.mapCmp.map.getViewport();

    this._pointerMoveListener = (e: any) => {
      if (!this._vectorTileLayer) {
        return;
      }

      // Verifica che lo zoom sia ancora sufficiente
      const view = this.mapCmp.map.getView();
      const zoom = view.getZoom();
      if (zoom < MIN_ZOOM_FOR_HOVER) {
        return;
      }

      let foundFeatureId: number | null = null;

      // Cerca la feature sotto il pixel del mouse
      this.mapCmp.map.forEachFeatureAtPixel(
        e.pixel,
        (f: RenderFeature, l: VectorTileLayer) => {
          // Verifica che la feature appartenga al layer delle tracce
          if (l === this._vectorTileLayer && f.getType != null) {
            try {
              const feature = toFeature(f);
              const properties = feature.getProperties();
              const featureId: number = properties?.id ?? undefined;
              const geometryType = feature.getGeometry()?.getType();

              // Applica l'highlight alle LineString e MultiLineString (tracce)
              if (
                (geometryType === 'LineString' || geometryType === 'MultiLineString') &&
                featureId != null &&
                featureId > -1
              ) {
                foundFeatureId = featureId;
                return true;
              }
            } catch (_) {
              // Ignora errori nella conversione della feature
            }
          }
        },
        {
          hitTolerance: 10,
          layerFilter: layer => layer === this._vectorTileLayer,
        },
      );

      // Aggiorna lo stato solo se è cambiato
      if (foundFeatureId !== null) {
        // Feature trovata
        if (this._hoveredFeatureId !== foundFeatureId) {
          this._hoveredFeatureId = foundFeatureId;
          this._vectorTileLayer.changed();
        }
        if (viewport.style.cursor !== 'pointer') {
          viewport.style.cursor = 'pointer';
        }
      } else {
        // Nessuna feature trovata
        if (this._hoveredFeatureId !== null) {
          this._hoveredFeatureId = null;
          this._vectorTileLayer.changed();
        }
        if (viewport.style.cursor !== '') {
          viewport.style.cursor = '';
        }
      }
    };

    this.mapCmp.map.on('pointermove', this._pointerMoveListener);
  }
}
