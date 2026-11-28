import { ArrowUpRight, Box, Keyboard, Layers, MapPinned } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useFloodController } from '@/app/useFloodController'
import { AlertBanner } from '@/components/AlertBanner'
import { AlertDetail } from '@/components/AlertDetail'
import { Brand } from '@/components/Brand'
import { DepthGauge } from '@/components/DepthGauge'
import { ErrorNotice } from '@/components/ErrorNotice'
import { FixtureBadge } from '@/components/FixtureBadge'
import { FloodMap } from '@/components/FloodMap'
import { initialMapZoom } from '../../../simulator/map-zoom.js'
import { MapLegend } from '@/components/MapLegend'
import { Notice } from '@/components/Notice'
import { PointHeader } from '@/components/PointHeader'
import { describeDepth, describeExtent, describeLookupStatus, formatKstTime } from '@/lib/format'
import { FloodScenePanel } from '@/scene/FloodScenePanel'
import { DemoTimeline } from './DemoTimeline'
import { StepTracker } from './StepTracker'

/**
 * 제휴·행사 시연 화면.
 * 노트북 한 화면에 특보 → 지점 → 시간 전환 → 지도·3D를 함께 펼쳐, 발표 흐름을 끊지 않고 보여준다.
 * 조회·선택 규칙은 앱 화면과 같은 useFloodController를 쓴다.
 */
