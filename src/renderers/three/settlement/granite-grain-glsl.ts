/**
 * Granite ware grain (owner 2026-12-02): dense, interlocking crystals from a domain-warped Voronoi field, so pink
 * and salmon feldspar, grey translucent quartz and black biotite flecks (clustered, of varying size) lock together
 * like real granite instead of printed dots. Tonal mottling at two scales keeps the texture's luminance; the vertex
 * tone of the block geometry lightens its break faces. Minimal keeps the palette and pattern with one grain field.
 */
export const GRANITE_GRAIN_FUNCTIONS = `
vec2 graniteHash2(vec2 p) {
  return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453);
}
float graniteNoise(vec2 p) {
  vec2 cell = floor(p), local = fract(p), blend = local * local * (3.0 - 2.0 * local);
  float a = graniteHash2(cell).x, b = graniteHash2(cell + vec2(1.0, 0.0)).x;
  float c = graniteHash2(cell + vec2(0.0, 1.0)).x, d = graniteHash2(cell + vec2(1.0)).x;
  return mix(mix(a, b, blend.x), mix(c, d, blend.x), blend.y);
}
// x: the nearest crystal's random id; y: distance to the crystal border (second minus first distance).
vec2 graniteCrystal(vec2 p) {
  vec2 cell = floor(p), local = fract(p), nearestCell = cell;
  float nearest = 8.0, second = 8.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 offset = vec2(float(x), float(y));
    vec2 delta = offset + .1 + .8 * graniteHash2(cell + offset) - local;
    float gap = dot(delta, delta);
    if (gap < nearest) { second = nearest; nearest = gap; nearestCell = cell + offset; }
    else if (gap < second) second = gap;
  }
  return vec2(fract(sin(dot(nearestCell, vec2(41.3, 289.1))) * 43758.5453), sqrt(second) - sqrt(nearest));
}
`;

export const graniteGrainBody = (detailed: boolean) => `
  float textureShade = dot(diffuseColor.rgb, vec3(.333)) / max(dot(diffuse, vec3(.333)), .001);
  textureShade = mix(1.0, clamp(textureShade, .7, 1.3), .5);
  vec2 grainUv = vMapUv * ${detailed ? "21.0" : "15.0"};
  grainUv += (vec2(graniteNoise(vMapUv * 6.0), graniteNoise(vMapUv * 6.0 + 17.3)) - .5) * .9;
  vec2 crystal = graniteCrystal(grainUv);
  float tone = fract(crystal.x * 7.31);
  vec3 feldspar = mix(vec3(.72, .33, .24), vec3(.84, .48, .38), tone);
  vec3 quartz = mix(vec3(.31, .31, .34), vec3(.45, .44, .46), tone);
  vec3 mineral = mix(feldspar, quartz, step(.7, crystal.x));
  float cluster = smoothstep(.42, .78, graniteNoise(vMapUv * 8.0 + 3.1));
  ${detailed ? `
  vec2 fleck = graniteCrystal(grainUv * 2.4 + 5.7);
  float biotite = step(.95 - cluster * .17, fleck.x) * smoothstep(.0, .06, fleck.y);
  biotite = max(biotite, step(.965, crystal.x));` : `
  float biotite = step(.94 - cluster * .08, crystal.x);`}
  mineral = mix(mineral, vec3(.03, .03, .035), biotite);
  mineral *= mix(.8, 1.0, smoothstep(.0, .05, crystal.y));
  float mottle = .9 + .12 * graniteNoise(vMapUv * 3.7) + .07 * graniteNoise(vMapUv * 12.5);
  diffuseColor.rgb = mineral * textureShade * mottle;`;
