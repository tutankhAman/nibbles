# Nibbles results

- Verified tests 1 · New detections 1 · Surviving gaps 0
- Needs review 0 · Blocked slots 0 · Held operations with unknown outcomes 0
- Studies accepted 1/1 · Remaining slots 0 · Shift completed

**Next action** Review the verified tests locally.

## Findings to review

- Rejects a timestamp one millisecond after the interval ends · Slot 0 · `isWithinInterval` · `UTC` · line 60
  - Baseline Survived · 1 zone · Test verified · Local proof
  - Mutation `4cf20571beef6a165d00fd27c97312f78fb31731095ec4782ad44ae13a6abc81`
  - Test `94610285f96c55285951c3b663b7566f68d67f5258eebcc45ce904f5c0c70918`

## Matched mutation results

- Before 19/20 (95.00%)
- After 20/20 (100.00%)
- Mutations 20 · Eligible 20 · Killed 19 · Survived 1 · No coverage 0
- Surviving gaps 1 before · 1 newly detected · 0 remaining
- Excluded 0 · Timeout 0 · Invalid 0 · Ignored 0 · Mixed 0

## Shift

- UUID `04878b4b-8ff4-418e-8527-e8e6ca4f53e2`
- Repository `tutankhAman/date-fns`
- Base `bc035107682cc34165ac243c7851834c92256c8c`
- Mode trial · Output local
- State completed · Stop reason scope
- Created UTC 2026-12-21T17:52:22.485Z
- Ended UTC 2026-12-21T17:54:20.455Z
- Report version 1 · Revision 7 · Cursor 67

## Measured runtime

- Elapsed 1m 57.970s · Longest uninterrupted interval 1m 32.896s
- Interventions 0 · Interruptions 1 · Recoveries 1
- Total gap time 5.735s
- 2026-12-21T17:52:47.559Z · Event 16 · Observation gap · 5.735s
- 2026-12-21T17:52:47.559Z · Event 17 · Controller restarted, recovering
- Timestamped log · `bun run --silent nibbles export 04878b4b-8ff4-418e-8527-e8e6ca4f53e2`

## Budgets and reservations

- Requests 3/3 · Reserved 0
- Token budget debited 6674/256000 · Reserved 0
- For incomplete token counts, the ledger debits at least the reserved amount.
- Local mode · Pull requests disabled

## Cost

- Estimated USD 0.030574 · Priced requests 1 · Unpriced requests 2
- Covered USD 0.030574 · Covered requests 1
- Total cost unknown. Estimates cover only priced requests.
