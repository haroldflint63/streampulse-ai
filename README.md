# StreamPulse AI

[![CI](https://github.com/haroldflint63/streampulse-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/haroldflint63/streampulse-ai/actions/workflows/ci.yml)

A streaming platform in miniature, and the tools a studio needs behind it: viewing analytics built from
what really played, a video editor in the browser, a render farm, automatic quality control, and an
assistant that may only quote measured numbers.

**[Open the site](https://streampulse-ai.vercel.app)** · **[Guided demo, 77 seconds](https://streampulse-ai.vercel.app/demo)** · [Documentation](#documentation) · [Benchmarks](docs/benchmarks.md)

No sign-in and no keys are needed.

![The Studio: preview, scopes, timeline and effect controls](docs/images/studio.jpg)

## What it does

| Page               | What happens there                                                                                                               |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `/` and `/watch`   | Openly licensed films. The player reports which seconds really played.                                                           |
| `/live`            | The Viral Moment Engine: a weighted score over seven signals, on simulated streams.                                              |
| `/studio`          | A timeline editor. Color, keying, blur, film and generated effects run as shaders on your graphics card. Exports OpenTimelineIO. |
| `/quality-control` | Finds black, frozen, silent, clipped, over-compressed and broken video, with timecodes, and compares it with a repaired copy.    |
| `/intelligence`    | Retention, replays, and where viewers left, lined up with the shots of the film.                                                 |
| `/highlights`      | Cuts around a replayed moment, follows the subject, and exports 16:9, 9:16 and 1:1.                                              |
| `/copilot`         | Answers questions about a film. Every number is checked against the evidence before it is shown.                                 |
| `/render-farm`     | Jobs, workers and recovery after a worker was killed.                                                                            |
| `/benchmarks`      | Measured speed and accuracy, with the misses.                                                                                    |

**Live, simulated or recorded.** The public site runs without the analytics API and the media service,
because those need servers. There, the audience is simulated, media jobs are recordings of real runs, and
each page says which. The Studio's editing and preview are fully live, in your browser. To run everything
for real, use [Docker](#run-it).

|                                                            |                                                                   |
| ---------------------------------------------------------- | ----------------------------------------------------------------- |
| ![Quality control report](docs/images/quality-control.jpg) | ![Audience retention against shots](docs/images/intelligence.jpg) |
| ![Render farm](docs/images/render-farm.jpg)                | ![Copilot with its evidence](docs/images/copilot.jpg)             |

## How it fits together

```mermaid
flowchart LR
  subgraph Browser
    P[Player] 
    S[Studio<br/>WebGL2]
  end
  subgraph Next.js
    W[Pages]
    C[Copilot route]
  end
  P -- played seconds --> A[Analytics API<br/>Fastify]
  A -- live totals, WebSocket --> W
  A --> R1[(Redis Streams)]
  R1 -- consumer group --> A
  A --> D[(PostgreSQL)]
  S -- upload, render --> M[Media API<br/>FastAPI]
  M --> Q[(Redis queue)]
  Q --> K1[Worker]
  Q --> K2[Worker]
  K1 & K2 --> F[(Files<br/>disk, optional S3)]
  M --> D
  C -. optional .-> G[Language model]
```

**Viewing data.** The player sends the stretches that played, not the time the tab was open. The API
checks each event, writes it to a Redis Stream and answers. A consumer group stores it in PostgreSQL and
confirms it only after that. An event that arrives twice counts once.

**Video pipeline.** An upload is identified by its content, probed, and prepared: a proxy with a keyframe
every half second, a waveform, a filmstrip, shots and camera movement. After that, each job is a
validated set of parameters in a queue. Workers rent jobs with a lease. If one dies, another takes over.

**VFX workflow.** The preview and the export run the _same GLSL files_, in WebGL2 and in Python through
moderngl. A test draws 16 cases in Chrome and compares them with the server's pictures: the largest
difference is 1 of 255 levels.

## Results

Measured on an Apple M2 with 8 GB, with load generator and server on the same machine. The raw files are in
[`bench/results`](bench/results), and the method and misses are in [docs/benchmarks.md](docs/benchmarks.md).

|                                                 |                                                                     |
| ----------------------------------------------- | ------------------------------------------------------------------- |
| Viewers connected at once                       | 1,000, on one process (the test's size, not its limit)              |
| Events                                          | 2,002 per second sent; 64,050 accepted, 64,050 counted              |
| Posting 50 events                               | p50 1.7 ms, p95 3.7 ms, p99 15.5 ms                                 |
| 1080p timeline with six effects                 | 34 frames per second                                                |
| Quality control, planted defects in 132 files   | precision 98.8%, recall 94.3%                                       |
| Scene detection, 156 planted joins              | precision 100%, recall 95.5%                                        |
| Scene detection, a real trailer labelled by eye | 12 of 18 found, no false alarms                                     |
| Worker killed mid-render                        | taken over after 14.7 s (median, 15 s lease); 4 of 4 files complete |

## Technology

- **Web:** Next.js 15, React 19, TypeScript, Tailwind, WebGL2, Recharts
- **Analytics API:** Fastify 5, WebSocket, Redis Streams, PostgreSQL
- **Media service:** Python 3.13, FastAPI, FFmpeg, OpenCV, PySceneDetect, moderngl, OpenColorIO, OpenEXR, OpenTimelineIO
- **Optional:** Blender for 3D titles, faster-whisper for captions, S3 or R2 for files, OpenTelemetry for traces, Groq for language
- **Checks:** Vitest, pytest, Playwright, axe, k6, mypy strict, Ruff, Biome, GitHub Actions

## Run it

**Everything, with Docker:**

```bash
git clone https://github.com/haroldflint63/streampulse-ai && cd streampulse-ai
docker compose up --build
```

Then open <http://localhost:3000>. This starts the site, the analytics API, the media service, two workers,
Redis and PostgreSQL. For 3D titles, build with `BLENDER_VERSION=5.2.6 docker compose up --build`.

**Only the site and the analytics API**, with Node 20 or later:

```bash
npm install
npm run build:libs
npm run dev
```

**The media service**, with Python 3.13, FFmpeg and Redis:

```bash
cd services/media
python3.13 -m venv .venv && source .venv/bin/activate
pip install -c constraints.txt -e ".[dev]"
export REDIS_URL=redis://localhost:6379/1
uvicorn streampulse_media.api:app --port 8200   # in one terminal
python -m streampulse_media.worker                               # in another
```

Set `NEXT_PUBLIC_MEDIA_API=http://localhost:8200` for the site.

**Settings.** Everything has a working default. [`.env.example`](.env.example) lists and explains all of them,
and [docs/deployment.md](docs/deployment.md) says which ones a public server needs.

## Tests

```bash
npm run lint && npm run typecheck && npm test
cd services/media && ruff check . && mypy && pytest          # needs Redis and FFmpeg
cd apps/web && npx playwright test                           # needs a build and Chrome
```

CI runs these on every pull request. It also starts the whole platform in Docker, watches a film, checks a file,
renders a timeline, and restarts the API to see that no event is lost.

## Decisions and their price

| Decision                                  | Why                                            | Price                                |
| ----------------------------------------- | ---------------------------------------------- | ------------------------------------ |
| Count played stretches, not open time     | Watch time cannot grow while paused or stalled | The player has more to do            |
| Redis Streams, not Kafka                  | One dependency also serves the render queue    | History is limited by memory         |
| Leases, not a worker registry             | A dead worker needs no detection, only a clock | Recovery waits for the lease         |
| One set of shaders for preview and export | What you see is what is rendered               | Effects are limited to what both run |
| Fixed templates, never user code          | Uploads and AI cannot run anything             | Less freedom than a script           |
| Refuse AI text with an unknown number     | A wrong figure is worse than a dry answer      | More answers come from fixed rules   |

## Limits

- The public site does not run the API, the workers or uploads. Run Docker for those.
- Clipped sound is the weakest check: half of the planted cases were found.
- Scene detection misses dissolves, flashes and shots shorter than 0.4 seconds.
- Planted defects are cleaner than real ones. Expect lower accuracy on a real archive.
- There are no user accounts. One token protects the media service.
- There is no connection to Frame.io, Twitch or YouTube. I had no account to test them with.
- The browser previews video the browser can decode. ProRes and similar need the media service's proxy.

**Next:** dissolve detection, a better clipping check, hardware encoding, and rendering one timeline in parts
on several workers.

## Documentation

[Architecture](docs/architecture.md) ·
[Video processing](docs/video-processing.md) ·
[VFX pipeline](docs/vfx-pipeline.md) ·
[Quality control](docs/quality-control.md) ·
[Distributed rendering](docs/distributed-rendering.md) ·
[Machine learning](docs/machine-learning.md) ·
[API and database](docs/api.md) ·
[Benchmarks](docs/benchmarks.md) ·
[Deployment](docs/deployment.md) ·
[Design questions](docs/interview-preparation.md)

## License and credits

The code is under the [MIT License](LICENSE). _Sintel_, _Big Buck Bunny_, _Tears of Steel_ and _Elephants Dream_ are
© Blender Foundation, Creative Commons Attribution. The green-screen clip was made for this project by
[a script](services/media/scripts/make_green_screen.py). IBM Plex is under the SIL Open Font License.

This is a portfolio project by Harold Flint. It is not connected to any streaming company.
