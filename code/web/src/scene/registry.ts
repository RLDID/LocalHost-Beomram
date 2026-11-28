import type { MountFloodScene } from './types'

/**
 * 3D 장면 모듈 연결 자리 (code/simulator).
 * 모듈이 준비되면 여기서 mountFloodScene을 가져와 넘긴다. 예:
 *   import { mountFloodScene } from '../../../simulator/...'
 *   export const floodSceneMount: MountFloodScene | undefined = mountFloodScene
 * 연결 전(undefined)에는 지도 화면이 같은 프레임으로 몸 기준 대체 그림을 그린다.
 */
export const floodSceneMount: MountFloodScene | undefined = undefined
