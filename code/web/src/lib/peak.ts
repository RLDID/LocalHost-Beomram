import type { ForecastResponse, Frame } from '@/api/schema'
import { bodyPartFor, frameDepthCm, waterLevelCm, type FrameDepthCm } from './body'

export interface Peak {
  frame: Frame
  /** 비교·막대용 높이(cm). 범위면 상한이다. */
  cm: number
  /** 화면 표기용 수심. 범위는 범위 그대로 둔다 (range_only는 범위만 제공한다). */
  depth: FrameDepthCm
}

/** 회차 안에서 수심이 가장 깊은 프레임. 값이 없으면 null. */
export function peakFrame(data: ForecastResponse | undefined): Peak | null {
  if (!data || data.status !== 'ok') return null
  let best: Peak | null = null
  for (const f of data.frames) {
    const depth = frameDepthCm(f)
    const cm = waterLevelCm(depth)
    if (cm !== null && (!best || cm > best.cm)) best = { frame: f, cm, depth }
  }
  return best
}

/** 최고 수심의 짧은 설명: 값이면 몸 부위, 범위면 '가능 범위'. */
export const peakNote = (p: Peak) =>
  p.depth.kind === 'value' ? bodyPartFor(p.depth.cm) : '가능 범위'
