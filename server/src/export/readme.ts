/**
The README.md at the root of every export. It is written for both people and programs (including AI agents)
reading the files without any other documentation, so it states the layout, units and conventions in full.
*/

const CONVENTIONS = `## Conventions

- Text files are UTF-8. JSON files are pretty-printed; \`.jsonl\` files hold one JSON object per line.
- CSV files follow RFC 4180: a header row, comma separated, CRLF line ends, quotes around values that need them.
  A text that a spreadsheet would run as a formula, one starting with \`=\`, \`+\`, \`-\`, \`@\`, a tab or a carriage
  return, has a \`'\` in front of it.
- Units are SI and named in the field: \`_m\` metres, \`_s\` seconds, \`_mps\` metres per second, \`_kg\`
  kilograms, \`_bpm\` beats per minute, \`_rpm\` revolutions or steps per minute, \`_w\` watts, \`_kcal\`
  kilocalories, \`_c\` degrees Celsius. Your unit setting in Kondis does not change the files.
- Times are ISO 8601 in UTC (\`2026-12-14T06:15:00.000Z\`). Where the local time matters, a \`local_start\` field
  gives it with its offset (\`2026-12-14T07:15:00+01:00\`) and \`timezone_offset_minutes\` gives the offset alone.
- Coordinates are WGS 84 decimal degrees.
- Ids are UUIDs and stay the same across exports, so two exports can be compared.
- A missing value is \`null\` in JSON and an empty cell in CSV.`;

const SPLIT = `## Split archives

A large export is split into several zip files, \`…-001.zip\`, \`…-002.zip\` and so on. Each one is a complete zip
on its own and no file is split between two of them. Every part holds the same top folder, so extracting all of
them into one directory gives the whole export:

\`\`\`sh
for part in *.zip; do unzip -o "$part"; done
\`\`\`

The last part also holds \`manifest.json\`, which lists the parts, and \`checksums.sha256\`, the SHA-256 of every
other file. Once every part is extracted, check that nothing is missing or damaged from inside the top folder:

\`\`\`sh
sha256sum -c checksums.sha256
\`\`\``;

export const userTakeoutReadme = (): string => `# Your Kondis takeout

Everything you have stored in Kondis: activities with their original files and photos, strength training,
the people you follow and what you have written. Kondis can import this takeout again, on this server or another.

${SPLIT}

## Layout

| Path | What it holds |
| --- | --- |
| \`profile.json\` | Your account: name, email, unit setting. \`avatar.webp\` is your profile picture. |
| \`activities.csv\` | One row per activity, for spreadsheets. |
| \`activities.jsonl\` | One line per activity with every summary field, its location and its folder. |
| \`activities/<year>/<date>_<time>_<name>_<id>/\` | One folder per activity, named by when it started in local time. |
| \`…/activity.json\` | The activity: name, description, tags, metrics, laps, best efforts, photos, comments and likes. |
| \`…/original.<ext>\` | The file the activity was made from (FIT, GPX or TCX), byte for byte as it was uploaded or recorded. |
| \`…/track.gpx\` | The GPS track as GPX 1.1 with heart rate, cadence and power, for any activity with GPS. |
| \`…/streams.csv\` | Every recorded sample: \`time_s\` is seconds from the start, \`timestamp\` the same as UTC. |
| \`…/photos/\` | The photos you added, as you uploaded them. Captions are in \`activity.json\`. |
| \`…/videos/\` | The videos you added, as you uploaded them. They are listed with the photos in \`activity.json\`, with \`"kind": "video"\`. |
| \`strength/workouts.jsonl\` | One line per strength workout, with its exercises and their sets nested inside. |
| \`strength/sets.csv\` | Every set of every workout on its own row, for spreadsheets. |
| \`strength/records.csv\` | Your personal records as you set them. |
| \`strength/routines.json\` | Your routines and their plans. |
| \`strength/exercises.json\` | Exercises you created (\`custom: true\`) and the built-in ones you used or planned. |
| \`strength/preferences.json\` | Rest timer, plates, gyms and per-exercise settings. |
| \`social/following.csv\`, \`followers.csv\`, \`blocked.csv\` | The people you follow, who follow you and whom you block. |
| \`social/comments.jsonl\` | Comments you wrote on anyone's activities. Comments on your own activities are also in their folders. |
| \`social/likes.csv\` | Activities you liked. |

An activity has no \`original\` file when it was entered by hand, and no \`track.gpx\` without GPS.

${CONVENTIONS}

## Not included

Your password, sign-in sessions and API keys, and other people's activities.

## Importing it again

On any Kondis server, open Settings, choose Import a Kondis takeout and upload each zip. Each zip imports on its own,
in any order, so a split takeout can be imported one part at a time. Kondis brings back your activities with their
original files, names, descriptions, tags and photos; activities entered by hand; your strength workouts with every
set, your own exercises, routines and settings; and your name and profile picture. Anything already there is
skipped, so importing the same takeout twice adds nothing.

Comments, likes and followers belong to other accounts and are not imported. Activities are processed again from
their original files, so laps, best efforts and records are worked out anew.
`;

export const serverExportReadme = (): string => `# Kondis server export

A full copy of a Kondis server for disaster recovery: every account and its data, as rows of the database, and
every stored file. It contains password hashes, API keys and email addresses, so keep it as safe as the server.

${SPLIT}

## Layout

| Path | What it holds |
| --- | --- |
| \`database/_schema.json\` | The migration the database was at, each table's columns and row count, and the tables left out. |
| \`database/<table>/00001.jsonl\` | The table's rows, one JSON object per line, cut into files of at most 32 MiB. |
| \`files/\` | The stored files as they are kept: activity files under \`activities/\`, photos and videos under \`images/\`, avatars under \`avatars/\`. Rows refer to them by these paths. |

Every row is read from one snapshot of the database, so the tables agree with each other. Values are PostgreSQL's
own text forms where JSON has no type for them: geography columns as hexadecimal EWKB, vectors as text.
Generated columns are left out; PostgreSQL computes them again on restore.

${CONVENTIONS}

## Restore

Restoring needs an empty database. Extract every part into one directory first. Then, from the directory with
\`docker-compose.yml\`:

1. Stop Kondis and replace the database with an empty one, as the backup guide describes.
2. Give the Kondis server access to the new database:

   \`\`\`sh
   docker compose exec database /docker-entrypoint-initdb.d/01-create-runtime-role.sh
   \`\`\`

3. Load the rows. This migrates the empty database to the export's version, loads every table in one
   transaction and then applies any newer migrations:

   \`\`\`sh
   docker compose run --rm --volume /path/to/extracted/kondis-server-export:/restore:ro \\
     kondis-migrate node dist/bin/restore.js /restore
   \`\`\`

4. Copy the files into storage:

   \`\`\`sh
   docker compose run --rm --no-deps --volume /path/to/extracted/kondis-server-export/files:/import:ro \\
     kondis-server node import-media.mjs /import
   \`\`\`

5. Start Kondis with \`docker compose up -d\`. Everyone signs in again.
`;
