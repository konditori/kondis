---
sidebar_position: 1
title: Developer documentation
---

# Developer documentation

How Kondis is built, how to run it from source and how to send changes back.

## Start here

- [Developer overview](./overview) explains how the monorepo is laid out: the Svelte web client, the Hono server, the Kotlin Android app, the end-to-end tests and the PostgreSQL package.
- [Local development](./local-development) gets the app and each of the websites running on your machine.
- [Testing](./testing) covers the server, API and browser test suites, and which one to reach for first.
- [Contributing](./contributing) is short. Read it before you open a pull request.

## Running Kondis elsewhere

- [Cloudflare deployment](./cloudflare) runs the web app, API and job queues on Cloudflare, with PostgreSQL on a server of your own.
- [Demo environment](./demo) describes how [demo.kondis.org](https://demo.kondis.org) is set up and what demo mode turns off.

## Talking to a Kondis server

- The [API reference](https://api.kondis.org/) lists every endpoint the web and Android apps use.
- [Uploading activities](./activity-uploads) shows how another app can send its finished workouts to Kondis and follow them until they are parsed.
- [MCP server](./mcp) lists the tools Kondis exposes at `/mcp`, so an AI assistant can read and record your workouts.
- [Authenticating as a third-party app](./third-party-apps) explains how another app or server calls the API with an API key or OAuth token, and which scopes each endpoint needs.

Looking for how to install and use Kondis? That's in the [user guides](https://docs.kondis.org/).
