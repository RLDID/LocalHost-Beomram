/** Either the native metre risk, the T09 cm risk, or the simulator's normalized cm frame. */
export type WardDepthFrame = { quality: string } & (
  { depth_m: number | null; depth_range_m?: readonly [number, number] | null } |
  { depth_cm: number | null; depth_range_cm?: readonly [number, number] | null } |
  { depthCm: number | null; rangeCm?: readonly [number, number] | null }
);
export function readWardDepthCm(frame: WardDepthFrame | null | undefined): number | null;
