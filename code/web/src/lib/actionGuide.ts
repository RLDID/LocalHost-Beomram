// 이 요령은 기상청 '호우' 행동요령 요약이라, 홍수·호우 특보에만 보여준다.
const GUIDE_ALERT_TYPES: ReadonlySet<string> = new Set([
  'flood_advisory',
  'flood_warning',
  'heavy_rain_advisory',
  'heavy_rain_warning',
])

// 호우·침수 행동 요령. 기상청 '자연재난행동요령(호우)'의 항목을 의미 그대로 짧게 요약했다.
// 문구를 바꿀 때는 원문을 다시 확인하고, 행정안전부 국민재난안전포털의 국민행동요령과도 대조한다.
// 수심별로 다른 안내는 하지 않는다: 계약과 공식 자료에 수심별 기준이 없다.

export const ACTION_GUIDE_SOURCE = {
  name: '기상청 자연재난행동요령(호우)',
  url: 'https://www.weather.go.kr/w/hazard/safety-guide.do',
} as const

const FLOOD_GUIDE = [
  {
    title: '특보가 발표되면',
    items: [
      '외출을 줄이고 기상·재난 정보를 수시로 확인하세요.',
      '하천·계곡·방파제 근처에 있다면 안전한 곳으로 옮기세요.',
      '저지대·상습 침수 지역·지하 공간에서는 높은 곳으로 옮기세요.',
      '하천변·저지대에 세운 차는 옮기고, 지하주차장 출입을 피하세요.',
      '노약자·어린이·장애인 가족과 이웃의 안부를 확인하세요.',
    ],
  },
  {
    title: '물이 차오르기 시작하면',
    items: [
      '건물 안에 물이 조금이라도 차면 즉시 높은 곳이나 대피 장소로 가세요.',
      '침수된 도로·지하차도·다리와 물살이 센 곳에는 다가가지 마세요.',
      '가스를 잠그고, 젖은 손으로 전기 설비를 만지지 마세요.',
      '물에 갇혔다면 무리하게 건너지 말고 119에 신고하세요.',
    ],
  },
] as const

export type ActionGuide = typeof FLOOD_GUIDE

/**
 * 특보 종류에 맞는 행동 요령. 준비된 안내가 없는 종류(예: 강풍)는 null을 돌려주고,
 * 화면은 행동 요령을 생략한다. 엉뚱한 종류의 안내를 보여주지 않기 위해서다.
 */
export function actionGuideFor(type: string | undefined): ActionGuide | null {
  return type !== undefined && GUIDE_ALERT_TYPES.has(type) ? FLOOD_GUIDE : null
}
