// Boxes: things with style or text, laid out and drawn as CSS does (spawn ref, "boxes").
// Each becomes a page element over the game's canvas; `press` and `scroll` report back.
import { world, having } from '../things.js'

export function createBoxes(root) {
  const els = new Map() // thing -> { el, styleEl, css, text, cls }
  const sheet = document.createElement('style')
  document.head.appendChild(sheet)
  const events = [] // [thing, 'down'|'up']
  // A button whose lift went astray (it hid, or the system took the touch) lets go when nothing
  // can be holding it: the first finger lands elsewhere, or the app is sent away.
  const letGo = () => { for (const t of having('press')) if (t.press.held) events.push([t, 'up']) }
  addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch' && e.isPrimary && !('ontouchstart' in window)) letGo() }, true)
  addEventListener('blur', letGo)
  // By touch where there are touch events: a button is held exactly while the finger that pressed it is
  // on the glass, by the event's own list of fingers, which mends a lift the system lost.
  const TOUCH = typeof TouchEvent !== 'undefined' && 'ontouchstart' in window
  const holding = new Map() // touch identifier -> thing
  if (TOUCH) {
    const mend = (e) => {
      const live = new Set([...e.touches].map((t) => t.identifier))
      for (const [id, t] of holding) if (!live.has(id)) { holding.delete(id); events.push([t, 'up']) }
    }
    addEventListener('touchstart', (e) => {
      mend(e)
      for (const c of e.changedTouches) {
        const t = c.target?.closest?.('[class^="pb"]')?.__thing
        if (t && t.press !== undefined) { holding.set(c.identifier, t); events.push([t, 'down']); hear(c.target) }
      }
    }, { capture: true, passive: true })
    // a touch's events go to where it landed; a button the game remade meanwhile is out of the page,
    // so its lift is heard there too
    const heard = new WeakSet()
    const hear = (el) => { if (heard.has(el)) return; heard.add(el); el.addEventListener('touchend', mend, { passive: true }); el.addEventListener('touchcancel', mend, { passive: true }) }
    addEventListener('touchend', mend, { capture: true, passive: true })
    addEventListener('touchcancel', mend, { capture: true, passive: true })
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) letGo() })

  function make(t) {
    const el = document.createElement('div')
    const styleEl = document.createElement('style')
    document.head.appendChild(styleEl)
    const id = 'pb' + t.__id
    el.className = id
    el.__thing = t
    const byTouch = (e) => TOUCH && e.pointerType === 'touch'
    el.addEventListener('pointerdown', (e) => { if (t.press !== undefined) { e.stopPropagation(); if (byTouch(e)) return; events.push([t, 'down']); el.setPointerCapture?.(e.pointerId) } })
    el.addEventListener('pointerup', (e) => { if (t.press !== undefined) { e.stopPropagation(); if (!byTouch(e)) events.push([t, 'up']) } })
    el.addEventListener('pointercancel', (e) => { if (t.press !== undefined && !byTouch(e)) events.push([t, 'up']) })
    el.addEventListener('scroll', () => { if (t.scroll) { t.scroll.x = el.scrollLeft; t.scroll.y = el.scrollTop; t.scroll.end = el.scrollHeight - el.clientHeight } })
    const rec = { el, styleEl, id, css: null, text: null, cls: null, at: null }
    els.set(t, rec)
    return rec
  }

  // A style is declarations with nested rules (&:hover, .a > .b, @media) the browser nests itself;
  // @keyframes can't nest, so they move to the top.
  // fonts named by file: "cdn/....ttf" or a file of the game, loaded once for every box
  const fonts = new Set()
  function loadFonts(style) {
    for (const m of style.matchAll(/font(?:-family)?\s*:[^;{}]*?["']([^"']+\.(?:ttf|otf|woff2?))["']/g)) {
      const f = m[1]
      if (fonts.has(f)) continue
      fonts.add(f)
      const el = document.createElement('style')
      el.textContent = `@font-face{font-family:${JSON.stringify(f)};src:url(${JSON.stringify(f)});font-display:block}`
      document.head.appendChild(el)
    }
  }
  function compile(id, style) {
    loadFonts(style)
    const keyframes = []
    let body = ''
    let i = 0
    while (i < style.length) {
      const k = style.indexOf('@keyframes', i)
      if (k < 0) { body += style.slice(i); break }
      body += style.slice(i, k)
      let depth = 0, j = style.indexOf('{', k)
      for (; j < style.length; j++) { if (style[j] === '{') depth++; else if (style[j] === '}' && --depth === 0) break }
      keyframes.push(style.slice(k, j + 1))
      i = j + 1
    }
    return `${keyframes.join('\n')}\n.${id}{box-sizing:border-box;color:white;${body}}`
  }

  function isBox(t) {
    if (t.style === undefined && t.text === undefined) return false
    const a = t.at
    if (a && a.space !== 0) return false // stands in a place: the renderer draws it
    if (t.style === undefined && !a) return false // text alone beside a property is data
    return true
  }

  function sync(t, rec) {
    const style = String(t.style ?? '')
    if (style !== rec.css) { rec.css = style; rec.styleEl.textContent = compile(rec.id, style) }
    const cls = t.class ? `${rec.id} ${t.class}` : rec.id
    if (cls !== rec.cls) { rec.cls = cls; rec.el.className = cls }
    const kids = Array.isArray(t.children) ? t.children : []
    const text = t.text == null ? '' : String(t.text)
    if (text !== rec.text || kids.length) {
      rec.text = text
      // Text first, then the children (things or plain box descriptions).
      const nodes = text ? [document.createTextNode(text)] : []
      for (const c of kids) {
        if (c && c.__raw) { const r = els.get(c) || make(c); sync(c, r); nodes.push(r.el); r.child = true }
        else if (c && typeof c === 'object') nodes.push(plainBox(c))
      }
      if (nodes.length !== rec.el.childNodes.length || nodes.some((n, i) => n !== rec.el.childNodes[i] && !(n.nodeType === 3 && rec.el.childNodes[i]?.nodeType === 3 && rec.el.childNodes[i].data === n.data))) rec.el.replaceChildren(...nodes)
    }
    const a = t.at
    const at = a ? `${a.x},${a.y}` : ''
    if (at !== rec.at) { rec.at = at; if (a) { rec.el.style.position = 'absolute'; rec.el.style.left = a.x + 'px'; rec.el.style.top = a.y + 'px' } }
  }

  function plainBox(d) {
    const el = document.createElement('div')
    if (d.style) el.setAttribute('style', String(d.style).replace(/&[^{]*\{[^}]*\}/g, ''))
    if (d.class) el.className = d.class
    if (d.text != null) el.textContent = String(d.text)
    for (const c of d.children || []) el.appendChild(plainBox(c))
    return el
  }

  return {
    // Before a step: presses since the last one.
    beforeStep() {
      for (const t of having('press')) { t.press.pressed = false; t.press.released = false }
      for (const [t, kind] of events.splice(0)) {
        if (!t.__alive || t.press === undefined) continue
        if (kind === 'down') { t.press.pressed = true; t.press.held = true } else { t.press.released = true; t.press.held = false }
      }
    },
    // Each frame: elements for boxes, in the order they were made.
    draw() {
      const live = new Set()
      for (const name of ['style', 'text']) for (const t of having(name)) if (!live.has(t) && isBox(t)) live.add(t)
      for (const [t, rec] of els) if (!live.has(t) || !t.__alive) { rec.el.remove(); rec.styleEl.remove(); els.delete(t) }
      const order = [...live].sort((a, b) => a.__id - b.__id)
      for (const t of order) {
        const rec = els.get(t) || make(t)
        rec.child = false
      }
      for (const t of order) sync(t, els.get(t))
      for (const t of order) { const rec = els.get(t); if (!rec.child && rec.el.parentNode !== root) root.appendChild(rec.el) }
    },
    count: () => els.size,
  }
}
