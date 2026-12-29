# Architecture

Three programs share two stores. Each runs without the others, and the site says what is missing.

| Part          | Code             | Job                                                                          |
| ------------- | ---------------- | ---------------------------------------------------------------------------- |
| Website       | `apps/web`       | Pages, the Studio, and three small AI routes that keep the key on the server |
| Analytics API | `apps/api`       | Takes playback events, keeps live totals, stores history                     |
| Media service | `services/media` | Uploads, the job queue, and workers that process video                       |
| Shared code   | `packages/*`     | Event types, analytics, the event bus, the shaders                           |

The analytics are in TypeScript because the browser and the API run the same functions: the site computes retention for
a simulated audience with the code that the API uses for a real one. The media service is in Python because that is where
OpenCV, OpenColorIO, OpenEXR and OpenTimelineIO are at home.

## Path of a playback event

```mermaid
sequenceDiagram
  participant P as Player
  participant A as API
  participant R as Redis Stream
  participant D as PostgreSQL
  P->>A: batch: played 10.0 to 15.0
  A->>A: validate, give an id if missing
  A->>R: XADD
  A-->>P: accepted
  par Store: one consumer for each event
    R->>A: XREADGROUP
    A->>D: insert, on conflict do nothing
    A->>R: XACK
  and Live totals: every instance
    R->>A: XREAD
    A-->>P: totals over WebSocket
  end
```

- **Two kinds of reader.** Storing is shared work, so each event goes to one consumer in a group. Live totals are copied:
  every API instance reads every event, so a viewer may connect to any instance.
- **Delivered at least once, counted once.** Redis can deliver an event twice. The event id is the primary key, and the
  live totals remember recent ids, so the second copy changes nothing.
- **Confirmed last.** A batch is acknowledged after the database has it. If the process dies between the two, another
  consumer takes the batch over after 30 seconds.
- **Poison events.** An event that fails five times moves to a separate stream and stops blocking the rest.

## Watch time

The player reports `played: [start, end]`, taken from what the video element played. A paused tab, a stall or a seek adds
nothing. A claim that could not have happened (more than twice real time, plus a small allowance) is refused.

## Real and simulated never mix

Every event has an `origin`. Live and simulated events have separate totals, and simulated ones are never written to the
database. The pages show which one you are looking at.

## What happens when something stops

| Stops              | Effect                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------- |
| Redis              | Events are refused, and the player keeps them to send again. The media service answers 503. |
| PostgreSQL         | Events wait in Redis. Live totals continue.                                                 |
| A worker           | Its job moves to another worker after the lease.                                            |
| The language model | Fixed rules answer from the same facts, and the page says so.                               |
| The analytics API  | The site shows this browser's own viewing or a simulation, with a label.                    |

## The Viral Moment Engine

[`viralEngine.ts`](../apps/web/lib/viralEngine.ts) scores streams from 0 to 100. Each signal becomes a number from 0 to 1,
and the weights add up to 1:

| Viewer velocity | Chat velocity | Anomaly | Sentiment | Trend match | Platform | Viewers |
| --------------- | ------------- | ------- | --------- | ----------- | -------- | ------- |
| 0.22            | 0.22          | 0.20    | 0.12      | 0.12        | 0.07     | 0.05    |

I chose the weights by hand. They were not learned from data, and the streams on `/live` are simulated, signals included.
