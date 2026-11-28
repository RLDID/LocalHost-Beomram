import { useCallback, useEffect, useRef, useState } from 'react'

const sirens = {
  risk: { low: 540, high: 1320, tail: 720, gain: 0.30, beats: [0, 0.28, 0.56], duration: 0.21 },
  card: { low: 820, high: 1640, tail: 690, gain: 0.34, beats: [0, 0.22, 0.44], duration: 0.18 },
}
type Siren = { tone: OscillatorNode; volume: GainNode; endsAt: number }

function scheduleSiren(voice: Siren, kind: keyof typeof sirens, start: number) {
  const { tone, volume } = voice
  const { low, high, tail, gain, beats, duration } = sirens[kind]
  for (const offset of beats) {
    const beat = start + offset
    tone.frequency.setValueAtTime(low, beat)
    tone.frequency.linearRampToValueAtTime(high, beat + duration * 0.68)
    tone.frequency.linearRampToValueAtTime(tail, beat + duration)
    volume.gain.setValueAtTime(0, beat)
    volume.gain.linearRampToValueAtTime(gain, beat + 0.012)
    volume.gain.setValueAtTime(gain, beat + duration - 0.025)
    volume.gain.linearRampToValueAtTime(0, beat + duration)
  }
  voice.endsAt = start + beats[beats.length - 1] + duration
  tone.stop(voice.endsAt)
}

function startSiren(audio: AudioContext, kind: keyof typeof sirens, start: number, slot: { current: Siren | null }) {
  const tone = audio.createOscillator()
  const volume = audio.createGain()
  const voice = { tone, volume, endsAt: start }
  tone.type = 'triangle'
  tone.frequency.value = sirens[kind].low
  volume.gain.value = 0
  tone.connect(volume).connect(audio.destination)
  tone.onended = () => {
    tone.disconnect()
    volume.disconnect()
    if (slot.current === voice) slot.current = null
  }
  slot.current = voice
  tone.start()
  scheduleSiren(voice, kind, start)
  return voice
}

function fadeSiren(voice: Siren, now: number) {
  const gain = voice.volume.gain
  const level = gain.value
  gain.cancelScheduledValues(now)
  gain.setValueAtTime(level, now)
  gain.linearRampToValueAtTime(0, now + 0.012)
}

function stopSiren(slot: { current: Siren | null }) {
  const voice = slot.current
  if (!voice) return
  const now = voice.tone.context.currentTime
  if (voice.endsAt > now) {
    fadeSiren(voice, now)
    voice.tone.stop(now + 0.012)
  }
  slot.current = null
}

export function useAlarmSound(unlockOnTouch = false) {
  const context = useRef<AudioContext | null>(null)
  const riskVoice = useRef<Siren | null>(null)
  const cardVoice = useRef<Siren | null>(null)
  const [ready, setReady] = useState(false)
  const supported = typeof window.AudioContext === 'function'

  // Mobile browsers require a gesture, so unlock sound while selecting a family account.
  const enable = useCallback(async () => {
    if (!supported) return
    try {
      const audio = context.current ?? new AudioContext()
      context.current = audio
      const sync = () => {
        if (context.current === audio) setReady(audio.state === 'running')
      }
      audio.onstatechange = sync
      if (audio.state !== 'running') await audio.resume()
      sync()
    } catch {
      setReady(false)
    }
  }, [supported])

  // 휴대폰 브라우저는 화면을 한 번 누르기 전에는 소리를 막는다(우회 불가).
  // 가족 계정이 로그인해 있는 동안 화면 어디든 처음 누르거나 키를 누르는 순간 소리를 연다.
  useEffect(() => {
    if (!unlockOnTouch || !supported || ready) return
    const gestures = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'] as const
    const unlock = () => void enable()
    for (const type of gestures) document.addEventListener(type, unlock, { capture: true, passive: true })
    return () => {
      for (const type of gestures) document.removeEventListener(type, unlock, { capture: true })
    }
  }, [unlockOnTouch, supported, ready, enable])

  useEffect(() => {
    if (!unlockOnTouch) return
    const resumeOnReturn = () => {
      if (!document.hidden && context.current?.state === 'suspended') void enable()
    }
    document.addEventListener('visibilitychange', resumeOnReturn)
    return () => document.removeEventListener('visibilitychange', resumeOnReturn)
  }, [enable, unlockOnTouch])

  const stop = useCallback(() => stopSiren(riskVoice), [])

  const play = useCallback(() => {
    const audio = context.current
    if (!audio || audio.state !== 'running' || document.hidden) return false
    stop()
    const start = Math.max(audio.currentTime, (cardVoice.current?.endsAt ?? 0) + 0.025)
    startSiren(audio, 'risk', start, riskVoice)
    return true
  }, [stop])

  const stopArrival = useCallback(() => stopSiren(cardVoice), [])

  // 카드 수신음과 위험 경보음은 각각 독립적으로 정지한다.
  const notifyArrival = useCallback(() => {
    if (cardVoice.current) return
    const audio = context.current
    if (audio?.state === 'running') {
      try {
        const now = audio.currentTime
        const card = startSiren(audio, 'card', now, cardVoice)
        const risk = riskVoice.current
        if (risk && risk.endsAt > now) {
          // 같은 순간의 경보는 카드 직후 빈 구간에 한 번만 들려준다.
          risk.tone.frequency.cancelScheduledValues(now)
          fadeSiren(risk, now)
          scheduleSiren(risk, 'risk', card.endsAt + 0.025)
        }
        return
      } catch {
        // 오디오 출력이 중단된 기기는 진동을 사용할 수 있다.
      }
    }
    if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(90)
  }, [])

  const release = useCallback(() => {
    stop()
    stopArrival()
    const audio = context.current
    context.current = null
    if (audio) {
      audio.onstatechange = null
      void audio.close().catch(() => {})
    }
    setReady(false)
  }, [stop, stopArrival])
  useEffect(() => release, [release])
  return { supported, ready, enable, play, stop, release, notifyArrival, stopArrival }
}
