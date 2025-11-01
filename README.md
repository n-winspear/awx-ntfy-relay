# AWX → NTFY Relay

Tiny Fastify service that receives AWX/Tower webhook notifications, converts them into NTFY headers, and forwards a plain-text message to your NTFY topic.

## Why

AWX “webhook” notifications can’t set per-event HTTP headers, while NTFY uses headers (`Title`, `Priority`, `Tags`, …). This relay bridges the gap.

## How it works

- **AWX** → POST JSON to `/publish` with `X-Token` header.
- **Relay** → Builds NTFY headers (Title/Tags/Priority) from the AWX JSON and POSTs to `NTFY_BASE/TOPIC`.
- **NTFY** → Delivers a nice push with title and body.

## Env

- `PORT` (default `3000`)
- `NTFY_BASE` (e.g. `http://ntfy:80` or `https://ntfy.example.com`)
- `NTFY_TOPIC` (default `awx`)
- `NTFY_USER`, `NTFY_PASS` (optional for protected topics)
- `RELAY_TOKEN` (shared secret; required if set)

## Run (Docker)

```bash
docker run --rm -p 3000:3000 \
  -e NTFY_BASE=http://ntfy:80 \
  -e NTFY_TOPIC=awx \
  -e RELAY_TOKEN=change-me \
  ghcr.io/YOUR_GH_USER/awx-ntfy-relay:latest
```
