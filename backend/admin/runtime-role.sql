-- Run as the database owner in the tracker database, after migrations 001–012.
BEGIN;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='fitness_app') THEN
    CREATE ROLE fitness_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO fitness_app;
GRANT SELECT ON users,muscle_groups,exercises,exercise_muscles,workouts,workout_exercises,
  workout_sets,plans,plan_exercises,plan_sets,sessions,email_challenges,exercise_submissions,
  workout_shares,workout_imports,exercise_sources TO fitness_app;
GRANT INSERT(email,password_hash,email_verified),
  UPDATE(email,password_hash,display_name,weight_kg,height_cm,birth_date,gender,goal,profile_complete,email_verified) ON users TO fitness_app;
GRANT INSERT,UPDATE,DELETE ON workouts,plans,email_challenges,workout_shares TO fitness_app;
GRANT INSERT,DELETE,UPDATE(authenticated_at) ON sessions TO fitness_app;
GRANT INSERT,DELETE ON workout_exercises,workout_sets,plan_exercises,plan_sets TO fitness_app;
GRANT INSERT ON workout_imports,exercises,exercise_muscles TO fitness_app;
GRANT INSERT,UPDATE(status) ON exercise_submissions TO fitness_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON wearable_connections,wearable_oauth_states,activity_samples TO fitness_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO fitness_app;
COMMIT;
