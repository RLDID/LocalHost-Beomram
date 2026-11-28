import type { GuardianSceneInput, GuardianFrameKey, GuardianFeatureCollection, GuardianGeometry } from './guardian-scene.js';

export function mountNaverFloodMap(options: {
  container: HTMLElement; person?: HTMLElement; appId?: string; quality?: 'auto' | 'low' | 'high';
}): {
  beginUpdate(): number;
  resetCamera(): void;
  selectLocation(siteId: string): void;
  setFrame(snapshot: GuardianSceneInput, ticket?: number): boolean;
  setExtent(key: GuardianFrameKey, extent: GuardianFeatureCollection | null): boolean;
  setGeometry(data: GuardianGeometry): boolean;
  dispose(): void;
};
