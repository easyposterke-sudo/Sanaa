import { create } from 'zustand';
import type {
  PosterElement,
  PosterElementInput,
  PosterImageElement,
  Poster3DTextElement,
  PosterProject,
  CanvasBackground,
  PosterPathPoint,
} from '../types';
import { DEFAULT_GRADIENT_STOPS } from '../types';
import type { PosterTemplateDefinition, PosterTemplateFieldBinding } from '../templateTypes';
import { fetchPosterTemplateById, fetchPosterTemplateList } from '../services/posterTemplatesApi';
import { generateElementId as generateId } from '../utils/generateElementId';

const DEFAULT_WIDTH = 800;
const DEFAULT_HEIGHT = 600;
const MAX_HISTORY_ENTRIES = 30;

type PosterHistorySnapshot = Pick<PosterProject, 'elements' | 'canvasWidth' | 'canvasHeight'>;

export type SubjectInsets = { left: number; top: number; right: number; bottom: number };

let scheduleHistoryPushTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleHistoryPush(push: () => void): void {
  if (scheduleHistoryPushTimer) clearTimeout(scheduleHistoryPushTimer);
  scheduleHistoryPushTimer = setTimeout(() => {
    scheduleHistoryPushTimer = null;
    push();
  }, 400);
}

function appendHistory(history: PosterHistorySnapshot[], snapshot: PosterHistorySnapshot): PosterHistorySnapshot[] {
  const previous = history.at(-1);
  if (
    previous?.canvasWidth === snapshot.canvasWidth &&
    previous.canvasHeight === snapshot.canvasHeight &&
    previous.elements.length === snapshot.elements.length &&
    previous.elements.every((element, index) => element === snapshot.elements[index])
  ) return history;

  return [...history, snapshot].slice(-MAX_HISTORY_ENTRIES);
}

function restoreHistory(state: PosterStore, historyIndex: number): Partial<PosterStore> | PosterStore {
  const snapshot = state.history[historyIndex];
  if (!snapshot) return state;
  const resized = snapshot.canvasWidth !== state.canvasWidth || snapshot.canvasHeight !== state.canvasHeight;
  return {
    ...snapshot,
    elements: snapshot.elements.slice(),
    historyIndex,
    fitCenterNonce: state.fitCenterNonce + Number(resized),
  };
}

function scaleLayer<T extends PosterElement>(element: T, scale: number, offsetX: number, offsetY: number): T {
  return {
    ...element,
    left: element.left * scale + offsetX,
    top: element.top * scale + offsetY,
    scaleX: (element.scaleX ?? 1) * scale,
    scaleY: (element.scaleY ?? 1) * scale,
    ...(element.type === '3d-text' && element.sourceText
      ? { sourceText: scaleLayer(element.sourceText, scale, offsetX, offsetY) }
      : {}),
  };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const run = async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await worker(items[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => run())
  );
  return results;
}

function normalizeBackground(bg: CanvasBackground | string | undefined): CanvasBackground {
  if (!bg) return { type: 'solid', color: '#ffffff' };
  if (typeof bg === 'string') {
    return /^#[0-9A-Fa-f]{6}$/.test(bg) ? { type: 'solid', color: bg } : { type: 'solid', color: '#ffffff' };
  }
  if (bg.type === 'solid') return bg;
  return {
    ...bg,
    stops: bg.stops?.length >= 2 ? bg.stops : DEFAULT_GRADIENT_STOPS,
  };
}
export type CanvasPan = { x: number; y: number };
export type PosterTool =
  | 'select'
  | 'direct'
  | 'pen'
  | 'text'
  | 'shape'
  | 'object-selection'
  | 'magic-brush'
  | 'blur-brush'
  | 'correction'
  | 'hand';
export type ObjectSelectionMode = 'rectangle' | 'lasso' | 'magnetic' | 'ai';
export type PathToolMode = 'pen' | 'pen-straight' | 'pen-curve' | 'direct' | 'convert';
export type PenCreationMode = 'shape' | 'line';
export type PathNodeSelection = { elementId: string; nodeIndex: number; islandIndex?: number };
export type PathHandleSelection = PathNodeSelection & { kind: 'in' | 'out' };
export type PosterAiReference = { dataUrl: string; width: number; height: number; originalDataUrl?: string };

