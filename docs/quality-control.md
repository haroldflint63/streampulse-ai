# Quality control

A check decodes the whole file and reports what is wrong, where (time, frame and timecode), and what to do. The code is in
[`qc.py`](../services/media/streampulse_media/qc.py).

| Check                               | How it decides                                                                               |
| ----------------------------------- | -------------------------------------------------------------------------------------------- |
| Decoding                            | FFmpeg reports errors while decoding every frame                                             |
| Black                               | Even the _brightest_ pixel is dark. FFmpeg's own check calls a white title on black "black". |
| Frozen                              | The picture does not change for a while                                                      |
| Silence                             | No sound for a while                                                                         |
| Clipping                            | Flat tops at full scale, or too much time spent near the peak                                |
| Loudness                            | Measured in LUFS, compared with a target if one is given                                     |
| Compression                         | Brightness jumps more at the borders of 8-pixel blocks than beside them                      |
| Resolution, frame rate, audio track | Compared with what was expected                                                              |
| Aspect, levels, bitrate             | Square pixels, no black bars, legal range, steady bitrate                                    |
| Timestamps, sync                    | Gaps between frames; sound and picture start and end together                                |
| Subtitles                           | Timing                                                                                       |

## Principles

- **A skipped check says so.** Loudness without a target is "skipped", not "passed".
- **It reports what it saw.** A picture is frozen; the report does not claim to know why.
- **The score sorts files.** It is 100, less 15 for each kind of error and 5 for each kind of warning, and a little more when
  one repeats. It is a rule of thumb, not a standard.

## How good it is

Eleven kinds of defect were planted in 88 generated films, and 44 more were left clean. The rules were tuned on films from
one random seed and measured on films from another.

|                         | Precision | Recall |
| ----------------------- | --------- | ------ |
| All eleven              | 98.8%     | 94.3%  |
| Compression             | 100%      | 87.5%  |
| Clipping                | 80%       | 50%    |
| Each of the nine others | 100%      | 100%   |

All 44 clean films passed. With eight examples of each defect, these are rough figures. Loudness, aspect, levels, bitrate
and subtitles are tested, but not measured here.

**Clipping is weak** because lossy encoding hides it. An encoder smears the flat top of a clipped wave, so the file no longer
has samples stuck at full scale, and loud, dense music looks similar. I preferred missing some to flagging good sound.

Planted defects are cleaner than real ones. Expect lower numbers on a real archive.

## Comparing two encodes

`compare` scales the encode to the source, lines up the first frames, and reports PSNR and SSIM for each frame, and VMAF when
FFmpeg has it. The recorded demo has no VMAF, because the FFmpeg on that computer lacked it.
