/**
 * Whether the crop frame belongs to the image the server will publish.
 *
 * A Drive photo's preview arrives asynchronously after an edit, and its pixel
 * size is measured after that. Until both have caught up, the frame's fractions
 * describe an older image: a small straighten changes the size by under the
 * server's 1% aspect tolerance, so the server would accept the stale frame and
 * crop a region the reviewer never saw.
 */
export function frameIsCurrent(s: {
  isDrive: boolean;
  frameSrc: string | null;
  measuredSrc: string | null;
  previewParamsKey: string | null;
  paramsKey: string;
}): boolean {
  if (!s.frameSrc || s.measuredSrc !== s.frameSrc) return false;
  return !s.isDrive || s.previewParamsKey === s.paramsKey;
}
