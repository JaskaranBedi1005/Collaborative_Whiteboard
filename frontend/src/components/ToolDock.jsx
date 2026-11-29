import { LASER_COLOR } from '../lib/laser.js';
import { displayColor } from '../lib/theme.js';
import {
  EraserIcon,
  LaserIcon,
  MaximizeIcon,
  MinimizeIcon,
  PenIcon,
  SelectIcon,
  StrokeEraserIcon,
  TrashIcon,
  UndoIcon,
} from './icons.jsx';

export const COLORS = [
  { value: '#1f2937', name: 'Ink' },
  { value: '#ef4444', name: 'Red' },
  { value: '#f97316', name: 'Orange' },
  { value: '#eab308', name: 'Yellow' },
  { value: '#22c55e', name: 'Green' },
  { value: '#06b6d4', name: 'Cyan' },
  { value: '#3b82f6', name: 'Blue' },
  { value: '#a855f7', name: 'Purple' },
];

const MAX_PREVIEW_DOT = 22;

// Floating dock at the bottom: tools, colours, size, undo and clear.
export default function ToolDock({
  tool,
  onToolChange,
  color,
  onColorChange,
  size,
  onSizeChange,
  canUndo,
  onUndo,
  onClear,
  theme = 'light',
  fullscreen,
}) {
  // Swatches show the colour as it will appear on this board (Ink is light in dark mode).
  const shown = (value) => displayColor(value, theme);
  const isCustomColor = !COLORS.some((c) => c.value === color);
  const isEraser = tool === 'eraser';
  const isStrokeEraser = tool === 'strokeEraser';
  const isLaser = tool === 'laser';
  // Colour only applies to the pen; size also sets both erasers' reach.
  const showsColor = tool === 'pen';
  // Matches the stroke eraser's circle on the board (radius max(8, size * 1.5)).
  const strokeEraserDiameter = Math.max(16, size * 3);
  const previewSize = isLaser
    ? 10
    : Math.max(4, Math.min(isEraser ? size * 3 : isStrokeEraser ? strokeEraserDiameter : size, MAX_PREVIEW_DOT));

  return (
    <nav className="dock panel" aria-label="Drawing tools">
      <div className="dock-group dock-tools" role="group" aria-label="Tool">
        <button
          type="button"
          className={`tool-button ${tool === 'select' ? 'is-active' : ''}`}
          aria-pressed={tool === 'select'}
          aria-label="Select"
          data-tooltip="Select, move, delete · V"
          onClick={() => onToolChange('select')}
        >
          <SelectIcon />
        </button>
        <button
          type="button"
          className={`tool-button ${tool === 'pen' ? 'is-active' : ''}`}
          aria-pressed={tool === 'pen'}
          aria-label="Pen"
          data-tooltip="Pen · P"
          onClick={() => onToolChange('pen')}
        >
          <PenIcon />
        </button>
        <button
          type="button"
          className={`tool-button ${isEraser ? 'is-active' : ''}`}
          aria-pressed={isEraser}
          aria-label="Eraser"
          data-tooltip="Eraser · E"
          onClick={() => onToolChange('eraser')}
        >
          <EraserIcon />
        </button>
        <button
          type="button"
          className={`tool-button ${isStrokeEraser ? 'is-active' : ''}`}
          aria-pressed={isStrokeEraser}
          aria-label="Stroke eraser"
          data-tooltip="Stroke eraser: deletes whole lines · Shift+E"
          onClick={() => onToolChange('strokeEraser')}
        >
          <StrokeEraserIcon />
        </button>
        <button
          type="button"
          className={`tool-button ${isLaser ? 'is-active is-laser' : ''}`}
          aria-pressed={isLaser}
          aria-label="Laser pointer"
          data-tooltip="Laser pointer · L"
          onClick={() => onToolChange('laser')}
        >
          <LaserIcon />
        </button>
      </div>

      <span className="dock-divider" aria-hidden="true" />

      <div className="dock-group swatches" role="group" aria-label="Colour">
        {COLORS.map((c) => (
          <button
            key={c.value}
            type="button"
            className={`swatch ${showsColor && color === c.value ? 'is-active' : ''}`}
            style={{ '--swatch': shown(c.value) }}
            aria-label={c.name}
            aria-pressed={showsColor && color === c.value}
            data-tooltip={c.name}
            onClick={() => onColorChange(c.value)}
          />
        ))}
        <label
          className={`swatch swatch-custom ${showsColor && isCustomColor ? 'is-active' : ''}`}
          style={isCustomColor ? { '--swatch': shown(color) } : undefined}
          data-tooltip="Any colour"
        >
          <input
            type="color"
            value={color}
            onChange={(e) => onColorChange(e.target.value)}
            aria-label="Pick any colour"
          />
        </label>
      </div>

      <span className="dock-divider" aria-hidden="true" />

      <div className="dock-group size-group">
        <span className="size-preview" aria-hidden="true">
          <span
            className={isEraser || isStrokeEraser ? 'is-eraser' : isLaser ? 'is-laser' : ''}
            style={{
              width: previewSize,
              height: previewSize,
              background: isEraser || isStrokeEraser ? undefined : isLaser ? LASER_COLOR : shown(color),
            }}
          />
        </span>
        <input
          className="size-slider"
          type="range"
          min="1"
          max="30"
          value={size}
          onChange={(e) => onSizeChange(Number(e.target.value))}
          disabled={isLaser || tool === 'select'}
          aria-label="Brush size"
          aria-valuetext={`${size} pixels`}
          title={isLaser ? 'The laser pointer has a fixed size' : tool === 'select' ? 'Size is for drawing tools' : `Size ${size} · [ and ] change it`}
        />
      </div>

      <span className="dock-divider" aria-hidden="true" />

      <div className="dock-group dock-history" role="group" aria-label="History">
        <button
          type="button"
          className="tool-button"
          onClick={onUndo}
          disabled={!canUndo}
          aria-label="Undo"
          data-tooltip="Undo · Ctrl+Z"
        >
          <UndoIcon />
        </button>
        <button
          type="button"
          className="tool-button tool-button-danger"
          onClick={onClear}
          aria-label="Clear board"
          data-tooltip="Clear board"
        >
          <TrashIcon />
        </button>
        {fullscreen?.supported && (
          <button
            type="button"
            className="tool-button"
            onClick={fullscreen.toggleFullscreen}
            aria-label={fullscreen.isFullscreen ? 'Exit full screen' : 'Full screen'}
            aria-pressed={fullscreen.isFullscreen}
            data-tooltip={fullscreen.isFullscreen ? 'Exit full screen' : 'Full screen'}
          >
            {fullscreen.isFullscreen ? <MinimizeIcon /> : <MaximizeIcon />}
          </button>
        )}
      </div>
    </nav>
  );
}
