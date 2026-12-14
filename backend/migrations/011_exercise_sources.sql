BEGIN;
CREATE TABLE exercise_sources (
  source text NOT NULL,
  source_key text NOT NULL,
  exercise_id integer NOT NULL REFERENCES exercises(id) ON DELETE CASCADE,
  original jsonb NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(source,source_key)
);
CREATE INDEX exercise_sources_exercise ON exercise_sources(exercise_id);
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='fitness_app') THEN
    GRANT SELECT ON exercise_sources TO fitness_app;
  END IF;
END $$;
COMMIT;
