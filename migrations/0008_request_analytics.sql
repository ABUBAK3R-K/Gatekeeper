CREATE TABLE request_events (
  project_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  route_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  trace_id TEXT NOT NULL,
  method TEXT NOT NULL,
  status INTEGER NOT NULL CHECK (status BETWEEN 100 AND 599),
  duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
  cache_state TEXT NOT NULL CHECK (cache_state IN ('HIT','MISS','BYPASS')),
  source TEXT NOT NULL CHECK (source IN ('gateway','upstream','cache')),
  sample_rate REAL NOT NULL CHECK (sample_rate IN (0.1,1.0)),
  PRIMARY KEY (project_id,event_id),
  FOREIGN KEY (project_id,route_id) REFERENCES routes(project_id,id)
) STRICT;
CREATE INDEX events_project_time ON request_events(project_id,ts,event_id);
CREATE INDEX events_expiry ON request_events(ts);

CREATE TABLE hourly_metrics (
  project_id TEXT NOT NULL,
  route_id TEXT NOT NULL,
  hour INTEGER NOT NULL,
  sampling_class TEXT NOT NULL,
  count INTEGER NOT NULL,
  error_count INTEGER NOT NULL,
  sum_ms INTEGER NOT NULL,
  cache_hits INTEGER NOT NULL,
  limited_count INTEGER NOT NULL,
  PRIMARY KEY (project_id,route_id,hour,sampling_class)
) STRICT;
CREATE INDEX metrics_expiry ON hourly_metrics(hour);
CREATE INDEX metrics_project_hour ON hourly_metrics(project_id,hour);

CREATE TRIGGER aggregate_request AFTER INSERT ON request_events
BEGIN
  INSERT INTO hourly_metrics VALUES (
    NEW.project_id,NEW.route_id,(NEW.ts / 3600000)*3600000,
    CASE WHEN NEW.status >= 400 THEN 'error' ELSE 'sampled_success' END,
    1,NEW.status >= 400,NEW.duration_ms,NEW.cache_state = 'HIT',NEW.status = 429
  ) ON CONFLICT(project_id,route_id,hour,sampling_class) DO UPDATE SET
    count=count+1,error_count=error_count+excluded.error_count,sum_ms=sum_ms+excluded.sum_ms,
    cache_hits=cache_hits+excluded.cache_hits,limited_count=limited_count+excluded.limited_count;
END;

-- Only a day and counter survive validation failures. No untrusted payload is copied.
CREATE TABLE telemetry_rejections (day INTEGER PRIMARY KEY, deliveries INTEGER NOT NULL) STRICT;
