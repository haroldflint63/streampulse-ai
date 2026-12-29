# VFX pipeline

## One set of shaders

[`packages/effects/shaders`](../packages/effects/shaders) holds the GLSL files. The browser runs them in WebGL2
([`renderer.ts`](../packages/effects/src/renderer.ts)), and the server runs them in Python with moderngl
([`render.py`](../services/media/streampulse_media/render.py)). Both follow the same order.

[`effects.json`](../packages/effects/effects.json) is the single list of settings, with their limits:

| Group     | Settings                                                                      |
| --------- | ----------------------------------------------------------------------------- |
| Color     | Exposure, contrast, saturation, temperature, lift, gamma, gain, look-up table |
| Key       | Tolerance, softness, spill, and a view of the matte                           |
| Detail    | Blur, sharpen, edges                                                          |
| Film      | Bloom, vignette, grain                                                        |
| Generated | Embers, hologram                                                              |

**The proof.** Sixteen cases cover the effects. Python draws reference pictures, Chrome draws the same cases, and a test
compares every pixel. The largest difference is 1 of 255 levels. It passes on a Mac with Metal, and in CI with a software
renderer. Random patterns come from a whole-number hash, because the usual `fract(sin(x))` differs between graphics cards.

## The Studio

- Edits are frame numbers on tracks.
- When still, the player waits for the exact frame of every clip and then draws. While playing, the sound clock leads, and a
  clip that drifts is put back.
- The scopes are computed from the drawn picture.
- Projects are saved with a version number. If somebody else saved first, the server answers 409 and overwrites nothing.

## Exchange

**OpenTimelineIO.** Timelines go out and come in. A test reads the Studio's files with the official library. Settings that
OTIO has no place for travel in its metadata, where other programs leave them alone. What cannot be read is listed, not
dropped silently.

**OpenColorIO and OpenEXR.** An EXR holds scene light, which can be brighter than a screen can show. The ACES config that
ships with OpenColorIO turns it into a picture. The EXR is not changed. The report says how many stops over white the
brightest light is.

**Look-up tables.** The server reads `.cube` files with OpenColorIO and resamples them to 33 points.

## 3D titles in Blender

The server starts Blender without a window and with a fixed template, `blender_title.py`. People choose words, a metal, a
background color and a length. They cannot send a scene or a script. The title is drawn on a plain background, and the
Studio's own keyer makes it transparent. A 720p frame takes about 3 seconds on the processor of an Apple M2.

## Following a subject

A vertical clip shows a third of a wide picture. For each of 32 columns, the service measures detail and movement ten times a
second. Dynamic programming then finds the path that shows the most, where every move has a cost. A centre of gravity would
be simpler, but with two subjects it frames the empty space between them. The path starts afresh at each cut.

It follows what is detailed and moving. It does not know what a face is.
