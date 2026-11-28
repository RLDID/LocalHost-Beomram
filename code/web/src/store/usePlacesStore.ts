import { create } from 'zustand'
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware'
import type { Point } from '@/api/schema'

// 내 장소 목록: 이 기기의 브라우저에만 저장한다(개인 위치 이력을 서버에 남기지 않는 팀 원칙).
// 단, 예상 수심을 보여 주려고 조회할 때는 각 장소 좌표가 예측 API로 전송된다(화면에 안내).

export type PlaceKind = 'home' | 'work' | 'other'

export interface Place {
  id: string
  name: string
  kind: PlaceKind
  point: Point
}

export const MAX_PLACES = 10
export const MAX_NAME = 20

interface PlacesState {
  places: Place[]
  add: (place: Omit<Place, 'id'>) => void
  remove: (id: string) => void
}

// 사생활 보호 모드 등에서 localStorage 접근이 막혀도 앱이 동작하도록 감싼다.
const safeStorage: StateStorage = {
  getItem: (k) => {
    try {
      return window.localStorage.getItem(k)
    } catch {
      return null
    }
  },
  setItem: (k, v) => {
    try {
      window.localStorage.setItem(k, v)
    } catch {
      /* 저장 실패는 무시: 이번 방문 동안만 유지된다 */
    }
  },
  removeItem: (k) => {
    try {
      window.localStorage.removeItem(k)
    } catch {
      /* noop */
    }
  },
}

const newId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`

export const usePlacesStore = create<PlacesState>()(
  persist(
    (set) => ({
      places: [],
      add: (place) =>
        set((s) =>
          s.places.length >= MAX_PLACES
            ? s
            : {
                places: [
                  ...s.places,
                  { ...place, name: place.name.trim().slice(0, MAX_NAME), id: newId() },
                ],
              },
        ),
      remove: (id) => set((s) => ({ places: s.places.filter((p) => p.id !== id) })),
    }),
    { name: 'beomram.places.v1', storage: createJSONStorage(() => safeStorage) },
  ),
)

/** 이름 검사. 화면에 보여줄 오류 문구 또는 null. */
export function validatePlaceName(name: string): string | null {
  const t = name.trim()
  if (!t) return '장소 이름을 입력하세요'
  if (t.length > MAX_NAME) return `이름은 ${MAX_NAME}자 이내로 입력하세요`
  return null
}
