import { FlaskConical } from 'lucide-react'
import type { DataMode } from '@/api/schema'
import { cn } from '@/lib/cn'

/** data_mode=fixture 표식을 지도·3D까지 유지한다. */
export function FixtureBadge({
  mode,
  className,
}: {
  mode: DataMode | undefined
  className?: string
}) {
  if (mode !== 'fixture') return null
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full bg-fixture px-2.5 py-1 text-xs font-bold text-fixture-ink shadow-sm',
        className,
      )}
    >
      <FlaskConical aria-hidden className="size-3.5" strokeWidth={2.5} />
      시연용 자료
    </span>
  )
}
