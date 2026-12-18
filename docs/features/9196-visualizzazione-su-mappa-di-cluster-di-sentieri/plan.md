> Ticket: oc:9196
> Stato: seguito senza divergenze · approvato il 2026-12-18

# Filtro per id sul layer delle tracce — piano di implementazione (map-core)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** il layer MVT delle tracce mostra solo le tracce di un elenco di id, quando c'è, e non disegna più le tracce nascoste.

**Architecture:** la direttiva `wmMapLayer` riceve `wmMapLayerTrackIds` e lo espone a `styleFn` come `Set<number> | null`. Con un `Set`, l'appartenenza decide da sola e salta il filtro client su `filterTracks` e la sottostringa; con `null` `styleFn` resta com'è. Alla fine `styleFn` restituisce `[]` per ogni traccia con lo stroke trasparente.

**Tech Stack:** Angular 22, OpenLayers 10, Karma + Jasmine.

**Spec:** [overview.md](overview.md). Il lato `wm-core` (chi calcola gli id) è nel piano con lo stesso slug in `wm-core`.

## Global Constraints

- Nessun commit durante l'esecuzione: i comandi `git commit` qui sotto sono istruzioni per il dev, non azioni da eseguire. Il primo commit lo fa il dev.
- Identificatori in inglese; commenti, descrizioni dei test e documentazione in italiano.
- `map-core` non importa mai da `wm-core`.
- I test girano con `nvm use 22 && CI=true npx ng test map-core --configuration=ci` dalla cartella `src/app/shared/map-core/`: `src/utils/styles.spec.ts` è già in `configurations.ci.include`. Lo spec della direttiva non lo è e non si aggiunge (`.claude/rules/directives.md`).

## Review Focus

- Un `properties.id` del tile arrivato come stringa (`'169'`) deve combaciare con `169` dell'elenco: confronto sempre con `Number(properties.id)`. Test nel Task 1.
- Lo stesso elenco riemesso con un riferimento nuovo non deve spegnere o riaccendere nulla: il risultato di `styleFn` dipende solo dal contenuto del `Set`. Il confronto per contenuto sta in `wm-core` (Task 3 del suo piano).
- Una traccia nascosta da `currentLayer`, da `routeFilteredLayerIds` o dai filtri client senza elenco deve restituire `[]` come quella nascosta dall'elenco. Test nel Task 2.
- Il ramo routing (`edges`) colora i vicini prima del filtro: con un elenco attivo, un vicino fuori elenco resta nascosto, come oggi con la sottostringa. Verifica a mano nel Task 3.
- Una traccia visibile in hover mantiene bordo bianco e linea principale (`styles.ts:840`). Il test esistente non cambia.

---

### Task 1: filtro per id in `styleFn`

