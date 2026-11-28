import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import { X } from 'lucide-react'
import './family-card.css'

export function CardDialog({ open, title, onClose, footer, children, returnFocus, error, arrival }: {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  returnFocus?: RefObject<HTMLButtonElement | null>
  arrival?: boolean
  error?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (open && !el.open) {
      el.showModal()
      if (arrival && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        el.animate?.([
          { outline: '0 solid transparent' },
          { outline: '4px solid var(--color-water-500)', offset: 0.25 },
          { outline: '4px solid transparent' },
        ], { duration: 850, easing: 'ease-out' })
      }
    }
    if (!open && el.open) el.close()
  }, [open, arrival])
  return (
    <dialog ref={ref} aria-label={title} className="care-modal care-card-dialog"
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
      onClose={() => {
        if (ref.current?.open) return
        onClose()
        returnFocus?.current?.focus({ preventScroll: true })
      }}>
      {open && <div className="flex max-h-[88dvh] flex-col">
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 className="!m-0 text-lg font-extrabold">{title}</h2>
          <button type="button" className="care-text-btn" aria-label="닫기" onClick={onClose}>
            <X className="size-5" aria-hidden />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto bg-[#f2f5f8] p-4">{children}</div>
        {error && <p role="alert" className="care-card-feedback">{error}</p>}
        {footer && <footer className="grid grid-cols-2 gap-2 border-t border-line bg-white px-4 py-3">{footer}</footer>}
      </div>}
    </dialog>
  )
}
