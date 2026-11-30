import { t } from '@/i18n'
import { YELLOWS_FOR_RED } from './config'
import { gameMinute, periodOfAction } from './clock'
import { spotLabel } from './formation'
import { reconstructStartingFormation } from './playingTime'
import type { FormationSpot, Game, GameAction, Player } from './types'

export function scheduledMinutes(game: Game): number {
  return Math.max(1, game.numPeriods * game.periodDuration)
}

export function buildShotTimeline(game: Game): {
  user: Record<number, { shots: number; goals: number }>
  opponent: Record<number, { saves: number; goalsAllowed: number }>
} {
  const user: Record<number, { shots: number; goals: number }> = {}
  const opponent: Record<number, { saves: number; goalsAllowed: number }> = {}
  for (const action of game.actions) {
    // Overtime of a period stays in that period's last minute on the chart.
    const periodEndMinute = periodOfAction(action, game) * game.periodDuration - 1
    const minute = Math.min(gameMinute(action.gameSecond), Math.max(0, periodEndMinute))
    if (action.actionType === 'goal' || (action.actionType === 'own_goal' && !action.playerId)) {
      user[minute] ??= { shots: 0, goals: 0 }
      user[minute].goals += 1
    } else if (action.actionType === 'shot_on_goal') {
      user[minute] ??= { shots: 0, goals: 0 }
      user[minute].shots += 1
    } else if (action.actionType === 'save') {
      opponent[minute] ??= { saves: 0, goalsAllowed: 0 }
      opponent[minute].saves += 1
    } else if (action.actionType === 'goal_allowed' || (action.actionType === 'own_goal' && action.playerId)) {
      opponent[minute] ??= { saves: 0, goalsAllowed: 0 }
      opponent[minute].goalsAllowed += 1
    }
  }
  return { user, opponent }
}

export type ReportEvent = {
  second: number
  minute: number
  period: number
  type: 'goal' | 'goalAllowed' | 'ownGoal' | 'yellow' | 'red' | 'injury' | 'substitution' | 'enter' | 'arrived'
  playerName: string
  assistName: string | null
  relatedName: string | null
  scoreIndex: number | null
  isOpponent: boolean
  position: string | null
}

function playerName(players: Player[], playerId: string | null): string {
  if (!playerId) return ''
  return players.find((p) => p.id === playerId)?.name ?? ''
}

function assistForGoal(actions: GameAction[], index: number): string | null {
  const goal = actions[index]
  const next = actions[index + 1]
  if (next?.actionType === 'assist' && Math.abs(next.gameSecond - goal.gameSecond) <= 1) {
    return next.playerId
  }
  return null
}

function liveSpots(game: Game): FormationSpot[] {
  const saved = game.startingFormation.map((spot) => ({ ...spot }))
  if (saved.length) return saved
  return reconstructStartingFormation(game.formation, game.actions)
}

function takeSpot(
  spots: FormationSpot[],
  offId: string,
  onId: string,
): { spots: FormationSpot[]; position: string | undefined } {
  const offSpot = spots.find((spot) => spot.playerId === offId)
  return {
    position: offSpot?.position,
    spots: spots.map((spot) => (spot.playerId === offId ? { ...spot, playerId: onId } : spot)),
  }
}

export function substitutionLine(on: string, off: string, position?: string | null): string {
  if (position) return t('subOnForPos', { on, off, pos: position })
  return t('subOnFor', { on, off })
}

export function substitutionSpotLabel(game: Game, actionId: string): string | null {
  let spots = liveSpots(game)
  for (const action of game.actions) {
    if (action.actionType === 'enter' && action.playerId && action.position) {
      spots = [...spots, { playerId: action.playerId, position: action.position, x: 50, y: 50 }]
      if (action.id === actionId) return spotLabel(action.position)
      continue
    }
    if (action.actionType !== 'substitution' || !action.playerId || !action.relatedPlayerId) continue
    const applied = takeSpot(spots, action.relatedPlayerId, action.playerId)
    spots = applied.spots
    const rawPos = action.position || applied.position
    if (action.id === actionId) return rawPos ? spotLabel(rawPos) : null
  }
  return null
}

