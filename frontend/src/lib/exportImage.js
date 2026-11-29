// Draws the WHOLE board (every saved line, wherever you have scrolled or
// zoomed to) as a JPEG for the AI summary, framed around the drawing and about
// 1024 px wide.
//
// Ink is drawn on a transparent layer first and then placed on the
// background: eraser lines cut holes in the ink ("destination-out"), and on a
// solid background those holes would turn black in a JPEG.

import { drawStroke } from './strokes.js';
import { contentBounds } from './viewport.js';

const PADDING = 24; // board units around the drawing
const MAX_UPSCALE = 3; // small drawings are enlarged at most this much
const MAX_ASPECT = 2; // height at most twice the width

function backgroundOf(boardElement) {
  const color = boardElement ? getComputedStyle(boardElement).backgroundColor : '';
  // Fall back to white if the colour is missing or transparent.
  return color && color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent' ? color : '#ffffff';
}

// strokes: the board's lines; boardElement: for the background colour;
// theme: so near-black / near-white ink is drawn readable on that background.
export function getBoardSnapshot({ strokes, boardElement, theme = 'light', targetWidth = 1024 }) {
  const background = backgroundOf(boardElement);
  const bounds = contentBounds(strokes);

  const out = document.createElement('canvas');
  if (!bounds) {
    // Empty board: a small blank image (the AI will say it's empty).
    out.width = 400;
    out.height = 300;
    const ctx = out.getContext('2d');
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, out.width, out.height);
    return out.toDataURL('image/jpeg', 0.85);
  }

  const worldW = bounds.maxX - bounds.minX + PADDING * 2;
  const worldH = bounds.maxY - bounds.minY + PADDING * 2;
  const scale = Math.min(targetWidth / worldW, (targetWidth * MAX_ASPECT) / worldH, MAX_UPSCALE);
  out.width = Math.max(1, Math.round(worldW * scale));
  out.height = Math.max(1, Math.round(worldH * scale));

  const ink = document.createElement('canvas');
  ink.width = out.width;
  ink.height = out.height;
  const inkCtx = ink.getContext('2d');
  inkCtx.setTransform(scale, 0, 0, scale, (PADDING - bounds.minX) * scale, (PADDING - bounds.minY) * scale);
  for (const stroke of strokes) drawStroke(inkCtx, stroke, { theme });

  const ctx = out.getContext('2d');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(ink, 0, 0);
  return out.toDataURL('image/jpeg', 0.85);
}
