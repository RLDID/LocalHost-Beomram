import { useState } from 'react'

export const MIN_HEIGHT = 80
export const MAX_HEIGHT = 220
export const clampHeight = (v: number) => Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(v)))

/** 이 기기에 기억하는 키(cm). 저장이 막혀도 이번 방문 동안은 쓴다. */
export function useStoredHeight(key: string, fallback: number) {
  const [height, setHeight] = useState(() => {
    try {
      const v = Number(window.localStorage.getItem(key))
      return v >= MIN_HEIGHT && v <= MAX_HEIGHT ? v : fallback
    } catch {
      return fallback
    }
  })
  const change = (v: number) => {
    const next = clampHeight(v)
    setHeight(next)
    try {
      window.localStorage.setItem(key, String(next))
    } catch {
      /* 저장이 막혀도 이번 방문 동안은 쓴다 */
    }
  }
  return [height, change] as const
}

export type BodyType = 'toddler' | 'child' | 'adult'
/** 키로 고르는 인물: 100cm 이하 영유아, 140cm 이하 초등학생, 그보다 크면 성인 */
export const bodyTypeOf = (cm: number): BodyType =>
  cm <= 100 ? 'toddler' : cm <= 140 ? 'child' : 'adult'
export const BODY_TYPE_LABEL: Record<BodyType, string> = {
  toddler: '영유아',
  child: '초등학생',
  adult: '성인',
}
