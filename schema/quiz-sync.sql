-- D1 database "quiz-sync", bound as QUIZ_DB. One row per quiz progress record.
CREATE TABLE IF NOT EXISTS progress (id TEXT PRIMARY KEY, rev INTEGER NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL);
-- Report ids already emailed by /api/quiz-result, so a repeat is not sent twice.
CREATE TABLE IF NOT EXISTS sent (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
