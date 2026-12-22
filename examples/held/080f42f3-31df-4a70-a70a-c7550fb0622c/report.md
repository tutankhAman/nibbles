# Nibbles results

- Verified tests 8 · New detections 2 · Surviving gaps 24
- Needs review 52 · Blocked slots 65 · Held operations with unknown outcomes 1
- Studies accepted 131/969 · Remaining slots 773 · Shift partial

**Next action** Reconcile held operations before retrying.

## Findings to review

- Set Saturday in a week starting on Monday · Slot 5 · `setDay` · `UTC` · line 68
  - Baseline Survived · 7 zones · Test verified · Local proof
  - Mutation `7dea40ab209c8b396b63f7bcb0b48294b48543cf981de056f23fbe0e72067af4`
  - Test `a00d920d03dba58929bc37c89a18915ec1d712a9bb3b8dab26a26addff719056`
- Preserves month order during the midnight clock rollback · Slot 102 · `eachMonthOfInterval` · `America/St_Johns` · line 74
  - Baseline Survived · 11 zones · Test verified · Local proof
  - Mutation `fbd6ab0386011c72772c0b3aad8421bd73112bcaffea936def0406d663332624`
  - Test `cd1532fb6a37fec1cdcf3bf4c0c94f054759090fba58311152baa7845238b8f5`
- Equal endpoints return a single week start · Slot 1 · `eachWeekOfInterval` · `UTC` · line 86
  - Baseline Survived · 10 zones · Test rejected · Needs review
  - Mutation `d8fcd6b67f552917b5be82783b34993d4c88b00190c04704dbcda361e3d82edf`
  - Test `f4c977fc0f804aa5c60c780e83a5a84097f753b2df1514c5bc36582664c76235`
- Equal endpoints yield one quarter in either ordering · Slot 2 · `eachQuarterOfInterval` · `UTC` · line 75
  - Baseline Survived · 9 zones · Test rejected · Needs review
  - Mutation `4940d5839f50dddf70d2f5f43f316c9bc6fd3b9e78274f5bb9248850bb1a7810`
  - Test `0055a99f42fc13539762b6640c74ac03efd72dbb87bf470f3f50971b42340722`
- Includes Saturday in a single-day interval · Slot 8 · `eachWeekendOfInterval` · `UTC` · line 76
  - Baseline Survived · 8 zones · Test rejected · Needs review
  - Mutation `31b8063e8901c3022e772480b60dfdd18f86ab3503de1850f3943057576a22de`
  - Test `6e01b42e8dc23f21e739eb09d786f04d62f790ab4128e3c85e2b9971101cdfdc`
- Preserves Sunday in the first Monday-based week · Slot 41 · `setWeekYear` · `America/Los_Angeles` · line 73
  - Baseline Survived · 4 zones · Test inconclusive · Needs review
  - Mutation `48427e6e6e75d42b6763a59610cba1e07c048d9ffcb84364570764f99d8bde19`
  - Test `7ec646e82f4d665529113ce63fde4b54a85494b4061083e6b62ff6dd3e183af8`
- Falls back to Sunday when locale has no options · Slot 54 · `endOfWeek` · `America/Denver` · line 57
  - Baseline Survived · 1 zone · Test rejected · Needs review
  - Mutation `240851900871c2c7535639a6a5b05ecca4e47f3f16da9633cfeceb3436e0de3c`
  - Test `9220d0d5147797f2445431db2c385eb37bc80e01a4cbc3f2936ed75b21fb051d`
- Preserve Saturday in the first week of the target year · Slot 58 · `setWeekYear` · `America/Denver` · line 87
  - Baseline Survived · 4 zones · Test rejected · Needs review
  - Mutation `83790220c5e7ba95c7cd864124006dd76294e2bf21986c70fe25c8e58b5c4bc0`
  - Test `188e9c7c5f62a3a333d499c04f05798a22051eb1f28aa407b916fc389fd33471`
- Falls back to Sunday when locale has no options · Slot 74 · `lastDayOfWeek` · `America/Anchorage` · line 43
  - Baseline Survived · 2 zones · Test rejected · Needs review
  - Mutation `696035341318bfc01d4c7b1f89846a52fc909766ec2498fdc2a70c208c9a2d83`
  - Test `c9f2363edd7376bd24cd76a57d7b4ec4e707fc5a93c78182a350bbe70b4916e1`
- Uses Sunday by default when options are empty · Slot 140 · `startOfWeek` · `Pacific/Chatham` · line 59
  - Baseline Survived · 1 zone · Test rejected · Needs review
  - Mutation `a8d23fba44fcb315e4983465c7175675d73daa5dd224ae1c3898ad3c8c479503`
  - Test `b8e189a2421f50daabe3e761bf57f3fb43a50bae622f2a1136c0b3b04c271ebd`

## Blocked work

- Slot 3 · `endOfWeek` · `UTC` · model execution
- Slot 4 · `startOfWeek` · `UTC` · model execution
- Slot 6 · `lastDayOfWeek` · `UTC` · model execution
- Slot 7 · `setWeekYear` · `UTC` · model execution
- Slot 9 · `setMonth` · `UTC` · model execution
- Slot 20 · `endOfWeek` · `America/New_York` · model execution
- Slot 21 · `startOfWeek` · `America/New_York` · model execution
- Slot 23 · `lastDayOfWeek` · `America/New_York` · model execution
- Slot 24 · `setWeekYear` · `America/New_York` · model execution
- Slot 26 · `setMonth` · `America/New_York` · model execution
- Additional blocked slots 55

## Matched mutation results

- Before 226/252 (89.68%)
- After 228/252 (90.48%)
- Mutations 280 · Eligible 252 · Killed 226 · Survived 26 · No coverage 0
- Surviving gaps 26 before · 2 newly detected · 24 remaining
- Excluded 28 · Timeout 28 · Invalid 0 · Ignored 0 · Mixed 0

## Shift

- UUID `080f42f3-31df-4a70-a70a-c7550fb0622c`
- Repository `tutankhAman/date-fns`
- Base `bc035107682cc34165ac243c7851834c92256c8c`
- Mode shift · Output local
- State partial · Stop reason budget
- Created UTC 2026-12-21T21:27:23.211Z
- Ended UTC 2026-12-21T23:13:46.439Z
- Report version 1 · Revision 200 · Cursor 6040

## Measured runtime

- Elapsed 1h 46m 23.228s · Longest uninterrupted interval 1h 46m 23.228s
- Interventions 0 · Interruptions 0 · Recoveries 0
- Total gap time 0.000s
- Timestamped log · `bun run --silent nibbles export 080f42f3-31df-4a70-a70a-c7550fb0622c`

## Budgets and reservations

- Requests 513/2907 · Reserved 1
- Token budget debited 964382/12000000 · Reserved 220000
- For incomplete token counts, the ledger debits at least the reserved amount.
- Local mode · Pull requests disabled

## Cost

- Estimated USD 4.949811 · Priced requests 119 · Unpriced requests 394
- Covered USD 4.949811 · Covered requests 119
- Pending or held model requests 1
- Total cost unknown. Estimates cover only priced requests.
