---
sidebar_position: 5
title: Mobile apps
---

# Mobile apps

The apps connect to your own Kondis server, so the phone has to be able to reach it over the network. See [remote access](./remote.md) for how to use them away from home.

## Android

The app needs Android 8.0 or newer. It is not in the Play Store yet, but every build of the main branch is published on GitHub:

1. On your phone, open [Releases](https://github.com/konditori/kondis/releases) and find the newest one called **Kondis Android main**.
2. Download `kondis.org.apk` and open it. Android asks you to allow your browser to install apps.
3. Start Kondis, enter your server address and log in.

To update, install a newer `kondis.org.apk` over the old one.

Kondis only connects to servers that use HTTPS. For a server with plain HTTP on your local network, download `kondis.org-dev.apk` instead. It installs as **Kondis Dev**, next to Kondis.

### Build it yourself

You need:

- Android Studio with its bundled JDK 17 or newer. JDK 21 is recommended.
- Android SDK 37, installed through Android Studio's SDK Manager.
- An Android device with USB or wireless debugging enabled.

You do not need to install Java separately if you use the JDK bundled with Android Studio. If you run Gradle from a terminal using another JDK, it must be JDK 17 or newer.

Connect the phone, then run this in the `android/` folder of the git repository:

```bash
./gradlew :app:installDebug
```

This installs Kondis Dev, signed with a key of your own computer. Uninstall it before you switch to a downloaded Kondis Dev, or the other way around.

## iOS

The app needs iOS 17 or newer. There is no public download yet, so you have to build it on a Mac with Xcode 26 and [mise](https://mise.jdx.dev). Run this in the `ios/` folder of the git repository, with your own Apple Developer team ID:

```bash
mise install
KONDIS_TEAM_ID=ABCDE12345 mise run generate
open Kondis.xcodeproj
```

Then choose your iPhone in Xcode and run the app. It installs as **Kondis Dev**.

## Apple Watch

There is no Apple Watch app yet, but it is planned.
