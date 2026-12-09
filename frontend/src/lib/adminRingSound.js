/**
 * Phone-style ring for the admin panel when any new request arrives
 * (individual user, corporate, enterprise, vendor, labour KYC, withdrawals, refunds…).
 * Synthesised with Web Audio so no audio asset is needed. Browsers only allow audio after a user gesture,
 * so the context is unlocked on the admin's first click/tap/key press.
 */
let ctx = null
let master = null
let unlockBound = false
let ringingUntil = 0
let pendingRing = false // a request arrived while audio was still locked by the browser
let ringBus = null // gain node of the ring that is playing now; disconnecting it silences the ring at once
let ringStartedAt = 0

const RING_CYCLES = 20 // number of ring bursts (~30s in total)
const CYCLE_GAP = 1.5 // seconds between the start of each burst
const BEEPS_PER_CYCLE = 6 // alternating high/low beeps in one burst
const BEEP_LEN = 0.16
const BEEP_STEP = 0.19
const PEAK_GAIN = 0.9 // per-beep loudness (master compressor keeps it from clipping)

// A tap/click/key press silences a ring that has been playing at least this long (like answering a phone).
// The delay stops the same tap that unlocked audio and started a pending ring from cancelling it right away.
const TAP_TO_SILENCE_AFTER_MS = 1000

// Total ring length in ms (~30s) — used so overlapping events don't stack rings on top of each other.
const RING_DURATION_MS = Math.ceil(((RING_CYCLES - 1) * CYCLE_GAP + BEEPS_PER_CYCLE * BEEP_STEP + 0.2) * 1000)

function getContext() {
  if (typeof window === 'undefined') return null
  const AudioCtx = window.AudioContext || window.webkitAudioContext
  if (!AudioCtx) return null
  if (!ctx) {
    ctx = new AudioCtx()
    // Master chain: compressor lets us push the volume up without harsh distortion.
    const comp = ctx.createDynamicsCompressor()
    comp.threshold.setValueAtTime(-10, ctx.currentTime)
    comp.knee.setValueAtTime(6, ctx.currentTime)
    comp.ratio.setValueAtTime(4, ctx.currentTime)
    comp.attack.setValueAtTime(0.003, ctx.currentTime)
    comp.release.setValueAtTime(0.1, ctx.currentTime)
    master = ctx.createGain()
    master.gain.setValueAtTime(1, ctx.currentTime)
    master.connect(comp)
    comp.connect(ctx.destination)
    ctx.onstatechange = notifyStateChange
  }
  return ctx
}

const STATE_EVENT = 'admin-ring-state'

function notifyStateChange() {
  try {
    window.dispatchEvent(new CustomEvent(STATE_EVENT, { detail: { unlocked: isAdminRingUnlocked() } }))
  } catch {
    /* ignore */
  }
}

/** True when the browser currently allows the ring to play (Chrome blocks audio until the admin clicks once). */
export function isAdminRingUnlocked() {
  const c = getContext()
  return Boolean(c && c.state === 'running')
}

/** Subscribe to lock/unlock changes. Returns an unsubscribe function. */
export function onAdminRingStateChange(cb) {
  if (typeof window === 'undefined') return () => {}
  const handler = (e) => cb(Boolean(e.detail?.unlocked))
  window.addEventListener(STATE_EVENT, handler)
  return () => window.removeEventListener(STATE_EVENT, handler)
}

/**
 * Called from the "Turn on ring" button: unlocks audio inside the click and plays one short beep
 * so the admin hears that it works.
 */
export function unlockAdminRing() {
  const c = getContext()
  if (!c) return Promise.resolve(false)
  return c
    .resume()
    .then(() => {
      if (c.state !== 'running') return false
      if (pendingRing) {
        pendingRing = false
        scheduleRing(c)
      } else {
        beep(c, c.currentTime + 0.05, 880, BEEP_LEN)
      }
      notifyStateChange()
      return true
    })
    .catch(() => false)
}

