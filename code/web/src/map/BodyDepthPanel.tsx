import type { Frame } from '@/api/schema'
import { FloodScenePanel } from '@/scene/FloodScenePanel'
import { floodSceneMount } from '@/scene/registry'
import type { FloodSceneFrame } from '@/scene/types'
import { cn } from '@/lib/cn'
import { bodyPartFor, frameDepthCm, waterLevelCm, waterTopRatio } from '@/lib/body'
import { formatKstTime } from '@/lib/format'
import { BodyFigure } from './BodyFigure'

/** 큰 원형 패널: '내 몸으로 보는 침수 깊이'. 넓은 화면 오른쪽 아래, 모바일은 시트 안. */
/**
 * 3D 모듈이 연결되면(scene/registry) 같은 프레임(sceneInput)을 3D 장면에 넘기고,
 * 연결 전에는 그 프레임으로 몸 기준 대체 그림을 그린다. 지도와 같은 run_id·valid_at을 쓴다.
 */
export function BodyDepthPanel({
  frame,
  sceneInput,
}: {
  frame: Frame | null
  sceneInput: FloodSceneFrame | null
}) {
  const depth = frame ? frameDepthCm(frame) : null
  const level = depth ? waterLevelCm(depth) : null
  return (
    <section
      aria-label="내 몸으로 보는 침수 깊이"
      className="relative flex aspect-square w-full flex-col items-center rounded-full border-[6px] border-advisory bg-surface px-12 pb-8 pt-9 shadow-[var(--shadow-float)]"
    >
      <h2 className="text-[17px] font-bold">내 몸으로 보는 침수 깊이</h2>
      <div className="relative mt-2 min-h-0 w-full flex-1">
        {floodSceneMount ? (
          <FloodScenePanel mount={floodSceneMount} input={sceneInput} fill />
        ) : (
          <BodyFigure levelCm={level} />
        )}
        {depth && !floodSceneMount && (
          <div
            className="absolute left-[46%] -translate-y-full rounded-[12px] bg-water-900 px-3 py-2 text-center text-white shadow-md transition-all duration-700"
            style={{ top: `calc(${waterTopRatio(level ?? 0) * 100}% - 6px)` }}
          >
            <p className="text-2xl font-extrabold leading-none tabular-nums">{depth.label}</p>
            <p className="mt-1 text-[12px] opacity-85">
              {depth.kind === 'value'
                ? bodyPartFor(depth.cm)
                : depth.kind === 'range'
                  ? '가능 범위'
                  : '미산출'}
            </p>
          </div>
        )}
      </div>
      <p className="text-[12px] text-muted">
        {frame ? `${formatKstTime(frame.valid_at)} · ` : ''}기준 키 170cm · 예시
      </p>
    </section>
  )
}

/** 시각별 몸 그림 카드. 누르면 그 시각을 고른다. */
export function FrameCards({
  frames,
  index,
  onSelect,
}: {
  frames: Frame[]
  index: number
  onSelect: (i: number) => void
}) {
  // 시각이 많으면 패널·시트 폭을 넘지 않게 가로로 스크롤한다
  return (
    <div className="w-full min-w-0 overflow-x-auto">
      <div className="flex w-max gap-3 p-1">
        {frames.map((f, i) => {
          const d = frameDepthCm(f)
          const selected = i === index
          return (
            <button
              key={f.valid_at}
              type="button"
              aria-pressed={selected}
              aria-label={`${formatKstTime(f.valid_at)} 예상 ${d.label}`}
              onClick={() => onSelect(i)}
              className={cn(
                'press flex w-[88px] flex-col items-center rounded-[16px] bg-surface px-2 pb-1.5 pt-1 shadow-[var(--shadow-float)]',
                selected ? 'ring-[3px] ring-water-700' : 'hover:ring-1 hover:ring-line',
              )}
            >
              <span className="h-[50px] w-full">
                <BodyFigure levelCm={waterLevelCm(d)} ruler={false} />
              </span>
              <span
                className={cn(
                  'mt-1 rounded-full px-2.5 py-0.5 text-[14px] font-bold tabular-nums',
                  selected ? 'bg-water-700 text-white' : 'text-ink-soft',
                )}
              >
                {d.label}
              </span>
              <span className="text-[11px] text-muted tabular-nums">
                {formatKstTime(f.valid_at)}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
