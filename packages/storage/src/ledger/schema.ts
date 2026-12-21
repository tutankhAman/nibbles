export const ledgerSql = `
CREATE TABLE IF NOT EXISTS ledger_limits (
  shift_id TEXT PRIMARY KEY,
  requests INTEGER NOT NULL CHECK(requests >= 0),
  tokens INTEGER NOT NULL CHECK(tokens >= 0),
  prs INTEGER NOT NULL CHECK(prs >= 0)
) STRICT;

CREATE TABLE IF NOT EXISTS ledger_attempts (
  generation INTEGER PRIMARY KEY AUTOINCREMENT,
  shift_id TEXT NOT NULL REFERENCES ledger_limits(shift_id),
  job_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  attempt INTEGER NOT NULL CHECK(attempt BETWEEN 1 AND 3),
  state TEXT NOT NULL CHECK(state IN ('active','failed','held','done')),
  started_at INTEGER NOT NULL,
  seen INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  deadline INTEGER NOT NULL,
  ref TEXT,
  charge TEXT CHECK(charge IN ('meta','tirion','pr','push')),
  max_tokens INTEGER NOT NULL DEFAULT 0 CHECK(max_tokens >= 0),
  input_tokens INTEGER,
  output_tokens INTEGER,
  reasoning_tokens INTEGER,
  total_tokens INTEGER,
  estimated_micros INTEGER,
  covered_micros INTEGER,
  UNIQUE(shift_id, job_id, attempt),
  CHECK((coalesce(charge IN ('meta','tirion'),0)) = (max_tokens > 0)),
  CHECK(started_at <= seen AND started_at < expires AND expires <= deadline),
  CHECK((state = 'done') = (ref IS NOT NULL)),
  CHECK(state != 'held' OR charge IS NOT NULL),
  CHECK(charge IS NULL OR (attempt = 1 AND state != 'failed'))
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS ledger_one_live_job
  ON ledger_attempts(shift_id, job_id) WHERE state != 'failed';
CREATE INDEX IF NOT EXISTS ledger_reservations
  ON ledger_attempts(shift_id) WHERE charge IS NOT NULL;
CREATE INDEX IF NOT EXISTS ledger_leases
  ON ledger_attempts(shift_id, expires) WHERE state = 'active';
`;
