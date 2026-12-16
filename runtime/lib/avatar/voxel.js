// lib/avatar/voxel, the porter's own: people drawn as voxels on a skeleton. Each vertex sits in
// its bone's frame; the shader places it with boneAt and boneTurn, which the renderer fills each
// frame from lib/motion's poses.
import { doll, toned } from './doll.js'
import { drawn } from './net.js'
import { read } from './person.js'

export const CUBE = 0.04
export const attributes = { normal: 'float32x3', color: 'float32x4', what: 'float32x4' }

// the default way to make a person's cubes
export function form(who, make) { for (const G of doll(who, make, CUBE)) make.cubes(toned(G)) }

export function mesh(m, lod, t) {
  const text = t?.avatar?.drawn
  if (!text) return
  drawn(m, read(text), { form }, 2)
}

export const shader = `
struct VertexOutput { at: vec3f, normal: vec3f, color: vec4f, what: vec4f }
fn vertex(v: VertexInput, k: Thing) -> VertexOutput {
  var c: VertexOutput;
  let b = u32(v.what.x + .5);
  let q = boneTurnWorld_(k, b);
  c.at = boneAt(k, b) + motionTurns(q, v.at * boneBox_(k));
  c.normal = motionTurns(q, v.normal.xyz);
  c.color = v.color; c.what = v.what;
  return c;
}
fn avatarKept(part: f32, pixel: vec2f) -> bool { return true; }
fn keep(c: VertexOutput) -> bool {
  return avatarKept(c.what.y, c.pixel.xy);
}
fn fragment(c: VertexOutput) -> Painted_ {
  return Painted_(srgbIn_(c.color.rgb), c.at, faceView_(c.normal, c.at), .86, 0., vec3f(), 1., true);
}`
