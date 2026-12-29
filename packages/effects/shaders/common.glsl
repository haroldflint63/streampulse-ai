// Shared by every pass. Each file is compiled twice: as GLSL ES 3.00 in the browser, and as desktop
// GLSL 3.30 in the renderer. v = 0 is always the top of the picture.
in vec2 uv;
out vec4 color;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
vec3 to_linear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
vec3 to_display(vec3 c) {
  c = max(c, vec3(0.0));
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
// Whole-number hash. Float tricks like fract(sin(x)) differ between graphics cards; this does not.
uint hash(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v.x ^ v.y ^ v.z;
}
float random(uvec3 v) { return float(hash(v) >> 8u) / 16777215.0; }
