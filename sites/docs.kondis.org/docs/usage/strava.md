---
title: Sending activities to Strava
sidebar_position: 5
---

# Sending activities to Strava

Kondis can send your activities to your Strava account. Set it up under Settings, then Strava. There are two ways to connect, and you only need one.

## With an API application

This uses Strava's official API, so it keeps working until you remove it. Strava only lets these applications upload activities for subscribers.

1. Open [Strava's API settings](https://www.strava.com/settings/api) and create an application. The name and website can be anything.
2. Set its Authorization Callback Domain to the host name of your Kondis server, as shown on the settings page. Leave out `https://` and any port.
3. Copy the client ID and client secret into Kondis and press Save and connect. Strava asks you to approve the application. Leave the box for uploading activities ticked.

## With a browser session

This works without a subscription. Kondis uses the `_strava4_session` cookie from a browser where you are signed in to Strava, so it works for as long as Strava keeps that session open. When sending starts to fail, sign in to Strava again and save a new cookie. Anyone who has the cookie can use your Strava account, so treat it like a password.

To find it, sign in on strava.com, open your browser's developer tools (F12), and look under Storage (Application in Chrome), Cookies, `https://www.strava.com`. Copy the value of `_strava4_session`.

If both ways are set up, Kondis uses the API application.

## Sending an activity

Open one of your activities and press Send to Strava. Kondis sends it in the background, and the button turns into a link to the activity on Strava once it is there. If Strava already has the activity, for example because your watch synced it, Kondis links to that one and sends no copy.

Kondis sends the file you uploaded when it has one, so Strava gets everything your device recorded. Activities recorded in the Kondis app go as the GPX file the app made. Strength workouts and other activities without a recording go as a manual entry with their time and sport when you use an API application. Through a browser session they go as a file that holds only their start and end time. Kondis also sets the activity's name, sport and description on Strava.

Photos are not sent yet.