export function buildGoalsCardsEvents(game: Game, players: Player[]): ReportEvent[] {
  const events: ReportEvent[] = []
  let homeGoals = 0
  let awayGoals = 0
  let spots = liveSpots(game)
  const yellowsByPlayer = new Map<string, number>()
  const redLogged = new Set<string>()
  game.actions.forEach((action, index) => {
    const minute = gameMinute(action.gameSecond)
    const period = periodOfAction(action, game)
    if (action.actionType === 'goal') {
      homeGoals += 1
      const assistId = assistForGoal(game.actions, index)
      events.push({
        second: action.gameSecond,
        minute,
        period,
        type: 'goal',
        playerName: playerName(players, action.playerId) || t('unknownPlayer'),
        assistName: assistId ? playerName(players, assistId) : null,
        relatedName: null,
        scoreIndex: homeGoals,
        isOpponent: false,
        position: null,
      })
    } else if (action.actionType === 'own_goal') {
      const ours = Boolean(action.playerId)
      if (ours) awayGoals += 1
      else homeGoals += 1
      events.push({
        second: action.gameSecond,
        minute,
        period,
        type: 'ownGoal',
        playerName: ours
          ? playerName(players, action.playerId) || t('unknownPlayer')
          : t('opponentOg'),
        assistName: null,
        relatedName: null,
        scoreIndex: ours ? awayGoals : homeGoals,
        isOpponent: ours,
        position: null,
      })
    } else if (action.actionType === 'goal_allowed') {
      awayGoals += 1
      events.push({
        second: action.gameSecond,
        minute,
        period,
        type: 'goalAllowed',
        playerName: t('opponent'),
        assistName: null,
        relatedName: null,
        scoreIndex: awayGoals,
        isOpponent: true,
        position: null,
      })
    } else if (action.actionType === 'yellow_card' || action.actionType === 'opp_yellow') {
      const ours = action.actionType === 'yellow_card'
      events.push({
        second: action.gameSecond,
        minute,
        period,
        type: 'yellow',
        playerName: ours
          ? playerName(players, action.playerId) || t('unknownPlayer')
          : t('opponent'),
        assistName: null,
        relatedName: null,
        scoreIndex: null,
        isOpponent: !ours,
        position: null,
      })
      if (ours && action.playerId) {
        const count = (yellowsByPlayer.get(action.playerId) ?? 0) + 1
        yellowsByPlayer.set(action.playerId, count)
        if (count >= YELLOWS_FOR_RED && !redLogged.has(action.playerId)) {
          redLogged.add(action.playerId)
          events.push({
            second: action.gameSecond,
            minute,
            period,
            type: 'red',
            playerName: playerName(players, action.playerId) || t('unknownPlayer'),
            assistName: null,
            relatedName: null,
            scoreIndex: null,
            isOpponent: false,
            position: null,
          })
        }
      }
    } else if (action.actionType === 'red_card' || action.actionType === 'opp_red') {
      const ours = action.actionType === 'red_card'
      if (ours && action.playerId && redLogged.has(action.playerId)) {
        // Second yellow already logged the send-off.
      } else {
        if (ours && action.playerId) redLogged.add(action.playerId)
        events.push({
          second: action.gameSecond,
          minute,
          period,
          type: 'red',
          playerName: ours
            ? playerName(players, action.playerId) || t('unknownPlayer')
            : t('opponent'),
          assistName: null,
          relatedName: null,
          scoreIndex: null,
          isOpponent: !ours,
          position: null,
        })
      }
    } else if (action.actionType === 'injury') {
      events.push({
        second: action.gameSecond,
        minute,
        period,
        type: 'injury',
        playerName: playerName(players, action.playerId) || t('unknownPlayer'),
        assistName: null,
        relatedName: null,
        scoreIndex: null,
        isOpponent: false,
        position: null,
      })
    } else if (action.actionType === 'enter' || (action.actionType === 'late_to_game' && action.arrived)) {
      const entering = action.actionType === 'enter'
      if (entering && action.playerId && action.position) {
        spots = [...spots, { playerId: action.playerId, position: action.position, x: 50, y: 50 }]
      }
      events.push({
        second: action.gameSecond,
        minute,
        period,
        type: entering ? 'enter' : 'arrived',
        playerName: playerName(players, action.playerId) || t('unknownPlayer'),
        assistName: null,
        relatedName: null,
        scoreIndex: null,
        isOpponent: false,
        position: entering && action.position ? spotLabel(action.position) : null,
      })
    } else if (action.actionType === 'substitution') {
      const offId = action.relatedPlayerId ?? ''
      const onId = action.playerId ?? ''
      const applied = offId && onId ? takeSpot(spots, offId, onId) : { spots, position: undefined }
      spots = applied.spots
      const rawPos = action.position || applied.position
      events.push({
        second: action.gameSecond,
        minute,
        period,
        type: 'substitution',
        playerName: playerName(players, action.playerId) || t('unknownPlayer'),
        assistName: null,
        relatedName: playerName(players, action.relatedPlayerId ?? null) || t('unknownPlayer'),
        scoreIndex: null,
        isOpponent: false,
        position: rawPos ? spotLabel(rawPos) : null,
      })
    }
  })
  return events.sort((a, b) => a.period - b.period || a.second - b.second || a.minute - b.minute)
}

/** Substitutions closer than this to the previous one in the same period form one swap. */
export const SWAP_WINDOW_SECONDS = 120

export type MatchLogItem =
  | { kind: 'event'; event: ReportEvent }
  | {
      kind: 'swap'
      /** 1-based count of swaps in the game. */
      index: number
      minute: number
      period: number
      subs: ReportEvent[]
    }

function isSwapPart(event: ReportEvent): boolean {
  return event.type === 'substitution' || event.type === 'enter'
}

/**
 * Bundle rotations: two or more substitutions made within SWAP_WINDOW_SECONDS of
 * each other become one swap, shown where the first one happened. Other events
 * (goals, cards…) stay as their own lines; a lone substitution stays a plain line.
 */
export function groupMatchLog(events: ReportEvent[]): MatchLogItem[] {
  const clusters: ReportEvent[][] = []
  let current: ReportEvent[] | null = null
  for (const event of events) {
    if (!isSwapPart(event)) continue
    const last: ReportEvent | undefined = current?.[current.length - 1]
    if (current && last && last.period === event.period && event.second - last.second <= SWAP_WINDOW_SECONDS) {
      current.push(event)
    } else {
      current = [event]
      clusters.push(current)
    }
  }
  const swapOf = new Map<ReportEvent, ReportEvent[]>()
  for (const cluster of clusters) {
    if (cluster.length > 1) for (const event of cluster) swapOf.set(event, cluster)
  }
  const items: MatchLogItem[] = []
  let swaps = 0
  for (const event of events) {
    const cluster = swapOf.get(event)
    if (!cluster) {
      items.push({ kind: 'event', event })
      continue
    }
    if (cluster[0] !== event) continue
    swaps += 1
    items.push({ kind: 'swap', index: swaps, minute: event.minute, period: event.period, subs: cluster })
  }
  return items
}
