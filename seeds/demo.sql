INSERT INTO demo_routes (project_slug, method, path, binding, enabled)
VALUES ('demo', 'GET', '/products', 'DEMO', 1)
ON CONFLICT (project_slug, method, path) DO NOTHING;
