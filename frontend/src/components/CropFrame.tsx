import { useEffect, useId, useRef, useState } from "react";
import {
  defaultFrame,
  imageStyle,
  pan,
  setZoom,
  sourceWidth,
  zoomBounds,
  zoomOf,
  type CropRect,
} from "./cropMath";
import { FramedImage } from "./StorefrontPreview";

const DRAG_THRESHOLD_PX = 3;
const KEY_PAN = 0.02; // fraction of the frame per arrow press
const KEY_PAN_BIG = 0.1; // with Shift
const KEY_ZOOM = 1.1;
const WHEEL_ZOOM = 0.01; // per wheel delta unit
const LOW_RES_WIDTH = 1200; // largest storefront image variant width
const MAT_PX = 28; // dimmed overflow visible around the frame

type Gesture = {
  start: CropRect;
  points: Map<number, { x: number; y: number }>;
  origin: Map<number, { x: number; y: number }>;
  dragging: boolean;
};

/**
 * The 3:4 website frame. The frame stays put and the photo moves under it:
 * drag to move, pinch / Ctrl+scroll / slider to zoom, arrow keys and +/- too.
 */
export default function CropFrame(props: {
  src: string;
  naturalW: number;
  naturalH: number;
  value: CropRect;
  onChange: (r: CropRect) => void;
  label: string;
}) {
  const { src, naturalW: W, naturalH: H, value, onChange, label } = props;
  const hintId = useId();
  const sliderId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(0);
  const gesture = useRef<Gesture | null>(null);
  // the native wheel listener outlives renders; read the latest props from here
  const live = useRef({ value, onChange, W, H, boxW });
  live.current = { value, onChange, W, H, boxW };

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setBoxW(e.contentRect.width));
    ro.observe(el);
    // React registers wheel as passive; Ctrl+wheel (trackpad pinch) must not zoom the page.
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const { value: r, onChange: set, W: w, H: h, boxW: bw } = live.current;
      const rect = el.getBoundingClientRect();
      const anchor = {
        fx: (e.clientX - rect.left) / bw,
        fy: (e.clientY - rect.top) / ((bw * 4) / 3),
      };
      set(setZoom(r, w, h, zoomOf(r, w, h) * (1 - e.deltaY * WHEEL_ZOOM), anchor));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener("wheel", onWheel);
    };
  }, []);

  const boxH = (boxW * 4) / 3;
  const { min, max } = zoomBounds(W, H);
  const zoom = zoomOf(value, W, H);
  const srcW = sourceWidth(value, W);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const g = gesture.current ?? {
      start: value,
      points: new Map(),
      origin: new Map(),
      dragging: false,
    };
    // a new finger restarts the gesture from where the photo is now
    g.start = value;
    g.points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    g.origin = new Map(g.points);
    gesture.current = g;
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || !g.points.has(e.pointerId) || boxW === 0) return;
    g.points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const ids = [...g.points.keys()];
    if (ids.length >= 2) {
      const [a0, b0] = [g.origin.get(ids[0])!, g.origin.get(ids[1])!];
      const [a1, b1] = [g.points.get(ids[0])!, g.points.get(ids[1])!];
      const d0 = Math.hypot(a0.x - b0.x, a0.y - b0.y);
      const d1 = Math.hypot(a1.x - b1.x, a1.y - b1.y);
      if (d0 === 0) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const anchor = {
        fx: ((a0.x + b0.x) / 2 - rect.left) / boxW,
        fy: ((a0.y + b0.y) / 2 - rect.top) / boxH,
      };
      onChange(setZoom(g.start, W, H, zoomOf(g.start, W, H) * (d1 / d0), anchor));
      return;
    }
    const o = g.origin.get(e.pointerId)!;
    const dx = e.clientX - o.x;
    const dy = e.clientY - o.y;
    if (!g.dragging && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
    g.dragging = true;
    onChange(pan(g.start, dx / boxW, dy / boxH));
  };

  const onPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g) return;
    g.points.delete(e.pointerId);
    if (g.points.size === 0) {
      gesture.current = null;
      return;
    }
    // lifting one finger of a pinch: continue as a drag from here
    g.start = value;
    g.origin = new Map(g.points);
    g.dragging = false;
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? KEY_PAN_BIG : KEY_PAN;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    if (moves[e.key]) {
      e.preventDefault();
      onChange(pan(value, ...moves[e.key]));
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      onChange(setZoom(value, W, H, zoom * KEY_ZOOM));
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      onChange(setZoom(value, W, H, zoom / KEY_ZOOM));
    }
  };

  const dim = boxW > 0 ? imageStyle(value, boxW, W, H) : null;

  return (
    <div className="stack-sm">
      <div
        className="img-frame"
        style={{ padding: MAT_PX, background: "var(--text)", position: "relative" }}
      >
        <div
          ref={boxRef}
          role="group"
          tabIndex={0}
          aria-label={label}
          aria-describedby={hintId}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onKeyDown={onKeyDown}
          style={{
            position: "relative",
            margin: "0 auto",
            maxWidth: 420,
            aspectRatio: "3 / 4",
            touchAction: "none",
            cursor: "grab",
            outline: "1px solid rgba(255,255,255,0.85)",
          }}
        >
          {/* the photo beyond the frame, dimmed, so you can see what is cut */}
          {dim && (
            <img
              src={src}
              alt=""
              aria-hidden
              draggable={false}
              style={{
                position: "absolute",
                maxWidth: "none",
                width: dim.width,
                height: dim.height,
                left: dim.left,
                top: dim.top,
                opacity: 0.3,
                pointerEvents: "none",
              }}
            />
          )}
          {boxW > 0 && (
            <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
              <FramedImage src={src} naturalW={W} naturalH={H} frame={value} width={boxW} />
            </div>
          )}
        </div>
      </div>
      <p id={hintId} className="field-hint">
        Drag to move · pinch or Ctrl+scroll to zoom · arrow keys move, + and − zoom
      </p>

      <div className="flex items-end gap-3">
        <label className="field mb-0! flex-1" htmlFor={sliderId}>
          <span className="flex items-center justify-between text-xs font-semibold text-subtle">
            <span>Zoom</span>
            <span className="mono text-ink">{zoom.toFixed(2)}×</span>
          </span>
          <input
            id={sliderId}
            type="range"
            min={min}
            max={max}
            step={0.01}
            value={zoom}
            onChange={(e) => onChange(setZoom(value, W, H, Number(e.target.value)))}
            style={{ accentColor: "var(--accent)", minHeight: 44 }}
          />
        </label>
        <button
          type="button"
          className="btn-ghost"
          style={{ minHeight: 44 }}
          onClick={() => onChange(defaultFrame(W, H))}
        >
          Reset
        </button>
      </div>

      {srcW < LOW_RES_WIDTH && (
        <p className="alert alert-warn mb-0!" role="status">
          Crop is {srcW} px wide — may look soft on the website.
        </p>
      )}
    </div>
  );
}
