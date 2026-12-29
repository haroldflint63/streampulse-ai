// Written by scripts/embed.mjs from shaders/ and effects.json. Do not edit.
export const SHADERS = {
  "blur": "// One direction of a Gaussian blur. Run twice. Weighted by alpha, so keyed edges keep their colour.\nuniform sampler2D source;\nuniform vec2 direction;   // one pixel, as a share of the picture\nuniform float sigma;      // pixels\nvoid main() {\n  int reach = int(min(ceil(sigma * 3.0), 48.0));\n  vec4 sum = vec4(0.0);\n  float total = 0.0;\n  for (int i = -48; i <= 48; i++) {\n    if (i < -reach || i > reach) continue;\n    float w = exp(-0.5 * float(i * i) / max(sigma * sigma, 0.0001));\n    vec4 s = texture(source, uv + direction * float(i));\n    sum += vec4(s.rgb * s.a, s.a) * w;\n    total += w;\n  }\n  color = vec4(sum.rgb / max(sum.a, 0.0001), sum.a / total);\n}\n",
  "bright": "// What bloom spreads: only the light above a threshold.\nuniform sampler2D source;\nuniform float threshold;\nvoid main() {\n  vec4 c = texture(source, uv);\n  float l = dot(c.rgb, LUMA);\n  color = vec4(c.rgb * smoothstep(threshold, min(1.0, threshold + 0.2), l) * c.a, 1.0);\n}\n",
  "common": "// Shared by every pass. Each file is compiled twice: as GLSL ES 3.00 in the browser, and as desktop\n// GLSL 3.30 in the renderer. v = 0 is always the top of the picture.\nin vec2 uv;\nout vec4 color;\nconst vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);\nvec3 to_linear(vec3 c) {\n  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));\n}\nvec3 to_display(vec3 c) {\n  c = max(c, vec3(0.0));\n  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));\n}\n// Whole-number hash. Float tricks like fract(sin(x)) differ between graphics cards; this does not.\nuint hash(uvec3 v) {\n  v = v * 1664525u + 1013904223u;\n  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;\n  v ^= v >> 16u;\n  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;\n  return v.x ^ v.y ^ v.z;\n}\nfloat random(uvec3 v) { return float(hash(v) >> 8u) / 16777215.0; }\n",
  "finish": "// Everything that must come after blurring.\nuniform sampler2D source;\nuniform sampler2D glow;\nuniform vec2 pixel;\nuniform float bloom;\nuniform float sharpen;\nuniform float edges;\nuniform float vignette;\nuniform float grain;\nuniform float embers;\nuniform float hologram;\nuniform float frame;      // frame number, so every frame has its own grain\nuniform float seconds;\nfloat lum(vec2 at) { return dot(texture(source, at).rgb, LUMA); }\nvoid main() {\n  vec2 at = uv;\n  if (hologram > 0.0) {\n    float band = floor(uv.y * 48.0);\n    float slip = random(uvec3(uint(band), uint(frame) / 3u, 7u));\n    at.x += (slip > 0.9 ? (slip - 0.95) * 0.5 : 0.0) * hologram;\n  }\n  vec4 src = texture(source, at);\n  vec3 c = src.rgb;\n  if (hologram > 0.0) {\n    vec3 split = vec3(texture(source, at + vec2(pixel.x * 2.0, 0.0)).r, c.g,\n                      texture(source, at - vec2(pixel.x * 2.0, 0.0)).b);\n    float line = 0.82 + 0.18 * step(1.0, mod(floor(uv.y / pixel.y), 3.0));\n    vec3 tint = vec3(0.35, 0.8, 1.0) * dot(split, LUMA) * 1.5;\n    c = mix(c, mix(split, tint, 0.65) * line, hologram);\n  }\n  if (sharpen > 0.0) {\n    vec3 around = texture(source, at + vec2(pixel.x, 0.0)).rgb + texture(source, at - vec2(pixel.x, 0.0)).rgb\n                + texture(source, at + vec2(0.0, pixel.y)).rgb + texture(source, at - vec2(0.0, pixel.y)).rgb;\n    c += (src.rgb - around * 0.25) * sharpen;\n  }\n  if (edges > 0.0) {\n    vec2 e = pixel;\n    float tl = lum(at - e), tr = lum(at + vec2(e.x, -e.y)), bl = lum(at + vec2(-e.x, e.y)), br = lum(at + e);\n    float l = lum(at - vec2(e.x, 0.0)), r = lum(at + vec2(e.x, 0.0));\n    float t = lum(at - vec2(0.0, e.y)), b = lum(at + vec2(0.0, e.y));\n    vec2 g = vec2(tr + 2.0 * r + br - tl - 2.0 * l - bl, bl + 2.0 * b + br - tl - 2.0 * t - tr);\n    c = mix(c, vec3(clamp(length(g), 0.0, 1.0)), edges);\n  }\n  c += texture(glow, at).rgb * bloom;\n  if (embers > 0.0) {\n    // Three layers of drifting sparks. Each cell of a grid holds at most one.\n    float aspect = pixel.y / pixel.x;\n    for (int i = 0; i < 3; i++) {\n      float cells = 7.0 + 5.0 * float(i);\n      vec2 p = vec2(uv.x * aspect, uv.y + seconds * (0.10 + 0.05 * float(i))) * cells;\n      uvec3 cell = uvec3(uvec2(floor(p) + 64.0), uint(i));\n      float rx = random(cell), ry = random(cell + 11u), life = random(cell + 23u);\n      vec2 d = fract(p) - vec2(0.2 + 0.6 * rx + 0.12 * sin(seconds * 2.0 + rx * 6.283), 0.2 + 0.6 * ry);\n      float spark = smoothstep(0.09, 0.0, length(d)) * step(0.55, life);\n      float flicker = 0.6 + 0.4 * sin(seconds * (5.0 + 6.0 * life) + ry * 6.283);\n      c += vec3(1.0, 0.45, 0.12) * spark * flicker * embers;\n    }\n  }\n  if (vignette > 0.0) {\n    vec2 d = (uv - 0.5) * vec2(1.0, 0.75);\n    c *= 1.0 - vignette * smoothstep(0.15, 0.62, length(d));\n  }\n  if (grain > 0.0) {\n    uvec3 at_pixel = uvec3(uvec2(uv / pixel), uint(frame));\n    float n = random(at_pixel) + random(at_pixel + 101u) - 1.0;\n    float mid = 1.0 - abs(dot(clamp(c, 0.0, 1.0), LUMA) * 2.0 - 1.0);\n    c += n * grain * 0.25 * (0.35 + 0.65 * mid);\n  }\n  color = vec4(clamp(c, 0.0, 1.0), src.a);\n}\n",
  "grade": "// Green screen, then colour. Alpha leaves here as the matte.\nuniform sampler2D source;\nuniform sampler3D lut;\nuniform float lut_size;\nuniform float lut_amount;\nuniform float key_on;\nuniform vec3 key_color;\nuniform float key_tolerance;\nuniform float key_softness;\nuniform float key_spill;\nuniform float key_view;   // 1 shows the matte itself\nuniform float exposure;   // stops\nuniform float contrast;\nuniform float saturation;\nuniform float temperature;\nuniform float gain_r;\nuniform float gain_g;\nuniform float gain_b;\nuniform float lift;\nuniform float gamma;\nvec2 chroma(vec3 c) {\n  float y = dot(c, vec3(0.299, 0.587, 0.114));\n  return vec2((c.b - y) * 0.564, (c.r - y) * 0.713);\n}\nvoid main() {\n  vec4 src = texture(source, uv);\n  vec3 c = src.rgb;\n  float a = src.a;\n  if (key_on > 0.5) {\n    vec2 k = chroma(key_color);\n    float d = distance(chroma(c), k);\n    float matte = smoothstep(key_tolerance, key_tolerance + max(key_softness, 0.001), d);\n    // Light bounced off the screen onto the subject: hold the key's strongest channel to the\n    // average of the others.\n    if (key_color.g >= key_color.r && key_color.g >= key_color.b) {\n      c.g = mix(c.g, min(c.g, (c.r + c.b) * 0.5), key_spill);\n    } else if (key_color.b >= key_color.r) {\n      c.b = mix(c.b, min(c.b, (c.r + c.g) * 0.5), key_spill);\n    }\n    a *= matte;\n    if (key_view > 0.5) { color = vec4(vec3(matte), 1.0); return; }\n  }\n  vec3 warm = vec3(1.0 + 0.2 * temperature, 1.0, 1.0 - 0.2 * temperature);\n  c = to_display(to_linear(c) * exp2(exposure) * warm * vec3(gain_r, gain_g, gain_b));\n  c = (c - 0.5) * contrast + 0.5 + lift * (1.0 - c);\n  c = pow(clamp(c, 0.0, 1.0), vec3(1.0 / gamma));\n  c = clamp(mix(vec3(dot(c, LUMA)), c, saturation), 0.0, 1.0);\n  if (lut_amount > 0.0) {\n    vec3 at = (c * (lut_size - 1.0) + 0.5) / lut_size;\n    c = mix(c, texture(lut, at).rgb, lut_amount);\n  }\n  color = vec4(c, a);\n}\n",
  "over": "// Lays one picture over another.\nuniform sampler2D below;\nuniform sampler2D above;\nuniform float opacity;\nvoid main() {\n  vec4 b = texture(below, uv);\n  vec4 a = texture(above, uv);\n  float k = a.a * opacity;\n  color = vec4(mix(b.rgb, a.rgb, k), max(b.a, k));\n}\n",
  "place": "// Puts one picture into the frame: fitted, moved, scaled and turned.\nuniform sampler2D source;\nuniform vec2 source_size;\nuniform vec2 frame_size;\nuniform vec4 crop;      // left, top, right, bottom, as shares of the source\nuniform vec2 position;  // of its centre, 0 to 1\nuniform float scale;\nuniform float angle;    // radians\nuniform float cover;    // 0 shows all of it, 1 fills the frame\nvoid main() {\n  vec2 kept = source_size * (crop.zw - crop.xy);\n  vec2 fit = frame_size / kept;\n  float k = mix(min(fit.x, fit.y), max(fit.x, fit.y), cover) * scale;\n  vec2 d = (uv - position) * frame_size;\n  float s = sin(-angle), c = cos(-angle);\n  vec2 p = vec2(c * d.x - s * d.y, s * d.x + c * d.y) / (kept * k) + 0.5;\n  vec2 q = crop.xy + p * (crop.zw - crop.xy);\n  float inside = step(0.0, p.x) * step(p.x, 1.0) * step(0.0, p.y) * step(p.y, 1.0);\n  color = texture(source, q) * inside;\n}\n"
} as const;
export const SPEC = {
  "version": 1,
  "groups": [
    {
      "id": "color",
      "label": "Color",
      "params": [
        {
          "id": "exposure",
          "label": "Exposure",
          "min": -3,
          "max": 3,
          "step": 0.05,
          "default": 0,
          "unit": "stops"
        },
        {
          "id": "contrast",
          "label": "Contrast",
          "min": 0.5,
          "max": 2,
          "step": 0.01,
          "default": 1
        },
        {
          "id": "saturation",
          "label": "Saturation",
          "min": 0,
          "max": 2,
          "step": 0.01,
          "default": 1
        },
        {
          "id": "temperature",
          "label": "Temperature",
          "min": -1,
          "max": 1,
          "step": 0.01,
          "default": 0
        },
        {
          "id": "lift",
          "label": "Lift",
          "min": -0.3,
          "max": 0.3,
          "step": 0.005,
          "default": 0
        },
        {
          "id": "gamma",
          "label": "Gamma",
          "min": 0.4,
          "max": 2.5,
          "step": 0.01,
          "default": 1
        },
        {
          "id": "gain_r",
          "label": "Red gain",
          "min": 0,
          "max": 2,
          "step": 0.01,
          "default": 1
        },
        {
          "id": "gain_g",
          "label": "Green gain",
          "min": 0,
          "max": 2,
          "step": 0.01,
          "default": 1
        },
        {
          "id": "gain_b",
          "label": "Blue gain",
          "min": 0,
          "max": 2,
          "step": 0.01,
          "default": 1
        },
        {
          "id": "lut_amount",
          "label": "LUT strength",
          "min": 0,
          "max": 1,
          "step": 0.01,
          "default": 0
        }
      ]
    },
    {
      "id": "key",
      "label": "Green screen",
      "params": [
        {
          "id": "key_on",
          "label": "Remove the screen",
          "min": 0,
          "max": 1,
          "step": 1,
          "default": 0
        },
        {
          "id": "key_tolerance",
          "label": "Tolerance",
          "min": 0,
          "max": 0.5,
          "step": 0.005,
          "default": 0.12
        },
        {
          "id": "key_softness",
          "label": "Edge softness",
          "min": 0,
          "max": 0.4,
          "step": 0.005,
          "default": 0.08
        },
        {
          "id": "key_spill",
          "label": "Spill removal",
          "min": 0,
          "max": 1,
          "step": 0.01,
          "default": 0.7
        },
        {
          "id": "key_view",
          "label": "Show the matte",
          "min": 0,
          "max": 1,
          "step": 1,
          "default": 0
        }
      ]
    },
    {
      "id": "detail",
      "label": "Detail",
      "params": [
        {
          "id": "blur",
          "label": "Blur",
          "min": 0,
          "max": 16,
          "step": 0.1,
          "default": 0,
          "unit": "px at 1080p"
        },
        {
          "id": "sharpen",
          "label": "Sharpen",
          "min": 0,
          "max": 2,
          "step": 0.01,
          "default": 0
        },
        {
          "id": "edges",
          "label": "Edge detection",
          "min": 0,
          "max": 1,
          "step": 0.01,
          "default": 0
        }
      ]
    },
    {
      "id": "film",
      "label": "Film",
      "params": [
        {
          "id": "bloom",
          "label": "Bloom",
          "min": 0,
          "max": 2,
          "step": 0.01,
          "default": 0
        },
        {
          "id": "bloom_threshold",
          "label": "Bloom threshold",
          "min": 0,
          "max": 1,
          "step": 0.01,
          "default": 0.7
        },
        {
          "id": "vignette",
          "label": "Vignette",
          "min": 0,
          "max": 1,
          "step": 0.01,
          "default": 0
        },
        {
          "id": "grain",
          "label": "Film grain",
          "min": 0,
          "max": 1,
          "step": 0.01,
          "default": 0
        }
      ]
    },
    {
      "id": "generated",
      "label": "Generated",
      "params": [
        {
          "id": "embers",
          "label": "Embers",
          "min": 0,
          "max": 2,
          "step": 0.01,
          "default": 0
        },
        {
          "id": "hologram",
          "label": "Hologram",
          "min": 0,
          "max": 1,
          "step": 0.01,
          "default": 0
        }
      ]
    }
  ]
} as const;
