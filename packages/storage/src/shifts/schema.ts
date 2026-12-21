export const activeFilter = "state NOT IN ('completed','partial','failed')";
export const shiftSql = `
CREATE TABLE shifts(
 shiftId TEXT PRIMARY KEY,
 repo INTEGER NOT NULL,
 plan TEXT NOT NULL,
 digest TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('preparing','running','recovering','pausing','paused','draining','completed','partial','failed')),
 desired TEXT NOT NULL CHECK(desired IN ('run','pause','end')),
 reason TEXT,
 revision INTEGER NOT NULL DEFAULT 1,
 created INTEGER NOT NULL,
 deadline INTEGER NOT NULL CHECK(deadline>created),
 updated INTEGER NOT NULL,
 heartbeat INTEGER NOT NULL,
 ended INTEGER,
 slot INTEGER NOT NULL DEFAULT 0,
 epoch INTEGER NOT NULL DEFAULT 1,
 planned INTEGER NOT NULL CHECK(planned>0),
 accepted INTEGER NOT NULL DEFAULT 0,
 blocked INTEGER NOT NULL DEFAULT 0,
 CHECK(slot>=0 AND slot<planned),
 CHECK(accepted+blocked BETWEEN slot AND planned),
 CHECK((state IN ('preparing','running','recovering'))=(desired='run')),
 CHECK((state IN ('pausing','paused'))=(desired='pause')),
 CHECK((reason IS NULL)=(desired!='end')),
 CHECK((${activeFilter})=(ended IS NULL))
) STRICT;
CREATE UNIQUE INDEX one_owner ON shifts(repo) WHERE ${activeFilter};
CREATE INDEX shift_history ON shifts(created DESC,shiftId);
CREATE TABLE shift_commands(
 key TEXT PRIMARY KEY,
 digest TEXT NOT NULL,
 reply TEXT NOT NULL
) STRICT;
CREATE TABLE shift_events(
 shiftId TEXT NOT NULL REFERENCES shifts,
 seq INTEGER NOT NULL,
 event TEXT NOT NULL,
 PRIMARY KEY(shiftId,seq)
) WITHOUT ROWID,STRICT;
CREATE TRIGGER preserve_events BEFORE UPDATE ON shift_events BEGIN SELECT RAISE(ABORT,'Immutable event'); END;
CREATE TRIGGER retain_events BEFORE DELETE ON shift_events BEGIN SELECT RAISE(ABORT,'Immutable event'); END;
`;
