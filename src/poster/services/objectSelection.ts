import type { ObjectSelectionBox } from '../workers/objectSelectionMath';
import type { ObjectSelectionOutline } from '../workers/objectSelectionOutline';
import type { SubjectInsets } from '../store/posterStore';

export type ObjectSelectionAction = 'keep-subject' | 'delete-subject' | 'separate' | 'separate-fill' | 'remove-fill';
export type SelectionStroke = {
  mode: 'add' | 'subtract';
  size: number;
  points: { x: number; y: number }[];
};

export type ObjectSelectionRequest =
  | { type: 'select'; source: string; box: ObjectSelectionBox }
  | { type: 'refine'; strokes: SelectionStroke[] }
  | { type: 'apply'; action: ObjectSelectionAction; trim: boolean };

type ObjectSelectionResult =
  | { type: 'outline'; outline: ObjectSelectionOutline }
  | { type: 'image'; image: Blob; background?: Blob; insets?: SubjectInsets };

export type ObjectSelectionResponse =
  | ObjectSelectionResult
  | { type: 'progress'; message: string }
  | { type: 'error'; message: string };

function imageUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('The edited image could not be read.'));
    reader.readAsDataURL(blob);
  });
}

/** The selection tool owns one worker for its model sessions and current image embedding. */
export function createObjectSelection() {
  let worker: Worker | null = null;
  let stopRequest: ((error: Error) => void) | null = null;

  function stopWorker(error: Error) {
    worker?.terminate();
    worker = null;
    stopRequest?.(error);
  }

  function request(input: ObjectSelectionRequest, onProgress?: (message: string) => void) {
    return new Promise<ObjectSelectionResult>((resolve, reject) => {
      if (stopRequest) {
        reject(new Error('Object selection is already processing this image.'));
        return;
      }

      worker ??= new Worker(new URL('../workers/objectSelection.worker.ts', import.meta.url), {
        type: 'module',
        name: 'sanaa-object-selection',
      });
      const currentWorker = worker;
      const timer = setTimeout(() => {
        stopWorker(new Error('Object selection took too long. Try drawing the box again.'));
      }, 120_000);

      function finish() {
        clearTimeout(timer);
        currentWorker.onmessage = null;
        currentWorker.onerror = null;
        stopRequest = null;
      }

      stopRequest = (error) => {
        finish();
        reject(error);
      };
      currentWorker.onmessage = (event: MessageEvent<ObjectSelectionResponse>) => {
        const response = event.data;
        if (response.type === 'progress') {
          onProgress?.(response.message);
          return;
        }
        finish();
        if (response.type === 'error') reject(new Error(response.message));
        else resolve(response);
      };
      currentWorker.onerror = () => {
        stopWorker(new Error('The object selection engine could not start. Try drawing the box again.'));
      };
      try {
        currentWorker.postMessage(input);
      } catch (error) {
        stopWorker(error instanceof Error ? error : new Error('Could not start object selection.'));
      }
    });
  }

  return {
    select: async (source: string, box: ObjectSelectionBox, onProgress: (message: string) => void) => {
      const result = await request({ type: 'select', source, box }, onProgress);
      if (result.type !== 'outline') throw new Error('The selection outline could not be read.');
      return result.outline;
    },
    refine: async (strokes: SelectionStroke[]) => {
      const result = await request({ type: 'refine', strokes });
      if (result.type !== 'outline') throw new Error('The edited outline could not be read.');
      return result.outline;
    },
    apply: async (action: ObjectSelectionAction, trim: boolean, onProgress?: (message: string) => void) => {
      const result = await request({ type: 'apply', action, trim }, onProgress);
      if (result.type !== 'image') throw new Error('The edited image could not be read.');
      const src = await imageUrl(result.image);
      const background = result.background && await imageUrl(result.background);
      return { src, background, insets: result.insets };
    },
    dispose: () => stopWorker(new Error('Object selection was closed.')),
  };
}
