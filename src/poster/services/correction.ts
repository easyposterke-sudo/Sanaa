import type { LocalizedBlurStroke } from '../localizedBlurBrush';

export interface CorrectionRequest {
  source: string;
  stroke: Omit<LocalizedBlurStroke, 'strength'>;
  mode: 'brush' | 'gap';
  margin: number;
}

export type CorrectionResponse = { image: Blob } | { error: string };

export function correctImage(request: CorrectionRequest, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL('../workers/correction.worker.ts', import.meta.url), { type: 'module' });
    const cancel = () => {
      worker.terminate();
      reject(new Error('Correction cancelled.'));
    };
    signal.addEventListener('abort', cancel, { once: true });
    const finish = () => {
      signal.removeEventListener('abort', cancel);
      worker.terminate();
    };
    worker.onerror = () => {
      finish();
      reject(new Error('Could not start the correction tool.'));
    };
    worker.onmessage = ({ data }: MessageEvent<CorrectionResponse>) => {
      finish();
      if ('error' in data) return reject(new Error(data.error));
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Could not read the corrected layer.'));
      reader.readAsDataURL(data.image);
    };
    worker.postMessage(request);
  });
}
