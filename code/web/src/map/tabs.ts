import { Bell, Map as MapIcon, Star } from 'lucide-react'

export type Tab = 'map' | 'alerts' | 'places'

export const TABS: { id: Tab; label: string; icon: typeof MapIcon }[] = [
  { id: 'map', label: '지도', icon: MapIcon },
  { id: 'alerts', label: '알림', icon: Bell },
  { id: 'places', label: '내 장소', icon: Star },
]
