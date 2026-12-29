// Everything that must come after blurring.
uniform sampler2D source;
uniform sampler2D glow;
uniform vec2 pixel;
uniform float bloom;
uniform float sharpen;
uniform float edges;
uniform float vignette;
uniform float grain;
uniform float embers;
uniform float hologram;
uniform float frame;      // frame number, so every frame has its own grain
uniform float seconds;
float lum(vec2 at) { return dot(texture(source, at).rgb, LUMA); }
void main() {
  vec2 at = uv;
  if (hologram > 0.0) {
    float band = floor(uv.y * 48.0);
    float slip = random(uvec3(uint(band), uint(frame) / 3u, 7u));
    at.x += (slip > 0.9 ? (slip - 0.95) * 0.5 : 0.0) * hologram;
  }
  vec4 src = texture(source, at);
  vec3 c = src.rgb;
  if (hologram > 0.0) {
    vec3 split = vec3(texture(source, at + vec2(pixel.x * 2.0, 0.0)).r, c.g,
                      texture(source, at - vec2(pixel.x * 2.0, 0.0)).b);
    float line = 0.82 + 0.18 * step(1.0, mod(floor(uv.y / pixel.y), 3.0));
    vec3 tint = vec3(0.35, 0.8, 1.0) * dot(split, LUMA) * 1.5;
    c = mix(c, mix(split, tint, 0.65) * line, hologram);
  }
  if (sharpen > 0.0) {
    vec3 around = texture(source, at + vec2(pixel.x, 0.0)).rgb + texture(source, at - vec2(pixel.x, 0.0)).rgb
                + texture(source, at + vec2(0.0, pixel.y)).rgb + texture(source, at - vec2(0.0, pixel.y)).rgb;
    c += (src.rgb - around * 0.25) * sharpen;
  }
  if (edges > 0.0) {
    vec2 e = pixel;
    float tl = lum(at - e), tr = lum(at + vec2(e.x, -e.y)), bl = lum(at + vec2(-e.x, e.y)), br = lum(at + e);
    float l = lum(at - vec2(e.x, 0.0)), r = lum(at + vec2(e.x, 0.0));
    float t = lum(at - vec2(0.0, e.y)), b = lum(at + vec2(0.0, e.y));
    vec2 g = vec2(tr + 2.0 * r + br - tl - 2.0 * l - bl, bl + 2.0 * b + br - tl - 2.0 * t - tr);
    c = mix(c, vec3(clamp(length(g), 0.0, 1.0)), edges);
  }
  c += texture(glow, at).rgb * bloom;
  if (embers > 0.0) {
    // Three layers of drifting sparks. Each cell of a grid holds at most one.
    float aspect = pixel.y / pixel.x;
    for (int i = 0; i < 3; i++) {
      float cells = 7.0 + 5.0 * float(i);
      vec2 p = vec2(uv.x * aspect, uv.y + seconds * (0.10 + 0.05 * float(i))) * cells;
      uvec3 cell = uvec3(uvec2(floor(p) + 64.0), uint(i));
      float rx = random(cell), ry = random(cell + 11u), life = random(cell + 23u);
      vec2 d = fract(p) - vec2(0.2 + 0.6 * rx + 0.12 * sin(seconds * 2.0 + rx * 6.283), 0.2 + 0.6 * ry);
      float spark = smoothstep(0.09, 0.0, length(d)) * step(0.55, life);
      float flicker = 0.6 + 0.4 * sin(seconds * (5.0 + 6.0 * life) + ry * 6.283);
      c += vec3(1.0, 0.45, 0.12) * spark * flicker * embers;
    }
  }
  if (vignette > 0.0) {
    vec2 d = (uv - 0.5) * vec2(1.0, 0.75);
    c *= 1.0 - vignette * smoothstep(0.15, 0.62, length(d));
  }
  if (grain > 0.0) {
    uvec3 at_pixel = uvec3(uvec2(uv / pixel), uint(frame));
    float n = random(at_pixel) + random(at_pixel + 101u) - 1.0;
    float mid = 1.0 - abs(dot(clamp(c, 0.0, 1.0), LUMA) * 2.0 - 1.0);
    c += n * grain * 0.25 * (0.35 + 0.65 * mid);
  }
  color = vec4(clamp(c, 0.0, 1.0), src.a);
}
