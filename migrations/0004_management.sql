CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_expiry ON sessions(expires_at);

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  actor_id TEXT NOT NULL REFERENCES users(id),
  action TEXT NOT NULL,
  target_id TEXT NOT NULL,
  ts INTEGER NOT NULL
) STRICT;
CREATE INDEX audit_project_time ON audit_logs(project_id, ts);

CREATE TRIGGER project_limit BEFORE INSERT ON projects
WHEN (SELECT count(*) FROM projects WHERE status = 'active') >= 3
BEGIN SELECT RAISE(ABORT, 'project limit'); END;

CREATE TRIGGER route_limit BEFORE INSERT ON routes
WHEN (SELECT count(*) FROM routes WHERE project_id = NEW.project_id) >= 10
BEGIN SELECT RAISE(ABORT, 'route limit'); END;

CREATE TRIGGER key_limit BEFORE INSERT ON api_keys
WHEN (SELECT count(*) FROM api_keys WHERE project_id = NEW.project_id AND revoked_at IS NULL
  AND (expires_at IS NULL OR expires_at > unixepoch() * 1000)) >= 5
BEGIN SELECT RAISE(ABORT, 'key limit'); END;
