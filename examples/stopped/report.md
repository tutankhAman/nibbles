# Nibbles results

- Verified tests 0 · New detections 0 · Surviving gaps 16
- Needs review 38 · Blocked slots 2 · Held operations with unknown outcomes 0
- Studies accepted 8/966 · Remaining slots 956 · Shift partial

**Next action** Check why the blocked scopes could not finish.

## Findings to review

- Adding ten business days on Saturday lands on Friday · Slot 0 · `addBusinessDays` · `UTC` · line 78
  - Baseline Survived · 1 zone · Test rejected · Needs review
  - Mutation `aef719a236c4aff1606c4738fcba8866de054e9395fff7564f32b0deed6bec96`
  - Test `b11fe20b7121fb55e2569bb5064ce284f717024779cf1162e99575bdde9760bb`
- Same calendar day with different times returns zero · Slot 3 · `differenceInBusinessDays` · `UTC` · line 84
  - Baseline Survived · 1 zone · Test rejected · Needs review
  - Mutation `83a18d3975d8c6c131fb1e6268948ab2933e630c523b9abfe059c912705ab02c`
  - Test `bba8120f5386dec3fbc6894587f96680c1a182c41a3e166bf365d4a2a91f1bc5`
- Equal endpoints always return the same single day · Slot 4 · `eachDayOfInterval` · `UTC` · line 75
  - Baseline Survived · 1 zone · Test rejected · Needs review
  - Mutation `72b36d217ede87116946e5dd4471ff7065dfc3c4f7238c56c0e8592aa7faea8a`
  - Test `4bcef311713bafc55e0d59f793c9decf103bb03855f6e708286009e50f5b3347`
- No distinguishing test exists because UTC offsets are zero · Slot 6 · `differenceInCalendarWeeks` · `UTC` · line 71
  - Baseline Survived · 1 zone · Test rejected · Needs review
  - Mutation `b23bf482d79f371d414480023442c414feaebf60feb49cd0815278db83d2e19b`
  - Test `cbbd10d03c1062df655218cafe66351ac0894971767170b0e4df7fb3e17b5fce`
- Slot 0 · `addBusinessDays` · `UTC` · line 54
  - Baseline Survived · 1 zone · Test unavailable · Needs review
  - Mutation `a6fcedbdb1ea737e79330614ada613eb9b543eca9e7f403d71865159e2c51563`
- Slot 0 · `addBusinessDays` · `UTC` · line 57
  - Baseline Survived · 1 zone · Test unavailable · Needs review
  - Mutation `ef1520c49ffa199f292e83377de56af1c2d7063fe04b41cdf2055772ff55c22c`
- Slot 0 · `addBusinessDays` · `UTC` · line 66
  - Baseline Timeout · 1 zone · Test unavailable · Needs review
  - Mutation `f19002c2676a4816de8b97ee4b2b26a096e48a4643d608d784c35444c70a3d66`
- Slot 0 · `addBusinessDays` · `UTC` · line 66
  - Baseline Timeout · 1 zone · Test unavailable · Needs review
  - Mutation `5885eada533d82713f530ce0795aeb58bb697241aabc38615e969b25d1d40981`
- Slot 0 · `addBusinessDays` · `UTC` · line 68
  - Baseline Timeout · 1 zone · Test unavailable · Needs review
  - Mutation `61b124593a9c31584f1488be9b5ad04423c04d45f859ea0618376e71b3a1aabf`
- Slot 0 · `addBusinessDays` · `UTC` · line 68
  - Baseline Timeout · 1 zone · Test unavailable · Needs review
  - Mutation `d51b5916b9f80d58b2d25a746b2979d5ac9a75b639d8f3281cff9b803b8500f5`

## Blocked work

- Slot 1 · `getWeekOfMonth` · `UTC` · model execution
- Slot 2 · `setYear` · `UTC` · model execution

## Matched mutation results

- Before 103/119 (86.55%)
- After 103/119 (86.55%)
- Mutations 141 · Eligible 119 · Killed 103 · Survived 16 · No coverage 0
- Surviving gaps 16 before · 0 newly detected · 16 remaining
- Excluded 22 · Timeout 22 · Invalid 0 · Ignored 0 · Mixed 0

## Shift

- UUID `8a6be5b0-5c44-417b-a771-6d50451c39c9`
- Repository `tutankhAman/date-fns`
- Base `bc035107682cc34165ac243c7851834c92256c8c`
- Mode shift · Output local
- State partial · Stop reason preflight
- Created UTC 2026-12-21T19:53:36.019Z
- Ended UTC 2026-12-21T20:00:09.518Z
- Report version 1 · Revision 14 · Cursor 349

## Measured runtime

- Elapsed 6m 33.499s · Longest uninterrupted interval 6m 33.499s
- Interventions 0 · Interruptions 0 · Recoveries 0
- Total gap time 0.000s
- Timestamped log · `bun run --silent nibbles export 8a6be5b0-5c44-417b-a771-6d50451c39c9`

## Budgets and reservations

- Requests 26/2898 · Reserved 0
- Token budget debited 45408/12000000 · Reserved 0
- For incomplete token counts, the ledger debits at least the reserved amount.
- Local mode · Pull requests disabled

## Cost

- Estimated USD 0.226180 · Priced requests 6 · Unpriced requests 20
- Covered USD 0.226180 · Covered requests 6
- Total cost unknown. Estimates cover only priced requests.
