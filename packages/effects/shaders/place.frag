// Puts one picture into the frame: fitted, moved, scaled and turned.
uniform sampler2D source;
uniform vec2 source_size;
uniform vec2 frame_size;
uniform vec4 crop;      // left, top, right, bottom, as shares of the source
uniform vec2 position;  // of its centre, 0 to 1
uniform float scale;
uniform float angle;    // radians
uniform float cover;    // 0 shows all of it, 1 fills the frame
void main() {
  vec2 kept = source_size * (crop.zw - crop.xy);
  vec2 fit = frame_size / kept;
  float k = mix(min(fit.x, fit.y), max(fit.x, fit.y), cover) * scale;
  vec2 d = (uv - position) * frame_size;
  float s = sin(-angle), c = cos(-angle);
  vec2 p = vec2(c * d.x - s * d.y, s * d.x + c * d.y) / (kept * k) + 0.5;
  vec2 q = crop.xy + p * (crop.zw - crop.xy);
  float inside = step(0.0, p.x) * step(p.x, 1.0) * step(0.0, p.y) * step(p.y, 1.0);
  color = texture(source, q) * inside;
}
