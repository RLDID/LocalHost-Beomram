import { useCallback, useEffect, useRef, useState } from 'react'
import type { ScenePoint } from '../../../simulator/scene-data.js'
import { locationPermission, readPosition } from '@/lib/browserLocation'

type Location =
  | { status: 'demo' | 'locating' | 'denied' | 'unavailable' }
  | { status: 'found'; point: ScenePoint; accuracyM: number }

const modeKey = 'beomram.guardian-demo-location'
function prefersDemo() {
  try { return sessionStorage.getItem(modeKey) === 'demo' } catch { return false }
}
function rememberDemo(useDemo: boolean) {
  try {
    if (useDemo) sessionStorage.setItem(modeKey, 'demo')
    else sessionStorage.removeItem(modeKey)
  } catch { /* The current selection still works without storage. */ }
}

export function useGuardianLocation(homeOpen: boolean) {
  const [location, setLocation] = useState<Location>(() => ({
    status: navigator.geolocation ? 'demo' : 'unavailable',
  }))
  const version = useRef(0)
  const reading = useRef(false)
  const locate = useCallback(async () => {
    if (reading.current) return
    const request = ++version.current
    rememberDemo(false)
    if (!navigator.geolocation) {
      setLocation({ status: 'unavailable' })
      return
    }
    reading.current = true
    setLocation({ status: 'locating' })
    try {
      const { coords } = await readPosition({ enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 })
      if (version.current !== request) return
      const { latitude: lat, longitude: lon, accuracy: accuracyM } = coords
      setLocation(Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lon) && Math.abs(lon) <= 180
        ? { status: 'found', point: { lat, lon }, accuracyM }
        : { status: 'unavailable' })
    } catch (error) {
      if (version.current === request) {
        setLocation({ status: (error as GeolocationPositionError)?.code === 1 ? 'denied' : 'unavailable' })
      }
    } finally {
      if (version.current === request) reading.current = false
    }
  }, [])

  useEffect(() => {
    if (!homeOpen || !navigator.geolocation) return
    const initialVersion = version.current
    let active = true
    let permission: PermissionStatus | undefined
    const sync = (changed = false) => {
      if (permission?.state === 'granted') {
        if (version.current === 0 && !prefersDemo()) void locate()
        else setLocation(old => old.status === 'denied' ? { status: 'demo' } : old)
      } else if (permission?.state === 'denied' || changed) {
        version.current++
        reading.current = false
        setLocation({ status: permission?.state === 'denied' ? 'denied' : 'demo' })
      } else if (!reading.current) {
        setLocation(old => old.status === 'found' || old.status === 'denied' ? { status: 'demo' } : old)
      }
    }
    const onChange = () => sync(true)
    void locationPermission().then(status => {
      if (!active || !status) return
      permission = status
      if (version.current === initialVersion) sync()
      status.addEventListener('change', onChange)
    })
    return () => {
      active = false
      permission?.removeEventListener('change', onChange)
    }
  }, [homeOpen, locate])

  function showDemo() {
    version.current++
    reading.current = false
    rememberDemo(true)
    setLocation({ status: 'demo' })
  }

  return { location, locate, showDemo }
}
