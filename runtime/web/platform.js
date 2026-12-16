// The browser side of input: keyboard, mouse (with pointer lock for aim), touch and gamepads,
// into the shared input state; and the pointer and canvas globals.
const PAD = ['PadA', 'PadB', 'PadX', 'PadY', 'PadLB', 'PadRB', 'PadLT', 'PadRT', 'PadBack', 'PadStart', 'PadL3', 'PadR3', 'PadUp', 'PadDown', 'PadLeft', 'PadRight']

export function attachInput(state, canvasEl, pointer, canvas, pointers = [pointer]) {
  // pointers: each finger on the glass, wherever it landed (a button's too), with how far it moved
  // since the last frame; games read them to aim by dragging from a held button. The mouse alone else.
  const fingers = new Map()
  const listFingers = () => { pointers.length = 0; if (fingers.size) pointers.push(...fingers.values()); else pointers.push(pointer) }
  // A phone's glass comes by touch events where there are any: each carries every finger on the glass,
  // so a lift the system lost or an id it reused mends itself at the next. Pointer events stand in elsewhere.
  const TOUCH = typeof TouchEvent !== 'undefined' && 'ontouchstart' in window
  const viaPointer = (e) => e.pointerType === 'touch' && !TOUCH
  addEventListener('pointerdown', (e) => {
    if (!viaPointer(e)) return
    // the first finger down: none other is on the glass, whatever lift the system never told
    if (e.isPrimary) { fingers.clear(); for (const [id, t] of touches) if (id !== e.pointerId) drop(id, t) }
    fingers.set(e.pointerId, { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0, down: true, touch: true })
    listFingers()
  }, true)
  addEventListener('pointermove', (e) => {
    if (!viaPointer(e)) return
    const f = fingers.get(e.pointerId)
    if (!f) return
    f.dx += e.clientX - f.x; f.dy += e.clientY - f.y; f.x = e.clientX; f.y = e.clientY
  }, true)
  const lift = (e) => { if (viaPointer(e) && fingers.delete(e.pointerId)) listFingers() }
  addEventListener('pointerup', lift, true)
  addEventListener('pointercancel', lift, true)

  const press = (code) => { if (!state.held.has(code)) { state.held.add(code); state.down.add(code) } }
  const release = (code) => { if (state.held.has(code)) { state.held.delete(code); state.up.add(code) } }
  addEventListener('keydown', (e) => { if (e.target.tagName === 'INPUT') return; press(e.code); if (['Tab', 'Space', 'ArrowUp', 'ArrowDown', 'F3'].includes(e.code)) e.preventDefault() })
  addEventListener('keyup', (e) => release(e.code))
  addEventListener('blur', () => { for (const c of [...state.held]) release(c) })

  const fromBox = (e) => e.target !== canvasEl && e.target.closest?.('[class^="pb"]')?.__thing?.press !== undefined
  addEventListener('pointerdown', (e) => {
    pointer.touch = e.pointerType === 'touch'
    if (fromBox(e)) return
    if (pointer.touch && TOUCH) return
    pointer.down = true
    pointer.buttons |= 1 << e.button
    // A thumb on the glass is not a mouse button: it walks (on the left, where the stick's ring is) or
    // looks (anywhere else). Buttons a phone needs are the game's own, drawn on the glass.
    if (pointer.touch) { land(e.pointerId, e.clientX, e.clientY); return }
    press('Mouse' + e.button)
    if (state.wantLock && document.pointerLockElement !== canvasEl) canvasEl.requestPointerLock?.()
  })
  const walker = () => [...touches.values()].some((t) => t.walk)
  const up = (e) => {
    if (e.pointerType === 'touch' && TOUCH) return
    pointer.buttons &= ~(1 << e.button)
    pointer.down = pointer.buttons !== 0 || touches.size > 1
    const t = touches.get(e.pointerId)
    if (t) { drop(e.pointerId, t); return }
    release('Mouse' + e.button)
  }
  addEventListener('pointerup', up)
  addEventListener('pointercancel', up)
  const touches = new Map()
  function drop(id, t) { if (t.walk) { state.move.x = state.move.y = 0; state.stick = null } touches.delete(id) }
  // a thumb lands off the buttons: it walks (the left half, while no other walks) or looks
  function land(id, x, y) {
    const walk = !walker() && x < innerWidth / 2
    touches.set(id, { x, y, x0: x, y0: y, walk })
    if (walk) { const s = Math.min(innerWidth, innerHeight), r = state.ring; state.stick = { by: id, dx: r ? x / s - r.x : 0, dy: r ? (innerHeight - y) / s - r.y : 0, tx: 0, ty: 0 } }
  }
  function slide(t, cx, cy) {
    if (t.walk) {
      // a whole throw is the ring's radius (the game's, in parts of the glass's short edge), else 60 px
      const s = Math.min(innerWidth, innerHeight), full = state.ring ? state.ring.r * s : 60
      let x = (cx - t.x0) / full, y = (t.y0 - cy) / full
      const n = Math.hypot(x, y); if (n > 1) { x /= n; y /= n }
      state.move.x = x; state.move.y = y
      if (state.stick) { state.stick.tx = (cx - t.x0) / s; state.stick.ty = (t.y0 - cy) / s }
    } else { state.look.dx += (cx - t.x) * 1.4; state.look.dy += (cy - t.y) * 1.4 }
    t.x = cx; t.y = cy
  }
  if (TOUCH) {
    const onButton = (el) => el?.closest?.('[class^="pb"]')?.__thing?.press !== undefined
    // what is on the glass now, from the event's own list: anything else lifted, whatever was lost
    const mend = (e) => {
      const live = new Set([...e.touches].map((t) => t.identifier))
      for (const [id, t] of touches) if (!live.has(id)) drop(id, t)
      let gone = false
      for (const id of fingers.keys()) if (!live.has(id)) { fingers.delete(id); gone = true }
      if (gone) listFingers()
      pointer.down = touches.size > 0
    }
    addEventListener('touchstart', (e) => {
      pointer.touch = true
      mend(e)
      for (const c of e.changedTouches) {
        const id = c.identifier
        pointer.x = c.clientX; pointer.y = c.clientY
        fingers.set(id, { id, x: c.clientX, y: c.clientY, dx: 0, dy: 0, down: true, touch: true })
        if (touches.has(id)) drop(id, touches.get(id))
        if (!onButton(c.target) && c.target?.tagName !== 'INPUT') land(id, c.clientX, c.clientY)
        hear(c.target)
      }
      listFingers(); pointer.down = touches.size > 0
    }, { capture: true, passive: true })
    const move = (e) => {
      for (const c of e.changedTouches) {
        const id = c.identifier
        pointer.x = c.clientX; pointer.y = c.clientY
        const f = fingers.get(id)
        if (f) { f.dx += c.clientX - f.x; f.dy += c.clientY - f.y; f.x = c.clientX; f.y = c.clientY }
        const t = touches.get(id)
        if (t) slide(t, c.clientX, c.clientY)
      }
      mend(e)
    }
    addEventListener('touchmove', move, { capture: true, passive: true })
    // a touch's events go to where it landed: a box the game took away meanwhile is out of the page,
    // so its moves and its lift are heard there too
    const heard = new WeakSet()
    function hear(el) {
      if (!el?.addEventListener || el === window || heard.has(el)) return
      heard.add(el)
      el.addEventListener('touchmove', (e) => { if (!el.isConnected) move(e) }, { passive: true })
      el.addEventListener('touchend', (e) => { if (!el.isConnected) mend(e) }, { passive: true })
      el.addEventListener('touchcancel', (e) => { if (!el.isConnected) mend(e) }, { passive: true })
    }
    const end = (e) => mend(e)
    addEventListener('touchend', end, { capture: true, passive: true })
    addEventListener('touchcancel', end, { capture: true, passive: true })
  }
  // the app sent away (a call, the home bar): every finger is off the glass
  const lost = () => { fingers.clear(); listFingers(); for (const [id, t] of touches) drop(id, t); pointer.down = false; pointer.buttons = 0 }
  addEventListener('blur', lost)
  document.addEventListener('visibilitychange', () => { if (document.hidden) lost() })
  addEventListener('pointermove', (e) => {
    pointer.x = e.clientX; pointer.y = e.clientY
    if (e.pointerType === 'touch' && TOUCH) return
    const t = touches.get(e.pointerId)
    if (t) { slide(t, e.clientX, e.clientY); return }
    pointer.dx += e.movementX; pointer.dy += e.movementY
    if (document.pointerLockElement === canvasEl) { state.look.dx += e.movementX; state.look.dy += e.movementY }
  })
  addEventListener('wheel', (e) => { pointer.wheel += e.deltaY > 0 ? -100 : 100 }, { passive: true })
  addEventListener('contextmenu', (e) => e.preventDefault())
  document.addEventListener('pointerlockchange', () => { state.locked = document.pointerLockElement === canvasEl })

  const resize = () => {
    canvas.width = innerWidth; canvas.height = innerHeight
    const cs = getComputedStyle(document.documentElement)
    const inset = (n) => parseFloat(cs.getPropertyValue('--sa-' + n)) || 0
    canvas.safeArea = [inset('l'), inset('t'), innerWidth - inset('l') - inset('r'), innerHeight - inset('t') - inset('b')]
  }
  addEventListener('resize', resize)
  resize()

  return {
    // Each frame: gamepads, as Pad codes and sticks.
    poll() {
      const pads = navigator.getGamepads?.() || []
      pads.forEach((g, i) => {
        if (!g) return
        const prefix = i === 0 ? 'Pad' : `Pad${i + 1}`
        PAD.forEach((name, b) => { const on = g.buttons[b]?.pressed; const code = prefix + name.slice(3); on ? press(code) : release(code) })
        if (i === 0) {
          const dz = (v) => (Math.abs(v) < 0.15 ? 0 : v)
          state.pad.lx = dz(g.axes[0] || 0); state.pad.ly = dz(g.axes[1] || 0); state.pad.rx = dz(g.axes[2] || 0); state.pad.ry = dz(g.axes[3] || 0)
          state.padOnly = g.buttons.some((b) => b.pressed)
        }
      })
    },
    // a finger's move is the game's once: a step reads it, the next starts from nothing
    afterStep() { for (const f of fingers.values()) f.dx = f.dy = 0 },
    endFrame() { pointer.dx = pointer.dy = 0; pointer.wheel = 0 },
  }
}
