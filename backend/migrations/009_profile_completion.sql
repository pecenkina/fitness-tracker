BEGIN;
ALTER TABLE users ADD COLUMN profile_complete boolean NOT NULL DEFAULT false;

UPDATE users SET profile_complete = true
WHERE btrim(display_name) <> '' AND weight_kg > 0 AND height_cm > 0
  AND birth_date <= CURRENT_DATE AND gender IN ('Мужской','Женский')
  AND btrim(goal) <> ''
  AND string_to_array(goal, ',') <@ ARRAY(SELECT DISTINCT body_region FROM muscle_groups);

DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='fitness_app') THEN
    GRANT UPDATE(profile_complete) ON users TO fitness_app;
  END IF;
END $$;
COMMIT;
