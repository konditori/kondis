import { type Kysely, sql } from 'kysely';

/**
StrengthLog imports used to create every lift Kondis did not know as 'other' equipment. Give those the
equipment their name names, as imports now do, so a barbell lift gets its plates drawn.
*/
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    UPDATE exercise SET equipment = CASE
      WHEN name ~* '\\m(barbell|axle|ez[- ]?bar|trap[- ]?bar|hex[- ]?bar)\\M' THEN 'barbell'
      WHEN name ~* '\\mdumbbells?\\M' THEN 'dumbbell'
      WHEN name ~* '\\mkettlebells?\\M' THEN 'kettlebell'
      WHEN name ~* '\\mcable\\M' THEN 'cable'
      WHEN name ~* '\\m(machine|smith)\\M' THEN 'machine'
      ELSE equipment
    END
    WHERE user_id IS NOT NULL AND equipment = 'other'
  `.execute(db);
}

/**
Nothing records which rows this changed, and the new equipment is the better guess, so it stays.
*/
export async function down(): Promise<void> {}
