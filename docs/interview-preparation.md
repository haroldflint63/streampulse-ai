# Design questions

Short answers to the questions this project raises, with the place in the code that proves each one.

## Why Redis Streams and not Kafka?

Events need three things: to survive a crash, to be shared between consumers, and to be read again by a new instance. Streams do
all three. The render queue needs Redis anyway, so this is one system to run instead of two. The price is that history is limited
by memory; the stream is trimmed at about 200,000 events. With many teams reading the same events, or days of replay, I would move
to Kafka. The event bus is one interface with two implementations, so a third would fit.
_[`packages/events`](../packages/events/src/index.ts)_

## Redis can deliver an event twice. Why is it not counted twice?

The event has an id from the player. It is the primary key in PostgreSQL, and an insert that conflicts does nothing. The live
totals remember recent ids. So delivery is "at least once", and the effect is "once".

## What happens if the API dies while it is saving?

The batch was never acknowledged, so it stays pending. Another consumer claims it after 30 seconds. CI restarts the API and checks
that the total is unchanged.

## How do WebSockets scale here?

Every API instance reads the whole stream and computes the same totals, so any viewer can connect to any instance and no sticky
sessions are needed. Snapshots are sent on a timer, not for each event, so cost grows with viewers and not with viewers times
events. A slow browser misses snapshots and does not fill the server's memory; the next one replaces what it missed.
I measured 1,000 connections on one process.

**Where it breaks:** each instance reads every event. When one instance can no longer do that, split the events by film, compute
totals per part, and let the socket servers only forward results.

## How do you know the cut is on the right frame?

Rates are fractions, positions are frame numbers, and preview and renderer share one sum. The proof is a film with its frame number
drawn in every frame: the tests step through it at 24, 29.97 and 60 frames per second and read the number back.
_[`timecode.py`](../services/media/streampulse_media/timecode.py), [`studio.spec.ts`](../apps/web/e2e/studio.spec.ts)_

## How is FFmpeg work scheduled?

Each worker does one job at a time, because one FFmpeg already uses every core. More throughput means more workers. Jobs have a
priority, a time limit and at most three attempts. Bad media fails at once, since trying again cannot help. FFmpeg gets a list of
arguments, never a shell string, and may open only local files.

## A worker dies in the middle of a render. Then what?

It held the job on a 15-second lease. The lease runs out and another worker starts the job again. In the test, workers were killed four times: the
median takeover was 14.7 seconds, and every file was complete.

## And if it was only slow, and comes back?

That is the harder case. Each lease has a number that grows. The returning worker has an old one, so its result is refused. This is
called a fencing token.
_[`jobs.py`](../services/media/streampulse_media/jobs.py)_

## How do you reduce made-up answers from the AI?

The model never sees raw data and never calculates. It chooses from fixed tools, and they return facts. Then code, not another
model, checks that every number in the answer is in those facts. If not, it gets one more try, and after that fixed sentences are
shown. This does not catch a false sentence without a number, so the evidence is always on the page.
_[`grounding.ts`](../packages/analytics/src/grounding.ts)_

## How do you measure video quality?

With a source to compare, by PSNR and SSIM, and by VMAF where FFmpeg has it. PSNR is simple but agrees poorly with people. VMAF was
trained on their ratings, so I would trust it most. Without a source, by looking for known defects.

## How good is your quality control really?

98.8% precision and 94.3% recall, on defects I planted. The rules were tuned on one set of films and measured on another. Clipped
sound is weak, at 50% recall. Real defects are messier, so I expect lower numbers on a real archive.
_[`docs/quality-control.md`](quality-control.md)_

## Why the same shaders in the browser and on the server?

An editor approves what the preview shows. Two implementations of a grade drift apart, and nobody notices until delivery. One set
cannot, and a test compares 16 cases pixel by pixel. The largest difference is 1 of 255.

## What would change for a million viewers?

1. Video comes from a CDN. That is most of the traffic, and it never touches these servers.
2. Players send fewer, larger batches. At one batch every 5 seconds, a million viewers make 200,000 requests per second.
3. Events go to a partitioned log, and totals are computed per part.
4. Unique counts become estimates, with HyperLogLog.
5. History goes to a column store, because retention curves read many rows and few columns.

I have not built or tested that. The measured size is 1,000 viewers and 2,000 events per second on a laptop.

## Which bug taught you the most?

The Studio worked on a Mac and failed on Linux with "a network error". The page waited for its fonts, and the browser rejects that
wait if _any_ font in the list is missing, including the fallback. Linux has no Arial. CI found it, on the first run of the browser
tests there. Now a missing font can never stop the editor.

## What would you do differently?

Start with the test films that carry their frame number. Several timing errors were invisible until something could read the frame.
