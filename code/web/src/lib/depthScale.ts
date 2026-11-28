import type { ExpressionSpecification } from 'maplibre-gl'

// 수심 색 단계. 지도 침수 범위와 화면의 수심 게이지가 같은 색을 쓴다.
// 위험 단계(경보 기준)는 계약에 없으므로 색은 깊이만 나타낸다.
export const DEPTH_STOPS: ReadonlyArray<readonly [number, string]> = [
  [0, '#cfe5ff'],
  [0.15, '#7db7f5'],
  [0.5, '#2f7fe0'],
  [1, '#1a55a8'],
  [2, '#0f3570'],
]

export function depthColor(m: number): string {
  let color = DEPTH_STOPS[0][1]
  for (const [stop, c] of DEPTH_STOPS) if (m >= stop) color = c
  return color
}

/** properties.depth_range_m의 상한으로 칠하는 MapLibre 표현식 */
export const extentFillColor: ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['coalesce', ['at', 1, ['get', 'depth_range_m']], 0],
  ...DEPTH_STOPS.flatMap(([stop, c]) => [stop, c]),
] as unknown as ExpressionSpecification

/** 게이지 눈금. 성인 기준 대략의 높이로, 깊이를 몸으로 가늠하게 돕는 참고선이다. */
export const BODY_MARKS = [
  { m: 0.15, label: '발목' },
  { m: 0.5, label: '무릎' },
  { m: 1, label: '허리' },
] as const

export const GAUGE_MAX_M = 1.2
