---
title: Importing activities
sidebar_position: 1
---

# Importing activities

Kondis supports importing activities in `.fit`, `.tcx`, or `.gpx` format. Click the `Upload Activity` button.

## Importing from Strava

Open **Settings**, go to **Import your data** and choose **Import from Strava**. All supported features are imported. These include

- All Strava activity types, from running to wakeboarding
- Workout maps and statistics
- Photos and videos
- Profile pictures

The following data is known not to be imported:

- Activity crops
- Shoes and other gear
- Comments by other users
- Routes
- Segments

Choose the `.zip` file exactly as Strava emailed it, without unpacking it. Kondis sends it to your server in pieces, so keep the page (or the app) open until the upload reaches 40%. If the connection drops, Kondis retries on its own. If you close the page, open it again and choose the same file to continue where the upload stopped. Once the server has the whole file, it unpacks and imports the activities by itself: you can leave the page, and come back to see the result.

Note that Strava takeout files must be in English language. If you have the wrong language setting in Strava while creating the takeout file, it will not be understood by Kondis.

## Importing a Kondis takeout

A [takeout from another Kondis server](./exporting.md) has its own import. Open **Settings**, go to **Import your data**, choose **Import a Kondis takeout** and pick one of its `.zip` files. A takeout split into several files imports one file at a time, in any order, and each file imports everything it holds.

Each import only reads its own kind of file. A Kondis takeout sent to the Strava import fails once it is unpacked, with a message that says where it belongs, and so does a Strava export sent here.

From a Kondis takeout, Kondis imports:

- Activities with their original files, names, descriptions, tags, photos and videos
- Activities entered by hand, with their metrics
- Strength workouts with every set, your own exercises, routines and strength settings
- Your name and profile picture

Activities are processed again from their original files, so laps, best efforts and records are worked out anew. Comments, likes and followers belong to other accounts and stay behind. Anything you already have is skipped, so importing a takeout twice adds nothing. Strength settings are only taken from the takeout when you have never changed your own.

## Importing from StrengthLog

Open **Settings**, go to **Import your data** and choose **Import from StrengthLog**. Pick the `.csv` file StrengthLog exports, up to 1 MB. Kondis imports your workouts with every set. Workouts already in Kondis are skipped, so a file can be imported again after a later export.

## Sending activities from other apps

Other apps can send their workouts straight to your Kondis server, one file at a time, without you uploading anything. Each activity shows up as if you had uploaded the file yourself. If the app sends a name, description or sport, Kondis uses those instead of what is in the file.

If an app sends a file you have already uploaded, Kondis keeps the activity you have and skips the copy. App developers can read how this works in the [developer documentation](https://developers.kondis.org/activity-uploads).
