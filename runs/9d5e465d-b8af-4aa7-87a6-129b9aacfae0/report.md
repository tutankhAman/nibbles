# Nibbles results

- Verified tests 16 · New detections 4 · Surviving gaps 47
- Needs review 57 · Blocked slots 75 · Held operations with unknown outcomes 1
- Studies accepted 1234/1623 · Remaining slots 314 · Shift failed
- Local scans 724 · Controls 724 · Survivors 256 · Unconfirmed 64
- Omega ran the original suite and rechecked mutations locally. These rechecks add no tests or detections.

**Next action** Check provider usage for the missing receipt. No further model requests are allowed in this shift.

## Findings to review

- Returns the first index when two dates are equally close · Slot 0 · `closestIndexTo` · `UTC` · line 57
  - Baseline Survived · 1 zone · Test verified · Local proof
  - Mutation `9ca9654a25893189d3e1c0d3f0876b27bb5219e5570ae82d3b85becfe0b35a16`
  - Test `1e927c72873c5f5bd81720cde2f1719b0a6687647c1ca1b44ef061ba0abb8cb3`
- January 28 to February 27 is less than a full month · Slot 4 · `differenceInMonths` · `UTC` · line 53
  - Baseline Survived · 40 zones · Test verified · Local proof
  - Mutation `774c03dc0b21c6962c2c3294225dd1785a20f0767120d5579b9776a0ce5a6c32`
  - Test `6e90f18e274ccc26907496a90ca609c3e027400415ee7351f69aa9b2f2abbb49`
- Overlapping intervals before the Unix epoch · Slot 6 · `areIntervalsOverlapping` · `UTC` · line 77
  - Baseline Survived · 1 zone · Test verified · Local proof
  - Mutation `d81eef4163ef1a9298707e9fa6ae131bb0016d35524143f4f332fd8d7e712efd`
  - Test `993ecdb713a3ec149e758ed03f7a0968e1a3237feefe5d61eee81acef4cbbfd7`
- January 15 to February 10 is less than a full month · Slot 113 · `differenceInMonths` · `America/Denver` · line 53
  - Baseline Survived · 40 zones · Test verified · Local proof
  - Mutation `f81683eadc7068e014b49f74df3158cad1caa5908e78be359f16e58710013510`
  - Test `241b00d828170cda0f4937b45e27076616e0218c43f7fca6788564de9a5d3f41`
- Returns positive zero for dates in the same week in 1970 · Slot 529 · `differenceInCalendarISOWeeks` · `Pacific/Kiritimati` · line 59
  - Baseline Mixed · 28 zones · Test verified · Needs review
  - Mutation `fb5edaf597be74ab389216ad61c712137027294596d97d579194d1ca5c5e1ca0`
  - Test `f20c83365f4bc624245e63aee3a7e2bdf4f9c9b727cfacb438768cd163b0e36b`
- No distinguishing test exists for equal timestamps · Slot 2 · `eachYearOfInterval` · `UTC` · line 74
  - Baseline Survived · 38 zones · Test rejected · Needs review
  - Mutation `40f7da4374ecff9d7de38442ae5e32aacfcb2937be6d248137589a9420511712`
  - Test `efacf26c964ca4693c4924be0da89badc51b909e5a10a6f7201af13c37747a74`
- January first starts the new week year · Slot 3 · `getWeekYear` · `UTC` · line 77
  - Baseline Survived · 37 zones · Test rejected · Needs review
  - Mutation `0e27e4b62ac192f6a54c2fb6fa43b23672f3fab297da8714dbecceafbc27ea00`
  - Test `7969f0e42bde3c567e875cd9138ba045bd3f7d540459f5311a924546d39f4ca6`
- No distinguishing test exists in UTC · Slot 5 · `startOfWeekYear` · `UTC` · line 78
  - Baseline Survived · 33 zones · Test rejected · Needs review
  - Mutation `cc65e0bdb9218211b6acdeda37a17d89e1c260d8c244e2f54b0cd2345a355e91`
  - Test `13d2934a6fb8897be292366bd5ad8b9c12a9cc70055dbce800a444558a601070`
- No distinguishing test exists for equivalent negation · Slot 10 · `isValid` · `UTC` · line 36
  - Baseline Survived · 1 zone · Test rejected · Needs review
  - Mutation `2e8d78a0e30721244838a3447d321795919ad942dd5f29f2f03751c75ebd6220`
  - Test `f9fb289631de7c9b04872b53ae3638e440769548aaf52409b188dc3254b9abba`
- No distinguishing test exists in UTC · Slot 32 · `getISOWeekYear` · `UTC` · line 40
  - Baseline Survived · 28 zones · Test rejected · Needs review
  - Mutation `2130b9d289261613d36f23be64c5ec27b599acdb57083d54a5176070ba73617f`
  - Test `26af1f68df7cd95b59f73aedd481e487f20bdd356d1607195fa22345a0e3c9d5`

## Blocked work

- Slot 1 · `max` · `UTC` · model execution
- Slot 7 · `startOfISOWeekYear` · `UTC` · model execution
- Slot 8 · `endOfISOWeekYear` · `UTC` · model execution
- Slot 9 · `getDaysInYear` · `UTC` · model execution
- Slot 14 · `differenceInCalendarISOWeeks` · `UTC` · model execution
- Slot 20 · `lastDayOfISOWeekYear` · `UTC` · model execution
- Slot 21 · `setISOWeekYear` · `UTC` · model execution
- Slot 46 · `startOfWeekYear` · `America/New_York` · model execution
- Slot 48 · `endOfISOWeekYear` · `America/New_York` · model execution
- Slot 49 · `getDaysInYear` · `America/New_York` · model execution
- Additional blocked slots 65

## Matched mutation results

- Before 388/439 (88.38%)
- After 392/439 (89.29%)
- Mutations 448 · Eligible 439 · Killed 388 · Survived 51 · No coverage 0
- Surviving gaps 51 before · 4 newly detected · 47 remaining
- Excluded 9 · Timeout 4 · Invalid 0 · Ignored 0 · Mixed 5

## Shift

- UUID `9d5e465d-b8af-4aa7-87a6-129b9aacfae0`
- Repository `tutankhAman/date-fns`
- Base `bc035107682cc34165ac243c7851834c92256c8c`
- Mode shift · Output local
- State failed · Stop reason deadline
- Created UTC 2026-12-22T00:30:27.926Z
- Ended UTC 2026-12-22T07:15:28.241Z
- Report version 1 · Revision 1313 · Cursor 32800

## Measured runtime

- Elapsed 6h 45m 0.315s · Longest uninterrupted interval 6h 45m 0.315s
- Interventions 0 · Interruptions 0 · Recoveries 0
- Total gap time 0.000s
- Timestamped log · `bun run --silent nibbles export 9d5e465d-b8af-4aa7-87a6-129b9aacfae0`

## Budgets and reservations

- Requests 1377/4869 · Reserved 1
- Token budget debited 1551124/12000000 · Reserved 8192
- For incomplete token counts, the ledger debits at least the reserved amount.
- Local mode · Pull requests disabled

## Cost

- Estimated USD 7.868440 · Priced requests 209 · Unpriced requests 1168
- Covered USD 7.868440 · Covered requests 209
- Pending or held model requests 1
- The missing receipt leaves one request and its maximum token allowance reserved. Actual usage is unknown.
- Total cost unknown. Estimates cover only priced requests.
