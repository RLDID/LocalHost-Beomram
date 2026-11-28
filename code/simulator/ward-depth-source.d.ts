import type { GuardianFrameKey, GuardianSceneInput } from './scene-data.js';

export interface WardDepthSource {
  selectLocation(siteId: string): void;
  beginUpdate(expectedKey?: GuardianFrameKey): number | null;
  setFrame(snapshot: GuardianSceneInput, ticket?: number | null): boolean;
  read(): { depth_cm: number | null };
  dispose(): void;
}
export function createWardDepthSource(): WardDepthSource;
