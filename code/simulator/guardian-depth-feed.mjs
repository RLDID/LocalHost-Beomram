/** Project one already-matched scenario frame to the family's only value (centimetres). */
export function readWardDepthCm(frame) {
  if (!frame || frame.quality !== 'estimated') return null;
  if (frame.depth_range_cm != null || frame.rangeCm != null || frame.depth_range_m != null) return null;

  if (Object.hasOwn(frame, 'depth_cm') || Object.hasOwn(frame, 'depth_range_cm')) return exact(frame.depth_cm);
  if (Object.hasOwn(frame, 'depthCm') || Object.hasOwn(frame, 'rangeCm')) return exact(frame.depthCm);

  const metres = exact(frame.depth_m);
  if (metres === null) return null;
  // Shift the decimal exponent so that a reported 0.29 m is exactly the same input as 29 cm.
  const [coefficient, exponent = '0'] = String(metres).split('e');
  return exact(Number(coefficient + 'e' + (Number(exponent) + 2)));
}

function exact(n) {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n || 0 : null;
}
