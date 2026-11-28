import { LocateFixed, MapPinned } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { Point } from '@/api/schema'
import { cn } from '@/lib/cn'
import {
  MAX_NAME,
  MAX_PLACES,
  type PlaceKind,
  usePlacesStore,
  validatePlaceName,
} from '@/store/usePlacesStore'
import { KIND_LABEL } from './kinds'
import { PlaceIcon } from './PlaceIcon'

interface Props {
  /** 지도에서 고른 위치. 있으면 기본 선택. */
  selected: Point | null
  onDone: () => void
}

type Source = 'selected' | 'here'

export function AddPlaceForm({ selected, onDone }: Props) {
  const add = usePlacesStore((s) => s.add)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<PlaceKind>('home')
  const [source, setSource] = useState<Source>(selected ? 'selected' : 'here')
  const [nameError, setNameError] = useState<string | null>(null)
  const [locError, setLocError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const full = usePlacesStore((s) => s.places.length >= MAX_PLACES)
  // 창을 닫으면(언마운트) 진행 중이던 위치 요청 결과로 저장하지 않는다
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const save = (point: Point) => {
    add({ name, kind, point })
    onDone()
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (full) return
    const err = validatePlaceName(name)
    setNameError(err)
    if (err) return
    if (source === 'selected' && selected) return save(selected)
    if (!('geolocation' in navigator)) {
      setLocError('이 기기에서는 위치를 가져올 수 없어요. 지도에서 위치를 고른 뒤 저장하세요.')
      return
    }
    setBusy(true)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (!alive.current) return
        setBusy(false)
        save({ lat: pos.coords.latitude, lon: pos.coords.longitude })
      },
      () => {
        if (!alive.current) return
        setBusy(false)
        setLocError(
          '위치를 가져올 수 없어요. 위치 권한을 확인하거나 지도에서 고른 위치로 저장하세요.',
        )
      },
      { enableHighAccuracy: true, timeout: 10_000 },
    )
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      <div>
        <label htmlFor="place-name" className="text-sm font-semibold">
          장소 이름
        </label>
        <input
          id="place-name"
          value={name}
          onChange={(e) => {
            setName(e.target.value)
            setNameError(null)
          }}
          placeholder="우리 집"
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? 'place-name-error' : undefined}
          className={cn(
            'mt-1.5 h-12 w-full rounded-[var(--radius-control)] border bg-surface px-3.5 text-[15px] outline-none focus:border-water-500',
            nameError ? 'border-alert' : 'border-line',
          )}
        />
        {nameError && (
          <p id="place-name-error" className="mt-1 text-[13px] text-alert">
            {nameError}
          </p>
        )}
        <p className="mt-1 text-[12px] text-muted">{MAX_NAME}자 이내</p>
      </div>

      <fieldset>
        <legend className="text-sm font-semibold">종류</legend>
        <div className="mt-1.5 flex gap-2">
          {(Object.keys(KIND_LABEL) as PlaceKind[]).map((k) => (
            <label
              key={k}
              className={cn(
                'press flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[var(--radius-control)] border text-sm font-semibold has-[:focus-visible]:outline has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-water-500',
                kind === k
                  ? 'border-water-500 bg-water-50 text-water-700'
                  : 'border-line text-ink-soft',
              )}
            >
              <input
                type="radio"
                name="kind"
                value={k}
                checked={kind === k}
                onChange={() => setKind(k)}
                className="sr-only"
              />
              <PlaceIcon kind={k} className="size-4" />
              {KIND_LABEL[k]}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className="text-sm font-semibold">위치</legend>
        <div className="mt-1.5 grid gap-2">
          <SourceOption
            checked={source === 'selected'}
            disabled={!selected}
            onChange={() => {
              setSource('selected')
              setLocError(null)
            }}
            icon={<MapPinned className="size-4" />}
            title="지도에서 고른 위치"
            detail={
              selected
                ? `${selected.lat.toFixed(4)}, ${selected.lon.toFixed(4)}`
                : '지도 화면에서 먼저 위치를 고르세요'
            }
          />
          <SourceOption
            checked={source === 'here'}
            onChange={() => {
              setSource('here')
              setLocError(null)
            }}
            icon={<LocateFixed className="size-4" />}
            title="지금 내 위치"
            detail="저장할 때 위치 권한을 물어봐요"
          />
        </div>
        {locError && <p className="mt-1.5 text-[13px] text-alert">{locError}</p>}
      </fieldset>

      <p className="text-[12px] leading-relaxed text-muted">
        내 장소 목록은 이 기기에만 저장돼요. 예상 수심을 보여 드리려고 조회할 때마다 장소 좌표가
        예측 서버로 전송돼요.
      </p>

      {full && (
        <p role="alert" className="text-[13px] text-alert">
          내 장소는 최대 {MAX_PLACES}곳까지 저장할 수 있어요. 기존 장소를 삭제한 뒤 추가하세요.
        </p>
      )}
      <button
        type="submit"
        disabled={busy || full}
        className="press min-h-12 w-full rounded-[var(--radius-control)] bg-water-700 text-[15px] font-bold text-white hover:bg-water-900 disabled:opacity-60"
      >
        {busy ? '위치 확인 중…' : '장소 저장'}
      </button>
    </form>
  )
}

function SourceOption(p: {
  checked: boolean
  disabled?: boolean
  onChange: () => void
  icon: ReactNode
  title: string
  detail: string
}) {
  return (
    <label
      className={cn(
        'flex min-h-12 items-center gap-3 rounded-[var(--radius-control)] border px-3.5 py-2.5',
        p.disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
        p.checked ? 'border-water-500 bg-water-50' : 'border-line',
      )}
    >
      <input
        type="radio"
        name="source"
        checked={p.checked}
        disabled={p.disabled}
        onChange={p.onChange}
        className="size-4 accent-[var(--color-water-700)]"
      />
      <span className="text-water-700">{p.icon}</span>
      <span className="min-w-0">
        <span className="block text-sm font-semibold">{p.title}</span>
        <span className="block truncate text-[12px] text-muted tabular-nums">{p.detail}</span>
      </span>
    </label>
  )
}
