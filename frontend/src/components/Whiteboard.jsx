import { useEffect, useMemo, useRef, useState } from 'react';
import { LASER_COLOR } from '../lib/laser';
import { drawNameTag } from '../lib/nameTag';
import {
  pointInBox,
  selectionBounds,
  strokesInRect,
  strokesTouchedAlong,
  topStrokeAt,
  translateStroke,
} from '../lib/selection';
import { createStroke, createStrokeId, drawStroke } from '../lib/strokes';
import {
  DEFAULT_VIEW,
  boundsVisible,
  clampScale,
  contentBounds,
  fitView,
  toScreen,
  toWorld,
  zoomAt,
} from '../lib/viewport';
import { FitIcon, MinusIcon, PlusIcon, TrashIcon } from './icons.jsx';

// Ignore tiny movements (in screen pixels) so strokes stay small.
const MIN_POINT_DISTANCE = 1.5;
// Send the line-in-progress to others this often while drawing.
const PROGRESS_INTERVAL_MS = 50;
// Very long scribbles are split into several strokes so each message stays
// well under API Gateway's 32 KB frame size.
const MAX_POINTS_PER_STROKE = 1000;
// How long someone's name tag stays after their line is finished
// (fully visible for the first half, then fading out).
const TAG_LINGER_MS = 1200;
// Select tool look (sizes in screen pixels).
const SELECTION_COLOR = '#6366f1';
const SELECTION_FILL = 'rgba(99, 102, 241, 0.06)';
const SELECTION_PADDING = 6;
// Clicking within this many screen pixels of a line counts as clicking it.
const CLICK_TOLERANCE = 6;
// A drag shorter than this (screen pixels) is a click, not a move or a box.
const DRAG_THRESHOLD = 3;
// Smallest on-screen reach of the stroke eraser (it grows with the size slider).
const STROKE_ERASER_MIN_RADIUS = 8;
// Zoom steps for the +/- buttons and keys, and the dot grid spacing.
const ZOOM_STEP = 1.25;
const GRID_SPACING = 22;

const dpr = () => window.devicePixelRatio || 1;
const round1 = (n) => Math.round(n * 10) / 10;

// The canvas uses the screen's real pixel density so lines stay sharp.
function setupCanvas(canvas, width, height) {
  canvas.width = Math.round(width * dpr());
  canvas.height = Math.round(height * dpr());
}

function clearCanvas(ctx) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
}

// Board coordinates -> this canvas.
function applyView(ctx, view) {
  const d = dpr();
  ctx.setTransform(d * view.scale, 0, 0, d * view.scale, d * view.x, d * view.y);
}

// Plain screen pixels (for name tags).
function applyScreen(ctx) {
  const d = dpr();
  ctx.setTransform(d, 0, 0, d, 0, 0);
}

// `preview` is for the live layer: eraser strokes show as a soft trail there,
// because there is no ink on that layer for them to cut away.
function redraw(canvas, view, strokes, { preview = false, theme } = {}) {
  const ctx = canvas.getContext('2d');
  clearCanvas(ctx);
  applyView(ctx, view);
  for (const stroke of strokes) drawStroke(ctx, stroke, { preview, theme });
}

// Position of a pointer event on the board, in screen pixels.
function screenPoint(event, canvas) {
  const rect = canvas.getBoundingClientRect();
  return [event.clientX - rect.left, event.clientY - rect.top];
}

// The parts of the screen covered by the top bar and the dock, so "fit"
// centres the drawing in the space that is actually visible.
function measureInsets(container) {
  const rect = container.getBoundingClientRect();
  const top = document.querySelector('.topbar')?.getBoundingClientRect().bottom;
  const dock = document.querySelector('.dock')?.getBoundingClientRect().top;
  return {
    top: top ? Math.max(0, top - rect.top) : 0,
    bottom: dock ? Math.max(0, rect.bottom - dock) : 0,
    left: 0,
    right: 0,
  };
}

