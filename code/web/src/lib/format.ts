import type { Extent, Frame } from '@/api/schema'

const kstTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

const kstDateTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  month: 'long',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

/** UTC ISO 시각을 한국시간 "18:00" 형식으로. */
export const formatKstTime = (iso: string) => kstTime.format(new Date(iso))
export const formatKstDateTime = (iso: string) => kstDateTime.format(new Date(iso))

const meters = (m: number) => `${Number(m.toFixed(2))}m`

export type DepthView =
  | { kind: 'value'; label: string; depthM: number }
  | { kind: 'range'; label: string; range: [number, number] }
  | { kind: 'unavailable'; label: string; reason: string }

/** 프레임의 quality에 따라 수심을 구분해 표시한다. 0m도 유효한 예측이다. */
export function describeDepth(frame: Frame): DepthView {
  if (frame.quality === 'estimated' && frame.depth_m !== null) {
    return { kind: 'value', label: meters(frame.depth_m), depthM: frame.depth_m }
  }
  if (frame.quality === 'range_only' && frame.depth_range_m) {
    const [lo, hi] = frame.depth_range_m
    return { kind: 'range', label: `${Number(lo.toFixed(2))}~${meters(hi)}`, range: [lo, hi] }
  }
  return {
    kind: 'unavailable',
    label: '수심 자료 없음',
    reason: frame.reason ?? '미산출 사유가 제공되지 않았습니다',
  }
}

export type ExtentView = 'missing' | 'empty' | 'present'

/** extent=null(자료 없음)과 빈 FeatureCollection(침수 도형 없음)을 구분한다. */
export function describeExtent(extent: Extent | null): { kind: ExtentView; label: string } {
  if (extent === null) return { kind: 'missing', label: '주변 범위 자료 없음' }
  if (extent.features.length === 0) {
    return { kind: 'empty', label: '분석 구역 안에 예상 침수 영역 없음' }
  }
  return { kind: 'present', label: `예상 침수 영역 ${extent.features.length}곳` }
}

const statusLabels: Record<string, string> = {
  no_data: '예측 자료가 아직 없습니다',
  out_of_coverage: '지원 범위 밖의 지점입니다',
}

export const describeLookupStatus = (status: string) => statusLabels[status] ?? null
