-- Existing keys inherit the documented 20-token burst and one token/second.
ALTER TABLE api_keys ADD COLUMN capacity INTEGER NOT NULL DEFAULT 20 CHECK (capacity BETWEEN 1 AND 1000);
ALTER TABLE api_keys ADD COLUMN refill_units INTEGER NOT NULL DEFAULT 1000 CHECK (refill_units BETWEEN 0 AND 100000);
ALTER TABLE api_keys ADD COLUMN policy_version INTEGER NOT NULL DEFAULT 1 CHECK (policy_version > 0);

CREATE TABLE rate_policies (
  route_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  capacity INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 1000),
  refill_units INTEGER NOT NULL CHECK (refill_units BETWEEN 1 AND 100000),
  daily_quota INTEGER CHECK (daily_quota BETWEEN 1 AND 100000),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  FOREIGN KEY (project_id,route_id) REFERENCES routes(project_id,id) ON DELETE CASCADE
) STRICT;
