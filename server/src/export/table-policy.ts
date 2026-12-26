/**
What a server export does with every table in the public schema. A table missing here fails the export, and a
test compares this list with the migrated schema, so a new table cannot slip in or out of backups unnoticed.

Included tables are everything needed to bring the server back as it was: accounts with their password hashes,
API keys and OAuth clients, so people can sign in and apps keep working after a restore. That makes a server
export as sensitive as the database itself.
*/
export const SERVER_EXPORT_TABLES = {
  activity: 'include',
  activity_best_effort: 'include',
  activity_comment: 'include',
  activity_image: 'include',
  activity_image_file: 'include',
  activity_like: 'include',
  activity_metric: 'include',
  activity_route_match: 'include',
  activity_stream: 'include',
  exercise: 'include',
  follow_request: 'include',
  lap: 'include',
  live_activity: 'include',
  live_activity_point: 'include',
  mcp_audit: 'include',
  mcp_credential: 'include',
  mcp_oauth_client: 'include',
  mcp_preference: 'include',
  notification: 'include',
  strength_block: 'include',
  strength_exercise_preference: 'include',
  strength_import: 'include',
  strength_op: 'include',
  strength_preference: 'include',
  strength_record: 'include',
  strength_record_state: 'include',
  strength_routine: 'include',
  strength_set: 'include',
  strength_workout: 'include',
  // A person's link to Strava, kept like their API keys so it still works after a restore.
  strava_connection: 'include',
  // What was already sent to Strava, so nothing is sent twice after a restore.
  strava_export: 'include',
  upload: 'include',
  // Sync clients find a request they already sent by its external id; without these they would send it again.
  upload_request: 'include',
  user: 'include',
  user_block: 'include',
  user_follow: 'include',

  auth_bootstrap: { exclude: 'One-time setup state; a restored server already has its accounts' },
  auth_rate_limit: { exclude: 'Short-lived counters' },
  auth_session: { exclude: 'Sign-ins; everyone signs in again after a restore' },
  auth_ticket: { exclude: 'Short-lived tickets tied to sessions' },
  background_job: { exclude: 'The job queue; a restore starts with an empty queue' },
  background_queue_pause: { exclude: 'Queue state of the running server' },
  data_export: { exclude: 'Exports themselves, whose files are not in an export' },
  kysely_migrations: { exclude: 'The restore applies migrations itself' },
  kysely_migrations_lock: { exclude: 'The restore applies migrations itself' },
  mcp_oauth_code: { exclude: 'Authorization codes that expire within minutes' },
  mcp_operation: { exclude: 'In-flight assistant uploads that refer to temporary files' },
  mcp_upload: { exclude: 'In-flight assistant uploads that refer to temporary files' },
  spatial_ref_sys: { exclude: 'Owned by PostGIS, which creates it' },
  takeout_import: { exclude: 'Import progress that refers to uploaded archives an export leaves out' },
  takeout_import_item: { exclude: 'Import progress that refers to uploaded archives an export leaves out' },
} as const satisfies Record<string, 'include' | { exclude: string }>;

export type ServerExportTable = keyof typeof SERVER_EXPORT_TABLES;

// The storage prefixes a server export copies: activity files, photos and avatars. Temporary files, uploaded
// archives and exports are left out.
export const SERVER_EXPORT_FILE_PREFIXES = ['activities/', 'avatars/', 'images/'] as const;
