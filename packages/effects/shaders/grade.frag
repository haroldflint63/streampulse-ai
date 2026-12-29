// Green screen, then colour. Alpha leaves here as the matte.
uniform sampler2D source;
uniform sampler3D lut;
uniform float lut_size;
uniform float lut_amount;
uniform float key_on;
uniform vec3 key_color;
uniform float key_tolerance;
uniform float key_softness;
uniform float key_spill;
uniform float key_view;   // 1 shows the matte itself
uniform float exposure;   // stops
uniform float contrast;
uniform float saturation;
uniform float temperature;
uniform float gain_r;
uniform float gain_g;
uniform float gain_b;
uniform float lift;
uniform float gamma;
vec2 chroma(vec3 c) {
  float y = dot(c, vec3(0.299, 0.587, 0.114));
  return vec2((c.b - y) * 0.564, (c.r - y) * 0.713);
}
void main() {
  vec4 src = texture(source, uv);
  vec3 c = src.rgb;
  float a = src.a;
  if (key_on > 0.5) {
    vec2 k = chroma(key_color);
    float d = distance(chroma(c), k);
    float matte = smoothstep(key_tolerance, key_tolerance + max(key_softness, 0.001), d);
    // Light bounced off the screen onto the subject: hold the key's strongest channel to the
    // average of the others.
    if (key_color.g >= key_color.r && key_color.g >= key_color.b) {
      c.g = mix(c.g, min(c.g, (c.r + c.b) * 0.5), key_spill);
    } else if (key_color.b >= key_color.r) {
      c.b = mix(c.b, min(c.b, (c.r + c.g) * 0.5), key_spill);
    }
    a *= matte;
    if (key_view > 0.5) { color = vec4(vec3(matte), 1.0); return; }
  }
  vec3 warm = vec3(1.0 + 0.2 * temperature, 1.0, 1.0 - 0.2 * temperature);
  c = to_display(to_linear(c) * exp2(exposure) * warm * vec3(gain_r, gain_g, gain_b));
  c = (c - 0.5) * contrast + 0.5 + lift * (1.0 - c);
  c = pow(clamp(c, 0.0, 1.0), vec3(1.0 / gamma));
  c = clamp(mix(vec3(dot(c, LUMA)), c, saturation), 0.0, 1.0);
  if (lut_amount > 0.0) {
    vec3 at = (c * (lut_size - 1.0) + 0.5) / lut_size;
    c = mix(c, texture(lut, at).rgb, lut_amount);
  }
  color = vec4(c, a);
}
