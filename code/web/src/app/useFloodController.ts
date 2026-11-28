import { useMemo } from 'react'
import { successfulData, useAlerts, useForecast } from '@/api/queries'
import type { Point } from '@/api/schema'
import type { FloodSceneFrame } from '@/scene/types'
import { isActiveFloodAlert } from '@/lib/alerts'
import { readPosition } from '@/lib/browserLocation'
import { alertPointOf, demoPointOf, useViewStore } from '@/store/useViewStore'

/**
 * 웹이 조회와 선택을 소유한다. 앱 화면과 시연 화면이 같은 규칙을 쓰도록
 * 특보·예측 조회, 선택 지점·프레임, 3D에 넘길 입력을 한곳에서 만든다.
 */
export function useFloodController(options: { onPointChosen?: () => void } = {}) {
  const store = useViewStore()
  const { point, nearby, frameIndex, selectPoint, setLocationStatus, setNearby } = store
  const demoPoint = demoPointOf({ nearby })

  const alerts = useAlerts(alertPointOf({ point, nearby }))
  const forecast = useForecast(point)

  // 재조회 실패 시 남아 있는 이전 응답은 지도·3D·표식에 쓰지 않는다.
  const forecastData = successfulData(forecast)
  const alertsData = successfulData(alerts)

  const frame = forecastData?.frames[frameIndex] ?? null
  // 상세에 보여줄 발효 중 특보. 홍수 특보를 맨 앞에 둔다.
  const activeAlerts = (alertsData?.alerts ?? [])
    .filter((a) => a.state === 'active')
    .sort((a, b) => Number(isActiveFloodAlert(b)) - Number(isActiveFloodAlert(a)))
  const dataMode = forecastData?.data_mode ?? alertsData?.data_mode

  // 같은 프레임을 지도와 3D에 함께 넘긴다.
  const sceneInput = useMemo<FloodSceneFrame | null>(() => {
    const data = forecastData
    if (!data || !frame || !data.run_id) return null
    return { runId: data.run_id, point: data.point, dataMode: data.data_mode, frame }
  }, [forecastData, frame])

  const choosePoint = (next: Point) => {
    selectPoint(next)
    options.onPointChosen?.()
  }

  const locateMe = () => {
    if (!('geolocation' in navigator)) {
      setLocationStatus('unsupported')
      return
    }
    setLocationStatus('locating')
    void readPosition({ enableHighAccuracy: true, timeout: 10_000 }).then(
      (pos) => {
        setLocationStatus('granted')
        const here = { lat: pos.coords.latitude, lon: pos.coords.longitude }
        // 시연 지점도 같은 위치를 가리키도록 현재 위치를 함께 갱신한다.
        setNearby(here)
        choosePoint(here)
      },
      () => setLocationStatus('denied'),
    )
  }

  return {
    ...store,
    alerts,
    forecast,
    forecastData,
    alertsData,
    frame,
    activeAlerts,
    dataMode,
    sceneInput,
    choosePoint,
    demoPoint,
    chooseDemoPoint: () => choosePoint(demoPoint),
    locateMe,
    locationFailed: store.locationStatus === 'denied' || store.locationStatus === 'unsupported',
  }
}
