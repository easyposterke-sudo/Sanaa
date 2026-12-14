import { describe, it, expect, beforeEach, vi } from 'vitest';
import { usePosterStore } from './posterStore';
import { getPosterExportPlan } from '../utils/exportPoster';
import type { PosterElement, PosterTextElement, PosterElementInput } from '../types';

function makeTextEl(overrides: Partial<PosterTextElement> = {}): PosterElementInput {
  return {
    type: 'text',
    text: 'Hello',
    left: 100,
    top: 50,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    opacity: 1,
    fontSize: 24,
    fontFamily: 'Arial',
    fill: '#000000',
    ...overrides,
  } as PosterElementInput;
}

function resetStore() {
  usePosterStore.setState({
    elements: [],
    canvasWidth: 800,
    canvasHeight: 600,
    canvasBackground: { type: 'solid', color: '#ffffff' },
    canvasZoom: 1,
    canvasPan: { x: 0, y: 0 },
    fitCenterNonce: 1,
    selectedIds: [],
    history: [{ elements: [], canvasWidth: 800, canvasHeight: 600 }],
    historyIndex: 0,
    fieldBindings: null,
    aiReference: null,
    penCreationMode: 'shape',
    penStrokeWidth: 4,
  });
}

beforeEach(() => {
  resetStore();
  vi.useFakeTimers();
});

describe('addElement', () => {
  it('adds an element and assigns id + zIndex', () => {
    const store = usePosterStore.getState();
    store.addElement(makeTextEl());
    const elements = usePosterStore.getState().elements;
    expect(elements).toHaveLength(1);
    expect(elements[0].id).toMatch(/^el_/);
    expect(elements[0].zIndex).toBe(1);
    expect((elements[0] as PosterTextElement).text).toBe('Hello');
  });

  it('selects the newly added element', () => {
    usePosterStore.getState().addElement(makeTextEl());
    const { selectedIds, elements } = usePosterStore.getState();
    expect(selectedIds).toEqual([elements[0].id]);
  });

  it('assigns incrementing zIndex values', () => {
    const store = usePosterStore.getState();
    store.addElement(makeTextEl({ text: 'First' }));
    store.addElement(makeTextEl({ text: 'Second' }));
    const elements = usePosterStore.getState().elements;
    expect(elements[1].zIndex).toBeGreaterThan(elements[0].zIndex);
  });
});

describe('addElementToBack', () => {
  it('adds a selected element below every existing layer', () => {
    usePosterStore.getState().addElement(makeTextEl({ text: 'Foreground' }));
    usePosterStore.getState().addElementToBack({
      type: 'image',
      src: '/api/poster-backgrounds/bg-1/file',
      left: 0,
      top: 0,
      scaleX: 1,
      scaleY: 1,
      angle: 0,
      opacity: 1,
      locked: true,
    });

    const state = usePosterStore.getState();
    const background = state.elements.find((element) => element.type === 'image');
    const foreground = state.elements.find((element) => element.type === 'text');
    expect(background?.zIndex).toBeLessThan(foreground?.zIndex ?? 0);
    expect(state.selectedIds).toEqual([background?.id]);
  });
});

describe('separateImage', () => {
  it('keeps neighboring layers in order, aligns a flipped rotated cutout and undoes the split as one edit', () => {
    const store = usePosterStore.getState();
    store.addElement(makeTextEl());
    store.addElement({
      type: 'image', src: 'photo', originalSrc: 'unmasked', userPosterImageId: 'library',
      left: 100, top: 40, scaleX: 2, scaleY: 0.5, angle: 90, opacity: 1,
      flipHorizontal: true, assetRole: 'background', adjustBrightness: 15,
    });
    store.addElement(makeTextEl());
    const original = usePosterStore.getState().elements;
    store.separateImage(original[1].id, 'cutout', 'filled', { left: 5, top: 10, right: 20, bottom: 30 });
    const layers = usePosterStore.getState().elements;
    expect(layers.map(el => el.zIndex)).toEqual([1, 2, 3, 4]);
    expect(layers[1]).toMatchObject({ id: original[1].id, layerName: 'Background', src: 'filled', left: 100, top: 40, originalSrc: undefined, userPosterImageId: undefined });
    expect(layers[2]).toMatchObject({ layerName: 'Subject', src: 'cutout', angle: 90, adjustBrightness: 15, left: 95, top: 80, assetRole: undefined, selectOpaquePixels: true });
    expect(usePosterStore.getState().selectedIds).toEqual([layers[2].id]);
    store.undo();
    expect(usePosterStore.getState().elements).toEqual(original);
    store.redo();
    expect(usePosterStore.getState().elements).toEqual(layers);
  });

  it('does not split a locked image', () => {
    const store = usePosterStore.getState();
    store.addElement({ type: 'image', src: 'photo', left: 0, top: 0, scaleX: 1, scaleY: 1, angle: 0, opacity: 1, locked: true });
    const original = usePosterStore.getState().elements;
    store.separateImage(original[0].id, 'cutout', 'background');
    expect(usePosterStore.getState().elements).toBe(original);
  });
});

