import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { SiteFooter } from './components/SiteFooter'
import './index.css'

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 60_000, refetchOnWindowFocus: false } },
})

async function startMocks() {
  if (import.meta.env.VITE_USE_MOCKS === 'false') return
  const { worker } = await import('./mocks/browser')
  await worker.start({ onUnhandledFrame: 'bypass' })
}

// /demo 또는 ?view=demo 이면 노트북 연동 시연 화면을 연다.
const isDemo =
  window.location.pathname.replace(/\/$/, '') === '/demo' ||
  new URLSearchParams(window.location.search).get('view') === 'demo'

// /map 또는 ?view=map 이면 기존 지점별 침수 조회 앱을 연다.
const isMap =
  window.location.pathname.replace(/\/$/, '') === '/map' ||
  new URLSearchParams(window.location.search).get('view') === 'map'

// 그 밖의 주소(첫 화면 `/`, `/guardian-demo`, `?role=…`)는 보호자 연동 시연의 계정 선택 화면이다.
const isGuardianDemo = !isDemo && !isMap
function renderPage(content: ReactNode) {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <div className={'site-page' + (isDemo ? ' site-demo' : isMap ? ' site-map' : '')}>{content}</div>
      <SiteFooter />
    </StrictMode>,
  )
}

if (isGuardianDemo) {
  void import('./guardian/GuardianDemo').then(({ default: GuardianDemo }) => {
    renderPage(<GuardianDemo />)
  })
} else {
  if (import.meta.env.VITE_USE_MOCKS === 'false') {
    void import('virtual:pwa-register').then(({ registerSW }) => registerSW())
  }
  const screen = isDemo
    ? import('./demo/DemoScreen').then(({ DemoScreen }) => DemoScreen)
    : import('./App').then(({ default: App }) => App)
  void Promise.all([startMocks(), screen]).then(([, Screen]) => {
    renderPage(
      <QueryClientProvider client={queryClient}>
        <Screen />
      </QueryClientProvider>,
    )
  })
}
