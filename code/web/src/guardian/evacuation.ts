import { bodyPartFor } from '@/lib/body'
import type { DepthFrameCm, Guidance, Risk } from './api'

/** 어르신 보행 위험 수심(cm). 약 20~30cm 범위 중 보수적인 하한. 1차 출처 미확인 시연 가정값이다. */
export const ELDER_WALK_LIMIT_CM = 20
/** 출발 마감 = 위험 수심 도달 시각 - 여유(분) */
export const DEPARTURE_MARGIN_MIN = 30

const round = (cm: number) => Math.round(cm * 10) / 10

/** 화면용 수심(cm). 구간은 상한, 자료 없음은 null. */
export function frameCm(f: Pick<DepthFrameCm, 'quality' | 'depth_cm' | 'depth_range_cm'>) {
  if (f.quality === 'estimated' && f.depth_cm !== null) return f.depth_cm
  if (f.quality === 'range_only' && f.depth_range_cm) return f.depth_range_cm[1]
  return null
}

export function frameLabel(f: Pick<DepthFrameCm, 'quality' | 'depth_cm' | 'depth_range_cm'>) {
  if (f.quality === 'estimated' && f.depth_cm !== null) return `${round(f.depth_cm)}cm`
  if (f.quality === 'range_only' && f.depth_range_cm)
    return `${round(f.depth_range_cm[0])}~${round(f.depth_range_cm[1])}cm`
  return '자료 없음'
}

/** 지금 등록 지점의 수심 프레임 (risk의 현재 값) */
export function currentFrame(risk: Risk | null | undefined): DepthFrameCm | null {
  if (!risk) return null
  return {
    valid_at: risk.frame_key.valid_at ?? '',
    quality: risk.quality as DepthFrameCm['quality'],
    depth_cm: risk.depth_cm ?? null,
    depth_range_cm: risk.depth_range_cm ?? null,
    reason: risk.reason ?? null,
  }
}

export const bodyWord = (cm: number) => bodyPartFor(cm).replace(' 아래', '')

export function peakOf(series: DepthFrameCm[]) {
  let best: { valid_at: string; cm: number } | null = null
  for (const f of series) {
    const cm = frameCm(f)
    if (cm !== null && (best === null || cm > best.cm)) best = { valid_at: f.valid_at, cm }
  }
  return best
}

/** 위험 수심 이상인 첫 시각과 그 뒤 처음 내려가는 시각. 자료 없음은 건너뛴다. */
export function dangerWindow(series: DepthFrameCm[], limitCm = ELDER_WALK_LIMIT_CM) {
  let from: string | null = null
  let to: string | null = null
  for (const f of series) {
    const cm = frameCm(f)
    if (cm === null) continue
    if (cm >= limitCm && from === null) from = f.valid_at
    else if (cm < limitCm && from !== null && to === null) to = f.valid_at
  }
  return { from, to }
}

export function suggestDeparture(series: DepthFrameCm[]) {
  const { from } = dangerWindow(series)
  return from ? new Date(Date.parse(from) - DEPARTURE_MARGIN_MIN * 60_000).toISOString() : null
}

export const GUIDANCE_TEXT: Record<Guidance, { title: string; detail: string }> = {
  leave_early: { title: '지금 밖으로 일찍 나가세요', detail: '물이 차기 전에 대피 장소로 가세요' },
  go_upstairs: { title: '위층으로 올라가세요', detail: '1층 천장보다 물이 낮을 때만 안전해요' },
  stay_upstairs: {
    title: '밖에 나가지 말고 위층으로',
    detail: '물속을 걷거나 차로 이동하지 마세요',
  },
}

/** 시연 시각이 출발 마감에 도달하면 위층 대피, 그 전에는 조기 대피를 안내한다. */
export function defaultGuidance(departureAt: string | null, simNow: number): Guidance {
  return departureAt && Date.parse(departureAt) <= simNow ? 'stay_upstairs' : 'leave_early'
}

export const alertLabelOf = (level?: string) =>
  level === 'warning' ? '호우경보(모의)' : level === 'advisory' ? '호우주의보(모의)' : null
