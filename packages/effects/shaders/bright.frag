// What bloom spreads: only the light above a threshold.
uniform sampler2D source;
uniform float threshold;
void main() {
  vec4 c = texture(source, uv);
  float l = dot(c.rgb, LUMA);
  color = vec4(c.rgb * smoothstep(threshold, min(1.0, threshold + 0.2), l) * c.a, 1.0);
}
