import type { ReactNode } from 'react'

/** 자료 없음·범위 밖·선택 전 같은 조용한 안내 */
export function Notice({
  icon,
  title,
  children,
}: {
  icon: ReactNode
  title: string
  children?: ReactNode
}) {
  return (
    <div className="flex items-start gap-3 rounded-[var(--radius-control)] bg-surface-2 p-3.5">
      <span className="mt-0.5 text-muted">{icon}</span>
      <div>
        <p className="text-sm font-semibold text-ink">{title}</p>
        {children && <p className="mt-0.5 text-[13px] leading-relaxed text-muted">{children}</p>}
      </div>
    </div>
  )
}
