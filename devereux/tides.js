// Join the hourly tide file (tide-history.json) with the newer months from /devereux/api/tides.
// Both hold hundredths of a foot on an hourly UTC grid, null where missing; newer values win.
export function joinTides(file, recent) {
  if (!recent) return file;
  const step = file.step_h * 3600000;
  const shift = Math.round((Date.parse(recent.start_utc) - Date.parse(file.start_utc)) / step);
  if (shift < 0) return file;
  const join = (a, b) => {
    const out = a.slice();
    while (out.length < shift + b.length) out.push(null);
    b.forEach((v, i) => { if (v != null) out[shift + i] = v; });
    return out;
  };
  return { ...file, observed: join(file.observed, recent.observed), predicted: join(file.predicted || [], recent.predicted) };
}
