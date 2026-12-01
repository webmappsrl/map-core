import {CommonModule} from '@angular/common';
import {NgModule} from '@angular/core';
import {WmMapPopover} from './components/popover/popover.map';
import {IonicModule} from '@ionic/angular/lazy';

import {WmMapComponent} from './components/map/map.component';
import {WmMapSaveCustomTrackControls} from './components/save-custom-track/save-custom-track.map';
import {
  wmMapCustomTrackDrawTrackDirective,
  WmMapCustomTracksDirective,
  WmMapFeatureCollectionDirective,
  WmMapHitMapDirective,
  WmMapLayerDirective,
  WmMapLayerProgressBarDirective,
  WmMapPoisDirective,
  WmMapPositionDirective,
  WmMapTrackDirective,
  WmMapTrackHighLightDirective,
  WmMapTrackRelatedPoisDirective,
  WmMapTilesDownloadDirective,
} from './directives';
import {WmMapControlsModule} from './components/controls/controls.module';
import {WmMapGeojsonDirective} from './directives/geojson.directive';
import {StoreModule} from '@ngrx/store';
import {featureKey, MapCoreReducer} from './store/map-core.reducer';
import {WmMapUcgTracksDirective} from './directives/ugc-tracks.directive';
import {WmUgcPoisDirective} from './directives/ugc-pois.directive';
import {WmMapDrawUgcPoiDirective} from './directives/draw-ugc-poi.directive';
import {WmMapTrackRecordDirective} from './directives/track.record.directive';
import {EffectsModule} from '@ngrx/effects';
import {MapCoreEffects} from './store/map-core.effects';

const directives = [
  WmMapTrackDirective,
  WmMapLayerDirective,
  WmMapTrackRelatedPoisDirective,
  WmMapPoisDirective,
  wmMapCustomTrackDrawTrackDirective,
  WmMapCustomTracksDirective,
  WmMapUcgTracksDirective,
  WmMapTrackHighLightDirective,
  WmMapLayerProgressBarDirective,
  WmMapPositionDirective,
  WmMapFeatureCollectionDirective,
  WmMapHitMapDirective,
  WmMapGeojsonDirective,
  WmUgcPoisDirective,
  WmMapDrawUgcPoiDirective,
  WmMapTilesDownloadDirective,
  WmMapTrackRecordDirective,
];
const components = [WmMapComponent, WmMapPopover, WmMapSaveCustomTrackControls];

@NgModule({
  declarations: [...components, ...directives],
  imports: [
    CommonModule,
    IonicModule,
    WmMapControlsModule,
    StoreModule.forFeature(featureKey, MapCoreReducer),
    EffectsModule.forFeature([MapCoreEffects]),
  ],
  exports: [...components, ...directives],
})
export class WmMapModule {}