describe('updateElement', () => {
  it('updates properties of an existing element', () => {
    usePosterStore.getState().addElement(makeTextEl());
    const id = usePosterStore.getState().elements[0].id;
    usePosterStore.getState().updateElement(id, { left: 200 });
    expect(usePosterStore.getState().elements[0].left).toBe(200);
  });

  it('does not affect other elements', () => {
    const store = usePosterStore.getState();
    store.addElement(makeTextEl({ text: 'A' }));
    store.addElement(makeTextEl({ text: 'B' }));
    const els = usePosterStore.getState().elements;
    usePosterStore.getState().updateElement(els[0].id, { left: 999 });
    expect(usePosterStore.getState().elements[1].left).toBe(100);
  });
});

describe('removeElements', () => {
  it('removes elements by id', () => {
    const store = usePosterStore.getState();
    store.addElement(makeTextEl({ text: 'A' }));
    store.addElement(makeTextEl({ text: 'B' }));
    const id = usePosterStore.getState().elements[0].id;
    usePosterStore.getState().removeElements([id]);
    const remaining = usePosterStore.getState().elements;
    expect(remaining).toHaveLength(1);
    expect((remaining[0] as PosterTextElement).text).toBe('B');
  });

  it('clears selection for removed elements', () => {
    usePosterStore.getState().addElement(makeTextEl());
    const id = usePosterStore.getState().elements[0].id;
    usePosterStore.getState().setSelected([id]);
    usePosterStore.getState().removeElements([id]);
    expect(usePosterStore.getState().selectedIds).toEqual([]);
  });
});

describe('duplicateElements', () => {
  it('creates a copy with offset and new id', () => {
    usePosterStore.getState().addElement(makeTextEl({ left: 50, top: 80 }));
    const id = usePosterStore.getState().elements[0].id;
    usePosterStore.getState().duplicateElements([id]);
    const elements = usePosterStore.getState().elements;
    expect(elements).toHaveLength(2);
    expect(elements[1].id).not.toBe(id);
    expect(elements[1].left).toBe(70);
    expect(elements[1].top).toBe(100);
  });
});

describe('undo / redo', () => {
  // The store pushes history BEFORE each mutation (capturing the pre-state).
  // The latest state is only recorded when the next action calls pushHistory.
  // In tests we call pushHistory() after the last mutation to flush it.

  it('undo reverts to previous state', () => {
    usePosterStore.getState().addElement(makeTextEl({ text: 'First' }));
    usePosterStore.getState().addElement(makeTextEl({ text: 'Second' }));
    usePosterStore.getState().pushHistory();
    expect(usePosterStore.getState().elements).toHaveLength(2);
    usePosterStore.getState().undo();
    expect(usePosterStore.getState().elements).toHaveLength(1);
    expect((usePosterStore.getState().elements[0] as PosterTextElement).text).toBe('First');
  });

  it('redo re-applies undone state', () => {
    usePosterStore.getState().addElement(makeTextEl({ text: 'First' }));
    usePosterStore.getState().addElement(makeTextEl({ text: 'Second' }));
    usePosterStore.getState().pushHistory();
    usePosterStore.getState().undo();
    expect(usePosterStore.getState().elements).toHaveLength(1);
    usePosterStore.getState().redo();
    expect(usePosterStore.getState().elements).toHaveLength(2);
  });

  it('undo at the start is a no-op', () => {
    usePosterStore.getState().undo();
    expect(usePosterStore.getState().elements).toEqual([]);
  });

  it('redo at the end is a no-op', () => {
    usePosterStore.getState().addElement(makeTextEl());
    usePosterStore.getState().pushHistory();
    usePosterStore.getState().redo();
    expect(usePosterStore.getState().elements).toHaveLength(1);
  });

  it('multiple undos walk back through history', () => {
    usePosterStore.getState().addElement(makeTextEl({ text: 'A' }));
    usePosterStore.getState().addElement(makeTextEl({ text: 'B' }));
    usePosterStore.getState().addElement(makeTextEl({ text: 'C' }));
    usePosterStore.getState().pushHistory();
    expect(usePosterStore.getState().elements).toHaveLength(3);
    usePosterStore.getState().undo();
    expect(usePosterStore.getState().elements).toHaveLength(2);
    usePosterStore.getState().undo();
    expect(usePosterStore.getState().elements).toHaveLength(1);
  });
});

