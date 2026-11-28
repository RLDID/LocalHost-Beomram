import type { DepthFrameCm } from './api'
import { ELDER_WALK_LIMIT_CM, bodyWord, frameCm, frameLabel } from './evacuation'
import { hhmm } from './time'

/** 어르신 캐릭터와 수면. 지면 520, 1cm = 2.8px (키 약 155cm) */
export function ElderFigure({ levelCm, label }: { levelCm: number | null; label?: string }) {
  const ground = 520
  const px = 2.8
  const water = levelCm === null ? null : Math.max(0, Math.min(levelCm, 180))
  const y = water === null ? ground : ground - water * px
  return (
    <svg
      viewBox="0 0 440 560"
      className="block h-auto w-full"
      role="img"
      aria-label={label ?? (levelCm === null ? '수심 자료 없음' : `수심 약 ${levelCm}cm`)}
    >
      <g stroke="#7db7f5" strokeWidth="5" strokeLinecap="round" opacity=".8">
        <line x1="40" y1="30" x2="30" y2="60" />
        <line x1="110" y1="70" x2="100" y2="100" />
        <line x1="330" y1="24" x2="320" y2="54" />
        <line x1="395" y1="90" x2="385" y2="120" />
        <line x1="70" y1="160" x2="60" y2="190" />
        <line x1="40" y1="270" x2="30" y2="300" />
        <line x1="95" y1="330" x2="85" y2="360" />
      </g>
      <g fontSize="22" fontWeight="800" fill="#6b7789">
        <line
          x1="20"
          x2="420"
          y1="380"
          y2="380"
          stroke="#6b7789"
          strokeWidth="2"
          strokeDasharray="6 8"
        />
        <text x="416" y="372" textAnchor="end">
          무릎 50cm
        </text>
        <line
          x1="20"
          x2="420"
          y1="240"
          y2="240"
          stroke="#6b7789"
          strokeWidth="2"
          strokeDasharray="6 8"
        />
        <text x="416" y="232" textAnchor="end">
          허리 100cm
        </text>
      </g>
      <g>
        <rect x="160" y="270" width="38" height="232" rx="14" fill="#5b6b82" />
        <rect x="204" y="270" width="38" height="232" rx="14" fill="#5b6b82" />
        <rect x="150" y="494" width="50" height="26" rx="10" fill="#3d4a5c" />
        <rect x="202" y="494" width="50" height="26" rx="10" fill="#3d4a5c" />
        <rect x="148" y="130" width="106" height="160" rx="36" fill="#e8875f" />
        <rect x="124" y="142" width="28" height="122" rx="14" fill="#e8875f" />
        <rect x="250" y="142" width="28" height="104" rx="14" fill="#e8875f" />
        <circle cx="138" cy="270" r="15" fill="#f3d2b3" />
        <path
          d="M262 246 Q300 236 300 262 L300 520"
          fill="none"
          stroke="#8b5e3c"
          strokeWidth="10"
          strokeLinecap="round"
        />
        <circle cx="266" cy="250" r="15" fill="#f3d2b3" />
        <circle cx="201" cy="38" r="18" fill="#c9ccd3" />
        <ellipse cx="201" cy="78" rx="44" ry="38" fill="#c9ccd3" />
        <circle cx="201" cy="92" r="36" fill="#f3d2b3" />
        <path d="M165 82 Q201 52 237 82 L237 70 Q201 40 165 70 Z" fill="#c9ccd3" />
        <circle cx="188" cy="94" r="4" fill="#0e1726" />
        <circle cx="214" cy="94" r="4" fill="#0e1726" />
        <path
          d="M190 110 Q201 104 212 110"
          fill="none"
          stroke="#0e1726"
          strokeWidth="3"
          strokeLinecap="round"
        />
      </g>
      {water !== null && water > 0 && (
        <g className="transition-all duration-700">
          <rect x="0" y={y} width="440" height={560 - y} fill="#5fb2f0" fillOpacity=".55" />
          <line
            x1="0"
            x2="440"
            y1={y}
            y2={y}
            stroke="#ffffff"
            strokeWidth="4"
            strokeDasharray="10 6"
          />
          <rect x="300" y={Math.min(y + 14, 470)} width="124" height="48" rx="12" fill="#1a55a8" />
          <text
            x="362"
            y={Math.min(y + 14, 470) + 33}
            fontSize="28"
            fontWeight="900"
            fill="#ffffff"
            textAnchor="middle"
          >
            {Math.round(water)}cm
          </text>
        </g>
      )}
      <line x1="0" x2="440" y1={ground} y2={ground} stroke="#1a55a8" strokeWidth="3" />
    </svg>
  )
}

