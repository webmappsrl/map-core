import {
  buildRefStyle,
  buildStartEndIcons,
  clusterHullStyle,
  getClusterStyle,
  getColorFromLayer,
  getFlowStyle,
  getLineStyle,
  setCurrentCluster,
  styleFn,
  styleJsonFn,
} from './styles';
import FlowLine from 'ol-ext/style/FlowLine';
import {ILAYER} from '../types/layer';
import {DEF_LINE_COLOR, TRACK_ZINDEX} from 'src/readonly';
import {Style, Circle, Stroke, Fill, Text, RegularShape} from 'ol/style';
import {LineString, Point, Polygon} from 'ol/geom';
import {Feature} from 'ol';
import {FeatureLike} from 'ol/Feature';

describe('styles', () => {
  it('styleJsonFn: should return a Mapbox Style JSON object with the provided vectorLayerUrl', () => {
    const vectorLayerUrl = 'https://example.com/vector-layer-url';
    const styleJson = styleJsonFn(vectorLayerUrl);

    expect(typeof styleJson).toBe('object');
    expect(styleJson.hasOwnProperty('version')).toBe(true);
    expect(styleJson.hasOwnProperty('name')).toBe(true);
    expect(styleJson.hasOwnProperty('metadata')).toBe(true);
    expect(styleJson.hasOwnProperty('sources')).toBe(true);
    expect(styleJson.hasOwnProperty('layers')).toBe(true);
    expect(styleJson.sources.tracks1.url).toEqual(vectorLayerUrl);
  });

  it('getLineStyle: should return an array of Style objects with expected properties', () => {
    const color = '#FFB100';
    const styles = getLineStyle(color);

    expect(Array.isArray(styles)).toBe(true);
    expect(styles.length).toBe(2);
    expect(styles[0] instanceof Style).toBe(true);
    expect(styles[0].getStroke() instanceof Stroke).toBe(true);
    expect(styles[0].getStroke().getColor()).toEqual('rgba(255, 255, 255, 0.9)');
    expect(styles[0].getStroke().getWidth()).toEqual(12);
    expect(styles[0].getZIndex()).toEqual(501);
    expect(styles[1] instanceof Style).toBe(true);
    expect(styles[1].getStroke() instanceof Stroke).toBe(true);
    expect(styles[1].getStroke().getColor()).toEqual('rgba(255, 177, 0,1)');
    expect(styles[1].getStroke().getWidth()).toEqual(6);
    expect(styles[1].getStroke().getLineDash()).toEqual([]);
    expect(styles[1].getStroke().getLineCap()).toEqual('round');
    expect(styles[1].getZIndex()).toEqual(502);
  });

  it('getFlowStyle: should return a FlowLine object', () => {
    const flowStyle = getFlowStyle();

    expect(flowStyle instanceof FlowLine).toBeTruthy();
  });

  it('getColorFromLayer: should return the color property of the layer with the specified ID', () => {
    const layers: ILAYER[] = [
      {
        id: '1',
        style: {color: 'red'},
        bbox: [0, 0, 0, 0],
        behaviour: {},
        data_use_bbox: false,
        data_use_only_my_data: false,
        description: '',
        name: '',
        subtitle: '',
        title: '',
      },
      {
        id: '2',
        style: {color: 'blue'},
        bbox: [0, 0, 0, 0],
        behaviour: {},
        data_use_bbox: false,
        data_use_only_my_data: false,
        description: '',
        name: '',
        subtitle: '',
        title: '',
      },
    ];

    const color = getColorFromLayer(1, layers);

    expect(color).toEqual('red');
  });

  it('getColorFromLayer: should return the default line color if the layer with the specified ID is not found', () => {
    const layers: ILAYER[] = [
      {
        id: '1',
        style: {color: 'red'},
        bbox: [0, 0, 0, 0],
        behaviour: {},
        data_use_bbox: false,
        data_use_only_my_data: false,
        description: '',
        name: '',
        subtitle: '',
        title: '',
      },
      {
        id: '2',
        style: {color: 'blue'},
        bbox: [0, 0, 0, 0],
        behaviour: {},
        data_use_bbox: false,
        data_use_only_my_data: false,
        description: '',
        name: '',
        subtitle: '',
        title: '',
      },
    ];
    const color = getColorFromLayer(3, layers);

    expect(color).toEqual(DEF_LINE_COLOR);
  });

  it('getColorFromLayer: should return the default line color if the layers array is empty', () => {
    const layers: ILAYER[] = [
      {
        id: '1',
        style: {color: 'red'},
        bbox: [0, 0, 0, 0],
        behaviour: {},
        data_use_bbox: false,
        data_use_only_my_data: false,
        description: '',
        name: '',
        subtitle: '',
        title: '',
      },
      {
        id: '2',
        style: {color: 'blue'},
        bbox: [0, 0, 0, 0],
        behaviour: {},
        data_use_bbox: false,
        data_use_only_my_data: false,
        description: '',
        name: '',
        subtitle: '',
        title: '',
      },
    ];
    const color = getColorFromLayer(1);

    expect(color).toEqual(DEF_LINE_COLOR);
  });

  it('getClusterStyle: should return a Style object for a cluster with multiple features', () => {
    const mockFeature = {
      get: (propName: string) => {
        if (propName === 'features') {
          return [1, 2, 3];
        }
        return null;
      },
      getProperties: () => ({
        features: [
          {
            getStyle: () => null,
          },
        ],
      }),
    };
    const style = getClusterStyle(mockFeature as any, 1);

    expect(style).toBeInstanceOf(Style);
    expect(style.getImage()).toBeInstanceOf(Circle);
    expect(style.getText()).toBeInstanceOf(Text);
  });

  it('getClusterStyle: should return a Style object for a cluster with a single feature', () => {
    const mockFeature = {
      get: (propName: string) => {
        if (propName === 'features') {
          return [1];
        }
        return null;
      },
      getProperties: () => ({
        features: [
          {
            getStyle: () => new Style({}),
          },
        ],
      }),
    };
    const style = getClusterStyle(mockFeature as any, 1);

    expect(style).toBeInstanceOf(Style);
  });

  it('getClusterStyle: should return null if a cluster has a single feature without a style', () => {
    const mockFeature = {
      get: (propName: string) => {
        if (propName === 'features') {
          return [1];
        }
        return null;
      },
      getProperties: () => ({
        features: [
          {
            getStyle: () => null,
          },
        ],
      }),
    };
    const style = getClusterStyle(mockFeature as any, 1);

    expect(style).toBeNull();
  });

  it('clusterHullStyle: should return a Style object for the cluster hull', () => {
    setCurrentCluster(null);
    const mockCluster = {
      get: (propName: string) => {
        if (propName === 'features') {
          return [
            new Feature(new Point([0, 0])),
            new Feature(new Point([1, 1])),
            new Feature(new Point([2, 0])),
          ];
        }
        return null;
      },
    };

    setCurrentCluster(mockCluster as any);
    const style = clusterHullStyle(mockCluster as any);

    expect(style).toBeInstanceOf(Style);
    expect(style.getGeometry()).toBeInstanceOf(Polygon);
    expect(style.getFill()).toBeInstanceOf(Fill);
    expect(style.getStroke()).toBeInstanceOf(Stroke);
  });

  it('clusterHullStyle: should return undefined if the cluster is not equal to the currentCluster or null', () => {
    const mockCluster = {
      get: (propName: string) => {
        if (propName === 'features') {
          return [];
        }
        return null;
      },
    };

    const style = clusterHullStyle(mockCluster as any);

    expect(style).toBeUndefined();
  });

  it('styleFn: should return an array of Style objects for the given feature', () => {
    const mockContext = {
      currentLayer: null,
      conf: {
        minZoom: 1,
        maxZoom: 20,
        maxStrokeWidth: 5,
      },
      minStrokeWidth: 1,
      map: {
        getView: () => ({
          getZoom: () => 10,
        }),
      },
    };
    const feature = new Feature(
      new LineString([
        [0, 0],
        [1, 1],
        [2, 0],
      ]),
    );
    feature.setProperties({layers: JSON.stringify([1])});

    const styles = styleFn.call(mockContext, feature as FeatureLike);

    expect(styles).toBeInstanceOf(Array);
    expect(styles.length).toBeGreaterThan(0);
    styles.forEach(style => {
      expect(style).toBeInstanceOf(Style);
    });
  });

  it('styleFn: should hide a track whose layers do not intersect routeFilteredLayerIds (oc:8414 map filter)', () => {
    const mockContext = {
      currentLayer: null,
      filters: {filterTracks: [], routeFilteredLayerIds: [99]},
      conf: {
        minZoom: 1,
        maxZoom: 20,
        maxStrokeWidth: 5,
      },
      map: {
        getView: () => ({
          getZoom: () => 10,
        }),
      },
    };
    const feature = new Feature(
      new LineString([
        [0, 0],
        [1, 1],
        [2, 0],
      ]),
    );
    feature.setProperties({layers: JSON.stringify([1])});

    const styles = styleFn.call(mockContext, feature as FeatureLike);

    expect(styles).toEqual([]);
  });

  it('styleFn: should keep a track visible when its layers intersect routeFilteredLayerIds (oc:8414 map filter)', () => {
    const mockContext = {
      currentLayer: null,
      filters: {filterTracks: [], routeFilteredLayerIds: [99]},
      conf: {
        minZoom: 1,
        maxZoom: 20,
        maxStrokeWidth: 5,
      },
      map: {
        getView: () => ({
          getZoom: () => 10,
        }),
      },
    };
    const feature = new Feature(
      new LineString([
        [0, 0],
        [1, 1],
        [2, 0],
      ]),
    );
    feature.setProperties({layers: JSON.stringify([99])});

    const styles = styleFn.call(mockContext, feature as FeatureLike);

    expect(styles[0].getStroke().getColor()).not.toEqual('rgba(0,0,0,0)');
  });

  it('styleFn: should keep all tracks visible when routeFilteredLayerIds is null (no active Home filter)', () => {
    const mockContext = {
      currentLayer: null,
      filters: {filterTracks: [], routeFilteredLayerIds: null},
      conf: {
        minZoom: 1,
        maxZoom: 20,
        maxStrokeWidth: 5,
      },
      map: {
        getView: () => ({
          getZoom: () => 10,
        }),
      },
    };
    const feature = new Feature(
      new LineString([
        [0, 0],
        [1, 1],
        [2, 0],
      ]),
    );
    feature.setProperties({layers: JSON.stringify([1])});

    const styles = styleFn.call(mockContext, feature as FeatureLike);

    expect(styles[0].getStroke().getColor()).not.toEqual('rgba(0,0,0,0)');
  });

  it('styleFn: should keep the currently open layer\'s tracks visible even when excluded by routeFilteredLayerIds', () => {
    const mockContext = {
      currentLayer: {id: '1', style: {color: '#ff0000'}},
      filters: {filterTracks: [], routeFilteredLayerIds: [99]},
      conf: {
        minZoom: 1,
        maxZoom: 20,
        maxStrokeWidth: 5,
      },
      map: {
        getView: () => ({
          getZoom: () => 10,
        }),
      },
    };
    const feature = new Feature(
      new LineString([
        [0, 0],
        [1, 1],
        [2, 0],
      ]),
    );
    feature.setProperties({layers: JSON.stringify([1])});

    const styles = styleFn.call(mockContext, feature as FeatureLike);

    expect(styles[0].getStroke().getColor()).not.toEqual('rgba(0,0,0,0)');
  });

  describe('styleFn: filtro per id (oc:9196)', () => {
    const HIDDEN = 'rgba(0,0,0,0)';
    const styleTrack = (contextOverrides: any, properties: any) => {
      const mockContext = {
        currentLayer: null,
        filters: {filterTracks: [], routeFilteredLayerIds: null},
        conf: {minZoom: 1, maxZoom: 20, maxStrokeWidth: 5},
        map: {getView: () => ({getZoom: () => 10})},
        ...contextOverrides,
      };
      const feature = new Feature(
        new LineString([
          [0, 0],
          [1, 1],
          [2, 0],
        ]),
      );
      feature.setProperties(properties);
      return styleFn.call(mockContext, feature as FeatureLike);
    };

    it('styleFn: with trackIds keeps visible a track whose id is in the set (oc:9196)', () => {
      const styles = styleTrack({trackIds: new Set([1])}, {id: 1, layers: '[1]'});
      expect(styles[0].getStroke().getColor()).not.toEqual(HIDDEN);
    });

    it('styleFn: with trackIds hides a track whose id is not in the set (oc:9196)', () => {
      const styles = styleTrack({trackIds: new Set([1])}, {id: 2, layers: '[1]'});
      expect(styles).toEqual([]);
    });

    it('styleFn: with an empty trackIds set hides every track (oc:9196)', () => {
      const styles = styleTrack({trackIds: new Set()}, {id: 1, layers: '[1]'});
      expect(styles).toEqual([]);
    });

    it('styleFn: with trackIds matches a string id from the tile (oc:9196)', () => {
      const styles = styleTrack({trackIds: new Set([169])}, {id: '169', layers: '[1]'});
      expect(styles[0].getStroke().getColor()).not.toEqual(HIDDEN);
    });

    it('styleFn: with trackIds ignores inputTyped (oc:9196)', () => {
      const styles = styleTrack(
        {trackIds: new Set([1]), inputTyped: 'nuoro'},
        {id: 1, layers: '[1]', name: {it: 'Su Tassu'}},
      );
      expect(styles[0].getStroke().getColor()).not.toEqual(HIDDEN);
    });

    it('styleFn: with trackIds ignores the client filterTracks (oc:9196)', () => {
      const styles = styleTrack(
        {
          trackIds: new Set([1]),
          filters: {
            filterTracks: [{taxonomy: 'taxonomyActivities', identifier: 'hiking'}],
            routeFilteredLayerIds: null,
          },
        },
        {id: 1, layers: '[1]', taxonomyActivities: ['cycling']},
      );
      expect(styles[0].getStroke().getColor()).not.toEqual(HIDDEN);
    });

    it('styleFn: without trackIds the substring on inputTyped still hides a track (oc:9196)', () => {
      const styles = styleTrack(
        {trackIds: null, inputTyped: 'nuoro'},
        {id: 1, layers: '[1]', name: {it: 'Su Tassu'}},
      );
      expect(styles).toEqual([]);
    });

    it('styleFn: trackIds does not override routeFilteredLayerIds (oc:9196)', () => {
      const styles = styleTrack(
        {
          trackIds: new Set([1]),
          filters: {filterTracks: [], routeFilteredLayerIds: [99]},
        },
        {id: 1, layers: '[1]'},
      );
      expect(styles).toEqual([]);
    });
  });

  it('styleFn: a hidden track returns no styles, so it is neither drawn nor hit-detected (oc:9196)', () => {
    const mockContext = {
      currentLayer: {id: 5},
      filters: {filterTracks: [], routeFilteredLayerIds: null},
      conf: {minZoom: 1, maxZoom: 20, maxStrokeWidth: 5},
      map: {getView: () => ({getZoom: () => 10})},
    };
    const feature = new Feature(new LineString([[0, 0], [1, 1], [2, 0]]));
    feature.setProperties({id: 1, layers: '[1]'});
    // Con currentLayer valorizzato la traccia di un altro layer è nascosta dal ramo currentLayer.
    const styles = styleFn.call(mockContext, feature as FeatureLike);
    expect(styles).toEqual([]);
  });

  it('buildRefStyle: should return a Style array with Text for a LineString with ref property', () => {
    const mockView = {
      getResolution: () => 1,
      calculateExtent: () => [0, -5000, 5000, 5000] as [number, number, number, number],
    };
    const mockMap = {
      getSize: () => [800, 600] as [number, number],
      getView: () => mockView,
    };
    const mockContext = {
      conf: {ref_on_track_show: true},
      _defaultFeatureColor: '#000000',
    };
    const lineString = new LineString([[0, 0], [5000, 0]]);
    lineString.setProperties({ref: 'A'});

    const styles = buildRefStyle.call(mockContext, lineString, {
      map: mockMap,
      featureStrokeColor: 'rgba(255, 255, 255, 0.9)',
    });

    expect(Array.isArray(styles)).toBe(true);
    expect(styles.length).toBeGreaterThan(0);
    expect(styles[0]).toBeInstanceOf(Style);
    expect(styles[0].getText()).toBeInstanceOf(Text);
    expect(styles[0].getText().getText()).toEqual('A');
  });

  it('buildRefStyle: should return a Style array with empty Text for a LineString without ref property', () => {
    const mockView = {
      getResolution: () => 1,
      calculateExtent: () => [0, -5000, 5000, 5000] as [number, number, number, number],
    };
    const mockMap = {
      getSize: () => [800, 600] as [number, number],
      getView: () => mockView,
    };
    const mockContext = {
      conf: {ref_on_track_show: true},
      _defaultFeatureColor: '#000000',
    };
    const lineString = new LineString([[0, 0], [5000, 0]]);
    lineString.setProperties({});

    const styles = buildRefStyle.call(mockContext, lineString, {
      map: mockMap,
      featureStrokeColor: 'rgba(255, 255, 255, 0.9)',
    });

    expect(Array.isArray(styles)).toBe(true);
    expect(styles.length).toBeGreaterThan(0);
    expect(styles[0]).toBeInstanceOf(Style);
    expect(styles[0].getText()).toBeInstanceOf(Text);
    expect(styles[0].getText().getText()).toEqual('');
  });

  describe('buildRefStyle con wmMapTranslationCallback (oc:9044)', () => {
    const refMockMap = {
      getSize: () => [800, 600] as [number, number],
      getView: () => ({
        getResolution: () => 1,
        calculateExtent: () => [0, -5000, 5000, 5000] as [number, number, number, number],
      }),
    };
    const translateStage = (value: any) => (value === 'Tappa 1' ? 'Stage 1' : value);

    // Applica buildRefStyle a una traccia lunga 5000 m: il testo si ripete su più punti.
    const refTexts = (context: any, properties: any): string[] => {
      const line = new LineString([[0, 0], [5000, 0]]);
      line.setProperties(properties);
      return buildRefStyle
        .call(context, line, {map: refMockMap, featureStrokeColor: 'rgba(255, 255, 255, 0.9)'})
        .map((s: Style) => s.getText().getText() as string);
    };

    it('buildRefStyle: should translate ref with translationCallback', () => {
      const texts = refTexts(
        {conf: {ref_on_track_show: true}, translationCallback: translateStage},
        {ref: 'Tappa 1'},
      );
      expect(texts.length).toBeGreaterThan(0);
      texts.forEach(text => expect(text).toEqual('Stage 1'));
    });

    it('buildRefStyle: should keep ref when translationCallback is missing', () => {
      const texts = refTexts({conf: {ref_on_track_show: true}}, {ref: 'Tappa 1'});
      expect(texts.length).toBeGreaterThan(0);
      texts.forEach(text => expect(text).toEqual('Tappa 1'));
    });

    it('buildRefStyle: should not call translationCallback for empty ref', () => {
      const translationCallback = jasmine.createSpy('translationCallback').and.callFake(translateStage);
      const context = {conf: {ref_on_track_show: true}, translationCallback};
      refTexts(context, {ref: ''}).forEach(text => expect(text).toEqual(''));
      refTexts(context, {}).forEach(text => expect(text).toEqual(''));
      expect(translationCallback).not.toHaveBeenCalled();
    });

    it('buildRefStyle: should call translationCallback once per feature', () => {
      const translationCallback = jasmine.createSpy('translationCallback').and.callFake(translateStage);
      const texts = refTexts({conf: {ref_on_track_show: true}, translationCallback}, {ref: 'Tappa 1'});
      expect(texts.length).toBeGreaterThan(1);
      expect(translationCallback).toHaveBeenCalledTimes(1);
    });

    it('buildRefStyle: should return empty text when ref_on_track_show is false', () => {
      const translationCallback = jasmine.createSpy('translationCallback').and.callFake(translateStage);
      const texts = refTexts({conf: {ref_on_track_show: false}, translationCallback}, {ref: 'Tappa 1'});
      texts.forEach(text => expect(text).toEqual(''));
      expect(translationCallback).not.toHaveBeenCalled();
    });
  });

  it('buildStartEndIcons: should return an array of two Style objects for start and end point icons', () => {
    const geometry = new LineString([
      [0, 0],
      [1, 1],
      [2, 0],
    ]);
    const styles = buildStartEndIcons(geometry.getFlatCoordinates());
    const startPoint = styles[0].getGeometry();
    const endPoint = styles[1].getGeometry();
    const startImage = styles[0].getImage();
    const endImage = styles[1].getImage();

    expect(styles[0]).toBeInstanceOf(Style);
    expect(styles[1]).toBeInstanceOf(Style);
    expect(startPoint).toBeInstanceOf(Point);
    expect(endPoint).toBeInstanceOf(Point);
    expect(startImage).toBeInstanceOf(RegularShape);
    expect(endImage).toBeInstanceOf(RegularShape);
  });

  it('styleFn: should return a Style object for the given feature object with the stroke style based on the current layer configuration and a zIndex value of TRACK_ZINDEX + 1', () => {
    const context = {
      currentLayer: null,
      conf: {
        minZoom: 0,
        maxZoom: 20,
        layers: [
          {
            id: 'EEA',
            type: 'line',
            source: 'tracks',
            'source-layer': 'tracks',
            filter: ['all', ['==', 'cai_scale', 'EEA']],
            layout: {'line-join': 'round', 'line-cap': 'round', visibility: 'visible'},
            paint: {
              'line-color': 'rgba(255, 0, 218, 0.8)',
              'line-width': {
                stops: [
                  [10, 1],
                  [20, 10],
                ],
              },
              'line-dasharray': [0.001, 2],
            },
          },
        ],
      },
      map: {
        getView: () => ({
          getZoom: () => 10,
        }),
      },
    };
    context.conf.layers = [
      {
        id: 'EEA',
        type: 'line',
        source: 'tracks',
        'source-layer': 'tracks',
        filter: ['all', ['==', 'cai_scale', 'EEA']],
        layout: {'line-join': 'round', 'line-cap': 'round', visibility: 'visible'},
        paint: {
          'line-color': 'rgba(255, 0, 218, 0.8)',
          'line-width': {
            stops: [
              [10, 1],
              [20, 10],
            ],
          },
          'line-dasharray': [0.001, 2],
        },
      },
    ];
    const feature = new Feature(
      new LineString([
        [0, 0],
        [1, 1],
        [2, 0],
      ]),
    );
    feature.setProperties({
      layers: JSON.stringify([1]),
    });
    const style = styleFn.bind(context)(feature);
    const strokeColor = style[0].getStroke().getColor();
    const expectedColor = 'red';

    expect(style[0].getZIndex()).toBe(TRACK_ZINDEX + 1);
    expect(strokeColor).toEqual(expectedColor);
  });
});
