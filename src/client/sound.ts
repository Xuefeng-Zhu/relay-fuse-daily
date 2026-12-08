type Cue = 'switch' | 'commit' | 'closer' | 'farther' | 'defused'
type Tone = readonly [
  frequency: number,
  start: number,
  duration: number,
  gain: number,
]
const tones: Record<Cue, readonly Tone[]> = {
  switch: [[560, 0, 0.035, 0.07]],
  commit: [
    [170, 0, 0.055, 0.14],
    [280, 0.04, 0.04, 0.08],
  ],
  closer: [
    [523, 0, 0.12, 0.11],
    [784, 0.08, 0.16, 0.1],
  ],
  farther: [
    [320, 0, 0.1, 0.09],
    [240, 0.07, 0.15, 0.08],
  ],
  defused: [
    [523, 0, 0.16, 0.1],
    [659, 0.09, 0.18, 0.1],
    [784, 0.18, 0.2, 0.11],
    [1047, 0.28, 0.28, 0.11],
  ],
}
const preference = 'relay-fuse:muted'
let audio: AudioContext | undefined
let muted = false
try {
  muted = localStorage.getItem(preference) === '1'
} catch {
  // The preference can still be changed for this session.
}

export function playSound(cue: Cue): void {
  if (muted || !globalThis.AudioContext) return
  try {
    audio ??= new AudioContext()
    if (audio.state === 'suspended') void audio.resume().catch(() => {})
    for (const [frequency, offset, length, volume] of tones[cue]) {
      const start = audio.currentTime + offset
      const oscillator = audio.createOscillator()
      const envelope = audio.createGain()
      oscillator.type = 'triangle'
      oscillator.frequency.value = frequency
      envelope.gain.setValueAtTime(0.001, start)
      envelope.gain.exponentialRampToValueAtTime(volume, start + 0.008)
      envelope.gain.exponentialRampToValueAtTime(0.001, start + length)
      oscillator.connect(envelope).connect(audio.destination)
      oscillator.start(start)
      oscillator.stop(start + length)
    }
  } catch {
    // Audio is optional in embedded browsers.
  }
}

export function bindSoundToggle(button: HTMLButtonElement): void {
  function update() {
    const label = muted ? 'Unmute sound' : 'Mute sound'
    button.textContent = muted ? '♪̸' : '♪'
    button.title = label
    button.setAttribute('aria-label', label)
    button.setAttribute('aria-pressed', String(muted))
  }

  button.addEventListener('click', () => {
    muted = !muted
    try {
      localStorage.setItem(preference, muted ? '1' : '0')
    } catch {
      // The current session still keeps the preference.
    }
    update()
    playSound('switch')
  })
  update()
}
