# AWX → NTFY Relay

Tiny [Fastify](https://fastify.dev/) service that receives [AWX/Tower](https://github.com/ansible/awx) webhook notifications, converts them into [ntfy](https://ntfy.sh/) headers, and forwards a plain-text message to your ntfy topic.

## Why

AWX "webhook" notifications can't set per-event HTTP headers, while ntfy uses headers (`Title`, `Priority`, `Tags`, …) to control how push notifications look. This relay bridges the gap.

## How it works

```
AWX  ──POST JSON──▶  /publish (relay)  ──POST──▶  ntfy topic
```

1. **AWX** sends a webhook POST to `/publish` with an `X-Token` header for auth.
2. **Relay** builds ntfy headers (Title / Tags / Priority) from the AWX JSON and POSTs a plain-text body to `NTFY_BASE/TOPIC`.
3. **ntfy** delivers a push notification with a formatted title and body.

Optionally, if `AWX_URL` and `AWX_TOKEN` are set, the relay will call the AWX API to enrich notifications with survey variables (`app_action`, `stack_name`, `target_host`) when they are not already present in the webhook payload.

## Environment variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `PORT` | No | `3000` | Port the relay listens on |
| `NTFY_BASE` | Yes | `http://ntfy:80` | Base URL of your ntfy instance |
| `NTFY_TOPIC` | No | `awx` | Default ntfy topic (can be overridden per-request via `topic` in the payload) |
| `NTFY_USER` | No | | Username for ntfy basic auth (for protected topics) |
| `NTFY_PASS` | No | | Password for ntfy basic auth |
| `RELAY_TOKEN` | No | | Shared secret — when set, requests must include a matching `X-Token` header |
| `AWX_URL` | No | | AWX/Tower base URL (e.g. `https://awx.example.com`) — enables survey-variable enrichment |
| `AWX_TOKEN` | No | | AWX personal access token — required if `AWX_URL` is set |
| `LOG_LEVEL` | No | `info` | Fastify log level (`debug`, `info`, `warn`, `error`) |

## Run (Docker)

```bash
docker run --rm -p 3000:3000 \
  -e NTFY_BASE=http://ntfy:80 \
  -e NTFY_TOPIC=awx \
  -e RELAY_TOKEN=change-me \
  ghcr.io/n-winspear/awx-ntfy-relay:latest
```

A full Docker Compose example with Traefik labels is provided in [`docker-compose.example.yml`](docker-compose.example.yml).

## Usage

Send a POST to `/publish` with `Content-Type: application/json` and an `X-Token` header (if `RELAY_TOKEN` is set):

```bash
curl -X POST http://localhost:3000/publish \
  -H "Content-Type: application/json" \
  -H "X-Token: change-me" \
  -d '{
    "id": 42,
    "status": "successful",
    "name": "Deploy App",
    "url": "https://awx.example.com/#/jobs/42"
  }'
```

### Payload fields

The relay accepts any JSON object. It looks for these fields to build the notification:

| Field | Used for |
|---|---|
| `status` | Title wording and ntfy priority (`successful` → default, `failed` → high) |
| `id` | Job ID shown in the body; also used to fetch extra data from AWX |
| `name` / `template_name` | Notification body |
| `app_action` | Action verb in the title (e.g. "deploy", "restart") |
| `stack_name` | Stack/service name in the title |
| `target_host` | Host shown in the title |
| `url` | Becomes a clickable link on the ntfy notification |
| `topic` | Override the default ntfy topic for this message |

### Endpoints

| Method | Path | Description |
|---|---|---|
| `POST` | `/publish` | Main webhook endpoint |
| `GET` | `/health` | Health check (returns `{ ok: true, version, sha }`) |

## Development

```bash
pnpm install
pnpm dev        # starts with tsx watch
```

## License

[MIT](LICENSE)