Requisiti: [R1](overview.md#r1), [R2](overview.md#r2), [R3](overview.md#r3).

**Files:**
- Modify: `src/utils/styles.ts` (`styleFn`, il blocco dei filtri, oggi righe 772-805)
- Test: `src/utils/styles.spec.ts`

**Interfaces:**
- Consumes: il contesto di `styleFn`, a cui si aggiunge la proprietà `trackIds: Set<number> | null` (la popola il Task 3).
- Produces: `styleFn` con questa precedenza: ramo `currentLayer` e routing invariati → **se `this.trackIds != null`**: la traccia è nascosta se `!this.trackIds.has(Number(properties.id))`, e i rami `filterTracks` e sottostringa non girano → **altrimenti**: i rami `filterTracks`/sottostringa di oggi, identici → blocco `routeFilteredLayerIds` invariato.

- [ ] **Step 1: scrivi i test che falliscono**, in `styles.spec.ts`, sul modello del test «should hide a track whose layers do not intersect routeFilteredLayerIds» (stesso `mockContext`, con `filters: {filterTracks: [], routeFilteredLayerIds: null}` dove non indicato):
  - `styleFn: with trackIds keeps visible a track whose id is in the set (oc:9196)`: `trackIds: new Set([1])`, feature `{id: 1, layers: '[1]'}` → `styles[0].getStroke().getColor()` diverso da `'rgba(0,0,0,0)'`;
  - `styleFn: with trackIds hides a track whose id is not in the set (oc:9196)`: `trackIds: new Set([1])`, feature `{id: 2}` → `styles` uguale a `[]` (dipende dal Task 2: fino ad allora controlla lo stroke trasparente, poi `[]`);
  - `styleFn: with an empty trackIds set hides every track (oc:9196)`: `trackIds: new Set()`, feature `{id: 1}` → nascosta;
  - `styleFn: with trackIds matches a string id from the tile (oc:9196)`: `trackIds: new Set([169])`, feature `{id: '169'}` → visibile;
  - `styleFn: with trackIds ignores inputTyped (oc:9196)`: `trackIds: new Set([1])`, `inputTyped: 'nuoro'`, feature `{id: 1, name: {it: 'Su Tassu'}}` → visibile;
  - `styleFn: with trackIds ignores the client filterTracks (oc:9196)`: `trackIds: new Set([1])`, `filters.filterTracks: [{taxonomy: 'taxonomyActivities', identifier: 'hiking'}]`, feature `{id: 1, taxonomyActivities: ['cycling']}` → visibile;
  - `styleFn: without trackIds the substring on inputTyped still hides a track (oc:9196)`: `trackIds: null`, `inputTyped: 'nuoro'`, feature `{id: 1, name: {it: 'Su Tassu'}}` → nascosta;
  - `styleFn: trackIds does not override routeFilteredLayerIds (oc:9196)`: `trackIds: new Set([1])`, `routeFilteredLayerIds: [99]`, feature `{id: 1, layers: '[1]'}` → nascosta.
- [ ] **Step 2: lancia i test e verifica che falliscano** — `nvm use 22 && CI=true npx ng test map-core --configuration=ci`. Atteso: falliscono i test con `trackIds` valorizzato, perché oggi `styleFn` ignora la proprietà.
- [ ] **Step 3: implementa** in `styleFn` la precedenza descritta in Interfaces: un `if (this.trackIds != null) { … } else { /* blocco filterTracks / sottostringa di oggi, invariato */ }`, con un commento in italiano che cita oc:9196 e dice che l'elenco viene dalle hit di Elastic, che contengono già search, filtri e layer.
- [ ] **Step 4: lancia i test e verifica che passino** — stesso comando. Atteso: tutti verdi, compresi i quattro test oc:8414.
- [ ] **Step 5: commit** (istruzione per il dev) — `git add src/utils/styles.ts src/utils/styles.spec.ts && git commit -m "fix(oc:9196): filtro per id delle tracce in styleFn"`

### Task 2: le tracce nascoste non si disegnano

Requisito: [R4](overview.md#r4).

**Files:**
- Modify: `src/utils/styles.ts` (`styleFn`, prima di `let styles: Style[] = []`)
- Test: `src/utils/styles.spec.ts`

**Interfaces:**
- Consumes: lo `strokeStyle` finale calcolato da `styleFn` (Task 1).
- Produces: `styleFn` restituisce `[]` quando `strokeStyle?.getColor() === 'rgba(0,0,0,0)'`, prima di hover, icone, `ref` e frecce.

- [ ] **Step 1: scrivi i test che falliscono**:
  - `styleFn: a hidden track returns no styles, so it is neither drawn nor hit-detected (oc:9196)`: `currentLayer: {id: 5}`, feature `{id: 1, layers: '[1]'}` → `styles` uguale a `[]`;
  - aggiorna il test esistente «should hide a track whose layers do not intersect routeFilteredLayerIds»: l'atteso diventa `expect(styles).toEqual([])`;
  - porta a `toEqual([])` anche i test «nascosta» del Task 1.
- [ ] **Step 2: lancia i test e verifica che falliscano** — stesso comando del Task 1. Atteso: i tre test sopra falliscono, perché `styles[0]` esiste con lo stroke trasparente.
- [ ] **Step 3: implementa** il ritorno anticipato `return []`, con un commento che spiega che una feature senza stili OpenLayers non la disegna e non la coglie nell'hit detection (click e hover), e che per questo le tracce nascoste non si aprono più al click (oc:9196).
- [ ] **Step 4: lancia i test e verifica che passino** — stesso comando. Atteso: tutti verdi.
- [ ] **Step 5: commit** (istruzione per il dev) — `git commit -m "fix(oc:9196): le tracce nascoste non si disegnano e non si cliccano"`

### Task 3: input `wmMapLayerTrackIds` della direttiva

Requisiti: [R1](overview.md#r1), [R2](overview.md#r2).

**Files:**
- Modify: `src/directives/layer.directive.ts`

**Interfaces:**
- Consumes: `styleFn` dei Task 1 e 2, che legge `this.trackIds`.
- Produces: `@Input() set wmMapLayerTrackIds(ids: (number | string)[] | null)`, che salva `this._trackIds: Set<number> | null`: `null` se `ids == null`, altrimenti `new Set(ids.map(Number).filter(Number.isFinite))`. Nel contesto di `_initializeDataLayers` un getter `get trackIds() { return directiveRef._trackIds; }`. Il ridisegno lo fa già `ngOnChanges` → `_updateMap()`, che chiama `layer.changed()`: nessuna chiamata in più.

- [ ] **Step 1: implementa** setter, campo privato e getter come in Interfaces, con un docblock in italiano: l'elenco viene dalle hit di Elastic, `null` vuol dire «nessun filtro per id, comportamento di prima».
- [ ] **Step 2: verifica la build della libreria** — `nvm use 22 && npm run build` da `src/app/shared/map-core/`. Atteso: build senza errori.
- [ ] **Step 3: verifica che i test CI restino verdi** — `nvm use 22 && CI=true npx ng test map-core --configuration=ci`. Atteso: tutti verdi. Lo spec della direttiva non gira in CI: il comportamento si prova a mano con il Task 5 del piano di `wm-core`, compreso il routing fra tappe con una search attiva.
- [ ] **Step 4: commit** (istruzione per il dev) — `git commit -m "fix(oc:9196): input wmMapLayerTrackIds sul layer delle tracce"`
