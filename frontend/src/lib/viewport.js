// The board has its own coordinates ("world" units), the same on every
// device. Each screen shows a view of it:
//   screen = world * scale + offset
// so a drawing made on a laptop can be zoomed out to fit on a phone.
// Boards saved before zooming existed used screen pixels; those simply become
// world units, so they look exactly as before at 100%.

import { isSelectable, strokeBounds } from './selection.js';

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 4;
export const DEFAULT_VIEW = { scale: 1, x: 0, y: 0 };

export const clampScale = (s) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));

export const toWorld = (view, sx, sy) => [(sx - view.x) / view.scale, (sy - view.y) / view.scale];
export const toScreen = (view, wx, wy) => [wx * view.scale + view.x, wy * view.scale + view.y];

// Zoom to `scale` keeping the board point under (sx, sy) where it is.
export function zoomAt(view, sx, sy, scale) {
  const s = clampScale(scale);
  const [wx, wy] = toWorld(view, sx, sy);
  return { scale: s, x: sx - wx * s, y: sy - wy * s };
}

// Box around everything visible on the board (eraser marks don't count).
export function contentBounds(strokes) {
  let box = null;
  for (const stroke of strokes) {
    if (!isSelectable(stroke)) continue;
    const b = strokeBounds(stroke);
    box = box
      ? { minX: Math.min(box.minX, b.minX), minY: Math.min(box.minY, b.minY), maxX: Math.max(box.maxX, b.maxX), maxY: Math.max(box.maxY, b.maxY) }
      : b;
  }
  return box;
}

// The part of the screen not covered by the top bar and the dock.
// insets: { top, right, bottom, left } in screen pixels.
function visibleArea(screen, insets, padding) {
  return {
    left: insets.left + padding,
    top: insets.top + padding,
    width: Math.max(1, screen.width - insets.left - insets.right - padding * 2),
    height: Math.max(1, screen.height - insets.top - insets.bottom - padding * 2),
  };
}

// The view that shows the whole drawing in the visible area, centred.
// `maxScale` stops a small drawing from being blown up.
export function fitView(bounds, screen, insets, { padding = 24, maxScale = 1 } = {}) {
  if (!bounds) return DEFAULT_VIEW;
  const area = visibleArea(screen, insets, padding);
  const w = Math.max(1, bounds.maxX - bounds.minX);
  const h = Math.max(1, bounds.maxY - bounds.minY);
  const scale = clampScale(Math.min(area.width / w, area.height / h, maxScale));
  return {
    scale,
    x: area.left + (area.width - w * scale) / 2 - bounds.minX * scale,
    y: area.top + (area.height - h * scale) / 2 - bounds.minY * scale,
  };
}

// Is the whole drawing inside the visible area at this view?
export function boundsVisible(bounds, view, screen, insets) {
  if (!bounds) return true;
  const area = visibleArea(screen, insets, 0);
  const [x0, y0] = toScreen(view, bounds.minX, bounds.minY);
  const [x1, y1] = toScreen(view, bounds.maxX, bounds.maxY);
  return x0 >= area.left && y0 >= area.top && x1 <= area.left + area.width && y1 <= area.top + area.height;
}
