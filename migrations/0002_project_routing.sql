CREATE TABLE users (
  id TEXT PRIMARY KEY NOT NULL,
  github_id TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE projects (
  id TEXT PRIMARY KEY NOT NULL,
  slug TEXT NOT NULL UNIQUE CHECK (length(slug) > 0 AND slug NOT GLOB '*[^a-z0-9-]*'),
  owner_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX projects_owner ON projects(owner_id);

-- Only the operator populates this registry. The bound demo has no network URL.
CREATE TABLE approved_origins (
  id TEXT PRIMARY KEY NOT NULL,
  exact_origin TEXT UNIQUE CHECK (exact_origin GLOB 'https://?*'),
  service_binding TEXT UNIQUE CHECK (service_binding = 'DEMO'),
  operator_enabled INTEGER NOT NULL DEFAULT 0 CHECK (operator_enabled IN (0, 1)),
  CHECK ((exact_origin IS NULL) <> (service_binding IS NULL))
) STRICT;

CREATE TABLE upstreams (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  approved_origin_id TEXT NOT NULL REFERENCES approved_origins(id),
  base_path TEXT NOT NULL DEFAULT '/' CHECK (substr(base_path, 1, 1) = '/'),
  weight INTEGER NOT NULL DEFAULT 1 CHECK (weight > 0),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  UNIQUE (project_id, id)
) STRICT;

CREATE TABLE routes (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  prefix TEXT NOT NULL CHECK (
    substr(prefix, 1, 1) = '/' AND prefix NOT GLOB '*[^a-zA-Z0-9/._~-]*'
    AND instr(prefix, '//') = 0 AND (prefix = '/' OR substr(prefix, -1) <> '/')
    AND instr(prefix || '/', '/./') = 0 AND instr(prefix || '/', '/../') = 0
  ),
  method TEXT NOT NULL CHECK (method IN ('GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE')),
  config_version INTEGER NOT NULL DEFAULT 1 CHECK (config_version > 0),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  UNIQUE (project_id, method, prefix),
  UNIQUE (project_id, id)
) STRICT;

CREATE TABLE route_upstreams (
  project_id TEXT NOT NULL,
  route_id TEXT NOT NULL,
  upstream_id TEXT NOT NULL,
  weight INTEGER NOT NULL DEFAULT 1 CHECK (weight > 0),
  PRIMARY KEY (route_id, upstream_id),
  FOREIGN KEY (project_id, route_id) REFERENCES routes(project_id, id),
  FOREIGN KEY (project_id, upstream_id) REFERENCES upstreams(project_id, id)
) STRICT;
CREATE INDEX route_upstreams_by_upstream ON route_upstreams(project_id, upstream_id);
