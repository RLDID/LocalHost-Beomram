import 'maplibre-gl/dist/maplibre-gl.css'
import { setWorkerUrl, type StyleSpecification } from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { useCallback, useEffect, useRef } from 'react'
import {
  AttributionControl,
  Layer,
  Map,
  Marker,
  Source,
  type MapLayerMouseEvent,
  type MapRef,
} from 'react-map-gl/maplibre'
import type { Extent, Point } from '@/api/schema'
import { extentFillColor } from '@/lib/depthScale'
import { locationPermission, readPosition } from '@/lib/browserLocation'
import { DEMO_POINT } from '@/store/useViewStore'

// maplibre-gl v6은 워커 파일 위치를 스스로 계산하는데, Vite 번들링 후에는 그 경로가 깨진다.
// 워커를 자산으로 내보내고 주소를 직접 지정한다 (개발 서버·빌드 공통).
setWorkerUrl(workerUrl)

const vworldKey = import.meta.env.VITE_VWORLD_KEY

// VWorld 키가 있으면 국내 배경 지도, 없으면 OSM 타일로 개발한다.
const baseStyle: StyleSpecification = {
  version: 8,
  sources: {
    base: vworldKey
      ? {
          type: 'raster',
          tiles: [`https://api.vworld.kr/req/wmts/1.0.0/${vworldKey}/Base/{z}/{y}/{x}.png`],
          tileSize: 256,
          maxzoom: 19,
          attribution: '© VWorld',
        }
      : {
          type: 'raster',
          tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
          tileSize: 256,
          maxzoom: 19,
          attribution: '© OpenStreetMap contributors',
        },
  },
  layers: [{ id: 'base', type: 'raster', source: 'base' }],
}

interface Props {
  point: Point | null
  extent: Extent | null
  onSelectPoint: (point: Point) => void
  /** 시작할 때 현재 위치로 지도를 옮겼으면 그 좌표를 알린다. 특보를 지도와 같은 위치로 맞추는 데 쓴다. */
  onLocateNearby?: (point: Point) => void
  /** 지도를 처음 만들 때의 중심. 없으면 선택 지점, 그것도 없으면 시연 지점. */
  initialCenter?: Point | null
  /** 첫 화면의 선형 확대 배율. MapLibre 줌 레벨은 배율이 두 배가 될 때마다 1씩 증가한다. */
  initialScale?: number
  /** 'panel': 앱 화면처럼 지도 위에 패널·시트가 떠 있을 때 그만큼 비켜서 지점을 보여준다. */
  focusPadding?: 'panel' | 'none' | 'screen'
}

