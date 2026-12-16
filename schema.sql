CREATE TABLE IF NOT EXISTS agent_progress (
  source_id TEXT NOT NULL,
  gateway TEXT NOT NULL,
  initial_start INTEGER NOT NULL,
  confirmed_until INTEGER,
  PRIMARY KEY (source_id, gateway)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS agent_recheck (
  source_id TEXT NOT NULL,
  gateway TEXT NOT NULL,
  rechecked_until INTEGER NOT NULL,
  PRIMARY KEY (source_id, gateway)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS agent_final_scan (
  source_id TEXT NOT NULL,
  gateway TEXT NOT NULL,
  rechecked_until INTEGER NOT NULL,
  PRIMARY KEY (source_id, gateway)
) WITHOUT ROWID;