export function DemoScreen() {
  const [detailOpen, setDetailOpen] = useState(false)
  const {
    point,
    frameIndex,
    locationStatus,
    selectFrame,
    setNearby,
    alerts,
    forecast,
    forecastData,
    frame,
    activeAlerts,
    dataMode,
    sceneInput,
    choosePoint,
    demoPoint,
    chooseDemoPoint,
    locateMe,
    locationFailed,
  } = useFloodController()

  const frames = forecastData?.frames ?? []
  const step: 0 | 1 | 2 = !point ? 0 : frameIndex === 0 ? 1 : 2

  // 발표자용 단축키: ←/→ 시간 전환, D 시연 지점
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, dialog')) return
      if (e.key === 'ArrowRight' && frames.length)
        selectFrame(Math.min(frameIndex + 1, frames.length - 1))
      if (e.key === 'ArrowLeft' && frames.length) selectFrame(Math.max(frameIndex - 1, 0))
      if (e.key === 'd' || e.key === 'D') chooseDemoPoint()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [frames.length, frameIndex, selectFrame, chooseDemoPoint])

  const depth = frame ? describeDepth(frame) : null
  const prev = frameIndex > 0 ? frames[frameIndex - 1] : null
  const prevDepth = prev ? describeDepth(prev) : null
  const rise =
    depth?.kind === 'value' && prevDepth?.kind === 'value' ? depth.depthM - prevDepth.depthM : null
  const extent = frame ? describeExtent(frame.extent) : null
  const statusText = forecastData ? describeLookupStatus(forecastData.status) : null

  return (
    <div className="flex h-full min-h-[640px] flex-col gap-4 bg-canvas p-5">
      <AlertDetail
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        alerts={activeAlerts}
        dataMode={dataMode}
      />
      {/* 상단 바 */}
      <header className="flex items-center justify-between gap-4 rounded-[var(--radius-card)] bg-surface px-5 py-3 shadow-[var(--shadow-float)]">
        <div className="flex items-center gap-4">
          <Brand />
          <span className="rounded-full bg-surface-2 px-3 py-1 text-[13px] font-semibold text-ink-soft">
            연동 시연
          </span>
        </div>
        <StepTracker current={step} />
        <div className="flex items-center gap-3">
          <FixtureBadge mode={dataMode} />
          {frame && (
            <span className="rounded-full bg-ink px-3 py-1.5 text-sm font-bold text-white tabular-nums">
              {formatKstTime(frame.valid_at)} 예측
            </span>
          )}
        </div>
      </header>

      {/* 본문: 조작 | 지도 | 3D */}
      <div className="grid min-h-0 flex-1 grid-cols-[380px_minmax(0,1fr)_minmax(0,0.8fr)] gap-4 max-lg:grid-cols-1">
        <section aria-label="특보와 예측" className="flex min-h-0 flex-col gap-4 overflow-y-auto">
          <AlertBanner
            onOpenDetail={() => setDetailOpen(true)}
            query={alerts}
            onLocate={locateMe}
            locating={locationStatus === 'locating'}
          />

          <div className="space-y-4 rounded-[var(--radius-card)] bg-surface p-5 shadow-[var(--shadow-float)]">
            <PointHeader point={point} demoPoint={demoPoint} onDemo={chooseDemoPoint} />
            {locationFailed && (
              <p className="rounded-[var(--radius-control)] bg-[#fff6db] p-3 text-[13px] text-fixture-ink">
                위치를 가져올 수 없습니다. 지도에서 지점을 눌러 선택하세요.
              </p>
            )}

            {point && forecast.isPending && <div className="skeleton h-[160px] w-full" />}
            {point && forecast.isError && (
              <ErrorNotice error={forecast.error} onRetry={() => forecast.refetch()} />
            )}
            {statusText && <Notice icon={<MapPinned className="size-5" />} title={statusText} />}

            {depth && frame && (
              <div className="flex items-end gap-4 border-t border-line pt-4">
                <DepthGauge depth={depth} />
                <div className="min-w-0 flex-1 pb-3">
                  <p className="text-[13px] font-medium text-muted">
                    {formatKstTime(frame.valid_at)} 예상 수심 · 지면 기준
                  </p>
                  <p
                    aria-live="polite"
                    className={
                      depth.kind === 'unavailable'
                        ? 'mt-1 text-xl font-bold text-ink-soft'
                        : 'text-[56px] font-extrabold leading-none tracking-tight tabular-nums'
                    }
                  >
                    {depth.label}
                  </p>
                  {rise !== null && rise !== 0 && (
                    <p className="mt-2 inline-flex items-center gap-1 rounded-full bg-water-50 px-2.5 py-1 text-sm font-bold text-water-700 tabular-nums">
                      <ArrowUpRight
                        aria-hidden
                        className={rise < 0 ? 'size-4 rotate-90' : 'size-4'}
                      />
                      직전 시각보다 {rise > 0 ? '+' : ''}
                      {Number(rise.toFixed(2))}m
                    </p>
                  )}
                  {depth.kind === 'unavailable' && (
                    <p className="mt-1.5 text-[13px] text-muted">{depth.reason}</p>
                  )}
                </div>
              </div>
            )}
            {extent && (
              <p className="flex items-center gap-2 text-[13px] text-ink-soft">
                <Layers aria-hidden className="size-4 text-muted" />
                {extent.label}
              </p>
            )}
          </div>
        </section>

        <section
          aria-label="지도"
          className="relative min-h-[360px] overflow-hidden rounded-[var(--radius-card)] shadow-[var(--shadow-float)]"
        >
          <FloodMap
            point={point}
            initialScale={initialMapZoom}
            extent={frame?.extent ?? null}
            onSelectPoint={choosePoint}
            onLocateNearby={setNearby}
            focusPadding="none"
          />
          <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-2">
            <FixtureBadge mode={dataMode} />
          </div>
          <div className="pointer-events-none absolute bottom-3 left-3">
            <MapLegend />
          </div>
        </section>

        <section
          aria-label="3D 장면"
          className="flex min-h-[360px] flex-col gap-3 rounded-[var(--radius-card)] bg-surface p-4 shadow-[var(--shadow-float)]"
        >
          <div className="flex items-center justify-between">
            <p className="flex items-center gap-2 text-[15px] font-bold">
              <Box aria-hidden className="size-4 text-muted" />
              사람 모형으로 보기
            </p>
            <FixtureBadge mode={dataMode} />
          </div>
          <div className="min-h-0 flex-1">
            <FloodScenePanel input={sceneInput} fill />
          </div>
        </section>
      </div>

      {/* 하단: 시간대 띠 */}
      <footer className="flex h-[104px] shrink-0 items-stretch gap-4 rounded-[var(--radius-card)] bg-surface p-3 shadow-[var(--shadow-float)]">
        <div className="flex w-[180px] shrink-0 flex-col justify-center px-2">
          <p className="text-[13px] font-semibold text-ink-soft">예측 시각</p>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-muted">
            <Keyboard aria-hidden className="size-3.5" />← → 로 전환 · D 시연 지점
          </p>
        </div>
        <div className="min-w-0 flex-1">
          {frames.length > 0 ? (
            <DemoTimeline frames={frames} index={frameIndex} onSelect={selectFrame} />
          ) : (
            <p className="flex h-full items-center text-sm text-muted">
              지점을 고르면 시간대별 예상 수심이 여기에 나옵니다
            </p>
          )}
        </div>
      </footer>
    </div>
  )
}
