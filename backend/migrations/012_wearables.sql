BEGIN;
CREATE TABLE IF NOT EXISTS wearable_connections (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users ON DELETE CASCADE,
  provider text NOT NULL,
  external_user_id text NOT NULL,
  access_token text NOT NULL,
  last_sync_at timestamptz,
  last_error text NOT NULL DEFAULT '',
  UNIQUE (user_id, provider),
  UNIQUE (provider, external_user_id)
);
CREATE TABLE IF NOT EXISTS wearable_oauth_states (
  digest text PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users ON DELETE CASCADE,
  provider text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS activity_samples (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users ON DELETE CASCADE,
  provider text NOT NULL,
  metric text NOT NULL CHECK (metric IN ('steps','calories_active','calories_total','distance_m',
    'active_minutes','activity_percent','heart_rate_min','heart_rate_avg','heart_rate_max',
    'sleep_minutes','sleep_score','spo2_percent')),
  local_date date NOT NULL,
  measured_at timestamptz NOT NULL,
  value numeric(10,2) NOT NULL CHECK (value >= 0),
  external_id text,
  UNIQUE NULLS NOT DISTINCT (user_id, provider, metric, local_date, external_id)
);
CREATE INDEX IF NOT EXISTS activity_by_user_day ON activity_samples (user_id, local_date DESC, metric);
-- Also upgrades databases where the original standalone 009_wearables.sql ran.
ALTER TABLE wearable_oauth_states ADD COLUMN IF NOT EXISTS session_digest text;
ALTER TABLE wearable_oauth_states ADD COLUMN IF NOT EXISTS browser_digest text;
CREATE INDEX IF NOT EXISTS wearable_oauth_expiry ON wearable_oauth_states(expires_at);
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='fitness_app') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON wearable_connections,wearable_oauth_states,activity_samples TO fitness_app;
    GRANT USAGE ON SEQUENCE wearable_connections_id_seq,activity_samples_id_seq TO fitness_app;
  END IF;
END $$;
COMMIT;
