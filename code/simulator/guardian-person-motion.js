// Controls for the authored character, in display cm. Water and ruler always use the original frame.
const poses = [[0, 0], [10, 1], [32, 1.74], [40, 2], [72, 2.68], [105, 3]];
export function articulationAt(depthCm, person = 'grandmother') {
  for (let i = 1; i < poses.length; i++) {
    const [hi, b] = poses[i];
    if (depthCm > hi) continue;
    const [lo, a] = poses[i - 1];
    return a + (b - a) * Math.max(0, (depthCm - lo) / (hi - lo));
  }
  const high = poses.at(-1);
  return high[1] + (person === 'adult-male' ? Math.min(1, (depthCm - high[0]) / 52) : 0);
}

export function poseAt(cm, person = 'grandmother') {
  if (cm === 0) return 'dry';
  if (cm < 32) return 'footing';
  if (cm < 56) return 'balance';
  if (cm < 105) return person === 'adult-male' ? 'wide-stance' : 'cane-support';
  return 'high-brace';
}

const ease = x => x * x * (3 - 2 * x);
function pulse(t, start, peak, hold, end) {
  if (t <= start || t >= end) return 0;
  if (t < peak) return ease((t - start) / (peak - start));
  return t <= hold ? 1 : 1 - ease((t - hold) / (end - hold));
}

// First reach away from the stick, then load the planted hand and settle over both feet.
export function motionCycle(phase) {
  const reach = pulse(phase, 0, 0.16, 0.23, 0.44);
  const load = pulse(phase, 0.25, 0.52, 0.65, 0.94);
  return { shift: load - reach, glance: pulse(phase, 0.01, 0.3, 0.48, 0.87) };
}
