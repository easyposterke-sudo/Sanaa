import { useCallback, useEffect, useRef, useState } from 'react';
import { createObjectSelection, type ObjectSelectionAction, type SelectionStroke } from '../services/objectSelection';
import { usePosterStore } from '../store/posterStore';
import type { PosterImageElement } from '../types';
import type { ObjectSelectionBox } from '../workers/objectSelectionMath';
import type { ObjectSelectionOutline } from '../workers/objectSelectionOutline';

type Target = Pick<PosterImageElement, 'id' | 'src'>;
type Preview = { target: Target; outline: ObjectSelectionOutline; strokes: SelectionStroke[] };

function isCurrentTarget(target: Target) {
  const store = usePosterStore.getState();
  const image = store.elements.find((element) => element.id === target.id);
  return store.activeTool === 'object-selection' && store.objectSelectionMode === 'ai' &&
    !store.imageCropTargetId && image?.type === 'image' && image.src === target.src && !image.locked;
}

export function usePosterObjectSelection(active: boolean) {
  const activeRef = useRef(active);
  activeRef.current = active;
  const worker = useRef<ReturnType<typeof createObjectSelection> | null>(null);
  const revision = useRef(0);
  const running = useRef(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'box' | SelectionStroke['mode']>('box');
  const [size, setSize] = useState(24);

  const release = useCallback(() => {
    revision.current++;
    worker.current?.dispose();
    worker.current = null;
    running.current = false;
  }, []);

  const clear = useCallback(() => {
    if (running.current) release();
    setBusy(false);
    setPreview(null);
    setMode('box');
    setStatus(null);
  }, [release]);

  useEffect(() => {
    if (!active) clear();
    return release;
  }, [active, clear, release]);

  const select = useCallback(async (target: Target, box: ObjectSelectionBox) => {
    if (!activeRef.current || !isCurrentTarget(target) || running.current) return;
    const request = ++revision.current;
    const client = (worker.current ??= createObjectSelection());
    running.current = true;
    setBusy(true);
    setStatus('Preparing the image…');
    try {
      const outline = await client.select(target.src, box, (message) => {
        if (request === revision.current) setStatus(message);
      });
      if (request !== revision.current) return;
      if (!isCurrentTarget(target)) {
        setStatus('The image changed. Draw another box to select an object.');
        return;
      }
      setPreview({ target, outline, strokes: [] });
      setStatus('Separate layers to move the subject independently.');
    } catch (error) {
      if (request === revision.current) setStatus(error instanceof Error ? error.message : 'Object selection failed.');
    } finally {
      if (request === revision.current) {
        running.current = false;
        setBusy(false);
      }
    }
  }, []);

  async function refine(stroke?: SelectionStroke) {
    if (!preview || !worker.current || running.current || !isCurrentTarget(preview.target)) return;
    const strokes = stroke ? [...preview.strokes, stroke] : preview.strokes.slice(0, -1);
    const request = ++revision.current;
    running.current = true;
    setBusy(true);
    try {
      const outline = await worker.current.refine(strokes);
      if (request !== revision.current) return;
      setPreview({ ...preview, outline, strokes });
      setStatus('Separate layers to move the subject independently.');
    } catch (error) {
      if (request === revision.current) setStatus(error instanceof Error ? error.message : 'Could not refine the selection.');
    } finally {
      if (request === revision.current) {
        running.current = false;
        setBusy(false);
      }
    }
  }

  async function apply(action: ObjectSelectionAction) {
    if (!preview || !worker.current || running.current) return;
    const { target } = preview;
    if (!isCurrentTarget(target)) {
      clear();
      setStatus('The image changed. Draw another box to select an object.');
      return;
    }
    const request = ++revision.current;
    running.current = true;
    setBusy(true);
    setStatus(action === 'separate-fill' || action === 'remove-fill'
      ? 'Filling the background from nearby details…' : 'Applying selection…');
    try {
      const image = usePosterStore.getState().elements.find(el => el.id === target.id);
      // Frame-relative effects need the original canvas dimensions on both layers.
      const trim = image?.type === 'image' && (image.mask ?? 'none') === 'none'
        && (image.edge ?? 'none') === 'none' && !image.textureOverlay;
      const result = await worker.current.apply(action, trim, message => {
        if (request === revision.current) setStatus(message);
      });
      if (request !== revision.current) return;
      if (!isCurrentTarget(target)) throw new Error('The image changed. Draw another box to select an object.');
      const store = usePosterStore.getState();
      if (result.background) {
        store.separateImage(target.id, result.src, result.background, result.insets);
      } else {
        store.pushHistory();
        store.updateElement(target.id, { src: result.src, originalSrc: undefined, userPosterImageId: undefined });
        store.pushHistory();
        store.setSelected([target.id]);
      }
      store.setActiveTool('select');
    } catch (error) {
      if (request === revision.current) setStatus(error instanceof Error ? error.message : 'The selection could not be applied.');
    } finally {
      if (request === revision.current) {
        running.current = false;
        setBusy(false);
      }
    }
  }

  return {
    preview: active && preview && isCurrentTarget(preview.target) ? preview : null,
    status: active ? status : null, busy, select, apply, clear, refine, mode, setMode, size, setSize,
  };
}
