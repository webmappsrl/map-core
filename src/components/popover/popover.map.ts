import {ChangeDetectionStrategy, Component, Input, ViewEncapsulation} from '@angular/core';
import {BehaviorSubject} from 'rxjs';

@Component({
  standalone: false,
  selector: 'wm-map-popover',
  template: `
  @if (message$|async; as message) {
    <ion-card [ngClass]="cssClass">
      <ion-card-content>
        <span class="message"[innerHTML]="message"></span>
        <a (click)="message$.next(null)">X</a>
      </ion-card-content>
    </ion-card>
  }
  `,
  styleUrls: ['popover.map.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
})
export class WmMapPopover {
  @Input() cssClass;

  message$: BehaviorSubject<string | null> = new BehaviorSubject<string>(null);
}
