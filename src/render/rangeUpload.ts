import type { BufferAttribute } from 'three';

/** Report changed rows to Three. Hidden objects can skip an upload, so
 * keep earlier edits in the same span until the next draw consumes it. */
export function createRangeUploader(attribute: BufferAttribute) {
  const range = { start: 0, count: 0 };
  return (first: number, end: number) => {
    const stride = attribute.itemSize;
    let start = first * stride;
    let stop = end * stride;
    for (const pending of attribute.updateRanges) {
      start = Math.min(start, pending.start);
      stop = Math.max(stop, pending.start + pending.count);
    }
    range.start = start;
    range.count = stop - start;
    attribute.clearUpdateRanges();
    attribute.updateRanges.push(range);
    attribute.needsUpdate = true;
  };
}
