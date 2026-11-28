// Pose thresholds shared by the city inset and the two family views.
export function poseLevelCm(depthCm) {
  if (depthCm < 4) return 0;
  if (depthCm < 32) return 1;
  return depthCm < 105 ? 2 : 3;
}
