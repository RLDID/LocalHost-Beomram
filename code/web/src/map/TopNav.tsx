import { Brand } from '@/components/Brand'
import { cn } from '@/lib/cn'
import { TABS, type Tab } from './tabs'

/** 넓은 화면의 상단 메뉴. 모바일은 아래 탭바(BottomTabs)를 쓴다. */
export function TopNav({ tab, onTab }: { tab: Tab; onTab: (t: Tab) => void }) {
  return (
    <header className="hidden h-16 shrink-0 items-center gap-6 border-b border-line bg-surface px-6 md:flex">
      <Brand />
      <span aria-hidden className="h-6 w-px bg-line" />
      <nav aria-label="주 메뉴" className="flex gap-1">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-current={tab === t.id ? 'page' : undefined}
            onClick={() => onTab(t.id)}
            className={cn(
              'press min-h-11 rounded-[var(--radius-control)] px-5 text-[15px] font-semibold',
              tab === t.id ? 'bg-water-50 text-water-700' : 'text-ink-soft hover:bg-surface-2',
            )}
          >
            {t.label}
          </button>
        ))}
      </nav>
    </header>
  )
}

export function BottomTabs({ tab, onTab }: { tab: Tab; onTab: (t: Tab) => void }) {
  return (
    <nav
      aria-label="주 메뉴"
      className="flex shrink-0 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      {TABS.map((t) => (
        <button
          key={t.id}
          type="button"
          aria-current={tab === t.id ? 'page' : undefined}
          onClick={() => onTab(t.id)}
          className={cn(
            'flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-semibold',
            tab === t.id ? 'text-water-700' : 'text-muted',
          )}
        >
          <t.icon aria-hidden className="size-5" />
          {t.label}
        </button>
      ))}
    </nav>
  )
}