/** 시간대별 예상 수심 막대. 위험 수심 이상은 빨강, 자료 없음은 점선 칸. */
export function DepthTimeline({
  series,
  departureAt,
  limitCm = ELDER_WALK_LIMIT_CM,
}: {
  series: DepthFrameCm[]
  departureAt: string | null
  limitCm?: number
}) {
  const slot = 110
  const left = 24
  const width = left * 2 + series.length * slot
  const base = 210
  const maxCm = Math.max(50, ...series.map((f) => frameCm(f) ?? 0))
  const px = 150 / maxCm
  const yOf = (cm: number) => base - cm * px
  const times = series.map((f) => Date.parse(f.valid_at))
  const depX = (() => {
    if (!departureAt) return null
    const t = Date.parse(departureAt)
    const center = (i: number) => left + i * slot + slot / 2
    if (t <= times[0]) return left
    for (let i = 0; i < times.length - 1; i++) {
      if (t <= times[i + 1]) return center(i) + ((t - times[i]) / (times[i + 1] - times[i])) * slot
    }
    return null
  })()

  return (
    <div className="overflow-x-auto">
      <svg
        viewBox={`0 0 ${width} 280`}
        className="block h-auto w-full"

        role="img"
        aria-label={series.map((f) => `${hhmm(f.valid_at)} ${frameLabel(f)}`).join(', ')}
      >
        <line
          x1={left}
          x2={width - left}
          y1={yOf(limitCm)}
          y2={yOf(limitCm)}
          stroke="#d4281f"
          strokeWidth="2"
          strokeDasharray="6 6"
        />
        <text x={left} y={yOf(limitCm) - 8} fontSize="17" fontWeight="800" fill="#d4281f">
          {limitCm}cm · 걷기 위험
        </text>
        <line x1={left} x2={width - left} y1={base} y2={base} stroke="#6b7789" strokeWidth="2" />
        {series.map((f, i) => {
          const cm = frameCm(f)
          const x = left + i * slot + 14
          const w = slot - 28
          const cx = x + w / 2
          const danger = cm !== null && cm >= limitCm
          return (
            <g key={f.valid_at}>
              {cm === null ? (
                <>
                  <rect
                    x={x}
                    y={base - 70}
                    width={w}
                    height="70"
                    rx="8"
                    fill="none"
                    stroke="#6b7789"
                    strokeWidth="2"
                    strokeDasharray="5 5"
                  />
                  <text
                    x={cx}
                    y={base - 30}
                    fontSize="16"
                    fontWeight="700"
                    fill="#6b7789"
                    textAnchor="middle"
                  >
                    자료 없음
                  </text>
                </>
              ) : (
                <>
                  <rect
                    x={x}
                    y={yOf(cm)}
                    width={w}
                    height={Math.max(cm * px, 4)}
                    rx="8"
                    fill={danger ? '#d4281f' : '#7db7f5'}
                  />
                  <text
                    x={cx}
                    y={yOf(cm) - 8}
                    fontSize="20"
                    fontWeight="900"
                    fill="#0e1726"
                    textAnchor="middle"
                    paintOrder="stroke"
                    stroke="#f4f6f9"
                    strokeWidth="6"
                    strokeLinejoin="round"
                  >
                    {frameLabel(f)}
                  </text>
                </>
              )}
              <text
                x={cx}
                y={base + 30}
                fontSize="20"
                fontWeight="800"
                fill="#0e1726"
                textAnchor="middle"
              >
                {hhmm(f.valid_at)}
              </text>
              <text
                x={cx}
                y={base + 56}
                fontSize="17"
                fontWeight="600"
                fill="#6b7789"
                textAnchor="middle"
              >
                {cm === null ? '—' : bodyWord(cm)}
              </text>
            </g>
          )
        })}
        {depX !== null && (
          <g>
            <line x1={depX} x2={depX} y1="28" y2={base + 6} stroke="#0e1726" strokeWidth="4" />
            <text x={depX + 6} y="22" fontSize="17" fontWeight="900" fill="#0e1726">
              출발 마감 {hhmm(departureAt!)}
            </text>
          </g>
        )}
      </svg>
    </div>
  )
}
