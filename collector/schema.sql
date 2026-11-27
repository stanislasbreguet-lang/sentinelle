CREATE TABLE IF NOT EXISTS errors (
  project     TEXT    NOT NULL,
  fingerprint TEXT    NOT NULL,
  type        TEXT    NOT NULL,
  message     TEXT    NOT NULL,
  stack       TEXT    NOT NULL,
  page        TEXT    NOT NULL,
  release     TEXT    NOT NULL,
  first_seen  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  count       INTEGER NOT NULL,
  PRIMARY KEY (project, fingerprint)
);
CREATE INDEX IF NOT EXISTS errors_last_seen ON errors (project, last_seen);
