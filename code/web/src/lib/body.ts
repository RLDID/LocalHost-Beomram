import type { Frame } from '@/api/schema'
import { describeDepth } from './format'

// 몸 기준 수심 표현. 기준 키 170cm 성인의 대략적인 높이로, 깊이를 몸으로 가늠하게 돕는 예시다.
export const BODY_HEIGHT_CM = 170
export const BODY_SCALE_MAX_CM = 100
/**
 * 몸 그림에 칠할 수 있는 최고 수면(cm). 사람 키(170cm)보다 약간 위까지 그려,
 * 1.5m 같은 깊은 수심도 그림과 숫자가 맞게 한다. 이보다 깊으면 머리 위까지 잠긴 것으로 그린다.
 */
export const WATER_DRAW_MAX_CM = 180
/** 몸 그림 좌표: 지면 y, 1cm당 px, 전체 높이 */
export const FIGURE = { ground: 236, pxPerCm: 1.25, height: 250 } as const

const parts = [
  { upTo: 0, label: '물 없음' },
  { upTo: 15, label: '발목 아래' },
  { upTo: 35, label: '종아리 아래' },
  { upTo: 55, label: '무릎 아래' },
  { upTo: 80, label: '허벅지 아래' },
  { upTo: 105, label: '허리 아래' },
] as const

export function bodyPartFor(cm: number): string {
  for (const p of parts) if (cm <= p.upTo) return p.label
  return '허리 위'
}

export const toCm = (m: number) => Math.round(m * 100)

export type FrameDepthCm =
  | { kind: 'value'; cm: number; label: string }
  | { kind: 'range'; lo: number; hi: number; label: string }
  | { kind: 'unavailable'; label: string; reason: string }

/** 프레임 수심을 cm 단위 화면 표기로 바꾼다. 0cm도 유효한 예측이다. */
export function frameDepthCm(frame: Frame): FrameDepthCm {
  const d = describeDepth(frame)
  if (d.kind === 'value')
    return { kind: 'value', cm: toCm(d.depthM), label: `${toCm(d.depthM)} cm` }
  if (d.kind === 'range') {
    const [lo, hi] = d.range.map(toCm)
    return { kind: 'range', lo, hi, label: `${lo}~${hi} cm` }
  }
  return { kind: 'unavailable', label: '자료 없음', reason: d.reason }
}

/** 몸 그림에 칠할 수면 높이(cm). 범위는 상한, 자료 없음은 null. */
export const waterLevelCm = (d: FrameDepthCm) =>
  d.kind === 'value' ? d.cm : d.kind === 'range' ? d.hi : null

/** 수면 높이의 세로 위치(0~1, 위에서부터). 말풍선을 수면에 맞추는 데 쓴다. */
export const waterTopRatio = (levelCm: number) =>
  (FIGURE.ground - Math.min(levelCm, WATER_DRAW_MAX_CM) * FIGURE.pxPerCm) / FIGURE.height
