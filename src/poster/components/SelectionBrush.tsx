import { useRef, useState, type PointerEvent } from 'react';
import type { SelectionStroke } from '../services/objectSelection';
import type { ObjectSelectionOutline } from '../workers/objectSelectionOutline';

interface Props {
  outline: ObjectSelectionOutline;
  mode: SelectionStroke['mode'];
  size: number;
  disabled: boolean;
  onStroke: (stroke: SelectionStroke) => void;
}

// Render in mask coordinates so pointer capture also works on cropped, flipped
// and rotated images. Keep the live stroke local until the pointer is released.
export function SelectionBrush({ outline, mode, size, disabled, onStroke }: Props) {
  const active = useRef<{ id: number; points: SelectionStroke['points'] } | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [line, setLine] = useState('');
  const color = mode === 'add' ? '#22c55e' : '#fb4939';

  function track(event: PointerEvent<SVGRectElement>) {
    const matrix = event.currentTarget.getScreenCTM();
    if (!matrix) return;
    const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    setCursor({ x, y });
    if (active.current?.id !== event.pointerId) return;
    active.current.points.push({ x, y });
    setLine(active.current.points.map(p => p.x + ',' + p.y).join(' '));
  }

  function reset() {
    active.current = null;
    setLine('');
    setCursor(null);
  }

  return (
    <>
      <path d={`M0 0H${outline.width}V${outline.height}H0Z ${outline.path}`} fill="#111827" fillOpacity="0.58" fillRule="evenodd" />
      {line && <polyline points={line} stroke={color} opacity="0.6" strokeWidth={size} strokeLinecap="round" />}
      {cursor && <circle cx={cursor.x} cy={cursor.y} r={size / 2} stroke="white" strokeWidth="1.5" fill={color} fillOpacity="0.35" vectorEffect="non-scaling-stroke" />}
      <rect
        width={outline.width}
        height={outline.height}
        fill="transparent"
        style={{ pointerEvents: 'all', touchAction: 'none', cursor: disabled ? 'wait' : 'crosshair' }}
        onPointerDown={event => {
          event.stopPropagation();
          if (disabled || event.button !== 0 || active.current) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          active.current = { id: event.pointerId, points: [] };
          track(event);
        }}
        onPointerMove={track}
        onPointerUp={event => {
          if (active.current?.id !== event.pointerId) return;
          track(event);
          onStroke({ mode, size, points: active.current.points });
          reset();
        }}
        onPointerCancel={reset}
        onLostPointerCapture={reset}
        onPointerLeave={() => { if (!active.current) setCursor(null); }}
      />
    </>
  );
}
