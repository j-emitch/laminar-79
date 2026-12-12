/** A worker consumes rows without yielding to the browser. The same sampler
 * can run cooperatively on the main thread when workers are unavailable. */
export function finishSampling<T>(rows: Generator<void, T>): T {
  for (;;) {
    const step = rows.next();
    if (step.done) return step.value;
  }
}

/** Bound each fallback task to a few milliseconds plus one row. Returning
 * control between slices lets the browser dispatch input and draw frames. */
export function sampleInBackground(rows: Generator<void>): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const run = () => {
    const deadline = performance.now() + 3;
    do {
      if (rows.next().done) return;
    } while (performance.now() < deadline);
    timer = setTimeout(run, 0);
  };
  timer = setTimeout(run, 0);
  return () => clearTimeout(timer);
}