describe('setCanvasSize', () => {
  it('updates width and height', () => {
    usePosterStore.getState().setCanvasSize(1920, 1080);
    const { canvasWidth, canvasHeight } = usePosterStore.getState();
    expect(canvasWidth).toBe(1920);
    expect(canvasHeight).toBe(1080);
  });

  it('bumps fitCenterNonce', () => {
    const before = usePosterStore.getState().fitCenterNonce;
    usePosterStore.getState().setCanvasSize(1920, 1080);
    expect(usePosterStore.getState().fitCenterNonce).toBe(before + 1);
  });

  it('fits a print-size AI poster to A4 while keeping its layers editable', () => {
    const store = usePosterStore.getState();
    const canvasWidth = 2480;
    const canvasHeight = 3508;
    const elements: PosterElement[] = [
      { id: 'guide', type: 'image', src: 'original.webp', left: 0, top: 0, scaleX: 1, scaleY: 1,
        angle: 0, opacity: 1, zIndex: 1, locked: true, excludeFromExport: true },
      { id: 'shape', type: 'path', left: -30, top: 700, scaleX: 1, scaleY: 1, angle: 12, opacity: 1,
        zIndex: 2, stroke: '#000000', strokeWidth: 10, fill: '#ffffff',
        pathPoints: [{ x: 0, y: 0, outX: 100, outY: 50 }, { x: 300, y: 120 }] },
      { id: 'title', type: 'text', text: 'Lumakanda', left: 440, top: 1250, scaleX: 0.8, scaleY: 1,
        angle: 0, opacity: 1, zIndex: 3, fontSize: 192, width: 1000, fill: '#ffffff', fontFamily: 'Arial',
        reconstructionKey: 'headline', curve: 30 },
    ];
    const aiReference = { dataUrl: 'original.webp', width: canvasWidth, height: canvasHeight };
    store.loadProject({ elements, canvasWidth, canvasHeight }, { aiReference });
    store.setSelected(['shape', 'title']);

    store.setCanvasSize(794, 1123);

    const resized = store.getProject();
    expect(resized).toMatchObject({ canvasWidth: 794, canvasHeight: 1123 });
    const scale = 1123 / canvasHeight;
    const offsetX = (794 - canvasWidth * scale) / 2;
    expect(resized.elements).toEqual(elements.map((element) => ({
      ...element,
      left: element.left * scale + offsetX,
      top: element.top * scale,
      scaleX: element.scaleX * scale,
      scaleY: element.scaleY * scale,
    })));
    expect(usePosterStore.getState().aiReference).toBe(aiReference);
    expect(usePosterStore.getState().selectedIds).toEqual(['shape', 'title']);
    expect(getPosterExportPlan(canvasWidth, canvasHeight, 2).safe).toBe(false);
    expect(getPosterExportPlan(resized.canvasWidth, resized.canvasHeight, 2)).toMatchObject({
      safe: true, width: 1588, height: 2246,
    });

    store.undo();
    expect(store.getProject()).toMatchObject({ elements, canvasWidth, canvasHeight });
    store.redo();
    expect(store.getProject()).toEqual(resized);

    store.updateElement('title', { text: 'Updated title' });
    vi.advanceTimersByTime(400);
    expect(store.getProject().elements[2]).toMatchObject({ type: 'text', text: 'Updated title' });
    store.undo();
    expect(store.getProject()).toEqual(resized);
  });

  it('centers the composition for a different aspect ratio and retains the last edit before resizing', () => {
    const store = usePosterStore.getState();
    store.addElement(makeTextEl());
    const [element] = store.getProject().elements;
    store.updateElement(element.id, { left: 120 });

    store.setCanvasSize(400, 500);
    expect(store.getProject().elements[0]).toMatchObject({ left: 60, top: 125, scaleX: 0.5, scaleY: 0.5 });
    store.setCanvasSize(400, 500);
    vi.advanceTimersByTime(400);
    store.undo();
    expect(store.getProject()).toMatchObject({ canvasWidth: 800, canvasHeight: 600, elements: [{ left: 120 }] });
    store.redo();
    expect(store.getProject()).toMatchObject({ canvasWidth: 400, canvasHeight: 500, elements: [{ left: 60 }] });
  });
});

describe('setCanvasZoom', () => {
  it('clamps zoom between 0.1 and 5', () => {
    usePosterStore.getState().setCanvasZoom(0.01);
    expect(usePosterStore.getState().canvasZoom).toBe(0.1);
    usePosterStore.getState().setCanvasZoom(10);
    expect(usePosterStore.getState().canvasZoom).toBe(5);
  });
});

