import { Minus, Plus } from 'lucide-react'
import { useState } from 'react'
import {
  BODY_TYPE_LABEL,
  MAX_HEIGHT,
  MIN_HEIGHT,
  bodyTypeOf,
  clampHeight,
  type BodyType,
} from './heightStore'

/**
 * 키 입력. 입력하는 동안에는 숫자를 그대로 두고, 칸을 벗어나거나 Enter를 누를 때만 80~220cm로 맞춘다.
 */
export function HeightInput({
  label,
  value,
  onChange,
}: {
  label: string
  value: number
  onChange: (cm: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    const n = Number(draft)
    if (draft.trim() !== '' && Number.isFinite(n)) onChange(clampHeight(n))
    setDraft(null)
  }
  return (
    <div className="flex items-center gap-2">
      <span className="text-sm font-bold whitespace-nowrap text-ink-soft">{label}</span>
      <button type="button" aria-label={`${label} 5cm 줄이기`} onClick={() => onChange(value - 5)}>
        <Minus className="size-4" aria-hidden />
      </button>
      <input
        type="number"
        inputMode="numeric"
        aria-label={`${label}(cm)`}
        min={MIN_HEIGHT}
        max={MAX_HEIGHT}
        value={draft ?? String(value)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
        className="!m-0 !w-20 text-center"
      />
      <span className="text-sm text-muted">cm</span>
      <button type="button" aria-label={`${label} 5cm 늘리기`} onClick={() => onChange(value + 5)}>
        <Plus className="size-4" aria-hidden />
      </button>
    </div>
  )
}

const SKIN = '#f1c9a5'
const INK = '#2b2b2b'

/** 성인: 머리 약 1/7.5, 파란 바람막이와 회색 바지. 가로 100 × 세로 100 상자에 발끝이 100에 닿는다. */
function Adult() {
  return (
    <g>
      {/* 팔(소매)은 몸통 뒤에 그려 어깨에서 자연스럽게 이어지게 한다 */}
      <path
        d="M40.6 22.4 Q35.4 30 35.6 45.6"
        fill="none"
        stroke="#2a63c4"
        strokeWidth="5.6"
        strokeLinecap="round"
      />
      <path
        d="M59.4 22.4 Q64.6 30 64.4 45.6"
        fill="none"
        stroke="#2a63c4"
        strokeWidth="5.6"
        strokeLinecap="round"
      />
      <circle cx="35.6" cy="48.4" r="2.4" fill={SKIN} />
      <circle cx="64.4" cy="48.4" r="2.4" fill={SKIN} />
      {/* 바지: 허리에서 가랑이를 거쳐 두 다리로 이어지는 한 덩어리 */}
      <path
        d="M40.6 46 L59.4 46 Q60.2 70 59.6 92 Q59.4 93.8 57 93.8 L53.2 93.8 Q51.4 93.8 51.2 92 L50.6 62.6 Q50 60.8 49.4 62.6 L48.8 92 Q48.6 93.8 46.8 93.8 L43 93.8 Q40.6 93.8 40.4 92 Q39.8 70 40.6 46Z"
        fill="#4a5568"
      />
      <ellipse cx="45" cy="96.4" rx="5.4" ry="3" fill="#1f2937" />
      <ellipse cx="55" cy="96.4" rx="5.4" ry="3" fill="#1f2937" />
      <rect x="47.8" y="13.6" width="4.4" height="5" rx="1.6" fill={SKIN} />
      {/* 몸통: 둥근 어깨와 엉덩이를 살짝 덮는 밑단 */}
      <path
        d="M41.6 19.4 Q50 16.6 58.4 19.4 Q62 20.6 62.2 24.2 L62.6 49.6 Q50 53 37.4 49.6 L37.8 24.2 Q38 20.6 41.6 19.4Z"
        fill="#2f6fd6"
      />
      <path d="M50 18.4 L50 51.2" stroke="#1a55a8" strokeWidth="0.8" />
      <path d="M45.4 18.4 Q50 22 54.6 18.4" fill="none" stroke="#1a55a8" strokeWidth="0.9" />
      <ellipse cx="50" cy="7.6" rx="7.4" ry="7.2" fill="#3b2f2a" />
      <ellipse cx="50" cy="8.8" rx="6.2" ry="6.8" fill={SKIN} />
      <path
        d="M43.6 8.2 Q44 1.4 50 1.2 Q56 1.4 56.4 8.2 Q53.5 4.6 50 5.1 Q46.5 4.6 43.6 8.2Z"
        fill="#3b2f2a"
      />
      <circle cx="47.7" cy="9.3" r="0.75" fill={INK} />
      <circle cx="52.3" cy="9.3" r="0.75" fill={INK} />
      <path
        d="M48.4 11.9 Q50 13 51.6 11.9"
        fill="none"
        stroke="#b5654a"
        strokeWidth="0.7"
        strokeLinecap="round"
      />
    </g>
  )
}

/** 초등학생: 머리 약 1/5.5, 노란 우비와 청바지, 빨간 장화, 신발주머니 */
function Child() {
  return (
    <g>
      <path
        d="M40.4 25.6 Q34.8 34 35.2 49"
        fill="none"
        stroke="#e5ab00"
        strokeWidth="6"
        strokeLinecap="round"
      />
      <path
        d="M59.6 25.6 Q65.2 34 64.8 49"
        fill="none"
        stroke="#e5ab00"
        strokeWidth="6"
        strokeLinecap="round"
      />
      {/* 바지와 장화: 허리에서 두 다리로 이어지고 장화가 바짓단을 덮는다 */}
      <path
        d="M41.2 54 L58.8 54 Q59.6 70 59.4 87 L50.8 87 L50.4 66 Q50 64.4 49.6 66 L49.2 87 L40.6 87 Q40.4 70 41.2 54Z"
        fill="#2f6fd6"
      />
      <path
        d="M40 83.6 L49.8 83.6 L49.8 97.6 Q49.8 99.4 48 99.4 L41.4 99.4 Q39.6 99.4 39.6 97.6Z"
        fill="#d4281f"
      />
      <path
        d="M50.2 83.6 L60 83.6 L60.4 97.6 Q60.4 99.4 58.6 99.4 L52 99.4 Q50.2 99.4 50.2 97.6Z"
        fill="#d4281f"
      />
      {/* 우비: 어깨부터 무릎 위까지 퍼지는 A라인, 둥근 밑단 */}
      <path
        d="M41.6 22.6 Q50 19.2 58.4 22.6 Q61.8 23.8 62.2 27.4 L64.6 57.4 Q50 61.2 35.4 57.4 L37.8 27.4 Q38.2 23.8 41.6 22.6Z"
        fill="#f2b707"
      />
      <path d="M43.2 22 Q50 25.6 56.8 22" fill="none" stroke="#d99a00" strokeWidth="1.2" />
      <circle cx="50" cy="32" r="1" fill="#d99a00" />
      <circle cx="50" cy="40" r="1" fill="#d99a00" />
      <circle cx="50" cy="48" r="1" fill="#d99a00" />
      {/* 신발주머니: 오른손에 든 초록 주머니와 끈 */}
      <path d="M64.8 52 L62 61.2 M64.8 52 L69.6 61.2" stroke="#1d6e4c" strokeWidth="0.8" />
      <path d="M61.2 61 Q65.8 59.4 70.4 61 L71.6 75.4 Q65.8 77 60 75.4Z" fill="#2f9e6e" />
      <path d="M61.4 62.4 Q65.8 61 70.2 62.4" fill="none" stroke="#1d6e4c" strokeWidth="0.8" />
      <path
        d="M62.8 70.4 Q63 67.6 65 67.6 L66.4 68.8 Q68.6 69 68.8 70.8 Q66 71.6 62.8 70.4Z"
        fill="#ffffff"
        opacity=".9"
      />
      <circle cx="35.2" cy="51.6" r="2.7" fill={SKIN} />
      <circle cx="64.8" cy="51.6" r="2.7" fill={SKIN} />
      <ellipse cx="50" cy="10" rx="9.6" ry="9.4" fill="#4a3428" />
      <ellipse cx="50" cy="11.4" rx="8.2" ry="8.6" fill={SKIN} />
      <path
        d="M41.6 11 Q41.8 2 50 1.8 Q58.2 2 58.4 11 Q56 6.4 50 6.6 Q44 6.4 41.6 11Z"
        fill="#4a3428"
      />
      <circle cx="46.8" cy="12" r="0.95" fill={INK} />
      <circle cx="53.2" cy="12" r="0.95" fill={INK} />
      <circle cx="45" cy="14.6" r="1.4" fill="#f4a6a0" opacity=".7" />
      <circle cx="55" cy="14.6" r="1.4" fill="#f4a6a0" opacity=".7" />
      <path
        d="M48 15.3 Q50 16.8 52 15.3"
        fill="none"
        stroke="#b5654a"
        strokeWidth="0.8"
        strokeLinecap="round"
      />
    </g>
  )
}

/** 영유아: 머리 약 1/4, 몸통과 다리가 한 벌로 이어진 하늘색 우주복, 노란 유치원 모자 */
function Toddler() {
  return (
    <g>
      <path
        d="M39 33.6 Q32.6 41.4 33.4 54"
        fill="none"
        stroke="#6aa9ee"
        strokeWidth="7.2"
        strokeLinecap="round"
      />
      <path
        d="M61 33.6 Q67.4 41.4 66.6 54"
        fill="none"
        stroke="#6aa9ee"
        strokeWidth="7.2"
        strokeLinecap="round"
      />
      <circle cx="33.6" cy="57" r="3.2" fill={SKIN} />
      <circle cx="66.4" cy="57" r="3.2" fill={SKIN} />
      {/* 우주복: 몸통에서 가랑이를 거쳐 두 다리까지 한 덩어리 */}
      <path
        d="M39 30.6 Q50 26.6 61 30.6 Q66.2 45 64.6 62 L62.6 90.4 Q62.2 93.2 58.8 93.2 L54.2 93.2 Q51.8 93.2 51.6 90.6 L50.7 74.4 Q50 72.6 49.3 74.4 L48.4 90.6 Q48.2 93.2 45.8 93.2 L41.2 93.2 Q37.8 93.2 37.4 90.4 L35.4 62 Q33.8 45 39 30.6Z"
        fill="#7db7f5"
      />
      <path d="M44 31 Q50 34.4 56 31" fill="none" stroke="#5c9be3" strokeWidth="1.2" />
      <circle cx="50" cy="44" r="1.1" fill="#5c9be3" />
      <circle cx="50" cy="52" r="1.1" fill="#5c9be3" />
      <ellipse
        cx="44.6"
        cy="96"
        rx="6"
        ry="3.6"
        fill="#ffffff"
        stroke="#c9d6e3"
        strokeWidth="0.8"
      />
      <ellipse
        cx="55.4"
        cy="96"
        rx="6"
        ry="3.6"
        fill="#ffffff"
        stroke="#c9d6e3"
        strokeWidth="0.8"
      />
      <ellipse cx="50" cy="15.4" rx="13" ry="13.4" fill={SKIN} />
      <path
        d="M38.4 12 Q40 2.4 50 2.2 Q60 2.4 61.6 12 Q57 7.4 50 8.2 Q43 7.4 38.4 12Z"
        fill="#6b4a36"
      />
      <circle cx="45.4" cy="16.2" r="1.25" fill={INK} />
      <circle cx="54.6" cy="16.2" r="1.25" fill={INK} />
      <circle cx="42.4" cy="20" r="2" fill="#f4a6a0" opacity=".7" />
      <circle cx="57.6" cy="20" r="2" fill="#f4a6a0" opacity=".7" />
      <path
        d="M47.4 21 Q50 23 52.6 21"
        fill="none"
        stroke="#b5654a"
        strokeWidth="1"
        strokeLinecap="round"
      />
      {/* 노란 유치원 모자: 둥근 챙 + 턱끈 */}
      <path
        d="M38.6 9.6 Q41.6 26.6 50 28.8 Q58.4 26.6 61.4 9.6"
        fill="none"
        stroke="#e0a400"
        strokeWidth="0.7"
      />
      <path d="M38.2 8.6 Q38.6 -3.2 50 -3.4 Q61.4 -3.2 61.8 8.6Z" fill="#f6c343" />
      <ellipse cx="50" cy="8.4" rx="16.4" ry="3.4" fill="#f6c343" />
      <path d="M38.6 6.2 Q50 8.4 61.4 6.2" fill="none" stroke="#e0a400" strokeWidth="1.6" />
      <circle cx="50" cy="-3.6" r="1.6" fill="#e0a400" />
    </g>
  )
}

const FIGURES: Record<BodyType, () => React.JSX.Element> = {
  toddler: Toddler,
  child: Child,
  adult: Adult,
}

/** 키에 맞춘 인물(영유아·초등학생·성인)과 물높이. 그림의 세로는 키에 비례한다. */
export function PersonScale({
  heightCm,
  depthCm,
  label,
}: {
  heightCm: number
  depthCm: number | null
  label?: string
}) {
  const h = heightCm
  const top = Math.max(h, (depthCm ?? 0) + 10) + 14
  const ground = 200
  const y = (cm: number) => ground - (cm / top) * 188
  const k = ((h / top) * 188) / 100 // 100단위 상자를 키 높이로
  const type = bodyTypeOf(h)
  const Figure = FIGURES[type]
  return (
    <svg
      viewBox="0 0 120 210"
      className="block h-auto w-full"
      role="img"
      aria-label={
        label ??
        `키 ${h}cm ${BODY_TYPE_LABEL[type]} 기준 · ${depthCm === null ? '수심 자료 없음' : `물 ${depthCm}cm`}`
      }
    >
      <rect width="120" height={ground} fill="#eef5fb" />
      <g transform={`translate(${60 - 50 * k} ${ground - 100 * k}) scale(${k})`}>
        <Figure />
      </g>
      {depthCm !== null && depthCm > 0 && (
        <g>
          <rect
            x="0"
            y={y(depthCm)}
            width="120"
            height={ground - y(depthCm)}
            fill="#4aa3e8"
            fillOpacity=".5"
          />
          <path
            d={`M0 ${y(depthCm)} q7.5 -2.5 15 0 t15 0 t15 0 t15 0 t15 0 t15 0 t15 0 t15 0`}
            fill="none"
            stroke="#1a55a8"
            strokeWidth="1.4"
          />
        </g>
      )}
      <line x1="0" x2="120" y1={ground} y2={ground} stroke="#5b717e" />
      <text x="4" y="11" fontSize="10" fontWeight="700" fill="#516774">
        {BODY_TYPE_LABEL[type]} · {h}cm
      </text>
    </svg>
  )
}