interface PosterStore {
  elements: PosterElement[];
  canvasWidth: number;
  canvasHeight: number;
  canvasBackground: CanvasBackground;
  canvasZoom: number;
  /** Offset of the poster canvas (unscaled top-left) inside the scroll viewport; used with wheel zoom-to-cursor. */
  canvasPan: CanvasPan;
  /** Bumped when Fit / load should re-center the view in the viewport (PosterCanvas reads viewport size). */
  fitCenterNonce: number;
  /** When set, poster canvas shows in-place crop UI for this image or 3D text raster id. */
  imageCropTargetId: string | null;
  setImageCropTargetId: (id: string | null) => void;
  selectedIds: string[];
  /** Active path-edit target; null disables point/handle editing overlays. */
  pathEditTargetId: string | null;
  setPathEditTargetId: (id: string | null) => void;
  activeTool: PosterTool;
  setActiveTool: (tool: PosterTool) => void;
  correctionMode: 'brush' | 'gap';
  setCorrectionMode: (mode: 'brush' | 'gap') => void;
  correctionSize: number;
  setCorrectionSize: (size: number) => void;
  correctionMargin: number;
  setCorrectionMargin: (margin: number) => void;
  blurBrushSize: number;
  setBlurBrushSize: (size: number) => void;
  blurBrushStrength: number;
  setBlurBrushStrength: (strength: number) => void;
  isSpacePanning: boolean;
  setIsSpacePanning: (val: boolean) => void;
  objectSelectionMode: ObjectSelectionMode;
  setObjectSelectionMode: (mode: ObjectSelectionMode) => void;
  /** Multiple paths for the active selection marquee (marching ants), in LOCAL space of the target object. */
  marqueeLocalPath: PosterPathPoint[][] | null;
  /** Optional ID of the element this marquee is currently tracking/hugging. */
  marqueeTargetId: string | null;
  setMarqueePath: (path: PosterPathPoint[][] | null, targetId?: string | null) => void;
  updateMarqueePoint: (pathIndex: number, pointIndex: number, updates: Partial<PosterPathPoint>) => void;
  featherSelection: (amount: number) => void;
  expandContractSelection: (amount: number) => void;
  confirmSelectionAsVector: () => void;
  pathToolMode: PathToolMode;
  setPathToolMode: (mode: PathToolMode) => void;
  penCreationMode: PenCreationMode;
  setPenCreationMode: (mode: PenCreationMode) => void;
  penStrokeWidth: number;
  setPenStrokeWidth: (width: number) => void;
  activePathId: string | null;
  setActivePathId: (id: string | null) => void;
  activeIslandIndex: number | null;
  setActiveIslandIndex: (index: number | null) => void;
  selectedPathNode: PathNodeSelection | null;
  setSelectedPathNode: (sel: PathNodeSelection | null) => void;
  selectedPathHandle: PathHandleSelection | null;
  setSelectedPathHandle: (sel: PathHandleSelection | null) => void;
  pathPointSize: number;
  setPathPointSize: (size: number) => void;
  /**
   * Immutable canvas and element snapshots. Element objects and large immutable strings
   * are structurally shared so history does not duplicate embedded media.
   */
  history: PosterHistorySnapshot[];
  historyIndex: number;
  /** Field bindings from template (key/label/sourceElementId). Null when loading from file or no template. */
  fieldBindings: PosterTemplateFieldBinding[] | null;
  /** Session-only original used by selected-layer AI edits; never serialized with the project. */
  aiReference: PosterAiReference | null;
  addElement: (el: PosterElementInput) => void;
  addElementToBack: (el: PosterElementInput) => void;
  /** One undo step: optional background image, cropped regions, then text layers (for Magic import). */
  batchImportMagicPoster: (payload: {
    background?: PosterElementInput;
    regionImages: PosterElementInput[];
    texts: PosterElementInput[];
  }) => void;
  updateElement: (id: string, updates: Partial<PosterElement>) => void;
  separateImage: (id: string, subject: string, background: string, insets?: SubjectInsets) => void;
  finalizeAutomatic3DRender: (
    id: string,
    previewImage: string,
    getUpdates: (element: Poster3DTextElement) => Partial<Poster3DTextElement>,
  ) => void;
  removeElements: (ids: string[]) => void;
  duplicateElements: (ids: string[]) => void;
  setSelected: (ids: string[]) => void;
  bringForward: (ids: string[]) => void;
  sendBackward: (ids: string[]) => void;
  bringToFront: (ids: string[]) => void;
  sendToBack: (ids: string[]) => void;
  /** `orderedIds` is front-to-back (first = top/front). Must list every element id exactly once. */
  reorderLayersFrontToBack: (orderedIds: string[]) => void;
  setCanvasSize: (width: number, height: number) => void;
  setCanvasZoom: (zoom: number) => void;
  setCanvasZoomFit: () => void;
  setCanvasPan: (pan: CanvasPan) => void;
  setCanvasBackground: (bg: CanvasBackground) => void;
  setElements: (elements: PosterElement[]) => void;
  undo: () => void;
  redo: () => void;
  pushHistory: () => void;
  loadProject: (project: PosterProject, options?: {
    fieldBindings?: PosterTemplateFieldBinding[];
    aiReference?: PosterAiReference;
  }) => void;
  getProject: () => PosterProject;
  /** Field bindings for the current project (from template). Used by Poster AI to resolve element references. */
  getFieldBindings: () => PosterTemplateFieldBinding[] | null;
  /** Cloud (MongoDB) poster templates merged into template pickers after refresh. */
  remotePosterTemplates: PosterTemplateDefinition[];
  remotePosterTemplatesLoadState: 'idle' | 'loading' | 'ready' | 'error';
  remotePosterTemplatesLoadError: string | null;
  refreshRemotePosterTemplates: () => Promise<void>;
}

