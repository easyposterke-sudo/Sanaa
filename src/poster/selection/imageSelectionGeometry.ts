import { util, type FabricImage } from 'fabric';
import type { ObjectSelectionBox } from '../workers/objectSelectionMath';

/** The image portion Fabric draws, in the source bitmap's pixel coordinates. */
export function getImageSelectionGeometry(image: FabricImage) {
  const source = image.getOriginalSize();
  const cropX = Math.max(0, image.cropX);
  const cropY = Math.max(0, image.cropY);
  return {
    source,
    cropX,
    cropY,
    width: Math.max(0, Math.min(image.width, source.width - cropX)),
    height: Math.max(0, Math.min(image.height, source.height - cropY)),
    left: -image.width / 2,
    top: -image.height / 2,
    matrix: image.calcTransformMatrix(),
  };
}

export function getImageSelectionBox(image: FabricImage, path: { x: number; y: number }[]): ObjectSelectionBox | null {
  const { matrix, left, top, cropX, cropY, width, height, source } = getImageSelectionGeometry(image);
  const inverse = util.invertTransform(matrix);
  const points = path.map((point) => util.transformPoint(point, inverse));
  const xs = points.map((point) => Math.max(0, Math.min(width, point.x - left)));
  const ys = points.map((point) => Math.max(0, Math.min(height, point.y - top)));
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  const x1 = Math.max(...xs);
  const y1 = Math.max(...ys);
  if (!(x1 - x0 >= 2 && y1 - y0 >= 2)) return null;
  return [(x0 + cropX) / source.width, (y0 + cropY) / source.height, (x1 + cropX) / source.width, (y1 + cropY) / source.height];
}
