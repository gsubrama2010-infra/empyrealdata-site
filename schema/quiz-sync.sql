-- D1 database "quiz-sync", bound as QUIZ_DB. One row per quiz progress record.
CREATE TABLE IF NOT EXISTS progress (id TEXT PRIMARY KEY, rev INTEGER NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL);
