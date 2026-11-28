import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { useFloodController } from '@/app/useFloodController'
import { FloodMap } from '@/components/FloodMap'
import { MapLegend } from '@/components/MapLegend'
import { frameDepthCm, waterLevelCm } from '@/lib/body'
import { cn } from '@/lib/cn'
import { BodyDepthPanel, FrameCards } from './BodyDepthPanel'
import { BodyFigure } from './BodyFigure'
import { SearchBox } from './SearchBox'
import { StatCard } from './StatCard'
import { Timeline } from './Timeline'

type Controller = ReturnType<typeof useFloodController>

/**
 * 지도 화면 (C안). 지도를 가득 깔고 위에 검색·수치 카드, 아래 시간 막대, 오른쪽 아래 몸 기준 수심을 띄운다.
 * 모바일은 몸 기준 수심을 작은 카드로 두고 누르면 크게 연다.
 */
export function MapScreen({ c, onSavePlace }: { c: Controller; onSavePlace: () => void }) {
  const frames = c.forecastData?.frames ?? []
  const [bodyOpen, setBodyOpen] = useState(false)
  const hasTimeline = c.point !== null && frames.length > 0

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden">
      <div className="absolute inset-0">
        <FloodMap
          point={c.point}
          extent={c.frame?.extent ?? null}
          onSelectPoint={c.choosePoint}
          onLocateNearby={c.setNearby}
          focusPadding="screen"
          initialCenter={c.point ?? c.nearby}
        />
      </div>

      {/* 왼쪽 위: 검색, 수치 카드 */}
      {/* 높이가 낮은 화면(가로 모드 등)에서는 아래 시간 막대 위까지만 차지하고 그 안에서 스크롤한다 */}
      <div
        className={cn(
          'pointer-events-none absolute inset-x-3 top-3 flex flex-col gap-3 md:left-6 md:right-auto md:top-6 md:w-[340px]',
          hasTimeline ? 'bottom-[132px] md:bottom-[140px]' : 'bottom-3 md:bottom-6',
        )}
      >
        <div className="pointer-events-auto shrink-0 md:w-[440px] [@media(max-height:520px)]:hidden">
          <SearchBox />
        </div>
        <div className="pointer-events-auto min-h-0 overflow-y-auto rounded-[var(--radius-card)] max-md:w-[230px]">
          <StatCard
            point={c.point}
            forecast={c.forecast}
            frame={c.frame}
            dataMode={c.dataMode}
            activeAlerts={c.activeAlerts}
            locationFailed={c.locationFailed}
            onLocate={c.locateMe}
            onDemo={c.chooseDemoPoint}
            onSave={onSavePlace}
          />
        </div>
      </div>

      {/* 오른쪽 아래: 몸 기준 수심 (넓은 화면) */}
      {c.point && frames.length > 0 && (
        <div className="pointer-events-none absolute bottom-5 right-6 hidden w-[330px] flex-col items-end gap-2.5 lg:flex">
          <div className="pointer-events-auto w-full">
            <BodyDepthPanel frame={c.frame} sceneInput={c.sceneInput} />
          </div>
          <div className="pointer-events-auto w-full">
            <FrameCards frames={frames} index={c.frameIndex} onSelect={c.selectFrame} />
          </div>
        </div>
      )}

      {/* 아래: 시간 막대 + (모바일·태블릿) 작은 몸 카드 */}
      <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-col items-end gap-3 md:left-6 md:right-6 lg:right-[372px] lg:bottom-5">
        {c.point && c.frame && (
          <button
            type="button"
            onClick={() => setBodyOpen(true)}
            aria-label="내 몸으로 보는 침수 깊이 크게 보기"
            className="press pointer-events-auto flex w-[104px] flex-col items-center rounded-[18px] bg-surface px-2 pb-2 pt-1 shadow-[var(--shadow-float)] ring-[3px] ring-water-700 lg:hidden"
          >
            <span className="h-[64px] w-full">
              <BodyFigure levelCm={waterLevelCm(frameDepthCm(c.frame))} ruler={false} />
            </span>
            <span className="rounded-full bg-water-700 px-2.5 py-0.5 text-[13px] font-bold text-white tabular-nums">
              {frameDepthCm(c.frame).label}
            </span>
          </button>
        )}
        {c.point && frames.length > 0 && (
          <div className="pointer-events-auto w-full">
            <Timeline frames={frames} index={c.frameIndex} onSelect={c.selectFrame} />
          </div>
        )}
        {(!c.point || frames.length === 0) && (
          <div className="pointer-events-auto hidden md:block">
            <MapLegend />
          </div>
        )}
      </div>

      <BodySheet open={bodyOpen} onClose={() => setBodyOpen(false)}>
        <BodyDepthPanel frame={c.frame} sceneInput={c.sceneInput} />
        {frames.length > 0 && (
          <div className="mt-4 flex justify-center">
            <FrameCards frames={frames} index={c.frameIndex} onSelect={c.selectFrame} />
          </div>
        )}
      </BodySheet>
    </div>
  )
}

function BodySheet({
  open,
  onClose,
  children,
}: {
  open: boolean
  onClose: () => void
  children: React.ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && onClose()}
      aria-label="내 몸으로 보는 침수 깊이"
      className="m-0 mt-auto w-full max-w-none bg-transparent p-0 backdrop:bg-ink/45 md:m-auto md:w-[460px]"
    >
      <div className="rounded-t-[24px] bg-canvas p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:rounded-[24px]">
        <div className="mb-2 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="press grid size-11 place-items-center rounded-full bg-surface"
          >
            <X aria-hidden className="size-5" />
          </button>
        </div>
        <div className="mx-auto max-w-[360px]">{children}</div>
      </div>
    </dialog>
  )
}