export const usePosterStore = create<PosterStore>((set, get) => ({
  elements: [],
  canvasWidth: DEFAULT_WIDTH,
  canvasHeight: DEFAULT_HEIGHT,
  canvasBackground: { type: 'solid', color: '#ffffff' },
  canvasZoom: 1,
  canvasPan: { x: 0, y: 0 },
  fitCenterNonce: 1,
  imageCropTargetId: null,
  setImageCropTargetId: (id) => set({ imageCropTargetId: id }),
  selectedIds: [],
  activeTool: 'select',
  correctionMode: 'brush',
  setCorrectionMode: (correctionMode) => set({ correctionMode }),
  correctionSize: 18,
  setCorrectionSize: (correctionSize) => set({ correctionSize }),
  correctionMargin: 3,
  setCorrectionMargin: (correctionMargin) => set({ correctionMargin }),
  blurBrushSize: 80,
  setBlurBrushSize: (size) =>
    set({ blurBrushSize: Math.max(10, Math.min(300, size)) }),
  blurBrushStrength: 60,
  setBlurBrushStrength: (strength) =>
    set({ blurBrushStrength: Math.max(1, Math.min(100, strength)) }),
  isSpacePanning: false,
  setIsSpacePanning: (val) => set({ isSpacePanning: val }),
  setActiveTool: (tool) => {
    const { selectedIds, elements } = get();
    const updates: Partial<PosterStore> = { activeTool: tool };

    if (tool === 'pen') {
      updates.pathToolMode = 'pen-straight';
      if (selectedIds.length === 1) {
        const el = elements.find((e) => e.id === selectedIds[0]);
        if (el?.type === 'path' || el?.type === 'line' || el?.type === 'polygon') {
          updates.pathEditTargetId = el.id;
        }
      }
    } else if (tool === 'direct' || tool === 'text' || tool === 'object-selection') {
      updates.pathToolMode = 'direct';
    } else {
      updates.pathToolMode = 'direct';
    }

    if (tool !== 'pen' && tool !== 'direct') {
      updates.pathEditTargetId = null;
    }

    if (tool !== 'pen') {
      updates.activeIslandIndex = null;
    }

    if (tool !== 'object-selection' && tool !== 'direct') {
      updates.marqueeLocalPath = null;
      updates.marqueeTargetId = null;
    }

    set(updates);
  },
  objectSelectionMode: 'ai',
  setObjectSelectionMode: (mode) => set((state) => state.objectSelectionMode === mode ? state : ({
    objectSelectionMode: mode,
    marqueeLocalPath: null,
    marqueeTargetId: null,
  })),
  marqueeLocalPath: null,
  marqueeTargetId: null,
  setMarqueePath: (path, targetId = null) => set({ marqueeLocalPath: path, marqueeTargetId: targetId }),
  updateMarqueePoint: (pathIndex, pointIndex, updates) => {
    const { marqueeLocalPath } = get();
    if (!marqueeLocalPath || !marqueeLocalPath[pathIndex] || !marqueeLocalPath[pathIndex][pointIndex]) return;
    const next = [...marqueeLocalPath];
    next[pathIndex] = [...next[pathIndex]];
    next[pathIndex][pointIndex] = { ...next[pathIndex][pointIndex], ...updates };
    set({ marqueeLocalPath: next });
  },
  featherSelection: async (amount) => {
    const { marqueeLocalPath } = get();
    if (!marqueeLocalPath) return;
    const { DetectionEngine } = await import('../selection/DetectionEngine');
    const engine = new DetectionEngine(null as any);
    const nextPaths = marqueeLocalPath.map(path => {
      const points = engine.featherPath(path as any, amount);
      return points.map(p => ({ x: p.x, y: p.y }));
    });
    set({ marqueeLocalPath: nextPaths });
  },
  expandContractSelection: async (amount) => {
    const { marqueeLocalPath } = get();
    if (!marqueeLocalPath) return;
    const { DetectionEngine } = await import('../selection/DetectionEngine');
    const engine = new DetectionEngine(null as any);
    const nextPaths = marqueeLocalPath.map(path => {
      const points = engine.expandContractPath(path as any, amount);
      return points.map(p => ({ x: p.x, y: p.y }));
    });
    set({ marqueeLocalPath: nextPaths });
  },
  confirmSelectionAsVector: async () => {
    const { marqueeLocalPath, marqueeTargetId, elements } = get();
    if (!marqueeLocalPath || marqueeLocalPath.length === 0) return;

    const target = elements.find(e => e.id === marqueeTargetId);
    const baseLeft = target?.left ?? 0;
    const baseTop = target?.top ?? 0;
    const scaleX = target?.scaleX ?? 1;
    const scaleY = target?.scaleY ?? 1;
    const angle = target?.angle ?? 0;

    // Merges all islands into a single path element with evenodd fill rule for holes.
    const pathPoints = marqueeLocalPath[0]?.map(p => ({ x: p.x, y: p.y })) ?? [];
    const islands = marqueeLocalPath.slice(1).map(island => island.map(p => ({ x: p.x, y: p.y })));

    if (pathPoints.length === 0) return;

    get().addElement({
      type: 'path',
      left: baseLeft,
      top: baseTop,
      scaleX,
      scaleY,
      angle,
      fill: { type: 'solid', color: '#1b7340' },
      stroke: '#0f172a',
      strokeWidth: 0,
      opacity: 0.5,
      pathPoints,
      islands: islands.length > 0 ? islands : undefined,
      fillRule: islands.length > 0 ? 'evenodd' : 'nonzero',
      closed: true,
    } as any);

    set({ marqueeLocalPath: null, marqueeTargetId: null });
  },
  pathEditTargetId: null,
  setPathEditTargetId: (id) => set({ pathEditTargetId: id }),
  pathToolMode: 'direct',
  setPathToolMode: (mode) => {
    const { selectedIds, elements } = get();
    const updates: Partial<PosterStore> = { pathToolMode: mode };
    if (mode === 'pen-straight' || mode === 'pen-curve') {
      updates.activeTool = 'pen';
      if (selectedIds.length === 1) {
        const el = elements.find((e) => e.id === selectedIds[0]);
        if (el?.type === 'path' || el?.type === 'line' || el?.type === 'polygon') {
          updates.pathEditTargetId = el.id;
        }
      }
    } else if (mode === 'direct') {
      updates.activeTool = 'direct';
    }
    set(updates);
  },
  penCreationMode: 'shape',
  setPenCreationMode: (mode) => set({ penCreationMode: mode }),
  penStrokeWidth: 4,
  setPenStrokeWidth: (width) =>
    set({ penStrokeWidth: Math.max(1, Math.min(48, width)) }),
  activePathId: null,
  setActivePathId: (id) => set((s) => ({
    activePathId: id,
    activeIslandIndex: s.activePathId === id ? s.activeIslandIndex : null
  })),
  activeIslandIndex: null,
  setActiveIslandIndex: (index) => set({ activeIslandIndex: index }),
  selectedPathNode: null,
  setSelectedPathNode: (sel) => set({ selectedPathNode: sel }),
  selectedPathHandle: null,
  setSelectedPathHandle: (sel) => set({ selectedPathHandle: sel }),
  pathPointSize: 12,
  setPathPointSize: (size) => set({ pathPointSize: size }),
  history: [{ elements: [], canvasWidth: DEFAULT_WIDTH, canvasHeight: DEFAULT_HEIGHT }],
  historyIndex: 0,
  fieldBindings: null,
  aiReference: null,
  remotePosterTemplates: [],
  remotePosterTemplatesLoadState: 'idle',
  remotePosterTemplatesLoadError: null,

  refreshRemotePosterTemplates: async () => {
    set({ remotePosterTemplatesLoadState: 'loading', remotePosterTemplatesLoadError: null });
    try {
      const list = await fetchPosterTemplateList();
      const full = await mapWithConcurrency(
        list,
        4,
        (item) => fetchPosterTemplateById(item.id).catch(() => null)
      );
      const templates = full.filter((t): t is PosterTemplateDefinition => t != null);
      set({
        remotePosterTemplates: templates,
        remotePosterTemplatesLoadState: 'ready',
        remotePosterTemplatesLoadError: null,
      });
    } catch (e) {
      set({
        remotePosterTemplates: [],
        remotePosterTemplatesLoadState: 'error',
        remotePosterTemplatesLoadError:
          e instanceof Error ? e.message : 'Failed to load cloud templates',
      });
    }
  },

  addElement: (el) => {
    get().pushHistory();
    const maxZ = Math.max(0, ...get().elements.map((e) => e.zIndex));
    const id = generateId();
    const element: PosterElement = { ...el, id, zIndex: maxZ + 1 } as PosterElement;
    set((s) => ({ elements: [...s.elements, element], selectedIds: [id] }));
  },

  addElementToBack: (el) => {
    get().pushHistory();
    const minZ = Math.min(0, ...get().elements.map((element) => element.zIndex));
    const id = generateId();
    const element: PosterElement = { ...el, id, zIndex: minZ - 1 } as PosterElement;
    set((state) => ({ elements: [...state.elements, element], selectedIds: [id] }));
  },

  batchImportMagicPoster: (payload) => {
    get().pushHistory();
    const maxZ = Math.max(0, ...get().elements.map((e) => e.zIndex));
    let z = maxZ + 1;
    const newEls: PosterElement[] = [];
    if (payload.background) {
      const id = generateId();
      newEls.push({ ...payload.background, id, zIndex: z++ } as PosterElement);
    }
    for (const im of payload.regionImages) {
      const id = generateId();
      newEls.push({ ...im, id, zIndex: z++ } as PosterElement);
    }
    for (const t of payload.texts) {
      const id = generateId();
      newEls.push({ ...t, id, zIndex: z++ } as PosterElement);
    }
    if (newEls.length === 0) return;
    const lastText = [...newEls].reverse().find((e) => e.type === 'text');
    const selectId = lastText?.id ?? newEls[newEls.length - 1]!.id;
    set((s) => ({
      elements: [...s.elements, ...newEls],
      selectedIds: [selectId],
    }));
  },

  updateElement: (id, updates) => {
    set((s) => ({
      elements: s.elements.map((e) =>
        e.id === id ? ({ ...e, ...updates } as PosterElement) : e
      ),
    }));
    scheduleHistoryPush(() => get().pushHistory());
  },

  separateImage: (id, subject, background, insets) => {
    const source = get().elements.find(el => el.id === id);
    if (source?.type !== 'image' || source.locked) return;
    const base: PosterImageElement = {
      ...source, src: background, layerName: 'Background', userPosterImageId: undefined, originalSrc: undefined,
    };
    // Fabric positions the rotated, scaled frame by its top-left corner.
    const dx = insets ? (source.flipHorizontal ? insets.right : insets.left) * Math.abs(source.scaleX) : 0;
    const dy = insets ? (source.flipVertical ? insets.bottom : insets.top) * Math.abs(source.scaleY) : 0;
    const radians = source.angle * Math.PI / 180;
    const cutout: PosterImageElement = {
      ...base, id: generateId(), src: subject, layerName: 'Subject', selectOpaquePixels: true,
      assetRole: undefined, backgroundLibraryLabel: undefined, reconstructionKey: undefined, reconstructionGroup: undefined,
      left: source.left + dx * Math.cos(radians) - dy * Math.sin(radians),
      top: source.top + dx * Math.sin(radians) + dy * Math.cos(radians),
      zIndex: source.zIndex + 1,
    };
    get().pushHistory();
    set(state => ({
      elements: state.elements.flatMap((el): PosterElement[] => {
        if (el.id === id) return [base, cutout];
        return [el.zIndex > source.zIndex ? { ...el, zIndex: el.zIndex + 1 } : el];
      }),
      selectedIds: [cutout.id],
    }));
    get().pushHistory();
  },

  finalizeAutomatic3DRender: (id, previewImage, getUpdates) => {
    const replacements = new Map<Poster3DTextElement, Poster3DTextElement>();
    const replacePreview = (elements: PosterElement[]) => elements.map((element) => {
      if (element.id !== id || element.type !== '3d-text' || element.image !== previewImage) return element;
      const existing = replacements.get(element);
      if (existing) return existing;
      const replacement = { ...element, ...getUpdates(element) };
      replacements.set(element, replacement);
      return replacement;
    });
    set((state) => ({
      elements: replacePreview(state.elements),
      history: state.history.map((snapshot) => ({ ...snapshot, elements: replacePreview(snapshot.elements) })),
    }));
  },

  removeElements: (ids) => {
    get().pushHistory();
    const toRemove = new Set(ids);
    set((s) => ({
      elements: s.elements.filter((e) => !toRemove.has(e.id)),
      selectedIds: s.selectedIds.filter((id) => !toRemove.has(id)),
    }));
  },

  duplicateElements: (ids) => {
    const { elements } = get();
    const toDupe = elements.filter((e) => ids.includes(e.id));
    if (toDupe.length === 0) return;
    get().pushHistory();
    const maxZ = Math.max(0, ...elements.map((e) => e.zIndex));
    const newEls: PosterElement[] = [];
    const newIds: string[] = [];
    toDupe.forEach((el, i) => {
      const id = generateId();
      newIds.push(id);
      const copy = JSON.parse(JSON.stringify(el)) as PosterElement;
      if (copy.type === '3d-text' || copy.type === 'image') {
        delete (copy as { userPosterImageId?: string }).userPosterImageId;
      }
      newEls.push({
        ...copy,
        id,
        left: el.left + 20,
        top: el.top + 20,
        zIndex: maxZ + 1 + i,
      });
    });
    set((s) => ({
      elements: [...s.elements, ...newEls],
      selectedIds: newIds,
    }));
  },

  setSelected: (ids) =>
    set((s) => {
      const a = s.selectedIds;
      const b = ids;
      if (a.length === b.length && a.every((id, i) => id === b[i])) {
        return s;
      }
      return { selectedIds: ids };
    }),

  bringForward: (ids) => {
    const els = get().elements;
    const sorted = [...els].sort((a, b) => a.zIndex - b.zIndex);
    const idsSet = new Set(ids);
    const toMove = sorted.filter((e) => idsSet.has(e.id));
    if (toMove.length === 0) return;
    const below = sorted.find((e) => !idsSet.has(e.id) && e.zIndex > toMove[toMove.length - 1].zIndex);
    if (!below) return;
    get().pushHistory();
    const belowZ = below.zIndex;
    set((s) => ({
      elements: s.elements.map((e) => {
        if (idsSet.has(e.id)) return { ...e, zIndex: belowZ };
        if (e.zIndex === belowZ) return { ...e, zIndex: e.zIndex - 1 };
        return e;
      }),
    }));
  },

  sendBackward: (ids) => {
    const sorted = [...get().elements].sort((a, b) => a.zIndex - b.zIndex);
    const idsSet = new Set(ids);
    const toMove = sorted.filter((e) => idsSet.has(e.id));
    if (toMove.length === 0) return;
    const above = [...sorted].filter((e) => !idsSet.has(e.id) && e.zIndex < toMove[0].zIndex).pop();
    if (!above) return;
    get().pushHistory();
    const aboveZ = above.zIndex;
    set((s) => ({
      elements: s.elements.map((e) => {
        if (idsSet.has(e.id)) return { ...e, zIndex: aboveZ };
        if (e.zIndex === aboveZ) return { ...e, zIndex: e.zIndex + 1 };
        return e;
      }),
    }));
  },

  bringToFront: (ids) => {
    get().pushHistory();
    const maxZ = Math.max(0, ...get().elements.map((e) => e.zIndex));
    const idsSet = new Set(ids);
    let nextZ = maxZ + 1;
    set((s) => ({
      elements: s.elements.map((e) =>
        idsSet.has(e.id) ? { ...e, zIndex: nextZ++ } : e
      ),
    }));
  },

  sendToBack: (ids) => {
    get().pushHistory();
    const minZ = Math.min(...get().elements.map((e) => e.zIndex), 0);
    const idsSet = new Set(ids);
    let nextZ = minZ - 1;
    set((s) => ({
      elements: s.elements.map((e) =>
        idsSet.has(e.id) ? { ...e, zIndex: nextZ-- } : e
      ),
    }));
  },

  reorderLayersFrontToBack: (orderedIds) => {
    const els = get().elements;
    if (orderedIds.length !== els.length || els.length === 0) return;
    const idSet = new Set(orderedIds);
    if (idSet.size !== orderedIds.length || els.some((e) => !idSet.has(e.id))) return;
    get().pushHistory();
    const n = orderedIds.length;
    const zById = new Map(orderedIds.map((id, i) => [id, n - i]));
    set((s) => ({
      elements: s.elements.map((e) => ({ ...e, zIndex: zById.get(e.id) ?? e.zIndex })),
    }));
  },

  setCanvasSize: (width, height) =>
    set((s) => {
      const { elements, canvasWidth, canvasHeight } = s;
      if (width === canvasWidth && height === canvasHeight) return s;

      // Keep the original composition centered, including when the aspect ratio changes.
      const scale = Math.min(width / canvasWidth, height / canvasHeight);
      const offsetX = (width - canvasWidth * scale) / 2;
      const offsetY = (height - canvasHeight * scale) / 2;
      const resized = {
        elements: elements.map((element) => scaleLayer(element, scale, offsetX, offsetY)),
        canvasWidth: width,
        canvasHeight: height,
      };
      const history = elements.length === 0 && s.history.length === 1 && s.history[0].elements.length === 0
        ? [resized]
        : appendHistory(
          appendHistory(s.history.slice(0, s.historyIndex + 1), { elements: elements.slice(), canvasWidth, canvasHeight }),
          resized,
        );
      return { ...resized, history, historyIndex: history.length - 1, fitCenterNonce: s.fitCenterNonce + 1 };
    }),

  setCanvasZoom: (zoom) => set({ canvasZoom: Math.max(0.1, Math.min(5, zoom)) }),

  setCanvasZoomFit: () =>
    set((s) => ({
      canvasZoom: 1,
      canvasPan: { x: 0, y: 0 },
      fitCenterNonce: s.fitCenterNonce + 1,
    })),

  setCanvasPan: (pan) => set({ canvasPan: pan }),

  setCanvasBackground: (bg) => set({ canvasBackground: normalizeBackground(bg) }),

  setElements: (elements) => set({ elements }),

  pushHistory: () => {
    const { elements, canvasWidth, canvasHeight, history, historyIndex } = get();
    const previous = history.slice(0, historyIndex + 1);
    const next = appendHistory(previous, { elements: elements.slice(), canvasWidth, canvasHeight });
    if (next !== previous) {
      set({ history: next, historyIndex: next.length - 1 });
    }
  },

  undo: () => set((s) => restoreHistory(s, s.historyIndex - 1)),

  redo: () => set((s) => restoreHistory(s, s.historyIndex + 1)),

  loadProject: (project, options) => {
    if (scheduleHistoryPushTimer) {
      clearTimeout(scheduleHistoryPushTimer);
      scheduleHistoryPushTimer = null;
    }
    const elements = (project.elements ?? []).filter(
      (el: { type?: string }) => el.type !== 'freehand'
    ) as PosterElement[];
    return set((s) => ({
      elements,
      canvasWidth: project.canvasWidth,
      canvasHeight: project.canvasHeight,
      canvasBackground: normalizeBackground(
        project.canvasBackground ?? (project.canvasBackgroundColor ? { type: 'solid', color: project.canvasBackgroundColor } : undefined)
      ),
      history: [{ elements: elements.slice(), canvasWidth: project.canvasWidth, canvasHeight: project.canvasHeight }],
      historyIndex: 0,
      canvasZoom: 1,
      canvasPan: { x: 0, y: 0 },
      fitCenterNonce: s.fitCenterNonce + 1,
      selectedIds: [],
      fieldBindings: options?.fieldBindings ?? null,
      aiReference: options?.aiReference ?? null,
      imageCropTargetId: null,
      pathEditTargetId: null,
      activePathId: null,
      activeIslandIndex: null,
      selectedPathNode: null,
      selectedPathHandle: null,
    }));
  },

  getProject: () => {
    const { elements, canvasWidth, canvasHeight, canvasBackground } = get();
    return { elements, canvasWidth, canvasHeight, canvasBackground };
  },

  getFieldBindings: () => get().fieldBindings,
}));
