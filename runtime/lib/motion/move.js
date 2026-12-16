// lib/motion/move: a thing that has it goes where it wants (x, y, z: m/s, y up) over the land and
// what stops a ray; vy is m/s up. Our mover is in runtime/physics.js.
import { moveThing } from '../../physics.js'
export const schema = { x: 'f32', y: 'f32', z: 'f32', vy: 'f32', step: 'f32', wings: 'f32', hands: 'bool', airborne: 'bool', swims: 'bool', climbs: 'bool', stands: 'bool', bx: 'f32', bz: 'f32', fx: 'f32', fz: 'f32', gx: 'f32', gy: 'f32', gz: 'f32', lip: 'i32', wall: 'f32', skew: 'f32' }
export const local = ['x', 'y', 'z', 'vy', 'fx', 'fz', 'gx', 'gy', 'gz']
export function move(t, dt) { moveThing(t, dt) }
export function rate(t, dt) { moveThing(t, dt) }
