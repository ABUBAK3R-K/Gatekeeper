CREATE TABLE demo_routes (
  project_slug TEXT NOT NULL CHECK (project_slug = 'demo'),
  method TEXT NOT NULL CHECK (method = 'GET'),
  path TEXT NOT NULL CHECK (path = '/products'),
  binding TEXT NOT NULL CHECK (binding = 'DEMO'),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  PRIMARY KEY (project_slug, method, path)
) WITHOUT ROWID;
