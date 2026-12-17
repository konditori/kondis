---
title: Importing activities
sidebar_position: 1
---

# Importing activities

Kondis supports importing activities in `.fit`, `.tcx`, or `.gpx` format. Click the `Upload Activity` button.

Kondis also supports Strava takeout files. Click the `Strava takeout` button. All supported features will be imported. These inclulde

- All Strava activity types, from running to wakeboarding
- Workout maps and statistics
- Photos
- Profile pictures

The following data is known not to be imported:

- Activity crops
- Shoes and other gear
- Comments by other users
- Routes
- Segments

Choose the `.zip` file exactly as Strava emailed it, without unpacking it. Kondis sends it to your server in pieces, so keep the page (or the app) open until the upload reaches 40%. If the connection drops, Kondis retries on its own. If you close the page, open it again and choose the same file to continue where the upload stopped. Once the server has the whole file, it unpacks and imports the activities by itself: you can leave the page, and come back to see the result.

Note that Strava takeout files must be in English language. If you have the wrong language setting in Strava while creating the takeout file, it will not be understood by Kondis.

## Sending activities from other apps

Other apps can send their workouts straight to your Kondis server, one file at a time, without you uploading anything. Each activity shows up as if you had uploaded the file yourself. If the app sends a name, description or sport, Kondis uses those instead of what is in the file.

If an app sends a file you have already uploaded, Kondis keeps the activity you have and skips the copy. App developers can read how this works in the [developer documentation](https://developers.kondis.org/activity-uploads).
