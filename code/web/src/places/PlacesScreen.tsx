import { MapPinPlus, Plus, X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import type { Point } from '@/api/schema'
import { usePlaceForecasts } from '@/api/usePlaceForecasts'
import { MAX_PLACES, usePlacesStore } from '@/store/usePlacesStore'
import { AddPlaceForm } from './AddPlaceForm'
import { PlaceCard } from './PlaceCard'

interface Props {
  selected: Point | null
  adding: boolean
  setAdding: (v: boolean) => void
  onShowOnMap: (p: Point) => void
}

/** 내 장소: 이 기기에 저장한 장소별 예상 수심. */
export function PlacesScreen({ selected, adding, setAdding, onShowOnMap }: Props) {
  const places = usePlacesStore((s) => s.places)
  const remove = usePlacesStore((s) => s.remove)
  const forecasts = usePlaceForecasts(places)
  const full = places.length >= MAX_PLACES

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-canvas">
      <div className="mx-auto max-w-2xl px-4 py-5 md:py-8">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-[22px] font-extrabold">내 장소</h1>
          {!full && (
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="press inline-flex min-h-11 items-center gap-1.5 rounded-full bg-water-700 px-4 text-sm font-bold text-white hover:bg-water-900"
            >
              <Plus aria-hidden className="size-4" />
              장소 추가
            </button>
          )}
        </div>
        <p className="mt-1 text-[13px] text-muted">
          자주 가는 곳의 시간대별 예상 수심을 한눈에 봐요.
          {full && ` 최대 ${MAX_PLACES}곳까지 저장할 수 있어요.`}
        </p>

        <div className="mt-5 space-y-3">
          {places.length === 0 && (
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="press flex w-full flex-col items-center gap-2 rounded-[var(--radius-card)] border-2 border-dashed border-line bg-surface/60 px-6 py-10 text-center hover:bg-surface"
            >
              <MapPinPlus aria-hidden className="size-8 text-water-500" />
              <span className="text-[16px] font-bold">첫 장소를 저장해 보세요</span>
              <span className="text-[13px] text-muted">
                집이나 회사를 저장하면 특보가 났을 때 바로 확인할 수 있어요.
              </span>
            </button>
          )}
          {places.map((p, i) => (
            <PlaceCard
              key={p.id}
              place={p}
              forecast={forecasts[i] ?? { data: undefined, isPending: true, isError: false }}
              onShow={() => onShowOnMap(p.point)}
              onRemove={() => remove(p.id)}
            />
          ))}
        </div>
      </div>

      <AddSheet open={adding} onClose={() => setAdding(false)}>
        <AddPlaceForm selected={selected} onDone={() => setAdding(false)} />
      </AddSheet>
    </div>
  )
}

function AddSheet({
  open,
  onClose,
  children,
}: {
  open: boolean
  onClose: () => void
  children: ReactNode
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
      aria-labelledby="add-place-title"
      className="m-0 mt-auto w-full max-w-none bg-transparent p-0 backdrop:bg-ink/45 md:m-auto md:w-[460px]"
    >
      <div className="rounded-t-[24px] bg-surface p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:rounded-[24px]">
        <div className="mb-4 flex items-center justify-between">
          <h2 id="add-place-title" className="text-lg font-bold">
            장소 추가
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="press grid size-11 place-items-center rounded-full hover:bg-surface-2"
          >
            <X aria-hidden className="size-5" />
          </button>
        </div>
        {open && children}
      </div>
    </dialog>
  )
}
