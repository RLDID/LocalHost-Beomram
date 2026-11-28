import type { DepthView } from '@/lib/format'
import { BODY_MARKS, GAUGE_MAX_M, depthColor } from '@/lib/depthScale'

const H = 148
const y = (m: number) => H - (Math.min(m, GAUGE_MAX_M) / GAUGE_MAX_M) * H

/**
 * 지면 기준 수심을 사람 키에 빗대어 보여주는 세로 게이지.
 * 값 = 수면선, 범위 = 하한~상한 띠, 자료 없음 = 빗금.
 */
export function DepthGauge({ depth }: { depth: DepthView }) {
  return (
    <svg
      viewBox={`0 0 120 ${H + 12}`}
      className="h-[160px] w-[120px] shrink-0"
      role="img"
      aria-label={`수심 게이지: ${depth.label}`}
    >
      <defs>
        <pattern
          id="hatch"
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <line x1="0" y1="0" x2="0" y2="6" stroke="var(--color-line)" strokeWidth="3" />
        </pattern>
        <clipPath id="tube">
          <rect x="8" y="0" width="40" height={H} rx="10" />
        </clipPath>
      </defs>

      {/* 관 */}
      <rect x="8" y="0" width="40" height={H} rx="10" fill="var(--color-surface-2)" />
      <g clipPath="url(#tube)">
        {depth.kind === 'value' && (
          <rect
            x="8"
            y={y(depth.depthM)}
            width="40"
            height={H - y(depth.depthM)}
            fill={depthColor(depth.depthM)}
            className="transition-all duration-700 ease-[var(--ease-out-soft)]"
          />
        )}
        {depth.kind === 'range' && (
          <>
            <rect
              x="8"
              y={y(depth.range[0])}
              width="40"
              height={H - y(depth.range[0])}
              fill={depthColor(depth.range[0])}
            />
            <rect
              x="8"
              y={y(depth.range[1])}
              width="40"
              height={y(depth.range[0]) - y(depth.range[1])}
              fill={depthColor(depth.range[1])}
              fillOpacity="0.35"
            />
          </>
        )}
        {depth.kind === 'unavailable' && (
          <rect x="8" y="0" width="40" height={H} fill="url(#hatch)" />
        )}
      </g>

      {/* 몸 기준 눈금 */}
      {BODY_MARKS.map((mark) => (
        <g key={mark.label}>
          <line
            x1="44"
            x2="60"
            y1={y(mark.m)}
            y2={y(mark.m)}
            stroke="var(--color-muted)"
            strokeWidth="1"
          />
          <text x="66" y={y(mark.m) + 4} fontSize="12" fill="var(--color-muted)">
            {mark.label}
          </text>
        </g>
      ))}
      <line x1="0" x2="120" y1={H} y2={H} stroke="var(--color-ink-soft)" strokeWidth="1.5" />
      <text x="66" y={H + 11} fontSize="10.5" fill="var(--color-muted)">
        지면
      </text>
    </svg>
  )
}
