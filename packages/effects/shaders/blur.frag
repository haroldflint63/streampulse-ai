// One direction of a Gaussian blur. Run twice. Weighted by alpha, so keyed edges keep their colour.
uniform sampler2D source;
uniform vec2 direction;   // one pixel, as a share of the picture
uniform float sigma;      // pixels
void main() {
  int reach = int(min(ceil(sigma * 3.0), 48.0));
  vec4 sum = vec4(0.0);
  float total = 0.0;
  for (int i = -48; i <= 48; i++) {
    if (i < -reach || i > reach) continue;
    float w = exp(-0.5 * float(i * i) / max(sigma * sigma, 0.0001));
    vec4 s = texture(source, uv + direction * float(i));
    sum += vec4(s.rgb * s.a, s.a) * w;
    total += w;
  }
  color = vec4(sum.rgb / max(sum.a, 0.0001), sum.a / total);
}
