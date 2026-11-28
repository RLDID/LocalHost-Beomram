import weatherExamples from '../../../data/examples/rain-weather-patterns.json' with {type: 'json'}
import rainRecords from '../../../data/examples/rain-observations.json' with {type: 'json'}

// Values in each synthetic curve are the displayed trailing 60-minute rainfall (mm).
// The pattern clock starts when the operator selects it, irrespective of the calendar date.
const hourlyKnots = [0, 60, 90, 120]
const stages = ['rain-none', 'rain-advisory', 'rain-warning', 'rain-extreme']
function plannedRain(id) {
  const values = weatherExamples.patterns.find(pattern => pattern.id === id).rain_mm_by_scenario
  return stages.map((key, index) => [hourlyKnots[index], values[key]])
}

const specs = [
  {id: 'moderate-rain', label: '보통 비', description: '시간당 16mm 안팎의 비가 잠시 고였다가 빠지는 흐름입니다.',
    knots: [[0, 5], [30, 16], [60, 16], [90, 10], [120, 0], [300, 0]]},
  {id: 'short-burst', label: '단시간 폭우', description: '짧게 강해진 비가 그친 뒤에도 저지대의 물이 남습니다.',
    knots: [...plannedRain('short-burst'), [150, 20], [180, 0], [540, 0]]},
  {id: 'sustained-rain', label: '장시간 호우', description: '밤새 이어지는 비로 물이 쌓이고, 비가 잦아든 뒤 서서히 빠집니다.',
    knots: [...plannedRain('sustained-rain'), [720, 60], [960, 24], [1080, 0], [1440, 0]]},
  {id: 'second-wave', label: '재집중 호우', description: '첫 호우 뒤 물이 빠지는 동안 날이 개었다가 두 번째 강한 비가 내립니다.',
    knots: [[0, 12], [30, 125], [65, 100], [90, 0], [390, 0], [420, 165], [490, 130], [540, 0], [960, 0]]},
  ...rainRecords.events.map(event => {
    const start = event.observations[0].start_at
    const end = event.observations.at(-1).end_at
    return {
      id: event.id, label: event.station.name + ' · ' + event.label,
      description: start.slice(0, 10) + ' ' + start.slice(11, 16) + '–' + end.slice(11, 16) +
        ' ' + event.station.name + ' 관측 강수(' + event.observations.map(o => o.rain_mm).join(' → ') +
        'mm)를 선택 지점에 적용합니다. 이후 배수와 수심·경보는 합성입니다.',
      source: {label: '기상청 ' + event.station.name + ' 관측', url: event.source_url},
      step: true, knots: [...event.observations.map((o, index) => [index * 60, o.rain_mm]), [120, 0], [540, 0]],
    }
  }),
]

// Cache minute samples once, so seeking six hours and playing six hours agree. Storage
// is an illustrative response to rainfall above 8 mm/h, with a 66-minute drainage time.
// Its scale is calibrated to the site's published danger-stage sample in weatherFrame.
const curves = new Map()
for (const {id, knots, step} of specs) {
  const samples = []
  let segment = 0
  let storage = 0
  let alarmEpoch = 0, previousLevel = 0
  for (let minute = 0; minute <= knots.at(-1)[0]; minute++) {
    while (segment + 1 < knots.length && minute >= knots[segment + 1][0]) segment++
    const [t0, r0] = knots[segment], [t1, r1] = knots[segment + 1] ?? knots[segment]
    const rain = step || t0 === t1 ? r0 : r0 + (r1 - r0) * (minute - t0) / (t1 - t0)
    if (minute) storage = storage * Math.exp(-1 / 66) + Math.max(0, samples[minute - 1].rain - 8) * 0.028
    const water = minute === knots.at(-1)[0] || storage < 0.5 ? 0 : Math.round(storage)
    const phase = water >= 40 || rain >= 120 ? 'danger' : water >= 10 || rain >= 45 ? 'warning'
      : minute > 0 && rain === 0 && water === 0 ? 'cleared' : 'outlook'
    const level = phase === 'danger' ? 2 : phase === 'warning' ? 1 : 0
    if (level > previousLevel) alarmEpoch++
    previousLevel = level
    samples.push({rain: Math.round(rain * 10) / 10, water, phase, alarmEpoch})
  }
  curves.set(id, samples)
}

export const patterns = [
  {id: 'baseline', label: '기본 4단계', description: '호우 예고에서 특보·침수 위험을 거쳐 해제합니다.', duration_minutes: 35},
  ...specs.map(({id, label, description, knots, source}) => ({
    id, label, description, duration_minutes: knots.at(-1)[0], ...(source && {source}),
  })),
]

export function patternSample(id, elapsedMinutes) {
  const curve = curves.get(id)
  if (!curve) return null
  if (elapsedMinutes < 0) return {rain: 0, water: 0, phase: 'outlook', minute: 0}
  const minute = Math.min(Math.floor(elapsedMinutes), curve.length - 1)
  return {...curve[minute], minute}
}
