# API and database

## Analytics API (port 8080)

| Request                                             | Purpose                                                                         |
| --------------------------------------------------- | ------------------------------------------------------------------------------- |
| `GET /health`                                       | State of the storage, the event bus and the connections                         |
| `POST /watch-event`                                 | One playback event                                                              |
| `POST /watch-events/batch`                          | Up to 100 events. Good ones are kept, bad ones are named.                       |
| `GET /metrics?origin=live`                          | Live totals. `origin=simulation` for simulated viewers.                         |
| `GET /insights`                                     | The totals with a short written summary                                         |
| `GET /videos/:id/analytics?origin=&hours=`          | Retention, replays, spikes and drops                                            |
| `GET /movies`, `/movies/:id`, `/movies/:id/similar` | Catalog                                                                         |
| `WS /ws`                                            | Sends `hello`, `metrics`, `insight` and `pong`. A browser may only send `ping`. |

```bash
curl -X POST localhost:8080/watch-events/batch -H 'content-type: application/json' -d '[{
  "eventId": "a1", "sessionId": "s1", "userId": "u1", "movieId": "sintel-trailer",
  "event": "progress", "timestamp": '$(date +%s)'000, "watchSeconds": 5, "played": [0, 5], "duration": 52
}]'
# {"accepted":1,"rejected":[]}
```

## Media service (port 8200)

Interactive documentation is at `/docs`. When `MEDIA_API_TOKEN` is set, requests that change something need
`Authorization: Bearer <token>`.

| Request                                                   | Purpose                                                       |
| --------------------------------------------------------- | ------------------------------------------------------------- |
| `GET /health`, `/capabilities`                            | State, and what this installation can do                      |
| `GET`, `POST /assets`; `GET`, `DELETE /assets/{id}`       | Media                                                         |
| `GET /assets/{id}/media`, `/assets/{id}/files/{name}`     | The original; the proxy, waveform and so on                   |
| `POST /luts`                                              | A `.cube` file                                                |
| `GET`, `POST /jobs`; `GET /jobs/{id}`                     | Work. The [jobs](video-processing.md#jobs) and their results. |
| `POST /jobs/{id}/cancel`, `/jobs/{id}/retry`              | Control                                                       |
| `GET /jobs/{id}/files/{name}`, `/jobs/{id}/report.{kind}` | Results and quality reports                                   |
| `GET /farm`                                               | Workers, queue and log                                        |
| `GET`, `POST /projects`; `GET`, `PUT /projects/{id}`      | Studio projects. Saving an old version gets 409.              |
| `POST /otio/export`, `/otio/import`                       | OpenTimelineIO                                                |

```bash
curl -F file=@film.mp4 localhost:8200/assets
curl -X POST localhost:8200/jobs -H 'content-type: application/json' \
  -d '{"op": "qc", "params": {"asset": "<id>"}}'
```

Errors have a short code and a sentence for people: 409 conflict, 413 too large, 422 not valid, 429 too many requests or a full
queue, 503 queue down, 507 disk nearly full.

## Website

`POST /api/assistant`, `/api/describe` and `/api/explain` may call the language model. The key stays on the server, and each
address has a limit per minute.

## Database

```mermaid
erDiagram
  playback_events {
    text event_id PK
    text session_id
    text user_id "random, no personal data"
    text movie_id
    text event
    text origin "live or simulation"
    timestamptz ts
    float played_from
    float played_to
    jsonb details
  }
  media_assets {
    string id PK
    string sha256 UK
    string name
    json info
    float created
  }
  studio_projects {
    string id PK
    string name
    json doc "names its assets"
    int version
    float updated
  }
  render_history {
    string id PK
    string op
    string state
    json job
    float finished
  }
  studio_projects }o--o{ media_assets : uses
```

`playback_events` has an index on `(movie_id, ts)`, which is how the analytics read it. A project is one JSON document, because
the editor always loads and saves the whole timeline. The service checks its link to assets, not a foreign key. Running jobs
are in Redis. Finished ones are copied to `render_history`, which outlives it.
