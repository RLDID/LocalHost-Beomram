import { useState } from 'react'
import type { Point } from '@/api/schema'
import { AlertsScreen } from '@/alerts/AlertsScreen'
import { useFloodController } from '@/app/useFloodController'
import { AlertDetail } from '@/components/AlertDetail'
import { AlertBand } from '@/map/AlertBand'
import { MapScreen } from '@/map/MapScreen'
import type { Tab } from '@/map/tabs'
import { BottomTabs, TopNav } from '@/map/TopNav'
import { PlacesScreen } from '@/places/PlacesScreen'
import { MAX_PLACES, usePlacesStore } from '@/store/usePlacesStore'
import { alertPointOf } from '@/store/useViewStore'

export default function App() {
  const [tab, setTab] = useState<Tab>('map')
  const [detailOpen, setDetailOpen] = useState(false)
  // 상세에서 맨 앞에 보여줄 특보(누른 특보). 없으면 기본 정렬 순서
  const [detailId, setDetailId] = useState<string | null>(null)
  const openDetail = (alertId?: string) => {
    setDetailId(alertId ?? null)
    setDetailOpen(true)
  }
  const [adding, setAdding] = useState(false)
  const c = useFloodController({ onPointChosen: () => setTab('map') })
  const focused = c.activeAlerts.find((a) => a.alert_id === detailId)
  const detailAlerts = focused
    ? [focused, ...c.activeAlerts.filter((a) => a !== focused)]
    : c.activeAlerts

  const showOnMap = (p: Point) => c.choosePoint(p)
  const savePlace = () => {
    setTab('places')
    // 이미 최대 개수면 추가 창 대신 내 장소 화면의 최대 개수 안내를 보여준다
    if (usePlacesStore.getState().places.length < MAX_PLACES) setAdding(true)
  }

  return (
    <div className="flex h-full flex-col bg-canvas">
      <AlertDetail
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        alerts={detailAlerts}
        dataMode={c.dataMode}
      />
      <TopNav tab={tab} onTab={setTab} />
      <AlertBand
        query={c.alerts}
        alerts={c.activeAlerts}
        onOpenDetail={openDetail}
        onLocate={c.locateMe}
        locating={c.locationStatus === 'locating'}
      />
      {tab === 'map' && <MapScreen c={c} onSavePlace={savePlace} />}
      {tab === 'alerts' && (
        <AlertsScreen
          query={c.alerts}
          basePoint={alertPointOf({ point: c.point, nearby: c.nearby })}
          onOpenDetail={openDetail}
          onGoPlaces={() => setTab('places')}
          onShowOnMap={showOnMap}
        />
      )}
      {tab === 'places' && (
        <PlacesScreen
          selected={c.point}
          adding={adding}
          setAdding={setAdding}
          onShowOnMap={showOnMap}
        />
      )}
      <BottomTabs tab={tab} onTab={setTab} />
    </div>
  )
}
