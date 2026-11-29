/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SAVE_KEY } from '@/domain/config'
import { memoryStorage } from '@/test/memoryStorage'
import { finishCurrentPeriod, getSave, hydrate, setLiveElapsed } from './store'

function liveSave(elapsedSeconds: number) {
  return {
    saveVersion: 2,
    appVersion: '2.5.13',
    currentTeamId: 't1',
    teams: [{ id: 't1', name: 'U12 Tigers', players: [{ id: 'p1', name: 'ADA', jerseyNumber: 9 }], games: [] }],
    currentGame: {
      id: 'g1',
      opponentName: 'RIVALS',
      matchType: '9v9',
      numPeriods: 3,
      periodDuration: 20,
      isCompleted: false,
      elapsedSeconds,
    },
    clock: {
      elapsedSeconds,
      running: false,
      runningStartedAt: null,
      subRemaining: 0,
      subDuration: 0,
      subRunning: false,
      useSubstitutionTimer: false,
    },
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
})

describe('period ends', () => {
  it('restarts period 2 at 20:00 after a late stop and keeps the overtime', () => {
    localStorage.setItem(SAVE_KEY, JSON.stringify(liveSave(21 * 60 + 54)))
    hydrate()
    expect(finishCurrentPeriod().ok).toBe(true)
    const save = getSave()
    expect(save.clock.elapsedSeconds).toBe(20 * 60)
    expect(save.currentGame?.periodScores).toEqual([
      { home: 0, away: 0, endedAt: 21 * 60 + 54, overtime: 114 },
    ])
  })

  it('jumps an early stop to 20:00 with no overtime', () => {
    localStorage.setItem(SAVE_KEY, JSON.stringify(liveSave(18 * 60)))
    hydrate()
    finishCurrentPeriod()
    const save = getSave()
    expect(save.clock.elapsedSeconds).toBe(20 * 60)
    expect(save.currentGame?.periodScores[0]?.overtime).toBeUndefined()
  })

  it('keeps the ended period when the clock is edited early in the next one', () => {
    localStorage.setItem(SAVE_KEY, JSON.stringify(liveSave(21 * 60 + 54)))
    hydrate()
    finishCurrentPeriod()
    setLiveElapsed(20 * 60 + 30)
    expect(getSave().currentGame?.periodScores).toHaveLength(1)
    setLiveElapsed(15 * 60)
    expect(getSave().currentGame?.periodScores).toHaveLength(0)
  })
})
