> Ticket: oc:9196
> Overview approvata il 2026-12-18 · impronta `eb924da4b2469497d5641fd51d069c9320b8a2d1`

# Notes — Visualizzazione su mappa dei sentieri della ricerca

## Modifiche ai requisiti

Nessuna.

## Divergenze dal piano, task per task

Nessuna.

## Bug trovati

## Decisioni

## Follow-up

- In modalità routing (`edges`) `animateFeatureFn` anima le tracce vicine prima che `styleFn`
  decida se sono nascoste: una tappa vicina fuori dalle hit ha la freccia animata senza la linea.
  Comportamento precedente al lavoro, ora più probabile.
- Manca uno unit test che combini `currentLayer` con `trackIds`.
