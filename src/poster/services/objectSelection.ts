import type { ObjectSelectionBox } from '../workers/objectSelectionMath';

export type ObjectSelectionRequest =
  | { type: 'select'; source: string; box: ObjectSelectionBox }
  | { type: 'apply'; invert: boolean };

export type ObjectSelectionResponse =
  | { type: 'progress'; message: string }
  | { type: 'result'; image: Blob }
  | { type: 'error'; message: string };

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
    return new Promise<Blob>((resolve, reject) => {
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
        if (response.type === 'result') resolve(response.image);
        else reject(new Error(response.message));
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
    select: (source: string, box: ObjectSelectionBox, onProgress: (message: string) => void) =>
      request({ type: 'select', source, box }, onProgress),
    apply: async (invert: boolean) => {
      const image = await request({ type: 'apply', invert });
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('The cutout could not be read.'));
        reader.readAsDataURL(image);
      });
    },
    dispose: () => stopWorker(new Error('Object selection was closed.')),
  };
}
