import type { DataMode, Frame, Point } from '@/api/schema'

// 웹이 3D 모듈(code/simulator)에 전달하는 타입.

export interface FloodSceneFrame {
  runId: string
  point: Point
  dataMode: DataMode
  frame: Frame
}

export interface FloodScene {
  setFrame(input: FloodSceneFrame): void
  /** 위치 변경, 조회 실패 또는 선택 해제 */
  clear(): void
  /** 화면 종료 시 렌더 루프·리소스 해제 */
  dispose(): void
}

export type MountFloodScene = (container: HTMLElement) => FloodScene
