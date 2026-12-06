import { type Kysely, sql } from 'kysely';

type SeedExercise = [
  key: string,
  name: string,
  equipment: string,
  measure: string,
  category: string,
  unilateral?: true,
];

// The built-in list at the time of this migration. Later additions get their own migration so
// that an exercise's key never changes once someone has logged it.
const EXERCISES: SeedExercise[] = [
  ['barbell_back_squat', 'Back squat', 'barbell', 'weight_reps', 'legs'],
  ['barbell_front_squat', 'Front squat', 'barbell', 'weight_reps', 'legs'],
  ['barbell_box_squat', 'Box squat', 'barbell', 'weight_reps', 'legs'],
  ['barbell_pause_squat', 'Pause squat', 'barbell', 'weight_reps', 'legs'],
  ['barbell_deadlift', 'Deadlift', 'barbell', 'weight_reps', 'back'],
  ['barbell_sumo_deadlift', 'Sumo deadlift', 'barbell', 'weight_reps', 'back'],
  ['barbell_romanian_deadlift', 'Romanian deadlift', 'barbell', 'weight_reps', 'legs'],
  ['barbell_stiff_leg_deadlift', 'Stiff-legged deadlift', 'barbell', 'weight_reps', 'legs'],
  ['trap_bar_deadlift', 'Trap bar deadlift', 'barbell', 'weight_reps', 'legs'],
  ['barbell_bench_press', 'Bench press', 'barbell', 'weight_reps', 'chest'],
  ['barbell_close_grip_bench_press', 'Close-grip bench press', 'barbell', 'weight_reps', 'arms'],
  ['barbell_incline_bench_press', 'Incline bench press', 'barbell', 'weight_reps', 'chest'],
  ['barbell_pause_bench_press', 'Pause bench press', 'barbell', 'weight_reps', 'chest'],
  ['barbell_floor_press', 'Floor press', 'barbell', 'weight_reps', 'chest'],
  ['barbell_overhead_press', 'Overhead press', 'barbell', 'weight_reps', 'shoulders'],
  ['barbell_push_press', 'Push press', 'barbell', 'weight_reps', 'shoulders'],
  ['barbell_row', 'Barbell row', 'barbell', 'weight_reps', 'back'],
  ['barbell_pendlay_row', 'Pendlay row', 'barbell', 'weight_reps', 'back'],
  ['barbell_hip_thrust', 'Hip thrust', 'barbell', 'weight_reps', 'legs'],
  ['barbell_good_morning', 'Good morning', 'barbell', 'weight_reps', 'back'],
  ['barbell_curl', 'Barbell curl', 'barbell', 'weight_reps', 'arms'],
  ['barbell_skull_crusher', 'Skull crusher', 'barbell', 'weight_reps', 'arms'],
  ['barbell_shrug', 'Barbell shrug', 'barbell', 'weight_reps', 'back'],
  ['barbell_lunge', 'Barbell lunge', 'barbell', 'weight_reps', 'legs', true],
  ['barbell_power_clean', 'Power clean', 'barbell', 'weight_reps', 'full_body'],
  ['barbell_clean_and_jerk', 'Clean and jerk', 'barbell', 'weight_reps', 'full_body'],
  ['barbell_snatch', 'Snatch', 'barbell', 'weight_reps', 'full_body'],
  ['dumbbell_bench_press', 'Dumbbell bench press', 'dumbbell', 'weight_reps', 'chest'],
  ['dumbbell_incline_press', 'Incline dumbbell press', 'dumbbell', 'weight_reps', 'chest'],
  ['dumbbell_fly', 'Dumbbell fly', 'dumbbell', 'weight_reps', 'chest'],
  ['dumbbell_shoulder_press', 'Dumbbell shoulder press', 'dumbbell', 'weight_reps', 'shoulders'],
  ['dumbbell_lateral_raise', 'Lateral raise', 'dumbbell', 'weight_reps', 'shoulders'],
  ['dumbbell_rear_delt_fly', 'Rear delt fly', 'dumbbell', 'weight_reps', 'shoulders'],
  ['dumbbell_row', 'Dumbbell row', 'dumbbell', 'weight_reps', 'back', true],
  ['dumbbell_curl', 'Dumbbell curl', 'dumbbell', 'weight_reps', 'arms'],
  ['dumbbell_hammer_curl', 'Hammer curl', 'dumbbell', 'weight_reps', 'arms'],
  ['dumbbell_triceps_extension', 'Overhead triceps extension', 'dumbbell', 'weight_reps', 'arms'],
  ['dumbbell_bulgarian_split_squat', 'Bulgarian split squat', 'dumbbell', 'weight_reps', 'legs', true],
  ['dumbbell_lunge', 'Dumbbell lunge', 'dumbbell', 'weight_reps', 'legs', true],
  ['dumbbell_goblet_squat', 'Goblet squat', 'dumbbell', 'weight_reps', 'legs'],
  ['dumbbell_romanian_deadlift', 'Dumbbell Romanian deadlift', 'dumbbell', 'weight_reps', 'legs'],
  ['dumbbell_shrug', 'Dumbbell shrug', 'dumbbell', 'weight_reps', 'back'],
  ['kettlebell_swing', 'Kettlebell swing', 'kettlebell', 'weight_reps', 'full_body'],
  ['kettlebell_goblet_squat', 'Kettlebell goblet squat', 'kettlebell', 'weight_reps', 'legs'],
  ['kettlebell_turkish_get_up', 'Turkish get-up', 'kettlebell', 'weight_reps', 'full_body', true],
  ['machine_leg_press', 'Leg press', 'machine', 'weight_reps', 'legs'],
  ['machine_leg_extension', 'Leg extension', 'machine', 'weight_reps', 'legs'],
  ['machine_leg_curl', 'Leg curl', 'machine', 'weight_reps', 'legs'],
  ['machine_hack_squat', 'Hack squat', 'machine', 'weight_reps', 'legs'],
  ['machine_calf_raise', 'Calf raise', 'machine', 'weight_reps', 'legs'],
  ['machine_chest_press', 'Chest press', 'machine', 'weight_reps', 'chest'],
  ['machine_shoulder_press', 'Machine shoulder press', 'machine', 'weight_reps', 'shoulders'],
  ['machine_pec_deck', 'Pec deck', 'machine', 'weight_reps', 'chest'],
  ['machine_hip_abduction', 'Hip abduction', 'machine', 'weight_reps', 'legs'],
  ['machine_hip_adduction', 'Hip adduction', 'machine', 'weight_reps', 'legs'],
  ['cable_lat_pulldown', 'Lat pulldown', 'cable', 'weight_reps', 'back'],
  ['cable_seated_row', 'Seated cable row', 'cable', 'weight_reps', 'back'],
  ['cable_face_pull', 'Face pull', 'cable', 'weight_reps', 'shoulders'],
  ['cable_triceps_pushdown', 'Triceps pushdown', 'cable', 'weight_reps', 'arms'],
  ['cable_curl', 'Cable curl', 'cable', 'weight_reps', 'arms'],
  ['cable_crossover', 'Cable crossover', 'cable', 'weight_reps', 'chest'],
  ['cable_crunch', 'Cable crunch', 'cable', 'weight_reps', 'core'],
  ['bodyweight_pull_up', 'Pull-up', 'bodyweight', 'bodyweight_reps', 'back'],
  ['bodyweight_chin_up', 'Chin-up', 'bodyweight', 'bodyweight_reps', 'back'],
  ['bodyweight_dip', 'Dip', 'bodyweight', 'bodyweight_reps', 'chest'],
  ['bodyweight_push_up', 'Push-up', 'bodyweight', 'bodyweight_reps', 'chest'],
  ['bodyweight_inverted_row', 'Inverted row', 'bodyweight', 'bodyweight_reps', 'back'],
  ['bodyweight_back_extension', 'Back extension', 'bodyweight', 'bodyweight_reps', 'back'],
  ['bodyweight_hanging_leg_raise', 'Hanging leg raise', 'bodyweight', 'reps', 'core'],
  ['bodyweight_sit_up', 'Sit-up', 'bodyweight', 'reps', 'core'],
  ['bodyweight_plank', 'Plank', 'bodyweight', 'duration', 'core'],
  ['bodyweight_ab_wheel', 'Ab wheel rollout', 'bodyweight', 'reps', 'core'],
  ['other_farmers_walk', "Farmer's walk", 'other', 'weight_duration', 'full_body'],
  ['other_rowing_machine', 'Rowing machine', 'other', 'distance_duration', 'conditioning'],
  ['other_assault_bike', 'Air bike', 'other', 'distance_duration', 'conditioning'],
  ['other_sled_push', 'Sled push', 'other', 'weight_duration', 'conditioning'],
];

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE exercise (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid REFERENCES "user" (id) ON DELETE CASCADE,
      key text UNIQUE,
      name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
      equipment text NOT NULL CHECK (
        equipment IN ('barbell', 'dumbbell', 'kettlebell', 'machine', 'cable', 'bodyweight', 'other')
      ),
      measure text NOT NULL CHECK (
        measure IN ('weight_reps', 'bodyweight_reps', 'reps', 'duration', 'weight_duration', 'distance_duration')
      ),
      category text NOT NULL CHECK (
        category IN ('legs', 'chest', 'back', 'shoulders', 'arms', 'core', 'full_body', 'conditioning')
      ),
      unilateral boolean NOT NULL DEFAULT false,
      archived_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK ((user_id IS NULL) = (key IS NOT NULL))
    )
  `.execute(db);
  await sql`CREATE TRIGGER exercise_set_updated_at BEFORE UPDATE ON exercise
    FOR EACH ROW EXECUTE FUNCTION kondis_set_updated_at()`.execute(db);
  await sql`CREATE UNIQUE INDEX exercise_user_name_idx ON exercise (user_id, lower(name)) WHERE user_id IS NOT NULL`.execute(
    db,
  );

  for (const [key, name, equipment, measure, category, unilateral] of EXERCISES) {
    await sql`
      INSERT INTO exercise (key, name, equipment, measure, category, unilateral)
      VALUES (${key}, ${name}, ${equipment}, ${measure}, ${category}, ${unilateral ?? false})
    `.execute(db);
  }

  await sql`
    CREATE TABLE strength_preference (
      user_id uuid PRIMARY KEY REFERENCES "user" (id) ON DELETE CASCADE,
      default_rest_seconds integer NOT NULL DEFAULT 120 CHECK (default_rest_seconds BETWEEN 0 AND 3600),
      auto_start_rest boolean NOT NULL DEFAULT true,
      bar_kg double precision NOT NULL DEFAULT 20 CHECK (bar_kg >= 0),
      collar_kg double precision NOT NULL DEFAULT 0 CHECK (collar_kg >= 0),
      plates jsonb NOT NULL,
      e1rm_formula text NOT NULL DEFAULT 'epley' CHECK (e1rm_formula IN ('epley', 'brzycki')),
      share_live boolean NOT NULL DEFAULT true,
      keep_screen_on boolean NOT NULL DEFAULT true,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`CREATE TRIGGER strength_preference_set_updated_at BEFORE UPDATE ON strength_preference
    FOR EACH ROW EXECUTE FUNCTION kondis_set_updated_at()`.execute(db);

  await sql`
    CREATE TABLE strength_exercise_preference (
      user_id uuid NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
      exercise_id uuid NOT NULL REFERENCES exercise (id) ON DELETE CASCADE,
      rest_seconds integer CHECK (rest_seconds BETWEEN 0 AND 3600),
      increment_kg double precision CHECK (increment_kg > 0),
      bar_kg double precision CHECK (bar_kg >= 0),
      effort text NOT NULL DEFAULT 'none' CHECK (effort IN ('none', 'rpe', 'rir')),
      warmup_scheme jsonb,
      sticky_note text CHECK (length(sticky_note) <= 500),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, exercise_id)
    )
  `.execute(db);
  await sql`CREATE TRIGGER strength_exercise_preference_set_updated_at BEFORE UPDATE ON strength_exercise_preference
    FOR EACH ROW EXECUTE FUNCTION kondis_set_updated_at()`.execute(db);

  await sql`
    CREATE TABLE strength_routine (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
      name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
      notes text CHECK (length(notes) <= 2000),
      position double precision NOT NULL DEFAULT 0,
      plan jsonb NOT NULL,
      last_used_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`CREATE TRIGGER strength_routine_set_updated_at BEFORE UPDATE ON strength_routine
    FOR EACH ROW EXECUTE FUNCTION kondis_set_updated_at()`.execute(db);
  await sql`CREATE INDEX strength_routine_user_idx ON strength_routine (user_id, position)`.execute(db);

  // Followers see a workout in progress through the existing live activity, so a strength session
  // reuses its status, share link and realtime path. `progress` holds what followers may see.
  await sql`ALTER TABLE live_activity ADD COLUMN progress jsonb`.execute(db);

  await sql`
    CREATE TABLE strength_workout (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
      name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
      status text NOT NULL CHECK (status IN ('active', 'finished', 'discarded')),
      started_at timestamptz NOT NULL,
      ended_at timestamptz,
      paused_at timestamptz,
      paused_seconds integer NOT NULL DEFAULT 0 CHECK (paused_seconds >= 0),
      rest_started_at timestamptz,
      rest_ends_at timestamptz,
      routine_id uuid REFERENCES strength_routine (id) ON DELETE SET NULL,
      live_activity_id uuid UNIQUE REFERENCES live_activity (id) ON DELETE SET NULL,
      activity_id uuid UNIQUE REFERENCES activity (id) ON DELETE CASCADE,
      bodyweight_kg double precision CHECK (bodyweight_kg > 0),
      feeling smallint CHECK (feeling BETWEEN 1 AND 5),
      notes text CHECK (length(notes) <= 4000),
      summary jsonb,
      timezone_offset_minutes integer,
      revision integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK (status <> 'finished' OR (ended_at IS NOT NULL AND activity_id IS NOT NULL)),
      CHECK ((rest_started_at IS NULL) = (rest_ends_at IS NULL))
    )
  `.execute(db);
  await sql`CREATE TRIGGER strength_workout_set_updated_at BEFORE UPDATE ON strength_workout
    FOR EACH ROW EXECUTE FUNCTION kondis_set_updated_at()`.execute(db);
  await sql`CREATE UNIQUE INDEX strength_workout_one_active_idx ON strength_workout (user_id) WHERE status = 'active'`.execute(
    db,
  );
  await sql`CREATE INDEX strength_workout_user_started_idx ON strength_workout (user_id, started_at DESC)`.execute(db);

  await sql`
    CREATE TABLE strength_block (
      id uuid PRIMARY KEY,
      workout_id uuid NOT NULL REFERENCES strength_workout (id) ON DELETE CASCADE,
      exercise_id uuid NOT NULL REFERENCES exercise (id),
      position double precision NOT NULL,
      superset_key uuid,
      rest_seconds integer CHECK (rest_seconds BETWEEN 0 AND 3600),
      note text CHECK (length(note) <= 1000),
      client_updated_at timestamptz NOT NULL
    )
  `.execute(db);
  await sql`CREATE INDEX strength_block_workout_idx ON strength_block (workout_id, position)`.execute(db);
  await sql`CREATE INDEX strength_block_exercise_idx ON strength_block (exercise_id)`.execute(db);

  await sql`
    CREATE TABLE strength_set (
      id uuid PRIMARY KEY,
      block_id uuid NOT NULL REFERENCES strength_block (id) ON DELETE CASCADE,
      position double precision NOT NULL,
      kind text NOT NULL CHECK (kind IN ('warmup', 'working', 'drop')),
      weight_kg double precision CHECK (weight_kg >= 0),
      entered_unit text NOT NULL DEFAULT 'kg' CHECK (entered_unit IN ('kg', 'lb')),
      reps integer CHECK (reps BETWEEN 0 AND 1000),
      duration_seconds integer CHECK (duration_seconds >= 0),
      distance_m double precision CHECK (distance_m >= 0),
      rpe real CHECK (rpe BETWEEN 1 AND 10),
      rir smallint CHECK (rir BETWEEN 0 AND 10),
      failed boolean NOT NULL DEFAULT false,
      completed_at timestamptz,
      target_weight_kg double precision CHECK (target_weight_kg >= 0),
      target_reps integer CHECK (target_reps BETWEEN 0 AND 1000),
      client_updated_at timestamptz NOT NULL
    )
  `.execute(db);
  await sql`CREATE INDEX strength_set_block_idx ON strength_set (block_id, position)`.execute(db);

  await sql`
    CREATE TABLE strength_op (
      workout_id uuid NOT NULL REFERENCES strength_workout (id) ON DELETE CASCADE,
      op_id uuid NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (workout_id, op_id)
    )
  `.execute(db);

  await sql`
    CREATE TABLE strength_record (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
      exercise_id uuid NOT NULL REFERENCES exercise (id) ON DELETE CASCADE,
      workout_id uuid NOT NULL REFERENCES strength_workout (id) ON DELETE CASCADE,
      set_id uuid NOT NULL REFERENCES strength_set (id) ON DELETE CASCADE,
      kind text NOT NULL CHECK (kind IN ('e1rm', 'heaviest', 'reps_at_weight')),
      value double precision NOT NULL,
      previous_value double precision,
      weight_kg double precision NOT NULL,
      reps integer NOT NULL,
      achieved_at timestamptz NOT NULL,
      UNIQUE (set_id, kind)
    )
  `.execute(db);
  await sql`CREATE INDEX strength_record_user_exercise_idx ON strength_record (user_id, exercise_id, kind, achieved_at DESC)`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE strength_record`.execute(db);
  await sql`DROP TABLE strength_op`.execute(db);
  await sql`DROP TABLE strength_set`.execute(db);
  await sql`DROP TABLE strength_block`.execute(db);
  await sql`DROP TABLE strength_workout`.execute(db);
  await sql`ALTER TABLE live_activity DROP COLUMN progress`.execute(db);
  await sql`DROP TABLE strength_routine`.execute(db);
  await sql`DROP TABLE strength_exercise_preference`.execute(db);
  await sql`DROP TABLE strength_preference`.execute(db);
  await sql`DROP TABLE exercise`.execute(db);
}
