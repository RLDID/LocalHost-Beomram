import { Box } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { describeDepth, formatKstTime } from '@/lib/format'
import type { FloodScene, FloodSceneFrame, MountFloodScene } from './types'

interface Props {
  /** 3D 모듈이 준비되면 code/simulator의 mountFloodScene을 넘긴다. 없으면 값만 표시한다. */
  mount?: MountFloodScene
  input: FloodSceneFrame | null
  /** 부모 높이를 채운다(시연 화면). 기본은 카드 안의 고정 비율. */
  fill?: boolean
}

export function FloodScenePanel({ mount, input, fill = false }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<FloodScene | null>(null)

  useEffect(() => {
    if (!mount || !containerRef.current) return
    const scene = mount(containerRef.current)
    sceneRef.current = scene
    return () => {
      scene.dispose()
      sceneRef.current = null
    }
  }, [mount])

  useEffect(() => {
    const scene = sceneRef.current
    if (!scene) return
    if (input) scene.setFrame(input)
    else scene.clear()
  }, [input])

  if (mount) {
    return (
      <div
        ref={containerRef}
        className={`${fill ? 'h-full' : 'aspect-[4/3]'} w-full overflow-hidden rounded-[var(--radius-control)] bg-surface-2`}
      />
    )
  }

  // 3D 연결 전 또는 렌더링이 어려운 기기: 같은 프레임의 값과 예측 시각을 표시한다.
  const depth = input ? describeDepth(input.frame) : null
  return (
    <div
      className={`flex ${fill ? 'h-full' : 'aspect-[16/9]'} w-full flex-col items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-dashed border-line bg-surface-2 p-4 text-center`}
    >
      <Box aria-hidden className="size-5 text-muted" />
      <p className="text-[13px] font-semibold text-ink-soft">3D로 보기 준비 중</p>
      <p className="text-xs text-muted">
        {input && depth
          ? `${formatKstTime(input.frame.valid_at)} · ${depth.label} 장면이 여기에 표시됩니다`
          : '지점과 시간을 고르면 장면이 표시됩니다'}
      </p>
    </div>
  )
}
