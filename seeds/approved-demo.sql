-- Operator opt-in. Replaying the seed preserves a previous disable decision.
INSERT INTO approved_origins (id,service_binding,operator_enabled) VALUES ('bound-demo','DEMO',1)
ON CONFLICT DO NOTHING;
