import { CloudRain } from 'lucide-react'
import type { CurrentWeather, EnvironmentMode } from './api'

const observedTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

export function RainfallReading({ mode, weather, scenarioMm }: {
  mode: EnvironmentMode
  weather: CurrentWeather
  scenarioMm?: number | null
}) {
  const scenario = mode === 'scenario'
  const at = weather?.observed_at
  const rain = scenario ? scenarioMm : weather?.rain_1h_mm
  const available = (scenario || weather?.status !== 'unavailable') && typeof rain === 'number' && Number.isFinite(rain)
  const source = scenario ? '가상 시나리오' : '해운대 현재 날씨'
  return (
    <section className="care-rainfall" aria-label={source}>
      <h2><CloudRain size={18} aria-hidden /> 최근 1시간 강수량</h2>
      <strong>{available ? `${rain} mm` : scenario ? '가상 강수값 없음' : '관측값 없음'}</strong>
      <span className="care-muted">{scenario ? source : <>해운대 ·{' '}
        {at && Number.isFinite(Date.parse(at))
          ? <time dateTime={at}>{observedTime.format(new Date(at))} KST 관측</time>
          : '관측 시각 미제공'}
        {weather?.status === 'stale' && ' · 오래된 관측'}
      </>}</span>
    </section>
  )
}
