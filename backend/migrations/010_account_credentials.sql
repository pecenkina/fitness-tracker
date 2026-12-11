BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='fitness_app') THEN
    GRANT UPDATE(email,password_hash) ON users TO fitness_app;
  END IF;
END $$;
COMMIT;
