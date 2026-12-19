CREATE TABLE cache_policies (
  route_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  public_contract INTEGER NOT NULL CHECK (public_contract IN (0,1) AND public_contract >= enabled),
  ttl_s INTEGER NOT NULL CHECK (ttl_s BETWEEN 1 AND 300),
  FOREIGN KEY (project_id,route_id) REFERENCES routes(project_id,id) ON DELETE CASCADE
) STRICT;
CREATE TABLE circuit_policies (
  route_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  threshold INTEGER NOT NULL CHECK (threshold BETWEEN 1 AND 20),
  cooldown_ms INTEGER NOT NULL CHECK (cooldown_ms BETWEEN 1000 AND 300000),
  probe_timeout_ms INTEGER NOT NULL CHECK (probe_timeout_ms BETWEEN 500 AND 30000),
  FOREIGN KEY (project_id,route_id) REFERENCES routes(project_id,id) ON DELETE CASCADE
) STRICT;
-- Changing a destination must also invalidate entries for routes using it.
CREATE TRIGGER upstream_route_version AFTER UPDATE OF base_path,approved_origin_id,enabled ON upstreams
BEGIN
  UPDATE routes SET config_version=config_version+1 WHERE project_id=NEW.project_id
    AND id IN (SELECT route_id FROM route_upstreams WHERE project_id=NEW.project_id AND upstream_id=NEW.id);
END;
