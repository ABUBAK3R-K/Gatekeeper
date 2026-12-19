ALTER TABLE api_keys ADD COLUMN created_at INTEGER;

UPDATE api_keys AS k
SET created_at = issued.ts
FROM (
  SELECT project_id, target_id, MIN(ts) AS ts
  FROM audit_logs WHERE action = 'key.issue'
  GROUP BY project_id, target_id
) AS issued
WHERE issued.project_id = k.project_id AND issued.target_id = k.id;
