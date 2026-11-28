import { create } from 'zustand'
import type { Point } from '@/api/schema'

/** 공통 시연 지점 demo-01. */
export const DEMO_POINT: Point = { lat: 35.54, lon: 129.31 }

export type LocationStatus = 'idle' | 'locating' | 'granted' | 'denied' | 'unsupported'

interface ViewState {
  /** 침수 예측을 조회할 지점. null이면 아직 선택 전. */
  point: Point | null
  /** 시작할 때 지도를 옮긴 현재 위치. 지점을 고르기 전에는 특보를 이 위치 기준으로 조회한다. */
  nearby: Point | null
  /** 같은 예측 응답 안에서 선택한 프레임 위치. */
  frameIndex: number
  locationStatus: LocationStatus
  selectPoint: (point: Point) => void
  selectFrame: (index: number) => void
  setLocationStatus: (status: LocationStatus) => void
  setNearby: (point: Point) => void
  clear: () => void
}

export const useViewStore = create<ViewState>((set) => ({
  point: null,
  nearby: null,
  frameIndex: 0,
  locationStatus: 'idle',
  selectPoint: (point) => set({ point, frameIndex: 0 }),
  selectFrame: (frameIndex) => set({ frameIndex }),
  setLocationStatus: (locationStatus) => set({ locationStatus }),
  setNearby: (nearby) => set({ nearby }),
  clear: () => set({ point: null, frameIndex: 0 }),
}))

/** 특보를 조회할 위치: 선택 지점 → 시작 시 지도를 옮긴 현재 위치 → 시연 지점. 지도와 특보가 같은 곳을 가리키게 한다. */
export const alertPointOf = ({ point, nearby }: Pick<ViewState, 'point' | 'nearby'>): Point =>
  point ?? nearby ?? DEMO_POINT

/**
 * '시연 지점' 버튼·D 키가 고르는 위치: 현재 위치를 받았으면 그곳, 없으면 공통 시연 지점 demo-01.
 * 시연할 때 내 위치와 시연 지점이 같은 곳을 가리키게 한다. 가짜 API는 이 위치 주변에 demo-01 범위를 그린다.
 */
export const demoPointOf = ({ nearby }: Pick<ViewState, 'nearby'>): Point => nearby ?? DEMO_POINT
