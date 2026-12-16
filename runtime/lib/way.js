// lib/way: a path between two points. Until a navigation layer exists: the straight line.
export function way(from, to) { return globalThis.__porter?.way?.(from, to) ?? [to] }
