/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NUDGE_MAX, checkPeriodNudge, resetPeriodNudge } from './periodNudge'

const game = { id: 'g1', periodDuration: 20 }

beforeEach(() => {
  resetPeriodNudge()
})

describe('period nudge', () => {
  it('vibrates when the period time is up, then once a minute, a few times', () => {
    const vibrate = vi.fn()
    Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true })
    expect(checkPeriodNudge(game, 1, 19 * 60, true, 0)).toBe(false)
    expect(vibrate).not.toHaveBeenCalled()
    expect(checkPeriodNudge(game, 1, 20 * 60, true, 1_000)).toBe(true)
    expect(vibrate).toHaveBeenCalledTimes(1)
    checkPeriodNudge(game, 1, 20 * 60 + 30, true, 31_000)
    expect(vibrate).toHaveBeenCalledTimes(1)
    for (let i = 1; i <= 10; i += 1) checkPeriodNudge(game, 1, 20 * 60 + i * 60, true, 1_000 + i * 60_000)
    expect(vibrate).toHaveBeenCalledTimes(NUDGE_MAX)
  })

  it('stays quiet while paused and starts over for the next period', () => {
    const vibrate = vi.fn()
    Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true })
    expect(checkPeriodNudge(game, 1, 21 * 60, false, 0)).toBe(true)
    expect(vibrate).not.toHaveBeenCalled()
    checkPeriodNudge(game, 1, 21 * 60, true, 0)
    checkPeriodNudge(game, 2, 25 * 60, true, 10_000)
    expect(vibrate).toHaveBeenCalledTimes(1)
    checkPeriodNudge(game, 2, 40 * 60, true, 20_000)
    expect(vibrate).toHaveBeenCalledTimes(2)
  })
})
