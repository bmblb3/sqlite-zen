.bail on
.mode box
.headers on
.changes on
PRAGMA foreign_keys = ON;
BEGIN IMMEDIATE;
PRAGMA defer_foreign_keys = ON;
CREATE TEMP TABLE _guard (ok INTEGER NOT NULL CHECK (ok));

-- ===== work =====



-- ===== guard =====

SELECT * FROM pragma_foreign_key_check;
INSERT INTO _guard SELECT NOT EXISTS (SELECT 1 FROM pragma_foreign_key_check);
INSERT INTO _guard SELECT (SELECT group_concat(integrity_check) FROM pragma_integrity_check) = 'ok';
ROLLBACK;
-- COMMIT;
