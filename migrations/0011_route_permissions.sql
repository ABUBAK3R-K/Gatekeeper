-- A grant is for the method that the owner selected when issuing the key.
CREATE TRIGGER guard_granted_method BEFORE UPDATE OF method ON routes
WHEN OLD.method <> NEW.method AND EXISTS (
  SELECT 1 FROM api_key_routes g JOIN api_keys k
    ON k.project_id=g.project_id AND k.id=g.key_id
  WHERE g.project_id=OLD.project_id AND g.route_id=OLD.id AND k.revoked_at IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'route has unrevoked keys');
END;

-- Clear legacy approvals for methods that have never been eligible for caching.
UPDATE cache_policies SET enabled=0, public_contract=0
WHERE route_id IN (SELECT id FROM routes WHERE method <> 'GET');

CREATE TRIGGER check_cache_insert BEFORE INSERT ON cache_policies
WHEN NEW.public_contract=1 AND NOT EXISTS (
  SELECT 1 FROM routes WHERE project_id=NEW.project_id AND id=NEW.route_id AND method='GET'
)
BEGIN
  SELECT RAISE(ABORT, 'cache requires GET');
END;

CREATE TRIGGER check_cache_update BEFORE UPDATE ON cache_policies
WHEN NEW.public_contract=1 AND NOT EXISTS (
  SELECT 1 FROM routes WHERE project_id=NEW.project_id AND id=NEW.route_id AND method='GET'
)
BEGIN
  SELECT RAISE(ABORT, 'cache requires GET');
END;

-- The management writes already advance config_version. Keep the TTL preference.
CREATE TRIGGER clear_route_contract AFTER UPDATE OF method,prefix ON routes
WHEN OLD.method <> NEW.method OR OLD.prefix <> NEW.prefix
BEGIN
  UPDATE cache_policies SET enabled=0, public_contract=0
    WHERE project_id=NEW.project_id AND route_id=NEW.id;
END;

CREATE TRIGGER clear_destination_contract AFTER UPDATE OF base_path,approved_origin_id ON upstreams
WHEN OLD.base_path <> NEW.base_path OR OLD.approved_origin_id <> NEW.approved_origin_id
BEGIN
  UPDATE cache_policies SET enabled=0, public_contract=0
    WHERE project_id=NEW.project_id AND route_id IN (
      SELECT route_id FROM route_upstreams WHERE project_id=NEW.project_id AND upstream_id=NEW.id
    );
END;

CREATE TRIGGER clear_link_contract AFTER INSERT ON route_upstreams
BEGIN
  UPDATE cache_policies SET enabled=0, public_contract=0
    WHERE project_id=NEW.project_id AND route_id=NEW.route_id;
END;
