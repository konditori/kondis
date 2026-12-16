---
sidebar_position: 3
title: Initial setup
---

# Initial setup

Open Kondis in your web browser. On the machine running it, that is `http://localhost:2293`. Otherwise use the address of your reverse proxy.

You will be asked for a setup token. Kondis generates one and prints it to the log of the `kondis-migrate` container. Run this from the directory with `docker-compose.yml`:

```bash
docker compose logs kondis-migrate
```

Until the admin account exists, every start of Kondis replaces the token, so use the one from the latest start. If you set `KONDIS_SETUP_TOKEN` in `.env`, enter that instead. You only need to enter it once, to prove you control the server. After entering the correct token you will be able to create the admin account. Do not share the setup token with anyone.
