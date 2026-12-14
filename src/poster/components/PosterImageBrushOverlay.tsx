import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { correctImage } from '../services/correction';
import { Canvas, FabricImage } from 'fabric';
import { usePosterStore } from '../store/posterStore';
import type { PosterImageElement } from '../types';
import {
  bakeLocalizedBlurStroke,
  brushRadiiInImagePixels,
  pointTouchesImage,
  scenePointToImagePixel,
  type BlurBrushPoint,
  type FabricTransform,
} from '../localizedBlurBrush';

type PosterImageBrushOverlayProps = {
  onCorrectionBusy: (busy: boolean) => void;
  canvasRef: RefObject<Canvas | null>;
  canvasWidth: number;
  canvasHeight: number;
  scale: number;
  readOnly: boolean;
};

type ActiveStroke = {
  targetId: string;
  source: string;
  points: BlurBrushPoint[];
  scenePoints: BlurBrushPoint[];
  radiusX: number;
  radiusY: number;
  pointerId: number;
};

function strokePath(points: BlurBrushPoint[]): string {
  return points
    .map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`)
    .join(' ');
}

export function PosterImageBrushOverlay({
  onCorrectionBusy,
  canvasRef,
  canvasWidth,
  canvasHeight,
  scale,
  readOnly,
}: PosterImageBrushOverlayProps) {
  const activeTool = usePosterStore((state) => state.activeTool);
  const selectedIds = usePosterStore((state) => state.selectedIds);
  const elements = usePosterStore((state) => state.elements);
  const correcting = activeTool === 'correction';
  const mode = usePosterStore(state => state.correctionMode);
  const gap = correcting && mode === 'gap';
  const margin = usePosterStore(state => state.correctionMargin);
  const brushSize = usePosterStore(state => correcting ? state.correctionSize : state.blurBrushSize);
  const panning = usePosterStore(state => state.isSpacePanning);
  const cropping = usePosterStore(state => !!state.imageCropTargetId);
  const brushStrength = usePosterStore((state) => state.blurBrushStrength);
  const [cursor, setCursor] = useState<BlurBrushPoint | null>(null);
  const [previewPoints, setPreviewPoints] = useState<BlurBrushPoint[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeStrokeRef = useRef<ActiveStroke | null>(null);

  const selectedElement =
    selectedIds.length === 1
      ? elements.find((element) => element.id === selectedIds[0])
      : null;
  const target =
    selectedElement?.type === 'image' && !selectedElement.locked
      ? (selectedElement as PosterImageElement)
      : null;
  const enabled = (activeTool === 'blur-brush' || correcting) && !readOnly && !cropping;
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    onCorrectionBusy(correcting && busy);
  }, [onCorrectionBusy, correcting, busy]);
  useEffect(() => {
    activeStrokeRef.current = null;
    setPreviewPoints([]);
    setCursor(null);
    setBusy(false);
    setError(null);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [activeTool, enabled, target?.id, target?.src, mode]);

  const scenePointFromEvent = (
    event: ReactPointerEvent<HTMLDivElement>
  ): BlurBrushPoint | null => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return null;
    return {
      x: ((event.clientX - bounds.left) / bounds.width) * canvasWidth,
      y: ((event.clientY - bounds.top) / bounds.height) * canvasHeight,
    };
  };

  const resolveFabricImage = (targetId: string): FabricImage | null => {
    const object = canvasRef.current
      ?.getObjects()
      .find(
        (candidate) =>
          (candidate as { data?: { posterId?: string } }).data?.posterId === targetId
      );
    return object instanceof FabricImage ? object : null;
  };

  const startStroke = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!enabled || !target || busy || event.button !== 0 || activeStrokeRef.current || panning) return;
    const scenePoint = scenePointFromEvent(event);
    const image = resolveFabricImage(target.id);
    if (!scenePoint || !image) return;
    const width = image.width ?? 0;
    const height = image.height ?? 0;
    const matrix = image.calcTransformMatrix() as FabricTransform;
    const imagePoint = scenePointToImagePixel(
      scenePoint,
      matrix,
      width,
      height
    );
    if (!imagePoint) return;
    const radii = brushRadiiInImagePixels(matrix, brushSize);
    if (
      !pointTouchesImage(
        imagePoint,
        width,
        height,
        gap ? 0 : radii.radiusX,
        gap ? 0 : radii.radiusY
      )
    ) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setError(null);
    activeStrokeRef.current = {
      targetId: target.id,
      source: target.src,
      points: [{ x: imagePoint.x + image.cropX, y: imagePoint.y + image.cropY }],
      scenePoints: [scenePoint],
      radiusX: radii.radiusX,
      radiusY: radii.radiusY,
      pointerId: event.pointerId,
    };
    setPreviewPoints([scenePoint]);
    setCursor(scenePoint);
  };

  const continueStroke = (event: ReactPointerEvent<HTMLDivElement>) => {
    const scenePoint = scenePointFromEvent(event);
    if (scenePoint) setCursor(scenePoint);
    const stroke = activeStrokeRef.current;
    if (!stroke || !scenePoint || stroke.pointerId !== event.pointerId || gap) return;
    const image = resolveFabricImage(stroke.targetId);
    if (!image) return;
    const imagePoint = scenePointToImagePixel(
      scenePoint,
      image.calcTransformMatrix() as FabricTransform,
      image.width ?? 0,
      image.height ?? 0
    );
    if (!imagePoint) return;

    const previousScene = stroke.scenePoints[stroke.scenePoints.length - 1];
    if (Math.hypot(scenePoint.x - previousScene.x, scenePoint.y - previousScene.y) < 1.5) {
      return;
    }
    stroke.points.push({ x: imagePoint.x + image.cropX, y: imagePoint.y + image.cropY });
    stroke.scenePoints.push(scenePoint);
    setPreviewPoints([...stroke.scenePoints]);
  };

  const applyStroke = async (stroke: ActiveStroke) => {
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    try {
      const path = {
        points: stroke.points,
        radiusX: stroke.radiusX,
        radiusY: stroke.radiusY,
      };
      const dataUrl = correcting
        ? await correctImage({
          source: stroke.source, stroke: path, mode,
          margin: Math.min(96, Math.round(margin * 2 * Math.min(stroke.radiusX, stroke.radiusY) / brushSize)),
        }, controller.signal)
        : await bakeLocalizedBlurStroke(stroke.source, { ...path, strength: brushStrength });
      if (controller.signal.aborted) return;
      const store = usePosterStore.getState();
      const current = store.elements.find(
        (element) => element.id === stroke.targetId
      );
      if (current?.type !== 'image' || current.locked || current.src !== stroke.source ||
        store.activeTool !== activeTool || store.selectedIds.length !== 1 || store.selectedIds[0] !== current.id) return;
      store.pushHistory();
      store.updateElement(stroke.targetId, correcting
        ? { src: dataUrl, originalSrc: undefined, userPosterImageId: undefined }
        : { src: dataUrl });
      store.pushHistory();
    } catch (caught) {
      if (controller.signal.aborted) return;
      setError(
        caught instanceof Error
          ? caught.message
          : 'The brush stroke could not be applied.'
      );
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  };

  const finishStroke = (event: ReactPointerEvent<HTMLDivElement>) => {
    const stroke = activeStrokeRef.current;
    if (!stroke || stroke.pointerId !== event.pointerId) return;
    continueStroke(event);
    activeStrokeRef.current = null;
    setPreviewPoints([]);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    void applyStroke(stroke);
  };

  const cancelStroke = (event: ReactPointerEvent<HTMLDivElement>) => {
    const stroke = activeStrokeRef.current;
    if (!stroke || stroke.pointerId !== event.pointerId) return;
    activeStrokeRef.current = null;
    setPreviewPoints([]);
  };

  if (!enabled) return null;

  const status = !target
    ? correcting ? null : 'Select an unlocked image to use the blur brush.'
    : busy
      ? correcting ? 'Correcting image…' : 'Applying localized blur…'
      : error;

  return (
    <div
      className="absolute inset-0 z-[55]"
      style={{
        width: canvasWidth,
        height: canvasHeight,
        cursor: busy ? 'wait' : gap ? 'crosshair' : target ? 'none' : 'default',
        pointerEvents: target && !panning ? 'auto' : 'none',
        touchAction: 'none',
      }}
      onPointerDown={startStroke}
      onPointerMove={continueStroke}
      onPointerUp={finishStroke}
      onPointerCancel={cancelStroke}
      onLostPointerCapture={cancelStroke}
      onPointerLeave={() => {
        if (!activeStrokeRef.current) setCursor(null);
      }}
    >
      <svg
        className="pointer-events-none absolute inset-0 overflow-visible"
        width={canvasWidth}
        height={canvasHeight}
      >
        {!gap && previewPoints.length > 0 && (
          <>
            <path
              d={strokePath(previewPoints)}
              fill="none"
              stroke="rgba(14, 165, 233, 0.28)"
              strokeWidth={brushSize}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {previewPoints.length === 1 && (
              <circle
                cx={previewPoints[0].x}
                cy={previewPoints[0].y}
                r={brushSize / 2}
                fill="rgba(14, 165, 233, 0.28)"
              />
            )}
          </>
        )}
        {!gap && cursor && target && !busy && (
          <circle
            cx={cursor.x}
            cy={cursor.y}
            r={brushSize / 2}
            fill="rgba(255,255,255,0.08)"
            stroke="#0ea5e9"
            strokeWidth={Math.max(1, 1.5 / Math.max(scale, 0.01))}
            strokeDasharray={`${5 / Math.max(scale, 0.01)} ${3 / Math.max(scale, 0.01)}`}
          />
        )}
      </svg>
      {correcting && status && createPortal(
        <div role="status" className={`pointer-events-none fixed bottom-24 left-1/2 z-[100] max-w-sm -translate-x-1/2 rounded-lg px-3 py-2 text-sm text-white shadow ${error ? 'bg-red-700' : 'bg-zinc-900'}`}>
          {status}
        </div>, document.body
      )}
      {!correcting && status && (
        <div
          className={`pointer-events-none absolute left-1/2 top-3 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium text-white shadow-lg ${
            error ? 'bg-red-600' : 'bg-zinc-900/85'
          }`}
          style={{
            transform: `translateX(-50%) scale(${1 / Math.max(scale, 0.01)})`,
            transformOrigin: 'top center',
          }}
        >
          {status}
        </div>
      )}
    </div>
  );
}
