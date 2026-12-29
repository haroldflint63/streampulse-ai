# Deployment

## One computer: Docker

```bash
docker compose up --build        # http://localhost:3000
docker compose up --scale worker=4 --detach
docker compose down              # add --volumes to delete the data too
```

The ports are open to this computer only. Values for `POSTGRES_PASSWORD`, `MEDIA_API_TOKEN`, `DEMO_MODE`, `GROQ_API_KEY` and
`BLENDER_VERSION` can go in `.env`.

## The site alone: Vercel

`vercel.json` has the build settings. Without other settings the site runs on its own: a simulated audience, recorded media jobs,
and the Studio live in the browser. `GROQ_API_KEY` is optional and lets the copilot use a language model.

## With the servers

```mermaid
flowchart LR
  V[Site<br/>Vercel] --> A[Analytics API<br/>any Node host]
  V --> M[Media API<br/>container]
  A --> R[(Redis)]
  M --> R
  W[Workers<br/>containers] --> R
  A --> P[(PostgreSQL)]
  M --> P
  W --> P
  M --> B[(S3 or R2)]
  W --> B
```

1. Create Redis and PostgreSQL. Redis needs a disk and `maxmemory-policy noeviction`. Otherwise it may throw jobs away.
2. Deploy `apps/api/Dockerfile`. `render.yaml` also describes this service for Render.
3. Deploy `services/media/Dockerfile` twice: as it is for the API, and with the command
   `python -m streampulse_media.worker` for workers.
4. Give them a shared disk, or set the S3 settings.
5. Set the `NEXT_PUBLIC_` addresses on Vercel and build again. They are fixed at build time.

CI runs this layout in Docker on every change. It has not run on a paid host.

## Settings a public server needs

| Setting                                              | Why                                 |
| ---------------------------------------------------- | ----------------------------------- |
| `WEB_ORIGIN`                                         | Which sites may call the APIs       |
| `MEDIA_API_TOKEN`                                    | Without it, anybody can add jobs    |
| `POSTGRES_PASSWORD`                                  | The default is for a local computer |
| `DEMO_MODE=false`                                    | No simulated viewers                |
| `MAX_UPLOAD_MB`, `MAX_DURATION_S`, `MAX_QUEUED_JOBS` | How much work a stranger can cause  |
| `REDIS_URL`, `DATABASE_URL`, `MEDIA_DATABASE_URL`    | Where the data is                   |

**A limit to know:** the site has no accounts, so it cannot keep a media token secret from its visitors. For a public media
service, put a login in front of it first.

[`.env.example`](../.env.example) explains every setting. The site and the analytics API read `.env` at the root of the repository.
The Python programs read environment variables only: `set -a; source .env; set +a` loads the file.

## Watching it

- Both APIs have `/health`. It answers 503 on the media service when Redis or the database is away.
- `/render-farm` shows workers, waiting jobs and failures.
- With `OTEL_EXPORTER_OTLP_ENDPOINT`, requests and jobs are sent as OpenTelemetry traces.

## Undoing a release

On Vercel, promote the previous deployment. The database only gains tables, so an older version still runs with it.
