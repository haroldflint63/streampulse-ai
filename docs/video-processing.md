# Video processing

The code is in [`services/media/streampulse_media`](../services/media/streampulse_media).

## Upload

1. The file is written to a temporary place in pieces, and stopped at the size limit.
2. Its SHA-256 becomes its identity. The same file uploaded twice is one asset.
3. FFprobe reads it. Files over the limits for length or pixels are refused.
4. The original is never changed. A `prepare` job makes what the editor needs: a proxy, waveform, filmstrip, poster, shots
   and camera movement.

The proxy has a keyframe every half second and no B-frames, so seeking in it is quick.

## Running FFmpeg safely

- Arguments are always a list, never a shell string.
- Only the `file`, `pipe`, `crypto` and `data` protocols are allowed. Without that, a playlist inside an upload could make
  FFmpeg read other files or call the network.
- Every job has a time limit, reports progress, and can be cancelled.
- Errors are shortened to the useful line, without paths from the server.

## Frame accuracy

29.97 frames per second is really 30000/1001. A decimal copy of it drifts as it adds up. So:

- Frame rates are **fractions** everywhere, and a place on the timeline is a **frame number**, not a time.
- The preview and the renderer use the same sum to find the source frame. It adds a thousandth of a frame before rounding
  down, because containers round timestamps down.
- Seeking aims for the _middle_ of a frame, where a rounding error cannot reach the next one.
- Drop-frame timecode skips numbers, never frames.

**The proof.** Test films at 24, 29.97 and 60 frames per second carry their frame number as black and white blocks. A
browser test steps through them and reads the number back. Another test renders a timeline and checks that every frame is
there, once, in order.

Variable frame rate is detected from the spacing of real frames, because headers are often wrong about it. Such files are
read at a constant rate.

## Jobs

| Job                                | Result                                                          |
| ---------------------------------- | --------------------------------------------------------------- |
| `prepare`                          | Proxy, waveform, filmstrip, shots, camera movement              |
| `transcode`, `trim`, `concat`      | H.264 with AAC                                                  |
| `watermark`, `timecode`            | Burned into the picture                                         |
| `audio`, `frames`, `contact_sheet` | Sound file, stills, overview picture                            |
| `hls`                              | Several sizes for adaptive streaming                            |
| `render`                           | A Studio timeline                                               |
| `highlight`                        | Clips in several shapes, with captions and an editable timeline |
| `track`, `flow`                    | Path of an object, picture of the movement                      |
| `qc`, `compare`                    | Quality report; PSNR and SSIM, and VMAF where FFmpeg has it     |
| `captions`                         | Speech to text, if faster-whisper is installed                  |
| `exr`                              | OpenEXR frames to video through OpenColorIO                     |
| `title3d`                          | A 3D title, if Blender is installed                             |

## Scene detection

PySceneDetect's adaptive detector compares each change with the ones around it, so a fast camera move is not a cut. A
second pass finds fades through black from the brightest part of each frame. It uses the 99.7th percentile, so that a
small white title on black is not taken for a fade.

It does not look for dissolves. On a real trailer, labelled by eye, it missed both dissolves, a flash, two quick cuts
and one ordinary cut. See [benchmarks](benchmarks.md).