/** Call once (e.g. when the admin layout mounts) so the first ring isn't blocked by autoplay rules. */
export function bindAdminRingUnlock() {
  if (typeof window === 'undefined' || unlockBound) return
  unlockBound = true
  const unlock = () => {
    if (ringBus && Date.now() - ringStartedAt > TAP_TO_SILENCE_AFTER_MS) {
      stopAdminRing()
      return
    }
    try {
      const c = getContext()
      if (!c) return
      // iOS Safari only unlocks Web Audio if a sound actually starts inside the gesture handler:
      // play a 1-sample silent buffer synchronously here.
      try {
        const buf = c.createBuffer(1, 1, 22050)
        const src = c.createBufferSource()
        src.buffer = buf
        src.connect(c.destination)
        src.start(0)
      } catch {
        /* ignore */
      }
      const flushPending = () => {
        if (pendingRing && c.state === 'running') {
          pendingRing = false
          scheduleRing(c)
        }
      }
      if (c.state !== 'running') c.resume().then(flushPending).catch(() => {})
      else flushPending()
    } catch {
      /* ignore */
    }
  }
  // Mobile browsers count `touchend` / `click` (not `touchstart`) as the user activation that may start audio.
  ;['pointerdown', 'pointerup', 'keydown', 'touchstart', 'touchend', 'click'].forEach((evt) =>
    window.addEventListener(evt, unlock, { passive: true }),
  )
}

/** One beep = a sine fundamental + a quieter square overtone, which sounds much louder/brighter than a pure sine. */
function beep(c, startAt, freq, duration, dest = master) {
  const gain = c.createGain()
  gain.gain.setValueAtTime(0.0001, startAt)
  gain.gain.exponentialRampToValueAtTime(PEAK_GAIN, startAt + 0.015)
  gain.gain.setValueAtTime(PEAK_GAIN, startAt + duration - 0.04)
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration)
  gain.connect(dest)

  const sine = c.createOscillator()
  sine.type = 'sine'
  sine.frequency.setValueAtTime(freq, startAt)
  sine.connect(gain)

  const squareGain = c.createGain()
  squareGain.gain.setValueAtTime(0.18, startAt)
  squareGain.connect(gain)
  const square = c.createOscillator()
  square.type = 'square'
  square.frequency.setValueAtTime(freq, startAt)
  square.connect(squareGain)

  sine.start(startAt)
  square.start(startAt)
  sine.stop(startAt + duration + 0.02)
  square.stop(startAt + duration + 0.02)
}

/** Silences the ring on this device right away. */
export function stopAdminRing() {
  ringingUntil = 0
  pendingRing = false
  if (ringBus) {
    try {
      ringBus.disconnect()
    } catch {
      /* ignore */
    }
    ringBus = null
  }
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(0)
  } catch {
    /* ignore */
  }
}

/**
 * Rings 20 times (two-tone bursts, ~30s total), louder than a plain chime. A tap/click/key press silences it.
 * If several requests arrive while it is already ringing, the current ring simply continues (no stacking).
 */
export function playAdminRing() {
  try {
    if (Date.now() < ringingUntil) return

    const c = getContext()
    if (!c) return
    if (c.state !== 'running') {
      // Autoplay still locked (no click since page load): try to resume; if the browser refuses,
      // remember the ring and play it on the admin's next click/tap/key press instead of dropping it.
      pendingRing = true
      c.resume()
        .then(() => {
          if (c.state === 'running' && pendingRing) {
            pendingRing = false
            scheduleRing(c)
          }
        })
        .catch(() => {})
      return
    }
    pendingRing = false
    scheduleRing(c)
  } catch {
    /* audio blocked or unsupported — the toast/notification still shows */
  }
}

function vibrateRing() {
  try {
    // Android Chrome: buzz along with the ring (ignored on iOS / desktop). Needs a prior tap on the page.
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      const pattern = []
      for (let i = 0; i < RING_CYCLES; i += 1) pattern.push(BEEPS_PER_CYCLE * BEEP_STEP * 1000, (CYCLE_GAP - BEEPS_PER_CYCLE * BEEP_STEP) * 1000)
      navigator.vibrate(pattern.map(Math.round))
    }
  } catch {
    /* ignore */
  }
}

function scheduleRing(c) {
  if (Date.now() < ringingUntil) return
  ringingUntil = Date.now() + RING_DURATION_MS
  ringStartedAt = Date.now()
  vibrateRing()
  try {
    const bus = c.createGain()
    bus.gain.setValueAtTime(1, c.currentTime)
    bus.connect(master)
    ringBus = bus
    const t0 = c.currentTime + 0.05
    for (let i = 0; i < RING_CYCLES; i += 1) {
      const t = t0 + i * CYCLE_GAP
      for (let j = 0; j < BEEPS_PER_CYCLE; j += 1) {
        beep(c, t + j * BEEP_STEP, j % 2 === 0 ? 880 : 1174.66, BEEP_LEN, bus)
      }
    }
    setTimeout(() => {
      if (ringBus === bus) ringBus = null
    }, RING_DURATION_MS)
  } catch {
    /* audio blocked or unsupported — the toast/notification still shows */
  }
}
