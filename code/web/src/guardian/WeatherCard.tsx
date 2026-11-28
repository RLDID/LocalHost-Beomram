import type { CurrentWeather } from './api'
import { RainfallReading } from './RainfallReading'
import { timeText } from './api'

export function WeatherCard({ weather, sentAt }: { weather: CurrentWeather; sentAt?: string }) {
  return (
    <article className="care-weather-card" aria-label="현재 날씨 안내 카드">
      <h3>해운대 현재 날씨</h3>
      {sentAt && <p>가족이 보낸 카드 · {timeText(sentAt)}</p>}
      <RainfallReading mode="current" weather={weather} />
    </article>
  )
}
