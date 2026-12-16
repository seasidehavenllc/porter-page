// Input fields ("button", "stick", "aim") on this player's things and on this device's own
// (local) things, written each step from what the platform saw. The platform fills `state`:
//   held: Set of codes held now (KeyboardEvent codes, Mouse0-4, PadA ... PadRight, Pad2A ...)
//   down / up: Sets of codes pressed / let go since the last step
//   look: { dx, dy } pixels the view moved (mouse while locked, a thumb on the right of the glass)
//   move: { x, y } a thumb stick or gamepad left stick, -1..1, y forward
//   pads: { lx, ly, rx, ry } gamepad sticks
import { world, having, INPUT_TYPES } from './things.js'

export function createInputState() {
  return { held: new Set(), down: new Set(), up: new Set(), look: { dx: 0, dy: 0 }, move: { x: 0, y: 0 }, pad: { lx: 0, ly: 0, rx: 0, ry: 0 }, locked: false,
    endStep() { this.down.clear(); this.up.clear(); this.look.dx = this.look.dy = 0 } }
}

const list = (b) => (b == null ? [] : Array.isArray(b) ? b : [b])
const STICK = [['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight'], ['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp']]
const NAMES = { Mouse0: 'CLICK', Mouse2: 'RIGHT CLICK', Space: 'SPACE', Escape: 'ESC', ShiftLeft: 'SHIFT', ControlLeft: 'CTRL', Enter: 'ENTER', Backspace: 'BACKSPACE' }
const label = (code) => NAMES[code] || code.replace(/^Key|^Digit/, '').replace(/^Pad/, '').toUpperCase()

export function applyInput(state, me, dt) {
  for (const [name, def] of world.defs) {
    const schema = def.schema
    if (!schema || typeof schema !== 'object') continue
    const fields = Object.entries(schema).filter(([, type]) => INPUT_TYPES.has(type))
    if (!fields.length) continue
    for (const t of having(name)) {
      if (!def.local && t.player !== me) continue
      const p = t[name]
      for (const [field, type] of fields) {
        const v = p[field]
        if (!v) continue
        const binds = list(def.starts?.[field])
        if (type === 'button') {
          const pad = state.padOnly
          const any = (set) => binds.some((b) => set.has(b))
          const held = any(state.held)
          v.pressed = any(state.down)
          v.released = any(state.up)
          v.held = held
          v.time = held ? v.time + dt : 0
          if (binds.length) v.label = label(binds.find((b) => pad ? b.startsWith('Pad') : !b.startsWith('Pad')) || binds[0])
        } else if (type === 'stick') {
          const keys = binds.length === 4 ? binds.map((b) => list(b)) : STICK
          const k = (i) => (keys[i].some((c) => state.held.has(c)) ? 1 : 0)
          let right = k(1) - k(0) + state.move.x + state.pad.lx
          let forward = k(3) - k(2) + state.move.y - state.pad.ly
          const len = Math.hypot(right, forward)
          if (len > 1) { right /= len; forward /= len }
          v.right = right
          v.forward = forward
        } else if (type === 'aim') {
          // Radians per pixel at sensitivity 3, close to a common shooter feel.
          const k = 0.0007 * (v.sensitivity ?? 3) / 3 * 3
          if (v.locked !== false) {
            v.turn -= (state.look.dx + state.pad.rx * 600 * dt) * k
            v.tilt -= (state.look.dy + state.pad.ry * 400 * dt) * k
          }
        }
      }
    }
  }
}
