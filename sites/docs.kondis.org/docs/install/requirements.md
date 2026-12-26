---
sidebar_position: 1
title: Requirements
---

# Requirements

:::note

Kondis is under development and therefore the full system requirements are not fully understood.

:::

Kondis is a self-hosted application, which means you need a computer to run it on. The performance requirements are modest, but it should be running continuously with a persistent internet connection. A wired internet connection is highly encouraged over Wi-Fi and cellular.

## Hardware requirements

The computer needs a 64-bit Intel or AMD processor (x86-64, also called amd64). Kondis has no images for ARM yet, so it does not run on a Raspberry Pi, a Mac with Apple silicon or an ARM VPS. Docker stops there with `no matching manifest for linux/arm64`.

## Software requirements

- Docker Engine
- Docker Compose
- git
- mise
- A Linux or macOS host

Docker Desktop is not recommended.

Windows is likely not supported as a native host as it is untested. Docker Desktop with the WSL 2 backend may work, but it is not an officially supported setup.

# Client requirements

Recording a workout is usually done with the [mobile app](./mobile.md), on a phone with Android 8.0 or iOS 17, or newer. The iOS app has no public download yet, so you have to build it yourself on a Mac. Apple Watch support is planned.
