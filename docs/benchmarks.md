# Benchmarks

Everything here was measured by a script in this repository on **an Apple M2 with 8 cores and 8 GB**. The results are in
[`bench/results`](../bench/results), and the site draws `/benchmarks` from the same files. Another computer will give other
numbers.

## Analytics API

`REDIS_URL=redis://localhost:6379/5 node bench/api.mjs`, with k6 installed. One API process, Redis and the load generator
share the computer. 1,000 viewers stay connected while events arrive.

|                      | p50        | p95    | p99     |
| -------------------- | ---------- | ------ | ------- |
| Post 50 events       | 1.7 ms     | 3.7 ms | 15.5 ms |
| Read live totals     | 0.5 ms     | 1.3 ms | 8 ms    |
| WebSocket round trip | under 1 ms | 1 ms   | 11 ms   |

2,002 events per second were sent. 64,050 were accepted and 64,050 were counted. Memory rose from 85 to 180 MB. This is the
size of the test, **not the limit of the server**, and there was no real network in between.

The first version of this test connected only 667 of its 1,000 viewers and still passed. Now a lost connection fails it.

## Media jobs

`python bench/speed.py` in `services/media`. Ten seconds of 1080p at 24 frames per second, median of three runs.

| Job                                | Time   | Speed        |
| ---------------------------------- | ------ | ------------ |
| Transcode to 720p H.264            | 0.80 s | 300 frames/s |
| Render a timeline with six effects | 7.11 s | 34 frames/s  |
| Quality control, all checks        | 3.81 s | 63 frames/s  |
| Scene detection                    | 1.08 s | 223 frames/s |

**Recovery.** After `SIGKILL`, another worker took over in 14.66 s (median of four, with a 15 s lease). All four files were
complete.

## Accuracy

`python bench/accuracy.py`. The rules were tuned on films from one seed and measured on films from another.

|                 | Films                  | Precision | Recall |
| --------------- | ---------------------- | --------- | ------ |
| Quality control | 132, of which 44 clean | 98.8%     | 94.3%  |
| Scene detection | 12, with 156 joins     | 100%      | 95.5%  |

Every cut that was found was on the exact frame. [Quality control](quality-control.md) has the numbers for each defect.

**A real film is harder.** In the trailer of _Sintel_, with 18 changes labelled by eye, there were no false alarms, and:

| Kind                    | Found  |
| ----------------------- | ------ |
| Fades                   | 8 of 8 |
| Cuts                    | 4 of 5 |
| Quick cuts, under 0.4 s | 0 of 2 |
| Dissolves               | 0 of 2 |
| Flash                   | 0 of 1 |

One trailer is a small sample. It shows which kinds are missed, not a reliable rate.

## Preview against export

Sixteen cases, compared pixel by pixel between Chrome and the server. The largest difference is 1 of 255.

## Test coverage

Python: 88.8% of lines. TypeScript: 44.8% of lines and 78.9% of branches, from unit tests alone. Browser tests cover the
pages, and this number does not count them.