// Three stacked canvases:
//  - base:  every finished stroke
//  - laser: fading laser-pointer trails (animated only while one is visible)
//  - live:  lines being drawn right now, yours and other people's; also
//           receives the pointer events
// All of them draw through the current view (zoom + position).
export default function Whiteboard({
  strokes,
  remoteLive,
  laser,
  theme = 'light',
  myName = '',
  tool,
  color,
  size,
  onStrokeProgress,
  onStrokeComplete,
  // Select tool
  selectedIds = [],
  onSelect,
  onMoveSelection,
  onDeleteSelection,
  // Stroke eraser: called once per swipe with every line it touched.
  onEraseStrokes,
}) {
  const themeRef = useRef(theme);
  const containerRef = useRef(null);
  const baseRef = useRef(null);
  const laserCanvasRef = useRef(null);
  const liveRef = useRef(null);
  const sizeRef = useRef({ width: 0, height: 0 });
  const strokesRef = useRef(strokes);
  const remoteLiveRef = useRef(remoteLive);
  const frameRef = useRef(0);

  // ----- The view: zoom and position -----
  const viewRef = useRef(DEFAULT_VIEW);
  const [view, setViewState] = useState(DEFAULT_VIEW);
  const viewFrameRef = useRef(0);
  const laserKickRef = useRef(() => {});
  // Automatically zoom out once, when a board's drawing first appears and
  // doesn't fit on this screen.
  const autoFittedRef = useRef(false);

  // Two fingers (pinch/pan) or Space/middle-button panning:
  //   { mode: 'pinch', startDist, startMid, startView }
  //   { mode: 'pan', start: [sx, sy], startView }
  //   { mode: 'ended' }  gesture over; ignore leftover fingers until all lift
  const pointersRef = useRef(new Map()); // pointerId -> [sx, sy]
  const gestureRef = useRef(null);
  const spaceHeldRef = useRef(false);

  // Stroke eraser: the swipe in progress { last: [x, y], ids: Set } and the
  // pointer position (for the circle that shows the eraser's reach).
  const strokeEraseRef = useRef(null);
  const eraserHoverRef = useRef(null);
  const sizeValueRef = useRef(size);
  useEffect(() => {
    sizeValueRef.current = size;
  }, [size]);

  // Current selection, and what the pointer is doing with it:
  //   { mode: 'move', start: [x, y], dx, dy, moved }  dragging the selection
  //   { mode: 'box', x0, y0, x1, y1, additive, base } dragging a selection box
  const selectedRef = useRef(new Set(selectedIds));
  const dragRef = useRef(null);
  const [isDragging, setIsDragging] = useState(false);
  useEffect(() => {
    selectedRef.current = new Set(selectedIds);
  }, [selectedIds]);

  // Read by handlers created once (e.g. the resize observer).
  const toolRef = useRef(tool);
  useEffect(() => {
    toolRef.current = tool;
    // The Select tool sets the cursor directly; give the other tools theirs back.
    if (liveRef.current) liveRef.current.style.cursor = '';
    dragRef.current = null;
    eraserHoverRef.current = null;
  }, [tool]);

  const baseOpts = () => ({ theme: themeRef.current });
  const liveOpts = () => ({ preview: true, theme: themeRef.current });
  // Sent with your live points so others see who is drawing.
  const myNameRef = useRef(myName);
  useEffect(() => {
    myNameRef.current = myName;
  }, [myName]);

  // The laser trail you are drawing right now: { id, points, sent, lastSentAt }
  const laserStrokeRef = useRef(null);
  // Last painted set of other people's live lines, to spot the ones that just
  // finished; and their fading tags: { [id]: { name, tip, color, endedAt } }.
  const prevRemoteRef = useRef({});
  const lingeringTagsRef = useRef(new Map());
  const currentStrokeRef = useRef(null);
  const sentPointsRef = useRef(0);
  const lastSentAtRef = useRef(0);

  // Board coordinates of a pointer event (rounded to keep messages small).
  function worldPoint(event, canvas) {
    const [sx, sy] = screenPoint(event, canvas);
    const [wx, wy] = toWorld(viewRef.current, sx, sy);
    return [round1(wx), round1(wy)];
  }

  // Screen pixels -> board units at the current zoom.
  const perScreenPx = (px) => px / viewRef.current.scale;

  // ----- Changing the view -----

  function setView(next) {
    viewRef.current = next;
    setViewState(next);
    if (viewFrameRef.current) return;
    viewFrameRef.current = requestAnimationFrame(() => {
      viewFrameRef.current = 0;
      redrawBase();
      paintLive();
      laserKickRef.current();
    });
  }

  function visibleCenter() {
    const insets = measureInsets(containerRef.current);
    const { width, height } = sizeRef.current;
    return [width / 2, insets.top + (height - insets.top - insets.bottom) / 2];
  }

  function zoomBy(factor) {
    const [cx, cy] = visibleCenter();
    setView(zoomAt(viewRef.current, cx, cy, viewRef.current.scale * factor));
  }

  function resetZoom() {
    const [cx, cy] = visibleCenter();
    setView(zoomAt(viewRef.current, cx, cy, 1));
  }

  // Show the whole drawing. Manual "fit" may zoom in up to 2x on a small
  // drawing; the automatic one never enlarges.
  function fitToContent({ maxScale = 2 } = {}) {
    const bounds = contentBounds(strokesRef.current);
    if (!bounds) {
      setView(DEFAULT_VIEW);
      return;
    }
    setView(fitView(bounds, sizeRef.current, measureInsets(containerRef.current), { maxScale }));
  }

  function maybeAutoFit() {
    if (autoFittedRef.current || sizeRef.current.width === 0) return;
    const bounds = contentBounds(strokesRef.current);
    if (!bounds) return;
    autoFittedRef.current = true;
    const insets = measureInsets(containerRef.current);
    if (!boundsVisible(bounds, viewRef.current, sizeRef.current, insets)) {
      setView(fitView(bounds, sizeRef.current, insets, { maxScale: 1 }));
    }
  }

  // The dot grid moves and scales with the board (spaced out when zoomed far
  // out so it doesn't turn into a grey haze).
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let spacing = GRID_SPACING * view.scale;
    while (spacing < 12) spacing *= 2;
    el.style.backgroundSize = `${spacing}px ${spacing}px`;
    el.style.backgroundPosition = `${view.x}px ${view.y}px`;
  }, [view]);

  // ----- Painting -----

  // Live layer = lines being drawn right now, plus a name tag at the tip of
  // each line someone else is drawing (never on your own).
  // When someone's line finishes, their tag stays at its end for a moment and
  // fades out, instead of vanishing the instant they lift the pen.
  function paintLive() {
    const now = performance.now();
    const remote = remoteLiveRef.current;
    const v = viewRef.current;

    for (const [id, stroke] of Object.entries(prevRemoteRef.current)) {
      const tip = stroke.points.at(-1);
      if (!remote[id] && stroke.name && tip) {
        lingeringTagsRef.current.set(id, {
          name: stroke.name,
          tip,
          color: stroke.tool === 'eraser' ? null : stroke.color,
          endedAt: now,
        });
      }
    }
    prevRemoteRef.current = remote;

    const canvas = liveRef.current;
    redraw(canvas, v, liveStrokes(), liveOpts());
    const ctx = canvas.getContext('2d');

    if (toolRef.current === 'select') paintSelection(ctx);
    if (toolRef.current === 'strokeEraser') paintStrokeEraser(ctx);

    // Name tags are drawn at normal size whatever the zoom.
    applyScreen(ctx);
    const tag = (name, tip, tagColor, alpha = 1) => {
      const [x, y] = toScreen(v, tip[0], tip[1]);
      drawNameTag(ctx, { name, x, y, color: tagColor, theme: themeRef.current, alpha, bounds: sizeRef.current });
    };

    const drawingNow = new Set();
    for (const stroke of Object.values(remote)) {
      const tip = stroke.points.at(-1);
      if (!stroke.name || !tip) continue;
      drawingNow.add(stroke.name);
      tag(stroke.name, tip, stroke.tool === 'eraser' ? null : stroke.color);
    }

    let stillFading = false;
    for (const [id, t] of lingeringTagsRef.current) {
      const age = now - t.endedAt;
      // Gone once faded, or as soon as that person starts another line.
      if (age >= TAG_LINGER_MS || drawingNow.has(t.name)) {
        lingeringTagsRef.current.delete(id);
        continue;
      }
      const fadeStart = TAG_LINGER_MS / 2;
      tag(t.name, t.tip, t.color, age < fadeStart ? 1 : 1 - (age - fadeStart) / fadeStart);
      stillFading = true;
    }
    if (stillFading) scheduleLiveRender();
  }

  // The circle showing what the stroke eraser will reach (board coordinates).
  function paintStrokeEraser(ctx) {
    const at = eraserHoverRef.current;
    if (!at) return;
    ctx.save();
    ctx.beginPath();
    ctx.arc(at[0], at[1], strokeEraserRadius(), 0, Math.PI * 2);
    ctx.fillStyle = strokeEraseRef.current ? 'rgba(239, 68, 68, 0.12)' : 'rgba(100, 116, 139, 0.08)';
    ctx.strokeStyle = strokeEraseRef.current ? 'rgba(239, 68, 68, 0.75)' : 'rgba(100, 116, 139, 0.7)';
    ctx.lineWidth = perScreenPx(1.5);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // Selected lines while being dragged, the dashed box around the selection,
  // and the selection box being dragged out (board coordinates).
  function paintSelection(ctx) {
    const drag = dragRef.current;
    const selected = strokesRef.current.filter((s) => selectedRef.current.has(s.id));
    const moving = drag?.mode === 'move' && drag.moved;
    const dx = moving ? drag.dx : 0;
    const dy = moving ? drag.dy : 0;

    if (moving) {
      for (const stroke of selected) drawStroke(ctx, translateStroke(stroke, dx, dy), baseOpts());
    }

    const box = selectionBounds(selected);
    ctx.save();
    if (box) {
      const pad = perScreenPx(SELECTION_PADDING);
      ctx.strokeStyle = SELECTION_COLOR;
      ctx.fillStyle = SELECTION_FILL;
      ctx.lineWidth = perScreenPx(1.5);
      ctx.setLineDash([perScreenPx(6), perScreenPx(4)]);
      ctx.beginPath();
      ctx.rect(box.minX - pad + dx, box.minY - pad + dy, box.maxX - box.minX + pad * 2, box.maxY - box.minY + pad * 2);
      ctx.fill();
      ctx.stroke();
    }
    if (drag?.mode === 'box') {
      ctx.strokeStyle = SELECTION_COLOR;
      ctx.fillStyle = SELECTION_FILL;
      ctx.lineWidth = perScreenPx(1);
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.rect(drag.x0, drag.y0, drag.x1 - drag.x0, drag.y1 - drag.y0);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // The base layer, minus the selected lines while they are being dragged
  // (they are drawn moving on the live layer instead), and minus lines the
  // stroke eraser has touched during the current swipe.
  function redrawBase() {
    const drag = dragRef.current;
    const lifted = drag?.mode === 'move' && drag.moved ? selectedRef.current : null;
    const erased = strokeEraseRef.current?.ids;
    const hidden = (s) => lifted?.has(s.id) || erased?.has(s.id);
    const list = lifted || erased?.size ? strokesRef.current.filter((s) => !hidden(s)) : strokesRef.current;
    redraw(baseRef.current, viewRef.current, list, baseOpts());
  }

  function liveStrokes() {
    const list = Object.values(remoteLiveRef.current);
    if (currentStrokeRef.current) list.push(currentStrokeRef.current);
    return list;
  }

  // Redraw the live layer at most once per screen refresh.
  function scheduleLiveRender() {
    if (frameRef.current) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0;
      paintLive();
    });
  }

  // ----- Effects -----

  // Resize the canvases whenever the board area changes size, then repaint.
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      sizeRef.current = { width, height };
      setupCanvas(baseRef.current, width, height);
      setupCanvas(laserCanvasRef.current, width, height);
      setupCanvas(liveRef.current, width, height);
      redrawBase();
      paintLive();
      maybeAutoFit();
    });
    observer.observe(containerRef.current);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frameRef.current);
      cancelAnimationFrame(viewFrameRef.current);
    };
  }, []);

  // Switching theme repaints both layers with the right ink colours.
  // (Declared before the strokes effect so the theme is current for it.)
  useEffect(() => {
    if (themeRef.current === theme) return;
    themeRef.current = theme;
    redrawBase();
    paintLive();
  }, [theme]);

  // Repaint the finished strokes whenever the list changes (add/undo/move/clear).
  useEffect(() => {
    strokesRef.current = strokes;
    redrawBase();
    maybeAutoFit();
  }, [strokes]);

  // Laser layer: animate while any trail is still fading, then stop until new
  // points arrive (no work at all while nobody is pointing).
  useEffect(() => {
    if (!laser) return undefined;
    let frame = 0;
    function tick() {
      frame = 0;
      const ctx = laserCanvasRef.current.getContext('2d');
      clearCanvas(ctx);
      const now = performance.now();
      const stillVisible = laser.prune(now);
      laser.draw(ctx, now, { theme: themeRef.current, bounds: sizeRef.current, view: viewRef.current, dpr: dpr() });
      if (stillVisible) frame = requestAnimationFrame(tick);
    }
    const kick = () => {
      if (!frame) frame = requestAnimationFrame(tick);
    };
    laser.setOnChange(kick);
    laserKickRef.current = kick;
    return () => {
      cancelAnimationFrame(frame);
      laser.setOnChange(null);
      laserKickRef.current = () => {};
    };
  }, [laser]);

  // Repaint the live layer when other people's in-progress lines change.
  useEffect(() => {
    remoteLiveRef.current = remoteLive;
    scheduleLiveRender();
  });

  // Mouse wheel / trackpad: Ctrl (or a trackpad pinch) zooms at the pointer,
  // plain scrolling moves the board. Needs a non-passive listener so the
  // browser doesn't zoom or scroll the page instead.
  useEffect(() => {
    const canvas = liveRef.current;
    function onWheel(event) {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? sizeRef.current.height : 1;
      const [sx, sy] = screenPoint(event, canvas);
      const v = viewRef.current;
      if (event.ctrlKey || event.metaKey) {
        setView(zoomAt(v, sx, sy, v.scale * Math.exp(-event.deltaY * unit * 0.01)));
      } else {
        let dx = event.deltaX * unit;
        let dy = event.deltaY * unit;
        if (event.shiftKey && dx === 0) [dx, dy] = [dy, 0];
        setView({ ...v, x: v.x - dx, y: v.y - dy });
      }
    }
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  // Keyboard: Space (hold) + drag pans; Ctrl/Cmd + = / - / 0 zoom; Shift+1 fits.
  useEffect(() => {
    // (A focused tool button doesn't count: Space pans instead of pressing it.)
    const isTyping = (target) => target.closest?.('input, textarea, [contenteditable="true"]');
    function onKeyDown(event) {
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (event.code === 'Space' && !isTyping(event.target)) {
        event.preventDefault(); // no page scroll, no button press
        if (!spaceHeldRef.current) {
          spaceHeldRef.current = true;
          liveRef.current.style.cursor = 'grab';
        }
        return;
      }
      if (event.target.closest?.('input, textarea, [contenteditable="true"]')) return;
      const mod = event.ctrlKey || event.metaKey;
      if (mod && (event.key === '=' || event.key === '+')) {
        event.preventDefault();
        zoomBy(ZOOM_STEP);
      } else if (mod && event.key === '-') {
        event.preventDefault();
        zoomBy(1 / ZOOM_STEP);
      } else if (mod && event.key === '0') {
        event.preventDefault();
        resetZoom();
      } else if (event.shiftKey && (event.key === '!' || event.code === 'Digit1')) {
        event.preventDefault();
        fitToContent();
      }
    }
    function onKeyUp(event) {
      if (event.code === 'Space' && spaceHeldRef.current) {
        event.preventDefault(); // buttons activate on Space key-up
        spaceHeldRef.current = false;
        if (liveRef.current) liveRef.current.style.cursor = '';
      }
    }
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  });

  // ----- Drawing -----

  function startStroke(point) {
    const stroke = createStroke({ tool, color, size });
    stroke.points.push(point);
    currentStrokeRef.current = stroke;
    sentPointsRef.current = 0;
    lastSentAtRef.current = 0;
    return stroke;
  }

  // Send only the points the others haven't received yet.
  function sendProgress(stroke) {
    const from = sentPointsRef.current;
    if (stroke.points.length <= from) return;
    const { id, tool: strokeTool, color: strokeColor, size: strokeSize } = stroke;
    onStrokeProgress(
      { id, tool: strokeTool, color: strokeColor, size: strokeSize, name: myNameRef.current },
      from,
      stroke.points.slice(from),
    );
    sentPointsRef.current = stroke.points.length;
    lastSentAtRef.current = performance.now();
  }

  // Far enough from the last point (in screen pixels) to be worth keeping?
  function farEnough(point, last) {
    return Math.hypot(point[0] - last[0], point[1] - last[1]) * viewRef.current.scale >= MIN_POINT_DISTANCE;
  }

  function finishStroke() {
    const stroke = currentStrokeRef.current;
    if (!stroke) return;
    currentStrokeRef.current = null;
    // Paint onto the base layer right away so nothing flickers while React
    // updates the stroke list.
    const ctx = baseRef.current.getContext('2d');
    applyView(ctx, viewRef.current);
    drawStroke(ctx, stroke, baseOpts());
    paintLive();
    onStrokeComplete(stroke);
  }

  // ----- Laser pointer: shown locally, sent as "progress", never saved -----

  function sendLaserProgress(trail) {
    if (trail.points.length <= trail.sent) return;
    onStrokeProgress(
      { id: trail.id, tool: 'laser', color: LASER_COLOR, size: 4, name: myNameRef.current },
      trail.sent,
      trail.points.slice(trail.sent),
    );
    trail.sent = trail.points.length;
    trail.lastSentAt = performance.now();
  }

  function startLaser(point) {
    const trail = { id: createStrokeId(), points: [point], sent: 0, lastSentAt: 0 };
    laserStrokeRef.current = trail;
    laser?.add(trail.id, [point]);
  }

  function moveLaser(moves, canvas) {
    const trail = laserStrokeRef.current;
    const added = [];
    for (const move of moves) {
      const point = worldPoint(move, canvas);
      if (!farEnough(point, trail.points[trail.points.length - 1])) continue;
      trail.points.push(point);
      added.push(point);
    }
    laser?.add(trail.id, added);
    if (performance.now() - trail.lastSentAt >= PROGRESS_INTERVAL_MS) sendLaserProgress(trail);
  }

  function finishLaser() {
    const trail = laserStrokeRef.current;
    if (!trail) return;
    laserStrokeRef.current = null;
    sendLaserProgress(trail); // the last few points; nothing is saved
  }

  // ----- Stroke eraser: drag across lines to delete them whole -----

  // In board units, so it covers the same part of the screen at any zoom.
  function strokeEraserRadius() {
    return perScreenPx(Math.max(STROKE_ERASER_MIN_RADIUS, sizeValueRef.current * 1.5));
  }

  function eraseAlong(from, to) {
    const swipe = strokeEraseRef.current;
    const remaining = strokesRef.current.filter((s) => !swipe.ids.has(s.id));
    const touched = strokesTouchedAlong(remaining, from, to, strokeEraserRadius());
    swipe.last = to;
    if (touched.length === 0) return;
    for (const s of touched) swipe.ids.add(s.id);
    redrawBase(); // they disappear right away; everyone else sees it on release
  }

  function startStrokeErase(point) {
    strokeEraseRef.current = { last: point, ids: new Set() };
    eraserHoverRef.current = point;
    eraseAlong(point, point);
    scheduleLiveRender();
  }

  function moveStrokeErase(point) {
    eraserHoverRef.current = point;
    if (strokeEraseRef.current) eraseAlong(strokeEraseRef.current.last, point);
    scheduleLiveRender();
  }

  function finishStrokeErase() {
    const swipe = strokeEraseRef.current;
    if (!swipe) return;
    strokeEraseRef.current = null;
    if (swipe.ids.size > 0) onEraseStrokes?.([...swipe.ids]);
    else redrawBase();
    scheduleLiveRender();
  }

  // ----- Select tool: click a line, drag a box, drag the selection -----

  function selectedBox() {
    return selectionBounds(strokesRef.current.filter((s) => selectedRef.current.has(s.id)));
  }

  function setSelection(ids) {
    selectedRef.current = new Set(ids);
    onSelect?.(ids);
  }

  function startSelect(point, shiftKey) {
    const [x, y] = point;
    const current = [...selectedRef.current];

    // Grab the existing selection anywhere inside its box.
    if (!shiftKey && current.length > 0 && pointInBox(x, y, selectedBox(), perScreenPx(SELECTION_PADDING))) {
      dragRef.current = { mode: 'move', start: point, dx: 0, dy: 0, moved: false };
      return;
    }

    const hit = topStrokeAt(strokesRef.current, x, y, perScreenPx(CLICK_TOLERANCE));
    if (hit) {
      if (shiftKey) {
        // Shift-click adds or removes one line.
        setSelection(current.includes(hit.id) ? current.filter((id) => id !== hit.id) : [...current, hit.id]);
        return;
      }
      setSelection([hit.id]); // select it and allow dragging straight away
      dragRef.current = { mode: 'move', start: point, dx: 0, dy: 0, moved: false };
      return;
    }

    // Empty space: drag out a selection box.
    dragRef.current = { mode: 'box', x0: x, y0: y, x1: x, y1: y, additive: shiftKey, base: current };
    scheduleLiveRender();
  }

  function moveSelect(point, canvas) {
    const drag = dragRef.current;
    const [x, y] = point;
    if (!drag) {
      // Hover: show what a press would do.
      const overSelection =
        selectedRef.current.size > 0 && pointInBox(x, y, selectedBox(), perScreenPx(SELECTION_PADDING));
      const overLine = topStrokeAt(strokesRef.current, x, y, perScreenPx(CLICK_TOLERANCE));
      if (!spaceHeldRef.current) canvas.style.cursor = overSelection ? 'move' : overLine ? 'pointer' : '';
      return;
    }
    if (drag.mode === 'move') {
      drag.dx = x - drag.start[0];
      drag.dy = y - drag.start[1];
      if (!drag.moved && Math.hypot(drag.dx, drag.dy) * viewRef.current.scale >= DRAG_THRESHOLD) {
        drag.moved = true;
        setIsDragging(true);
        redrawBase(); // lift the selected lines off the base layer
      }
    } else {
      drag.x1 = x;
      drag.y1 = y;
    }
    scheduleLiveRender();
  }

  function finishSelect() {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;

    if (drag.mode === 'move') {
      if (drag.moved) {
        const ids = [...selectedRef.current];
        // Paint the moved lines straight away so nothing flickers while the
        // board state updates.
        const movedById = new Map(
          strokesRef.current
            .filter((s) => selectedRef.current.has(s.id))
            .map((s) => [s.id, translateStroke(s, drag.dx, drag.dy)]),
        );
        redraw(baseRef.current, viewRef.current, strokesRef.current.map((s) => movedById.get(s.id) ?? s), baseOpts());
        onMoveSelection?.(ids, drag.dx, drag.dy);
        setIsDragging(false);
      }
    } else {
      const s = viewRef.current.scale;
      const tiny = Math.abs(drag.x1 - drag.x0) * s < DRAG_THRESHOLD && Math.abs(drag.y1 - drag.y0) * s < DRAG_THRESHOLD;
      const inBox = tiny ? [] : strokesInRect(strokesRef.current, drag).map((st) => st.id);
      setSelection(drag.additive ? [...new Set([...drag.base, ...inBox])] : inBox);
    }
    scheduleLiveRender();
  }

  // ----- Pointer handling -----

  // Browsers group fast movements together; "coalesced" events give us all
  // of them, which makes quick strokes much smoother.
  function pointerMoves(event) {
    const coalesced = event.nativeEvent.getCoalescedEvents?.();
    return coalesced && coalesced.length > 0 ? coalesced : [event.nativeEvent];
  }

  // A second finger turned a one-finger action into a pinch: drop what the
  // first finger started (it was only a moment old).
  function cancelCurrentAction() {
    currentStrokeRef.current = null;
    finishLaser();
    if (dragRef.current) {
      dragRef.current = null;
      setIsDragging(false);
    }
    strokeEraseRef.current = null;
    redrawBase();
    scheduleLiveRender();
  }

  function startPinch() {
    const [a, b] = [...pointersRef.current.values()];
    gestureRef.current = {
      mode: 'pinch',
      startDist: Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1])),
      startMid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
      startView: viewRef.current,
    };
  }

  // Two fingers: zoom with the spread, move with the midpoint.
  function movePinch() {
    const g = gestureRef.current;
    const [a, b] = [...pointersRef.current.values()];
    const dist = Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1]));
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const scale = clampScale(g.startView.scale * (dist / g.startDist));
    const [wx, wy] = toWorld(g.startView, g.startMid[0], g.startMid[1]);
    setView({ scale, x: mid[0] - wx * scale, y: mid[1] - wy * scale });
  }

  function handlePointerDown(event) {
    const canvas = event.currentTarget;
    canvas.setPointerCapture(event.pointerId);
    pointersRef.current.set(event.pointerId, screenPoint(event, canvas));

    if (event.pointerType === 'touch' && pointersRef.current.size === 2) {
      cancelCurrentAction();
      startPinch();
      return;
    }
    if (pointersRef.current.size > 1 || gestureRef.current) return;

    // Middle button, or Space + drag: move the board.
    if (event.button === 1 || (event.button === 0 && spaceHeldRef.current)) {
      event.preventDefault();
      gestureRef.current = { mode: 'pan', start: screenPoint(event, canvas), startView: viewRef.current };
      canvas.style.cursor = 'grabbing';
      return;
    }
    if (event.pointerType === 'mouse' && event.button !== 0) return; // left click only

    const point = worldPoint(event, canvas);
    if (tool === 'select') {
      startSelect(point, event.shiftKey);
      return;
    }
    if (tool === 'strokeEraser') {
      startStrokeErase(point);
      return;
    }
    if (tool === 'laser') {
      startLaser(point);
      return;
    }
    startStroke(point);
    scheduleLiveRender();
  }

  function handlePointerMove(event) {
    const canvas = event.currentTarget;
    if (pointersRef.current.has(event.pointerId)) {
      pointersRef.current.set(event.pointerId, screenPoint(event, canvas));
    }

    const gesture = gestureRef.current;
    if (gesture?.mode === 'pinch') {
      if (pointersRef.current.size >= 2) movePinch();
      return;
    }
    if (gesture?.mode === 'pan') {
      const [sx, sy] = screenPoint(event, canvas);
      const v = gesture.startView;
      setView({ ...v, x: v.x + sx - gesture.start[0], y: v.y + sy - gesture.start[1] });
      return;
    }
    if (gesture) return; // 'ended': wait for the last finger to lift

    if (tool === 'select') {
      moveSelect(worldPoint(event, canvas), canvas);
      return;
    }
    if (tool === 'strokeEraser') {
      moveStrokeErase(worldPoint(event, canvas));
      return;
    }
    if (laserStrokeRef.current) {
      moveLaser(pointerMoves(event), canvas);
      return;
    }
    let stroke = currentStrokeRef.current;
    if (!stroke) return;
    for (const move of pointerMoves(event)) {
      const point = worldPoint(move, canvas);
      if (!farEnough(point, stroke.points[stroke.points.length - 1])) continue;
      stroke.points.push(point);
      if (stroke.points.length >= MAX_POINTS_PER_STROKE) {
        // Finish this piece and carry on seamlessly from the same point.
        finishStroke();
        stroke = startStroke(point);
      }
    }
    if (performance.now() - lastSentAtRef.current >= PROGRESS_INTERVAL_MS) {
      sendProgress(stroke);
    }
    scheduleLiveRender();
  }

  function handlePointerLeave() {
    if (strokeEraseRef.current) return; // still erasing (pointer is captured)
    eraserHoverRef.current = null;
    scheduleLiveRender();
  }

  function handlePointerEnd(event) {
    pointersRef.current.delete(event.pointerId);
    const gesture = gestureRef.current;
    if (gesture) {
      if (gesture.mode === 'pan') {
        gestureRef.current = null;
        event.currentTarget.style.cursor = spaceHeldRef.current ? 'grab' : '';
      } else if (pointersRef.current.size === 0) {
        gestureRef.current = null; // all fingers lifted
      } else {
        gestureRef.current = { mode: 'ended' }; // one finger left: don't draw with it
      }
      return;
    }
    finishStrokeErase();
    finishSelect();
    finishLaser();
    finishStroke();
  }

  // Floating bar above the selection (Delete button, handy on touch screens).
  const selectionBar = useMemo(() => {
    if (tool !== 'select' || selectedIds.length === 0) return null;
    const ids = new Set(selectedIds);
    const box = selectionBounds(strokes.filter((s) => ids.has(s.id)));
    if (!box) return null;
    const [left] = toScreen(view, (box.minX + box.maxX) / 2, 0);
    const [, topEdge] = toScreen(view, 0, box.minY);
    const [, bottomEdge] = toScreen(view, 0, box.maxY);
    const above = topEdge - SELECTION_PADDING - 48;
    return {
      left,
      top: above >= 8 ? above : bottomEdge + SELECTION_PADDING + 8,
      count: ids.size,
    };
  }, [tool, selectedIds, strokes, view]);

  const zoomPercent = Math.round(view.scale * 100);

  // Windows starts "auto-scroll" on a middle-button press; we pan instead.
  const preventMiddleClickScroll = (event) => {
    if (event.button === 1) event.preventDefault();
  };

  return (
    <div ref={containerRef} className="board">
      <canvas ref={baseRef} className="board-layer" />
      <canvas ref={laserCanvasRef} className="board-layer" />
      <canvas
        ref={liveRef}
        className={`board-layer board-input tool-${tool}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onLostPointerCapture={handlePointerEnd}
        onPointerLeave={handlePointerLeave}
        onAuxClick={(e) => e.preventDefault()}
        onMouseDown={preventMiddleClickScroll}
      />

      <div className="zoom-controls panel" role="group" aria-label="Zoom">
        <button
          type="button"
          className="tool-button"
          onClick={() => zoomBy(ZOOM_STEP)}
          aria-label="Zoom in"
          data-tooltip="Zoom in · Ctrl +"
        >
          <PlusIcon size={18} />
        </button>
        <button
          type="button"
          className="zoom-level"
          onClick={resetZoom}
          aria-label={`Zoom ${zoomPercent}%. Reset to 100%`}
          title="Reset to 100% · Ctrl 0"
        >
          {zoomPercent}%
        </button>
        <button
          type="button"
          className="tool-button"
          onClick={() => zoomBy(1 / ZOOM_STEP)}
          aria-label="Zoom out"
          data-tooltip="Zoom out · Ctrl −"
        >
          <MinusIcon size={18} />
        </button>
        <button
          type="button"
          className="tool-button"
          onClick={() => fitToContent()}
          aria-label="Fit the whole drawing on screen"
          data-tooltip="Fit everything · Shift 1"
        >
          <FitIcon size={18} />
        </button>
      </div>

      {selectionBar && !isDragging && (
        <div
          className="selection-bar panel"
          style={{ left: selectionBar.left, top: selectionBar.top }}
          role="toolbar"
          aria-label="Selection"
        >
          <span className="selection-count">
            {selectionBar.count} {selectionBar.count === 1 ? 'line' : 'lines'}
          </span>
          <button
            type="button"
            className="tool-button tool-button-danger"
            onClick={onDeleteSelection}
            aria-label="Delete selection"
            data-tooltip="Delete · Del"
          >
            <TrashIcon size={18} />
          </button>
        </div>
      )}
    </div>
  );
}
