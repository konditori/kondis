---
title: Exporting your data
sidebar_position: 5
---

# Exporting your data

Kondis can give you everything you have stored, as `.zip` files you can keep, open on your computer or import into another Kondis server.

1. Open **Settings** and go to **Export your data**.
2. Choose the largest size a file may have: 1, 2 or 4 GB. A takeout larger than that is split into several files.
3. Click **Start export**. Kondis prepares the files in the background, so you can leave the page. Large takeouts with many photos take a while.
4. When the export says **Ready**, download each file.

The files are deleted 7 days after they are ready. You can delete them sooner, and start a new export at any time. Only one export runs at a time.

## What's in a takeout

Everything is under a `kondis-takeout` folder, in formats other programs and AI assistants can read without Kondis:

- `README.md` explains every file, field and unit.
- `profile.json` and `avatar.webp`: your account and profile picture.
- `activities.csv` and `activities.jsonl`: one row per activity, for spreadsheets and scripts.
- `activities/<year>/<date>_<time>_<name>_<id>/`: one folder per activity, holding
  - `activity.json` with the name, description, tags, metrics, laps, best efforts, photo captions, comments and likes
  - `original.fit` (or `.gpx`, `.tcx`): the file you uploaded or recorded, byte for byte
  - `track.gpx`: the GPS track as GPX, with heart rate, cadence and power
  - `streams.csv`: every recorded sample
  - `photos/`: your photos as you uploaded them
  - `videos/`: your videos as you uploaded them
- `strength/`: workouts with every set, records, routines, exercises and settings.
- `social/`: who you follow, who follows you, whom you block, and the comments and likes you gave.
- `manifest.json` and `checksums.sha256`, in the last file.

Your password, sign-in sessions and API keys are not included.

## Split takeouts

Each file is a complete `.zip` on its own, and no activity is split between two files. They all hold the same `kondis-takeout` folder, so extracting them into one place gives you the whole takeout:

```bash
for part in kondis-takeout-*.zip; do unzip -o "$part"; done
```

To check that nothing is missing or damaged, run this inside the `kondis-takeout` folder:

```bash
sha256sum -c checksums.sha256
```

Each export also lists the SHA-256 of every `.zip` file next to its download link.

## Importing a takeout

Kondis can import the takeout again, on this server or another. See [Importing a Kondis takeout](./importing.md#importing-a-kondis-takeout).
