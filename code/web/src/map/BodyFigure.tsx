import { useId } from 'react'
import { BODY_HEIGHT_CM, BODY_SCALE_MAX_CM, FIGURE, WATER_DRAW_MAX_CM } from '@/lib/body'

/**
 * 몸 기준 침수 그림(대체 그림). 기준 키 170cm 사람과 0~100cm 눈금, 수면을 그린다.
 * 3D 장면을 사용할 수 없을 때 FloodScenePanel이 이 그림을 표시한다.
 */
export function BodyFigure({ levelCm, ruler = true }: { levelCm: number | null; ruler?: boolean }) {
  const id = useId()
  const { ground, pxPerCm: px } = FIGURE
  const y = (cm: number) => ground - cm * px
  const top = y(BODY_HEIGHT_CM)
  const water = levelCm === null ? null : Math.min(levelCm, WATER_DRAW_MAX_CM)

  return (
    <svg
      viewBox={`0 0 ${ruler ? 300 : 160} 250`}
      className="h-full w-full"
      role="img"
      aria-label={levelCm === null ? '수심 자료 없음' : `수심 ${levelCm}cm`}
    >
      <defs>
        <clipPath id={`${id}-w`}>
          <rect x="0" y="0" width="300" height={ground} />
        </clipPath>
      </defs>
      {/* 사람: 머리·후드, 우비, 바지, 장화 */}
      <g transform={`translate(40 0)`}>
        <ellipse cx="40" cy={top + 20} rx="20" ry="21" fill="#1a55a8" />
        <ellipse cx="40" cy={top + 23} rx="13" ry="14" fill="#f3d2b3" />
        <rect x="14" y={top + 40} width="52" height="74" rx="14" fill="#2f7fe0" />
        <rect x="4" y={top + 46} width="13" height="58" rx="6.5" fill="#2f7fe0" />
        <rect x="63" y={top + 46} width="13" height="58" rx="6.5" fill="#2f7fe0" />
        <rect
          x="21"
          y={top + 110}
          width="16"
          height={ground - (top + 110) - 22}
          rx="5"
          fill="#8b8f7a"
        />
        <rect
          x="43"
          y={top + 110}
          width="16"
          height={ground - (top + 110) - 22}
          rx="5"
          fill="#8b8f7a"
        />
        <rect x="19" y={ground - 30} width="20" height="30" rx="5" fill="#cddc39" />
        <rect x="41" y={ground - 30} width="20" height="30" rx="5" fill="#cddc39" />
      </g>
      {/* 물 */}
      {water !== null && water > 0 && (
        <g clipPath={`url(#${id}-w)`}>
          <rect
            x="0"
            y={y(water)}
            width="300"
            height={water * px}
            fill="#5fb2f0"
            fillOpacity="0.55"
            className="transition-all duration-700"
          />
          <line
            x1="0"
            x2="300"
            y1={y(water)}
            y2={y(water)}
            stroke="#ffffff"
            strokeWidth="2"
            strokeDasharray="6 5"
          />
        </g>
      )}
      <line
        x1="0"
        x2="300"
        y1={ground}
        y2={ground}
        stroke="var(--color-ink-soft)"
        strokeWidth="1.5"
      />
      {/* 눈금 */}
      {ruler && (
        <g fontSize="10" fill="var(--color-muted)">
          <line
            x1="252"
            x2="252"
            y1={y(BODY_SCALE_MAX_CM)}
            y2={ground}
            stroke="var(--color-ink-soft)"
          />
          {[0, 20, 40, 60, 80, 100].map((cm) => (
            <g key={cm}>
              <line x1="252" x2="259" y1={y(cm)} y2={y(cm)} stroke="var(--color-ink-soft)" />
              <text x="263" y={y(cm) + 3.5}>
                {cm}
              </text>
            </g>
          ))}
        </g>
      )}
    </svg>
  )
}
