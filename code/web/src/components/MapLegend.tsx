import { DEPTH_STOPS } from '@/lib/depthScale'

/** 수심 색 범례(카드 안에 넣는 형태) */
export function DepthLegend() {
  const gradient = `linear-gradient(90deg, ${DEPTH_STOPS.map(([, c]) => c).join(', ')})`
  return (
    <div>
      <p className="text-[11px] font-semibold text-ink-soft">지도 침수 범위 색 (예상 깊이)</p>
      <div className="mt-1.5 h-2 w-full rounded-full" style={{ background: gradient }} />
      <div className="mt-1 flex justify-between text-[10.5px] text-muted tabular-nums">
        <span>0</span>
        <span>0.5m</span>
        <span>1m</span>
        <span>2m+</span>
      </div>
    </div>
  )
}

/** 지도 침수 범위의 수심 색 범례 */
export function MapLegend() {
  const gradient = `linear-gradient(90deg, ${DEPTH_STOPS.map(([, c]) => c).join(', ')})`
  return (
    <div className="rounded-[var(--radius-control)] bg-surface/95 px-3 py-2 shadow-[var(--shadow-float)] backdrop-blur">
      <p className="text-[11px] font-semibold text-ink-soft">예상 침수 깊이</p>
      <div className="mt-1.5 h-2 w-36 rounded-full" style={{ background: gradient }} />
      <div className="mt-1 flex w-36 justify-between text-[10.5px] text-muted tabular-nums">
        <span>0</span>
        <span>0.5m</span>
        <span>1m</span>
        <span>2m+</span>
      </div>
    </div>
  )
}
