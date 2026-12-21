# Nibbles results

- Verified tests 9 · New detections 4 · Surviving gaps 23
- Needs review 39 · Blocked slots 11 · Held operations with unknown outcomes 0
- Studies accepted 37/132 · Remaining slots 84 · Shift partial

**Next action** Check why the blocked scopes could not finish.

## Findings to review

- Rounds up one second past the half hour · Slot 3 · `roundToNearestHours` · `UTC` · line 80
  - Baseline Survived · 5 zones · Test verified · Local proof
  - Mutation `8bb5f0725ac3b34e3a2fe36da98e691972ad134edd193583038ce8e518ab6164`
  - Test `69afc35db0973a2efab1d018914e245dfe796df95e8905fe9083d899dd00b0d9`
- Rounds down one millisecond before the half-minute mark · Slot 4 · `roundToNearestMinutes` · `UTC` · line 71
  - Baseline Survived · 4 zones · Test verified · Local proof
  - Mutation `4cca017b0b0ef1c6e03f1bec456f29c86fafe1ed9767ec1e21e08a9d8a43d78f`
  - Test `160501776232f6c6c0e33cc39c2a921e637415cc7afc86a22e7d8a5683d6cf34`
- Touching intervals at the earliest valid date do not overlap · Slot 27 · `getOverlappingDaysInIntervals` · `America/Los_Angeles` · line 56
  - Baseline Survived · 4 zones · Test verified · Local proof
  - Mutation `baf2e498a97ec56ff06ba5097648ff680763d224971809936ad9733a0cbf067a`
  - Test `9f0fe4b97b8ea986cc96f7efbf0886dccddcaa8d3280c4f523f05a413f1bc081`
- Equal endpoints during the repeated day in Anchorage · Slot 46 · `eachHourOfInterval` · `America/Anchorage` · line 72
  - Baseline Survived · 5 zones · Test verified · Local proof
  - Mutation `bd659aa8715b240ed794fb78a1186727d8db28dacf5a23dd7f287b026efa8a6f`
  - Test `7aec4374ae54e0a8998fc5f3a4b57419813033331bdfeb8da9e0a153607aa373`
- Zero months preserves the second occurrence of a repeated hour · Slot 11 · `addMonths` · `America/New_York` · line 64
  - Baseline Survived · 2 zones · Test rejected · Needs review
  - Mutation `3bff331a5adedabd18a74046cd9ea00b7ef998f83c80599692bc422b79072647`
  - Test `bb80d6d335f4ee8f05cca15b3e538aa2aac6e11359f527beabf5ccedafc14d06`
- Preserves local noon across spring daylight saving time · Slot 45 · `addDays` · `America/Anchorage` · line 62
  - Baseline Survived · 1 zone · Test rejected · Needs review
  - Mutation `4342ffe0072f09c8ea82e73220353b2f89374831e7ddb25076221cd74961e8b8`
  - Test `690830f5d2c774d11c75d116fbd24ff2fcacf8af2b789cfd54074ab69aba9906`
- Slot 2 · `eachHourOfInterval` · `UTC` · line 78
  - Baseline Timeout · 5 zones · Test unavailable · Needs review
  - Mutation `102169151f2f492afb2c58783c369fafc9e52a0cd7209d2e9001a1488228e746`
- Slot 2 · `eachHourOfInterval` · `UTC` · line 79
  - Baseline Timeout · 5 zones · Test unavailable · Needs review
  - Mutation `0a2219c3e4968c49caa4b037c2ff267a3f3a7c5e8f7a6604ef90ef38368401d0`
- Slot 2 · `eachHourOfInterval` · `UTC` · line 79
  - Baseline Timeout · 5 zones · Test unavailable · Needs review
  - Mutation `6ea29dc13572e24fc2c2beda80afaf20c145763d2d7469039cd36831309e5c02`
- Slot 2 · `eachHourOfInterval` · `UTC` · line 79
  - Baseline Survived · 5 zones · Test unavailable · Needs review
  - Mutation `dcbb370f47f81cf00f10cb4c043f772d546baf761cd1bd53a7c107862596a628`

## Blocked work

- Slot 0 · `addMonths` · `UTC` · model execution
- Slot 1 · `addDays` · `UTC` · model execution
- Slot 9 · `getDaysInMonth` · `UTC` · model execution
- Slot 12 · `addDays` · `America/New_York` · model execution
- Slot 20 · `getDaysInMonth` · `America/New_York` · model execution
- Slot 23 · `addDays` · `America/Los_Angeles` · model execution
- Slot 31 · `getDaysInMonth` · `America/Los_Angeles` · model execution
- Slot 33 · `addMonths` · `America/Denver` · model execution
- Slot 34 · `addDays` · `America/Denver` · model execution
- Slot 42 · `getDaysInMonth` · `America/Denver` · model execution
- Additional blocked slots 1

## Matched mutation results

- Before 157/188 (83.51%)
- After 161/188 (85.64%)
- Mutations 200 · Eligible 188 · Killed 157 · Survived 27 · No coverage 4
- Surviving gaps 27 before · 4 newly detected · 23 remaining
- Excluded 12 · Timeout 10 · Invalid 0 · Ignored 0 · Mixed 2

## Shift

- UUID `6081bca2-3546-4f80-ab77-193df5049f62`
- Repository `tutankhAman/date-fns`
- Base `bc035107682cc34165ac243c7851834c92256c8c`
- Mode shift · Output local
- State partial · Stop reason deadline
- Created UTC 2026-12-21T18:39:23.080Z
- Ended UTC 2026-12-21T19:13:16.990Z
- Report version 1 · Revision 52 · Cursor 1682

## Measured runtime

- Elapsed 33m 53.910s · Longest uninterrupted interval 33m 53.910s
- Interventions 0 · Interruptions 0 · Recoveries 0
- Total gap time 0.000s
- Timestamped log · `bun run --silent nibbles export 6081bca2-3546-4f80-ab77-193df5049f62`

## Budgets and reservations

- Requests 130/396 · Reserved 0
- Token budget debited 266310/31202688 · Reserved 0
- For incomplete token counts, the ledger debits at least the reserved amount.
- Local mode · Pull requests disabled

## Cost

- Estimated USD 1.465010 · Priced requests 32 · Unpriced requests 98
- Covered USD 1.465010 · Covered requests 32
- Total cost unknown. Estimates cover only priced requests.
