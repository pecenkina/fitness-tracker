BEGIN;
ALTER TABLE users ADD COLUMN email_verified boolean NOT NULL DEFAULT false;
ALTER TABLE sessions ADD COLUMN remembered boolean NOT NULL DEFAULT false;
ALTER TABLE sessions ADD COLUMN authenticated_at timestamptz NOT NULL DEFAULT '-infinity';
-- Existing cookies were issued before the user could choose a shared device.
DELETE FROM sessions;
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE TABLE email_challenges (
  email text PRIMARY KEY,
  digest text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX email_challenges_expiry ON email_challenges(expires_at);
ALTER TABLE workout_shares ADD COLUMN expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days';
ALTER TABLE workout_imports DROP CONSTRAINT workout_imports_token_fkey,
  ADD FOREIGN KEY (token) REFERENCES workout_shares(token) ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX pending_submissions_by_author ON exercise_submissions(author_id) WHERE status='pending';
CREATE FUNCTION limit_pending_submissions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(78001,NEW.author_id);
  IF (SELECT count(*) FROM exercise_submissions WHERE author_id=NEW.author_id AND status='pending') >= 10 THEN
    RAISE EXCEPTION 'pending_limit';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pending_quota BEFORE INSERT ON exercise_submissions
  FOR EACH ROW EXECUTE FUNCTION limit_pending_submissions();
COMMIT;
