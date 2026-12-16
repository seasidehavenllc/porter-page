// lib/mesh, the porter's own: build(m, draw) hands draw the renderer's builder g; material() is a
// lit material for meshes built with g. Vertex attributes match the builder's 20-float vertex.
export const attributes = { normal: 'float32x3', color: 'float32x4', emissive: 'float32x4', material: 'float32x4', uv: 'float32x2' }

export function build(m, draw) { if (m?.builder) draw(m.builder) }

export function material(surfaces, textures) {
  const tex = textures && typeof textures === 'object' && Object.keys(textures).length
  return `
struct VertexOutput { at: vec3f, normal: vec3f, color: vec4f, emissive: vec3f, material: vec4f, uv: vec2f }
fn vertex(v: VertexInput, k: Thing) -> VertexOutput {
  var c: VertexOutput;
  c.at = afloat(toWorld(v.at, k), k);
  c.normal = worldNormal(v.normal.xyz, k);
  c.color = vec4f(select(srgbIn_(v.color.rgb), tint(k), v.material.z > .5), v.color.a);
  c.emissive = v.emissive.rgb; c.material = v.material; c.uv = v.uv;
  return c;
}
fn fragment(c: VertexOutput) -> Painted_ {
  var color = c.color.rgb; var normal = faceView_(c.normal, c.at); var roughness = c.material.x; var metalness = c.material.y;
  return Painted_(color, c.at, normal, roughness, metalness, c.emissive, c.color.a, true);
}
${tex ? `fn keep(c: VertexOutput) -> bool {
  let raw_ = 0u;
  return meshTexel_(raw_, c.uv).a >= 0.5;
}` : ''}`
}
