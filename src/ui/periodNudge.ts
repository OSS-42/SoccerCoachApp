import { periodTimeUp } from '@/domain/clock'

/** Vibrate again every minute until the period is ended, a few times at most. */
export const NUDGE_EVERY_MS = 60_000
export const NUDGE_MAX = 5
export const NUDGE_PATTERN = [400, 200, 400]

let nudge: { key: string; count: number; lastAt: number } | null = null

function vibrate(pattern: number[]): void {
  try {
    // Needs the VIBRATE permission on Android (APK 2.5.14+); silently does nothing before that.
    navigator.vibrate?.(pattern)
  } catch {
    /* no vibration on this device */
  }
}

/**
 * Called on every clock tick. Returns whether the live period has run its
 * scheduled length, and nudges the coach with a vibration while the clock runs.
 */
export function checkPeriodNudge(
  game: { id: string; periodDuration: number },
  livePeriod: number,
  elapsedSeconds: number,
  running: boolean,
  now = Date.now(),
): boolean {
  const up = periodTimeUp(elapsedSeconds, game.periodDuration, livePeriod)
  if (!up || !running) return up
  const key = `${game.id}:${livePeriod}`
  if (nudge?.key !== key) nudge = { key, count: 0, lastAt: Number.NEGATIVE_INFINITY }
  if (nudge.count >= NUDGE_MAX || now - nudge.lastAt < NUDGE_EVERY_MS) return up
  nudge.count += 1
  nudge.lastAt = now
  vibrate(NUDGE_PATTERN)
  return up
}

export function resetPeriodNudge(): void {
  nudge = null
}
