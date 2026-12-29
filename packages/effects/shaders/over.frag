// Lays one picture over another.
uniform sampler2D below;
uniform sampler2D above;
uniform float opacity;
void main() {
  vec4 b = texture(below, uv);
  vec4 a = texture(above, uv);
  float k = a.a * opacity;
  color = vec4(mix(b.rgb, a.rgb, k), max(b.a, k));
}
