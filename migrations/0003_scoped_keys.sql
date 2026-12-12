CREATE TABLE api_keys (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  prefix TEXT NOT NULL UNIQUE,
  secret_hash TEXT NOT NULL CHECK (length(secret_hash) = 64),
  expires_at INTEGER,
  revoked_at INTEGER,
  UNIQUE (project_id, id)
) STRICT;

CREATE TABLE api_key_routes (
  project_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  route_id TEXT NOT NULL,
  PRIMARY KEY (key_id, route_id),
  FOREIGN KEY (project_id, key_id) REFERENCES api_keys(project_id, id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, route_id) REFERENCES routes(project_id, id) ON DELETE CASCADE
) STRICT;