describe('setCanvasBackground', () => {
  it('accepts a solid background', () => {
    usePosterStore.getState().setCanvasBackground({ type: 'solid', color: '#ff0000' });
    expect(usePosterStore.getState().canvasBackground).toEqual({ type: 'solid', color: '#ff0000' });
  });
});

describe('pen creation settings', () => {
  it('switches between filled shapes and open lines', () => {
    usePosterStore.getState().setPenCreationMode('line');
    expect(usePosterStore.getState().penCreationMode).toBe('line');
    usePosterStore.getState().setPenCreationMode('shape');
    expect(usePosterStore.getState().penCreationMode).toBe('shape');
  });

  it('clamps the default open-line thickness', () => {
    usePosterStore.getState().setPenStrokeWidth(100);
    expect(usePosterStore.getState().penStrokeWidth).toBe(48);
    usePosterStore.getState().setPenStrokeWidth(0);
    expect(usePosterStore.getState().penStrokeWidth).toBe(1);
  });
});

describe('loadProject', () => {
  it('loads elements, dimensions, and resets history', () => {
    const project = {
      elements: [
        { id: 'x1', type: 'text', text: 'Loaded', left: 10, top: 10, scaleX: 1, scaleY: 1, angle: 0, opacity: 1, fontSize: 16, fontFamily: 'Arial', fill: '#000', zIndex: 1 },
      ],
      canvasWidth: 500,
      canvasHeight: 400,
      canvasBackground: { type: 'solid' as const, color: '#cccccc' },
    };
    usePosterStore.getState().loadProject(project as any);
    const state = usePosterStore.getState();
    expect(state.elements).toHaveLength(1);
    expect(state.canvasWidth).toBe(500);
    expect(state.canvasHeight).toBe(400);
    expect(state.historyIndex).toBe(0);
    expect(state.canvasZoom).toBe(1);
  });

  it('filters out freehand elements', () => {
    const project = {
      elements: [
        { id: 'x1', type: 'text', text: 'Keep', left: 0, top: 0, scaleX: 1, scaleY: 1, angle: 0, opacity: 1, fontSize: 16, fontFamily: 'Arial', fill: '#000', zIndex: 1 },
        { id: 'x2', type: 'freehand', left: 0, top: 0, scaleX: 1, scaleY: 1, angle: 0, opacity: 1, zIndex: 2 },
      ],
      canvasWidth: 800,
      canvasHeight: 600,
    };
    usePosterStore.getState().loadProject(project as any);
    expect(usePosterStore.getState().elements).toHaveLength(1);
  });

  it('keeps the AI reference session-only and clears it on the next ordinary load', () => {
    const project = { elements: [], canvasWidth: 800, canvasHeight: 600 };
    const aiReference = { dataUrl: 'data:image/webp;base64,AAAA', width: 800, height: 600 };
    usePosterStore.getState().loadProject(project, { aiReference });
    expect(usePosterStore.getState().aiReference).toBe(aiReference);
    expect(usePosterStore.getState().getProject()).not.toHaveProperty('aiReference');
    usePosterStore.getState().loadProject(project);
    expect(usePosterStore.getState().aiReference).toBeNull();
  });
});

describe('getProject', () => {
  it('returns current project state', () => {
    usePosterStore.getState().addElement(makeTextEl());
    const project = usePosterStore.getState().getProject();
    expect(project.elements).toHaveLength(1);
    expect(project.canvasWidth).toBe(800);
    expect(project.canvasHeight).toBe(600);
    expect(project.canvasBackground).toBeDefined();
  });
});

describe('z-ordering', () => {
  function addThree() {
    const store = usePosterStore.getState();
    store.addElement(makeTextEl({ text: 'A' }));
    store.addElement(makeTextEl({ text: 'B' }));
    store.addElement(makeTextEl({ text: 'C' }));
    return usePosterStore.getState().elements;
  }

  it('bringToFront moves element to highest zIndex', () => {
    const els = addThree();
    usePosterStore.getState().bringToFront([els[0].id]);
    const updated = usePosterStore.getState().elements;
    const first = updated.find((e) => e.id === els[0].id)!;
    const maxZ = Math.max(...updated.map((e) => e.zIndex));
    expect(first.zIndex).toBe(maxZ);
  });

  it('sendToBack moves element to lowest zIndex', () => {
    const els = addThree();
    usePosterStore.getState().sendToBack([els[2].id]);
    const updated = usePosterStore.getState().elements;
    const last = updated.find((e) => e.id === els[2].id)!;
    const minZ = Math.min(...updated.map((e) => e.zIndex));
    expect(last.zIndex).toBe(minZ);
  });
});
