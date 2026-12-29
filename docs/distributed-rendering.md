# Distributed rendering

The queue is in [`jobs.py`](../services/media/streampulse_media/jobs.py), and the worker in
[`worker.py`](../services/media/streampulse_media/worker.py).

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running: claim, new fence number
  running --> done: finish, if the fence still matches
  running --> queued: lease ran out, or a passing fault
  running --> failed: bad media, or three attempts
  queued --> cancelled
  running --> cancelled: at the next renewal
  failed --> queued: retry
```

## A worker rents a job

A claim gives a worker the job for 15 seconds. A second thread renews it about once a second. If the worker dies, nobody has
to notice: the lease ends, and any other worker puts the job back in the queue.

**Why each lease has a number.** Suppose a worker freezes for a minute, loses its job, and wakes up. It still believes the job
is its own. Its number (the fence) is now old, so Redis refuses its result. Without that, a late worker could report over the
one that replaced it.

**Why Lua.** Each step touches several keys: the job, the waiting list, the leases. A script in Redis runs as one step, so two
workers cannot both win.

## The same work once

The key of a job is a hash of its type and parameters. A second request for the same work returns the first job. Results are
written to a temporary folder and moved into place at the end, so a half-written result is never visible.

## Faults

| Fault                      | What happens                                                                  |
| -------------------------- | ----------------------------------------------------------------------------- |
| The media is bad           | Fails at once, with the reason. Trying again would not help.                  |
| Something passing          | Tried again after a growing, random delay, three attempts in all              |
| The worker dies            | Another takes over after the lease                                            |
| The job kills every worker | Fails after the third                                                         |
| Redis is away for a moment | The work continues. After one lease without contact, the worker stops itself. |

## Measured

Four times, a worker was killed with `SIGKILL` in the middle of a render. Another took over after 14.66 seconds (median), and
all four files were complete. A shorter lease recovers sooner, but a busy computer may then lose jobs that were going well.

## Order and estimates

There are three priorities, and within one the oldest goes first. A steady flow of high-priority jobs can therefore keep low
ones waiting. The time estimate is the median of recent jobs of the same kind, scaled by the length of the media. With fewer
than three examples there is no estimate.

## Limits

- One timeline is rendered by one worker. Splitting it into parts would make long renders faster.
- Workers need the same files: a shared disk, or an S3 bucket.
- Redis is one machine here. While it is down, no new work starts.
