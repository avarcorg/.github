# Publish — a Buffer-style scheduler (Instagram, Facebook, Blog)

Zero-dependency Node app: composer, queue with posting schedule, drafts, calendar, publish history, retry.

```bash
cp .env.example .env   # fill in credentials, then:
set -a; . ./.env; set +a; npm start      # http://localhost:3000
DRY_RUN=1 npm start                      # demo: simulates publishing, no API calls
```

Channels: Facebook Page + Instagram Business (Meta Graph API tokens), Blog via WordPress REST
(Application Password) or a generic webhook. Set `APP_PASSWORD` before exposing it anywhere.
Posting times use the server's time zone (`TZ=Europe/Berlin npm start`).
