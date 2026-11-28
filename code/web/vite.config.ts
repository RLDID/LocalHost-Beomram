/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, searchForWorkspaceRoot } from 'vite'
import type { PreviewServer, ViteDevServer } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { createGuardianDemo } from './server/guardian-demo.mjs'
import { openGuardianForecast } from './server/guardian-forecast.mjs'
import { createApiHandler } from '../backend/api/server.js'
import { sendMms } from './server/imsend.mjs'

// 공통 합성 예시(data/examples)를 복사하지 않고 그대로 읽는다.
const fixturesDir = fileURLToPath(new URL('../../data/examples', import.meta.url))
const simulatorDir = fileURLToPath(new URL('../simulator', import.meta.url))

export default defineConfig(({ mode }) => {
  // MSW와 PWA 서비스 워커는 같은 범위를 쓰므로, 가짜 API를 켠 빌드에서는 PWA 등록을 끈다.
  const useMocks = loadEnv(mode, process.cwd(), 'VITE_').VITE_USE_MOCKS !== 'false'
  const mmsEnv = loadEnv(mode, process.cwd(), 'IMSEND_')
  const { FORECAST_DB_PATH } = loadEnv(mode, process.cwd(), 'FORECAST_')
  const liveLimit = Number(mmsEnv.IMSEND_MAX_SENDS || 1)
  if (mmsEnv.IMSEND_MODE === 'real' && (!Number.isSafeInteger(liveLimit) || liveLimit < 1)) {
    throw new Error('IMSEND_MAX_SENDS에는 1 이상의 정수를 입력하세요.')
  }
  const attachGuardianDemo = (server: ViteDevServer | PreviewServer) => {
    const forecastStore = openGuardianForecast(FORECAST_DB_PATH)
    server.httpServer?.once('close', () => forecastStore.close())
    const handleApi = createApiHandler({ forecastStore })
    server.middlewares.use((req, res, next) => {
      if (req.url?.startsWith('/api/v1/')) return handleApi(req, res)
      next()
    })
    server.middlewares.use(createGuardianDemo({
      forecastStore,
      liveMms: mmsEnv.IMSEND_MODE === 'real',
      maxLiveSends: liveLimit,
      sendMms: (payload) => sendMms(payload, { env: mmsEnv }),
    }))
  }

  return {
    plugins: [
      {
        name: 'guardian-demo-relay',
        configureServer: attachGuardianDemo,
        configurePreviewServer: attachGuardianDemo,
      },
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: useMocks ? false : 'auto',
        // MSW 워커와 충돌하지 않도록 개발 서버에서는 PWA 서비스 워커를 끈다.
        devOptions: { enabled: false },
        workbox: {
          // 가족 화면은 열 때마다 서버에서 HTML을 받는다. 오프라인 셸은 독립 지도 시연에만 쓴다.
          skipWaiting: true,
          clientsClaim: true,
          directoryIndex: null,
          navigateFallbackAllowlist: [
            /^\/(?:map|demo)\/?(?:\?|$)/,
            /[?&]view=(?:map|demo)(?:&|$)/,
          ],
          globIgnores: [
            '**/mockServiceWorker.js',
            '**/operator-world/**',
            '**/OperatorScene-*.js',
            '**/family-scene-*.js',
            '**/operator-world-flat-*.js',
            '**/operator-district-legend-*.js',
            '**/operator-city-*.js',
            '**/guardian-person-*.js',
            '**/BufferGeometryUtils-*.js',
            '**/block-osm-*.js',
            '**/block-dem-*.js',
          ],
        },
        manifest: {
          name: '범람 · 침수 예측',
          short_name: '범람',
          lang: 'ko',
          theme_color: '#0f172a',
          background_color: '#0f172a',
          display: 'standalone',
          icons: [{ src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' }],
        },
      }),
    ],
    resolve: {
      dedupe: ['three'],
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
        '@fixtures': fixturesDir,
      },
    },
    server: {
      fs: { allow: [searchForWorkspaceRoot(process.cwd()), fixturesDir, simulatorDir] },
    },
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
    },
  }
})