export function FloodMap({
  point,
  extent,
  onSelectPoint,
  onLocateNearby,
  focusPadding = 'panel',
  initialCenter,
  initialScale = 1,
}: Props) {
  const mapRef = useRef<MapRef>(null)
  const pointRef = useRef(point)
  const onLocateNearbyRef = useRef(onLocateNearby)
  useEffect(() => {
    pointRef.current = point
    onLocateNearbyRef.current = onLocateNearby
  }, [point, onLocateNearby])

  // 이미 허용된 위치만 자동으로 사용한다. 다른 경우에는 사용자가 지도에서 직접 선택한다.
  useEffect(() => {
    if (!navigator.geolocation || pointRef.current) return
    let active = true
    const centerNearby = async () => {
      const permission = await locationPermission()
      if (!active || pointRef.current || permission?.state !== 'granted') return
      try {
        const pos = await readPosition({ enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 })
        const map = mapRef.current
        if (!active || !map || pointRef.current || permission.state !== 'granted') return
        const here = { lat: pos.coords.latitude, lon: pos.coords.longitude }
        map.jumpTo({ center: [here.lon, here.lat] })
        onLocateNearbyRef.current?.(here)
      } catch { /* Keep the map at its initial center. */ }
    }
    void centerNearby()
    return () => { active = false }
  }, [])

  // 선택 지점이 패널·시트에 가리지 않는 곳에 오도록 지도를 옮긴다.
  const focusOn = useCallback(
    (map: MapRef, target: Point, animate: boolean) => {
      const desktop = window.matchMedia('(min-width: 768px)').matches
      // 오른쪽 몸 기준 수심 패널은 lg(1024px) 이상에서만 그려지므로, 그때만 오른쪽을 비켜 둔다
      const wide = window.matchMedia('(min-width: 1024px)').matches
      const h = map.getContainer().clientHeight
      const none = { left: 0, right: 0, top: 0, bottom: 0 }
      map.easeTo({
        center: [target.lon, target.lat],
        ...(focusPadding === 'screen' ? { zoom: Math.max(map.getZoom(), 17) } : {}),
        padding:
          focusPadding === 'none'
            ? none
            : focusPadding === 'screen'
              ? desktop
                ? { left: 360, right: wide ? 372 : 0, top: 40, bottom: 140 }
                : { ...none, top: Math.round(h * 0.38), bottom: Math.round(h * 0.3) }
              : desktop
                ? { ...none, left: 432 }
                : { ...none, top: 120, bottom: Math.round(h * 0.6) },
        duration: animate ? 600 : 0,
      })
    },
    [focusPadding],
  )

  useEffect(() => {
    const map = mapRef.current
    if (!map || !point) return
    focusOn(map, point, true)
  }, [point, focusOn])

  // 탭을 바꿔 지도가 새로 만들어질 때는 위 effect가 지도 준비 전에 실행돼 건너뛰어진다.
  // 지도가 준비되면(onLoad) 선택 지점으로 한 번 더 맞춘다. (내 장소 → 지도에서 보기)
  const handleLoad = () => {
    const map = mapRef.current
    if (map && pointRef.current) focusOn(map, pointRef.current, false)
  }

  const handleClick = (event: MapLayerMouseEvent) => {
    onSelectPoint({
      lat: Number(event.lngLat.lat.toFixed(5)),
      lon: Number(event.lngLat.lng.toFixed(5)),
    })
  }

  return (
    <Map
      ref={mapRef}
      initialViewState={(() => {
        const c = initialCenter ?? point ?? DEMO_POINT
        return { latitude: c.lat, longitude: c.lon, zoom: (point ? 17 : 16) + Math.log2(initialScale) }
      })()}
      onLoad={handleLoad}
      mapStyle={baseStyle}
      style={{ width: '100%', height: '100%' }}
      onClick={handleClick}
      attributionControl={false}
    >
      <AttributionControl position="top-right" compact />
      {extent && extent.features.length > 0 && (
        <Source id="flood-extent" type="geojson" data={extent}>
          <Layer
            id="flood-extent-fill"
            type="fill"
            paint={{
              // properties.depth_range_m의 상한으로 채색한다 (lib/depthScale.ts).
              'fill-color': extentFillColor,
              'fill-opacity': 0.55,
            }}
          />
          <Layer
            id="flood-extent-line"
            type="line"
            paint={{ 'line-color': '#1a55a8', 'line-width': 1.5 }}
          />
        </Source>
      )}
      {point && (
        <Marker latitude={point.lat} longitude={point.lon} anchor="center">
          <span className="pointer-events-none absolute bottom-[calc(100%+6px)] left-1/2 -translate-x-1/2 whitespace-nowrap rounded-[10px] bg-water-700 px-2.5 py-1 text-[13px] font-bold text-white shadow-md">
            선택한 위치
          </span>
          <span className="relative grid size-6 place-items-center" aria-label="선택한 지점">
            <span className="absolute inset-0 rounded-full bg-alert/40 motion-safe:animate-[pulse-ring_2.4s_ease-out_infinite]" />
            <span className="size-4 rounded-full border-[3px] border-white bg-alert shadow-md" />
          </span>
        </Marker>
      )}
    </Map>
  )
}
