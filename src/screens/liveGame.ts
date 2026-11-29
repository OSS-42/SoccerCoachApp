import { actionLabel, t } from '@/i18n'
import { askConfirm, askPrompt } from '@/ui/confirm'
import {
  ACTION_EMOJI,
  BENCH_PLAYER_ACTIONS,
  FIELD_PLAYER_ACTIONS,
  OPPONENT_ACTIONS,
  playerIsUnavailable,
  statsFromActions,
} from '@/domain/actions'
import { DOUBLE_TAP_MS, NOTE_MAX_LENGTH, VIEW_REPORT_EVENT } from '@/domain/config'
import { coachLiveTap } from '@/domain/liveTap'
import { fieldSpotDepth, spotLabel } from '@/domain/formation'
import { benchColumns, liveFieldSpot } from '@/domain/halfField'
import { playedMinutesByPlayer } from '@/domain/playingTime'
import { checkPeriodNudge } from '@/ui/periodNudge'
import { formatClock, isLastLivePeriod, livePeriodNumber, parseClockInput } from '@/domain/clock'
import {
  extraTimeActive,
  openFieldSlots,
  playerHasRed,
  substitutionCap,
  substitutionCount,
  usedOffPlayerIds,
} from '@/domain/substitutions'
import { substitutionLine, substitutionSpotLabel } from '@/domain/timeline'
import type { ActionType, Player } from '@/domain/types'
import {
  endCurrentGame,
  enterLivePlayer,
  finishCurrentPeriod,
  getCurrentGame,
  getCurrentTeam,
  getParentProfile,
  getSave,
  isParentLive,
  liveElapsedSeconds,
  liveSubRemaining,
  markLivePlayerArrived,
  parentRosterTeam,
  pauseClock,
  playClock,
  recordLiveAction,
  resetSubTimer,
  setLiveElapsed,
  setLiveView,
  startExtraTime,
  substituteLivePlayers,
  swapLivePositions,
  undoLiveAction,
} from '@/state/store'
import { escapeHtml, toggleDialog } from '@/ui/dom'
import { benchChip, halfToken, mountHalfPitch, switchButtonHtml } from '@/ui/halfPitch'
import { showMessage } from '@/ui/message'
import { showScreen } from '@/ui/nav'
import { notifyTutorialEvent, tutorialLiveGate, tutorialRunning } from '@/ui/tutorialBus'
import {
  armParentMoveFromActions,
  renderParentLive,
  resetParentLiveUi,
  spectatorNeedsPosition,
} from './parentLive'
import { homeForRole } from './roleSelect'

let pendingPlayer: Player | null = null
/** Field or bench, for the player whose action sheet is open. */
let pendingPlayerRole: 'field' | 'bench' = 'field'
let pendingSubId: string | null = null
/** 'open' = an open spot was tapped first; the next bench tap puts that player on. */
let pendingRole: 'field' | 'bench' | 'open' | null = null
let lastTapId: string | null = null
let lastTapAt = 0
let actionTapTimer: number | null = null
let goalScorerId: string | null = null
let assisterId: string | null = null
let periodAction: 'finish' | 'end' = 'finish'

function opponentActionLabel(type: ActionType): string {
  if (type === 'goal_allowed') return t('oppGoal')
  if (type === 'own_goal') return t('oppOwnGoal')
  if (type === 'opp_yellow') return t('statShortYellow')
  if (type === 'opp_red') return t('statShortRed')
  return actionLabel(type)
}

function availablePlayers(excludeId?: string | null): Player[] {
  const team = getCurrentTeam()
  const game = getCurrentGame()
  if (!team || !game) return []
  const onField = new Set(game.formation.map((spot) => spot.playerId))
  return team.players.filter((player) => {
    if (player.id === excludeId) return false
    if (!onField.has(player.id)) return false
    if (game.unavailablePlayers.includes(player.id)) return false
    return !playerIsUnavailable(statsFromActions(game.actions, player.id))
  })
}

function fillPicker(containerId: string, players: Player[], onPick: (id: string) => void): void {
  const grid = document.getElementById(containerId)
  if (!grid) return
  grid.innerHTML = ''
  const gkId = getCurrentGame()?.formation.find((spot) => spot.position === 'GK')?.playerId
  const ordered = [...players].sort((a, b) => {
    const aGk = a.id === gkId ? 1 : 0
    const bGk = b.id === gkId ? 1 : 0
    if (aGk !== bGk) return aGk - bGk
    return a.jerseyNumber - b.jerseyNumber
  })
  for (const player of ordered) {
    const item = document.createElement('div')
    item.className = `player-select-item${player.id === gkId ? ' is-gk' : ''}`
    item.innerHTML = `<div class="player-select-number">${player.jerseyNumber}</div><div class="player-select-name">${escapeHtml(player.name)}</div>`
    item.addEventListener('click', () => onPick(player.id))
    grid.appendChild(item)
  }
}

export function updateClockLabels(): void {
  const game = getCurrentGame()
  if (!game) return
  const elapsed = liveElapsedSeconds()
  const subLeft = liveSubRemaining()
  const time = document.getElementById('game-time')
  const livePeriod = livePeriodNumber(game)
  const timeUp = checkPeriodNudge(game, livePeriod, elapsed, getSave().clock.running)
  if (time) {
    time.textContent = formatClock(elapsed)
    time.classList.toggle('period-time-up', timeUp)
  }
  const period = document.getElementById('period-counter')
  if (period) {
    period.textContent = t('periodOf', {
      current: livePeriod,
      total: game.numPeriods,
    })
  }
  const subWrap = document.getElementById('substitution-timer')
  if (subWrap) {
    const value = subWrap.querySelector('.timer-value')
    if (value) value.textContent = formatClock(subLeft)
    subWrap.classList.toggle('timer-alert', subLeft === 0)
  }
}

function cancelActionTapTimer(): void {
  if (actionTapTimer != null) {
    window.clearTimeout(actionTapTimer)
    actionTapTimer = null
  }
}

export function renderLiveGame(): void {
  const game = getCurrentGame()
  if (!game) {
    clearPendingSub()
    cancelActionTapTimer()
    resetParentLiveUi()
    showScreen(homeForRole())
    return
  }
  if (isParentLive()) {
    clearPendingSub()
    cancelActionTapTimer()
    renderParentLive()
    return
  }
  resetParentLiveUi()
  const team = getCurrentTeam()
  const { clock } = getSave()
  if (!team) {
    showScreen(homeForRole())
    return
  }
  const home = document.getElementById('home-team-name')
  const away = document.getElementById('opponent-team-name')
  if (home) home.textContent = game.teamName
  if (away) away.textContent = game.opponentName
  const homeScore = document.getElementById('home-score')
  const awayScore = document.getElementById('away-score')
  if (homeScore) homeScore.textContent = String(game.homeScore)
  if (awayScore) awayScore.textContent = String(game.awayScore)
  const subWrap = document.getElementById('substitution-timer')
  if (subWrap) {
    const showTimer = clock.useSubstitutionTimer || game.useSubstitutionTimer
    subWrap.hidden = !showTimer
    subWrap.style.display = showTimer ? '' : 'none'
  }
  updateClockLabels()

  paintSubCount()
  syncSubRow()
  paintLiveRosters()
}

/** The sub row under the scoreboard only appears when it has something to show. */
function syncSubRow(): void {
  const row = document.getElementById('live-sub-row')
  if (!row) return
  const timer = document.getElementById('substitution-timer')
  const count = document.getElementById('live-sub-count')
  row.hidden = Boolean(timer?.hidden ?? true) && Boolean(count?.hidden ?? true)
}

function paintSubCount(): void {
  const wrap = document.getElementById('live-sub-count')
  const value = document.getElementById('live-sub-count-value')
  const game = getCurrentGame()
  if (!wrap || !value || !game) return
  const cap = substitutionCap(game, liveElapsedSeconds())
  if (cap == null) {
    wrap.hidden = true
    return
  }
  wrap.hidden = false
  value.textContent = `${substitutionCount(game)}/${cap}`
}

/** The tour points at the grid, so it always runs in grid view. */
function coachLiveView(): 'grid' | 'field' {
  if (tutorialRunning()) return 'grid'
  return getSave().liveView === 'field' ? 'field' : 'grid'
}

function syncLiveViewToggle(view: 'grid' | 'field'): void {
  document.querySelectorAll<HTMLElement>('#live-view-toggle [data-live-view]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.liveView === view))
  })
  const rosters = document.getElementById('live-rosters')
  const field = document.getElementById('live-field')
  if (rosters) rosters.hidden = view === 'field'
  if (field) field.hidden = view !== 'field'
}

function paintLiveRosters(): void {
  const fieldGrid = document.getElementById('on-field-grid')
  const benchGrid = document.getElementById('bench-grid')
  const game = getCurrentGame()
  const team = getCurrentTeam()
  if (!fieldGrid || !benchGrid || !game || !team) return
  const view = coachLiveView()
  syncLiveViewToggle(view)
  if (view === 'field') {
    paintLiveField()
    return
  }
  fieldGrid.innerHTML = ''
  benchGrid.innerHTML = ''
  const onField = new Map(game.formation.map((f) => [f.playerId, f.position]))
  const gkId = game.formation.find((spot) => spot.position === 'GK')?.playerId
  const usedOff = usedOffPlayerIds(game)
  const minutes = playedMinutesByPlayer({ ...game, elapsedSeconds: liveElapsedSeconds() })
  const roster = [...team.players].filter((player) => !game.unavailablePlayers.includes(player.id))
  const fieldPlayers = roster
    .filter((player) => onField.has(player.id))
    .sort((a, b) => {
      const depth = fieldSpotDepth(onField.get(a.id)) - fieldSpotDepth(onField.get(b.id))
      if (depth !== 0) return depth
      return a.jerseyNumber - b.jerseyNumber
    })
  const benchPlayers = roster
    .filter((player) => !onField.has(player.id))
    .sort((a, b) => a.jerseyNumber - b.jerseyNumber)
  for (const player of fieldPlayers) {
    fieldGrid.appendChild(
      liveTile(
        player,
        'field',
        usedOff.has(player.id),
        player.id === gkId,
        onField.get(player.id),
        minutes.get(player.id) ?? 0,
      ),
    )
  }
  for (let i = 0; i < openFieldSlots(game); i++) fieldGrid.appendChild(openSlotTile())
  for (const player of benchPlayers) {
    benchGrid.appendChild(
      liveTile(player, 'bench', usedOff.has(player.id), false, undefined, minutes.get(player.id) ?? 0),
    )
  }
  paintAbsent(team.players.filter((player) => game.unavailablePlayers.includes(player.id)))
}

function openSlotTile(): HTMLElement {
  const item = document.createElement('button')
  item.type = 'button'
  item.className = 'player-grid-item starter open-slot'
  if (pendingRole === 'bench') item.classList.add('sub-target')
  if (pendingRole === 'open') item.classList.add('sub-selected')
  item.setAttribute('aria-label', t('openSpot'))
  item.innerHTML = '<span class="material-icons" aria-hidden="true">add</span>'
  item.addEventListener('click', onOpenSlotClick)
  return item
}

function paintAbsent(absent: Player[]): void {
  const section = document.getElementById('absent-section')
  const grid = document.getElementById('absent-grid')
  if (!section || !grid) return
  section.hidden = absent.length === 0
  grid.innerHTML = ''
  for (const player of [...absent].sort((a, b) => a.jerseyNumber - b.jerseyNumber)) {
    const item = document.createElement('button')
    item.type = 'button'
    item.className = 'player-grid-item substitute absent'
    item.innerHTML = `
      <span class="live-tile-name">${escapeHtml(player.name)}</span>
      <span class="live-tile-num">${player.jerseyNumber}</span>`
    item.addEventListener('click', () => void onAbsentClick(player))
    grid.appendChild(item)
  }
}

async function onAbsentClick(player: Player): Promise<void> {
  clearPendingSub()
  const ok = await askConfirm({
    title: t('arrivedTitle'),
    message: t('arrivedAsk', { name: player.name }),
    confirmLabel: t('confirm'),
    cancelLabel: t('cancel'),
  })
  if (!ok) return
  if (!markLivePlayerArrived(player.id).ok) return
  renderLiveGame()
  showMessage(t('arrivedDone', { name: player.name }), 'success')
}

function onOpenSlotClick(): void {
  cancelActionTapTimer()
  if (pendingRole === 'bench' && pendingSubId) {
    enterFromBench(pendingSubId)
    return
  }
  if (pendingRole === 'open') {
    clearPendingSub()
    paintLiveRosters()
    return
  }
  pendingSubId = null
  pendingRole = 'open'
  paintLiveRosters()
  showMessage(t('openSpotHint'), 'info')
}

function enterFromBench(playerId: string): void {
  clearPendingSub()
  const result = enterLivePlayer(playerId)
  if (!result.ok) {
    showMessage(result.reason === 'no_open_spot' ? t('enterNoOpenSpot') : subFailMessage(result.reason), 'error')
    paintLiveRosters()
    return
  }
  const player = getCurrentTeam()?.players.find((p) => p.id === playerId)
  renderLiveGame()
  showMessage(
    t('enteredDone', { name: player?.name ?? '', pos: result.position ? spotLabel(result.position) : '' }),
    'success',
  )
}

function liveTile(
  player: Player,
  role: 'field' | 'bench',
  usedOff: boolean,
  isGk = false,
  fieldPosition?: string,
  playedMinutes = 0,
): HTMLElement {
  const item = document.createElement('div')
  item.className = `player-grid-item ${role === 'field' ? 'starter' : 'substitute'}`
  item.dataset.playerId = player.id
  item.dataset.role = role
  item.classList.add(...liveStateClasses(player, role, usedOff, isGk))
  const pos = role === 'field' && fieldPosition ? spotLabel(fieldPosition) : ''
  item.innerHTML = `
    <span class="live-tile-name">${escapeHtml(player.name)}</span>
    <span class="live-tile-num">${player.jerseyNumber}</span>
    ${pos ? `<span class="live-tile-pos">${escapeHtml(pos)}</span>` : ''}
    ${usedOff ? `<span class="live-tile-used">${escapeHtml(t('usedOff'))}</span>` : ''}
    <span class="live-tile-mins">${playedMinutes}'</span>
  `
  item.addEventListener('click', () => onTileClick(player, role))
  return item
}

/** Card, switch and availability classes shared by grid tiles, field tokens and bench chips. */
function liveStateClasses(player: Player, role: 'field' | 'bench', usedOff: boolean, isGk: boolean): string[] {
  const game = getCurrentGame()
  const stats = game ? statsFromActions(game.actions, player.id) : null
  const classes: string[] = []
  if (isGk) classes.push('is-gk')
  if (stats?.injured) classes.push('injured')
  else if (stats && stats.redCards > 0) classes.push('red-card')
  else if (stats && stats.yellowCards > 0) classes.push('yellow-card')
  if (usedOff) classes.push('used-off')
  if (pendingSubId === player.id) classes.push('sub-selected')
  const canComeOn = !usedOff && !(stats && playerIsUnavailable(stats))
  const canGoOff = !(stats && stats.redCards > 0)
  if ((pendingRole === 'field' || pendingRole === 'open') && role === 'bench' && canComeOn) {
    classes.push('sub-target')
  }
  if ((pendingRole === 'bench' || pendingRole === 'field') && role === 'field' && canGoOff && pendingSubId !== player.id) {
    classes.push('sub-target')
  }
  return classes
}

/** Players on their spots over our half, the bench underneath in jersey order. */
function paintLiveField(): void {
  const pitch = document.getElementById('live-pitch')
  const benchGrid = document.getElementById('live-bench-grid')
  const count = document.getElementById('live-bench-count')
  const game = getCurrentGame()
  const team = getCurrentTeam()
  if (!pitch || !benchGrid || !game || !team) return
  const layer = mountHalfPitch(pitch)
  const usedOff = usedOffPlayerIds(game)
  const minutes = playedMinutesByPlayer({ ...game, elapsedSeconds: liveElapsedSeconds() })
  const byId = new Map(team.players.map((player) => [player.id, player]))
  layer.replaceChildren()
  for (const spot of game.formation) {
    const player = byId.get(spot.playerId)
    if (!player || game.unavailablePlayers.includes(player.id)) continue
    const isGk = spot.position === 'GK'
    const token = halfToken({
      playerId: player.id,
      jersey: player.jerseyNumber,
      name: player.name,
      position: spotLabel(spot.position),
      ...liveFieldSpot(spot.position),
      minutes: minutes.get(player.id) ?? 0,
      classes: liveStateClasses(player, 'field', usedOff.has(player.id), isGk),
    })
    token.addEventListener('click', () => onTileClick(player, 'field'))
    layer.appendChild(token)
  }
  pitch.classList.toggle('is-armed', pendingSubId != null)

  const onField = new Set(game.formation.map((spot) => spot.playerId))
  const bench = team.players
    .filter((player) => !onField.has(player.id) && !game.unavailablePlayers.includes(player.id))
    .sort((a, b) => a.jerseyNumber - b.jerseyNumber)
  const absent = team.players
    .filter((player) => game.unavailablePlayers.includes(player.id))
    .sort((a, b) => a.jerseyNumber - b.jerseyNumber)
  const open = openFieldSlots(game)
  benchGrid.replaceChildren()
  benchGrid.style.setProperty('--bench-cols', String(benchColumns(bench.length + absent.length + open)))
  for (let i = 0; i < open; i++) {
    const slot = document.createElement('button')
    slot.type = 'button'
    slot.className = 'bench-chip open-slot'
    if (pendingRole === 'bench') slot.classList.add('sub-target')
    if (pendingRole === 'open') slot.classList.add('sub-selected')
    slot.setAttribute('aria-label', t('openSpot'))
    slot.innerHTML = '<span class="material-icons" aria-hidden="true">add</span>'
    slot.addEventListener('click', onOpenSlotClick)
    benchGrid.appendChild(slot)
  }
  for (const player of bench) {
    const chip = benchChip({
      playerId: player.id,
      jersey: player.jerseyNumber,
      name: player.name,
      minutes: minutes.get(player.id) ?? 0,
      classes: liveStateClasses(player, 'bench', usedOff.has(player.id), false),
    })
    chip.addEventListener('click', () => onTileClick(player, 'bench'))
    benchGrid.appendChild(chip)
  }
  for (const player of absent) {
    const chip = benchChip({ playerId: player.id, jersey: player.jerseyNumber, name: player.name, classes: ['absent'] })
    chip.addEventListener('click', () => void onAbsentClick(player))
    benchGrid.appendChild(chip)
  }
  if (count) count.textContent = t('benchCount', { count: bench.length })
  benchGrid.closest('.live-bench')?.classList.toggle('is-armed', pendingSubId != null)
}

function onTileClick(player: Player, role: 'field' | 'bench'): void {
  cancelActionTapTimer()
  if (pendingRole === 'open') {
    if (role === 'bench') {
      enterFromBench(player.id)
      return
    }
    clearPendingSub()
  }
  const now = Date.now()
  const doubleTap = lastTapId === player.id && now - lastTapAt <= DOUBLE_TAP_MS
  const decision = coachLiveTap({
    pendingId: pendingSubId,
    pendingRole: pendingRole === 'open' ? null : pendingRole,
    playerId: player.id,
    role,
    doubleTap,
  })

  if (decision.action === 'schedule-actions') {
    if (tutorialLiveGate() === 'switch') {
      lastTapId = player.id
      lastTapAt = now
      return
    }
    lastTapId = player.id
    lastTapAt = now
    actionTapTimer = window.setTimeout(() => {
      actionTapTimer = null
      lastTapId = null
      lastTapAt = 0
      if (pendingSubId) return
      openActions(player, role)
    }, DOUBLE_TAP_MS)
    return
  }

  lastTapId = null
  lastTapAt = 0
  closeActionDialog()
  if (decision.action === 'cancel') {
    clearPendingSub()
    paintLiveRosters()
    return
  }
  handleLiveTile(player, role)
}

function clearPendingSub(): void {
  pendingSubId = null
  pendingRole = null
}

function handleLiveTile(player: Player, role: 'field' | 'bench'): void {
  const game = getCurrentGame()
  if (!game) return
  if (role === 'field' && playerHasRed(game, player.id)) {
    showMessage(t('subSentOff'), 'error')
    return
  }
  if (role === 'bench' && usedOffPlayerIds(game).has(player.id) && pendingRole !== 'field') {
    return
  }

  if (pendingSubId && pendingRole && pendingRole !== role) {
    const fromId = pendingSubId
    const fromRole = pendingRole
    const offId = fromRole === 'field' ? fromId : player.id
    const onId = fromRole === 'bench' ? fromId : player.id
    const team = getCurrentTeam()
    const offJersey = team?.players.find((p) => p.id === offId)?.jerseyNumber ?? ''
    const onJersey = team?.players.find((p) => p.id === onId)?.jerseyNumber ?? ''
    clearPendingSub()
    const result = substituteLivePlayers(offId, onId)
    if (!result.ok) {
      pendingSubId = fromId
      pendingRole = fromRole
      showMessage(subFailMessage(result.reason), 'error')
      paintLiveRosters()
      return
    }
    renderLiveGame()
    showMessage(t('subDone', { off: offJersey, on: onJersey }), 'success')
    notifyTutorialEvent('sub')
    return
  }

  if (pendingSubId && pendingRole === 'field' && role === 'field' && pendingSubId !== player.id) {
    const fromId = pendingSubId
    const game = getCurrentGame()
    const fromPos = game?.formation.find((spot) => spot.playerId === fromId)?.position
    const toPos = game?.formation.find((spot) => spot.playerId === player.id)?.position
    const from = getCurrentTeam()?.players.find((p) => p.id === fromId)
    clearPendingSub()
    if (!swapLivePositions(fromId, player.id).ok) {
      paintLiveRosters()
      return
    }
    renderLiveGame()
    showMessage(
      t('positionsSwapped', {
        a: from?.jerseyNumber ?? '',
        posA: toPos ? spotLabel(toPos) : '',
        b: player.jerseyNumber,
        posB: fromPos ? spotLabel(fromPos) : '',
      }),
      'success',
    )
    return
  }

  if (pendingSubId === player.id) {
    clearPendingSub()
    paintLiveRosters()
    return
  }

  pendingSubId = player.id
  pendingRole = role
  paintLiveRosters()
}

function subFailMessage(reason?: string): string {
  const game = getCurrentGame()
  const cap = game ? substitutionCap(game, liveElapsedSeconds()) : null
  if (reason === 'cannot_return') return t('subCannotReturn')
  if (reason === 'cap_reached') return t('subCapReached', { cap: cap ?? 0 })
  if (reason === 'sent_off') return t('subSentOff')
  if (reason === 'unavailable_on') return t('subUnavailableOn')
  if (reason === 'not_on_field' || reason === 'not_on_bench' || reason === 'same_player') {
    return t('subNeedFieldThenBench')
  }
  return t('noGame')
}

function openActions(player: Player, role: 'field' | 'bench' = 'field'): void {
  if (pendingSubId) return
  const gate = tutorialLiveGate()
  if (gate === 'switch' || gate === 'opp-goal') return
  const game = getCurrentGame()
  if (!game) return
  const stats = statsFromActions(game.actions, player.id)
  if (playerIsUnavailable(stats)) {
    showMessage(stats.redCards > 0 ? t('cannotActRed') : t('cannotAct'), 'error')
    return
  }
  pendingPlayer = player
  pendingPlayerRole = role
  const name = document.getElementById('action-player-name')
  if (name) name.textContent = player.name
  const available = role === 'bench' ? BENCH_PLAYER_ACTIONS : FIELD_PLAYER_ACTIONS
  const actions =
    gate === 'goal' ? (['goal'] as ActionType[]) : gate === 'yellow' ? (['yellow_card'] as ActionType[]) : available
  const buttons = document.getElementById('action-buttons')
  if (buttons) {
    buttons.innerHTML = actions
      .map(
        (type) =>
          `<button class="action-btn" data-action="${type}"><span class="stat-emoji">${ACTION_EMOJI[type]}</span> ${actionLabel(type)}</button>`,
      )
      .join('')
    if (!gate) buttons.insertAdjacentHTML('beforeend', switchButtonHtml('switchPlayer'))
  }
  toggleDialog('player-action-dialog', true)
}

/** Same as double-tapping the player: arms a switch from the action sheet. */
function armSwitchFromActions(): void {
  const player = pendingPlayer
  const role = pendingPlayerRole
  closeActionDialog()
  if (!player) return
  clearPendingSub()
  handleLiveTile(player, role)
}

function closeActionDialog(): void {
  toggleDialog('player-action-dialog', false)
  pendingPlayer = null
}

export function dismissLiveActionUi(): void {
  closeActionDialog()
  goalScorerId = null
  assisterId = null
  toggleDialog('opponent-action-dialog', false)
  toggleDialog('assist-selection-dialog', false)
  toggleDialog('scorer-selection-dialog', false)
  toggleDialog('note-dialog', false)
}

function liveActor(): Player | null {
  if (pendingPlayer) return pendingPlayer
  if (isParentLive()) return getParentProfile().kid
  return null
}

function currentGkId(): string | null {
  return getCurrentGame()?.formation.find((spot) => spot.position === 'GK')?.playerId ?? null
}

function openOpponentActions(): void {
  const buttons = document.getElementById('opponent-action-buttons')
  if (!buttons) return
  const list = tutorialLiveGate() === 'opp-goal' ? (['goal_allowed'] as ActionType[]) : OPPONENT_ACTIONS
  buttons.innerHTML = list.map(
    (type) =>
      `<button class="action-btn" data-opp-action="${type}"><span class="stat-emoji">${ACTION_EMOJI[type]}</span> ${escapeHtml(opponentActionLabel(type))}</button>`,
  ).join('')
  toggleDialog('opponent-action-dialog', true)
}

function commitOpponent(type: ActionType): void {
  const playerId = type === 'goal_allowed' ? currentGkId() : null
  commit(type, playerId)
  toggleDialog('opponent-action-dialog', false)
}

function commit(type: ActionType, playerId: string | null, note?: string): void {
  const result = recordLiveAction(type, playerId, note)
  if (!result.ok) {
    showMessage(result.message ?? t('noGame'), 'error')
    return
  }
  if (result.convertedToRed) {
    const roster = isParentLive() ? parentRosterTeam() : getCurrentTeam()
    const player = roster?.players.find((p) => p.id === playerId)
    showMessage(t('yellowSendOff', { name: player?.name ?? t('unknownPlayer') }), 'warning')
  }
  renderLiveGame()
  if (type === 'goal') notifyTutorialEvent('goal')
  if (type === 'yellow_card') notifyTutorialEvent('yellow')
  if (type === 'goal_allowed') notifyTutorialEvent('opp-goal')
}

function finishMatchToReport(): void {
  const result = endCurrentGame()
  if (result.ok && result.gameId) {
    showScreen('reports')
    window.dispatchEvent(new CustomEvent(VIEW_REPORT_EVENT, { detail: result.gameId }))
  }
}

export function bindLiveGame(): void {
  document.getElementById('game-time')?.addEventListener('click', async () => {
    if (!getCurrentGame()) return
    const raw = await askPrompt({
      title: t('editTimeTitle'),
      message: t('editTimeAsk'),
      value: formatClock(liveElapsedSeconds()),
      confirmLabel: t('save'),
      cancelLabel: t('cancel'),
    })
    if (raw == null) return
    const seconds = parseClockInput(raw)
    if (seconds == null) {
      showMessage(t('invalidTime'), 'error')
      return
    }
    const result = setLiveElapsed(seconds)
    showMessage(result.message, result.ok ? 'success' : 'error')
    renderLiveGame()
  })
  document.getElementById('play-clock')?.addEventListener('click', () => {
    if (spectatorNeedsPosition()) {
      showMessage(t('confirmPositionFirst'), 'error')
      return
    }
    playClock()
    notifyTutorialEvent('play')
  })
  document.getElementById('pause-clock')?.addEventListener('click', () => pauseClock())
  document.getElementById('reset-sub')?.addEventListener('click', () => resetSubTimer())
  document.getElementById('end-game')?.addEventListener('click', () => {
    toggleDialog('end-game-dialog', true)
  })
  document.getElementById('cancel-end-game')?.addEventListener('click', () => {
    toggleDialog('end-game-dialog', false)
  })
  document.getElementById('confirm-end-game')?.addEventListener('click', () => {
    toggleDialog('end-game-dialog', false)
    finishMatchToReport()
  })
  document.getElementById('stop-period')?.addEventListener('click', () => {
    const game = getCurrentGame()
    if (!game) return
    pauseClock()
    const last = isLastLivePeriod(game)
    periodAction = last ? 'end' : 'finish'
    const title = document.getElementById('period-finish-title')
    const msg = document.getElementById('period-finish-message')
    const extraBtn = document.getElementById('extra-time-period')
    const offerExtra =
      last &&
      game.substitutionRegulation === 'official' &&
      !extraTimeActive(game, liveElapsedSeconds())
    if (title) title.textContent = last ? t('endGameTitle') : t('finishPeriod')
    if (msg) {
      msg.textContent = last ? t('gameFinishedAsk') : t('periodFinishedAsk')
    }
    if (extraBtn) extraBtn.hidden = !offerExtra
    toggleDialog('period-finish-dialog', true)
  })
  document.getElementById('extra-time-period')?.addEventListener('click', () => {
    toggleDialog('period-finish-dialog', false)
    const started = startExtraTime()
    if (!started.ok) {
      showMessage(started.message, 'error')
      return
    }
    const finished = finishCurrentPeriod()
    showMessage(started.message, finished.ok ? 'success' : 'error')
    renderLiveGame()
  })
  document.getElementById('cancel-period')?.addEventListener('click', () => {
    toggleDialog('period-finish-dialog', false)
  })
  document.getElementById('confirm-period')?.addEventListener('click', () => {
    toggleDialog('period-finish-dialog', false)
    if (periodAction === 'end') {
      finishMatchToReport()
    } else {
      const result = finishCurrentPeriod()
      showMessage(result.message, result.ok ? 'success' : 'error')
      if (result.ok && !result.ended) notifyTutorialEvent('period')
    }
  })

  document.getElementById('action-buttons')?.addEventListener('click', (event) => {
    if ((event.target as HTMLElement).closest('[data-switch]')) {
      if (isParentLive()) armParentMoveFromActions()
      else armSwitchFromActions()
      return
    }
    const btn = (event.target as HTMLElement).closest<HTMLElement>('[data-action]')
    const actor = liveActor()
    if (!btn || !actor) return
    const type = btn.dataset.action as ActionType
    if (type === 'goal') {
      if (isParentLive()) {
        commit('goal', actor.id)
        closeActionDialog()
        return
      }
      goalScorerId = actor.id
      closeActionDialog()
      fillPicker('assist-players-grid', availablePlayers(goalScorerId), (id) => {
        if (goalScorerId) commit('goal', goalScorerId)
        commit('assist', id)
        toggleDialog('assist-selection-dialog', false)
        goalScorerId = null
      })
      toggleDialog('assist-selection-dialog', true)
      return
    }
    if (type === 'assist') {
      if (isParentLive()) {
        commit('goal', null)
        commit('assist', actor.id)
        closeActionDialog()
        return
      }
      assisterId = actor.id
      closeActionDialog()
      fillPicker('scorer-players-grid', availablePlayers(assisterId), (id) => {
        if (assisterId) commit('assist', assisterId)
        commit('goal', id)
        toggleDialog('scorer-selection-dialog', false)
        assisterId = null
      })
      toggleDialog('scorer-selection-dialog', true)
      return
    }
    if (type === 'note') {
      const name = document.getElementById('note-player-name')
      if (name) name.textContent = actor.name
      ;(document.getElementById('note-text') as HTMLTextAreaElement).value = ''
      toggleDialog('note-dialog', true)
      return
    }
    commit(type, actor.id)
    closeActionDialog()
  })
  document.getElementById('cancel-player-action')?.addEventListener('click', closeActionDialog)
  document.getElementById('no-assist')?.addEventListener('click', () => {
    if (goalScorerId) commit('goal', goalScorerId)
    toggleDialog('assist-selection-dialog', false)
    goalScorerId = null
  })
  document.getElementById('cancel-assist')?.addEventListener('click', () => {
    toggleDialog('assist-selection-dialog', false)
    goalScorerId = null
  })
  document.getElementById('cancel-scorer')?.addEventListener('click', () => {
    toggleDialog('scorer-selection-dialog', false)
    assisterId = null
  })
  document.getElementById('cancel-note')?.addEventListener('click', () => toggleDialog('note-dialog', false))
  document.getElementById('save-note')?.addEventListener('click', () => {
    const text = (document.getElementById('note-text') as HTMLTextAreaElement).value.trim()
    const actor = liveActor()
    if (!text || !actor) return showMessage(t('enterNote'), 'error')
    commit('note', actor.id, text)
    toggleDialog('note-dialog', false)
    closeActionDialog()
  })
  const noteText = document.getElementById('note-text') as HTMLTextAreaElement | null
  if (noteText) noteText.maxLength = NOTE_MAX_LENGTH
  const noteLimit = document.querySelector('#note-dialog .char-count')
  if (noteLimit) {
    noteLimit.innerHTML = `<span id="note-char-count">0</span>/${NOTE_MAX_LENGTH}`
  }
  noteText?.addEventListener('input', (event) => {
    const counter = document.getElementById('note-char-count')
    if (counter) counter.textContent = String((event.target as HTMLTextAreaElement).value.length)
  })
  document.getElementById('open-opponent-action')?.addEventListener('click', openOpponentActions)
  document.getElementById('cancel-opponent-action')?.addEventListener('click', () => {
    toggleDialog('opponent-action-dialog', false)
  })
  document.getElementById('opponent-action-buttons')?.addEventListener('click', (event) => {
    const btn = (event.target as HTMLElement).closest<HTMLElement>('[data-opp-action]')
    if (!btn?.dataset.oppAction) return
    commitOpponent(btn.dataset.oppAction as ActionType)
  })
  document.getElementById('open-game-note')?.addEventListener('click', async () => {
    const text = await askPrompt({
      title: t('gameNoteTitle'),
      message: t('gameNotePrompt'),
      confirmLabel: t('save'),
      cancelLabel: t('cancel'),
      multiline: true,
    })
    if (text) commit('game_note', null, text)
  })
  document.getElementById('open-action-review')?.addEventListener('click', renderActionReview)
  document.getElementById('live-view-toggle')?.addEventListener('click', (event) => {
    const btn = (event.target as HTMLElement).closest<HTMLElement>('[data-live-view]')
    const view = btn?.dataset.liveView
    if (view !== 'field' && view !== 'grid') return
    if (tutorialRunning()) return
    clearPendingSub()
    setLiveView(view)
    paintLiveRosters()
  })
  document.getElementById('close-action-review')?.addEventListener('click', () => {
    toggleDialog('action-review-dialog', false)
  })
}

function actionReviewText(
  action: {
    id: string
    actionType: string
    gameSecond: number
    playerId: string | null
    relatedPlayerId?: string
    noteText?: string
  },
  team: ReturnType<typeof getCurrentTeam>,
): string {
  const minute = Math.floor(action.gameSecond / 60)
  const player = team?.players.find((p) => p.id === action.playerId)
  const off = team?.players.find((p) => p.id === action.relatedPlayerId)
  if (action.actionType === 'substitution') {
    const game = getCurrentGame()
    const pos = game ? substitutionSpotLabel(game, action.id) : null
    return `${minute}' — ${substitutionLine(
      player?.name ?? t('unknownPlayer'),
      off?.name ?? t('unknownPlayer'),
      pos,
    )}`
  }
  if (action.actionType === 'goal_allowed' && !action.playerId) {
    return `${minute}' — ${t('opponent')} : ${actionLabel('goal_allowed')}`
  }
  if (action.actionType === 'own_goal' && !action.playerId) {
    return `${minute}' — ${t('opponentOg')}`
  }
  if (action.actionType === 'opp_yellow' || action.actionType === 'opp_red') {
    return `${minute}' — ${t('opponent')} : ${actionLabel(action.actionType)}`
  }
  if (action.actionType === 'game_note' || action.actionType === 'note') {
    const who = action.actionType === 'game_note' ? t('gameNote') : (player?.name ?? t('gameEvent'))
    const note = action.noteText ? ` — ${action.noteText}` : ''
    return `${minute}' — ${who}${note}`
  }
  return `${minute}' — ${player?.name ?? t('gameEvent')} : ${actionLabel(action.actionType)}`
}

function paintActionReviewList(): boolean {
  const game = getCurrentGame()
  const team = isParentLive() ? parentRosterTeam() : getCurrentTeam()
  const list = document.getElementById('action-review-list')
  if (!list) return false
  list.replaceChildren()
  if (!game?.actions.length) return false
  for (const action of [...game.actions].reverse()) {
    const row = document.createElement('div')
    row.className = 'action-review-item'
    row.innerHTML = `<span class="action-review-text">${escapeHtml(actionReviewText(action, team))}</span>`
    const btn = document.createElement('button')
    btn.className = 'action-remove-btn'
    btn.type = 'button'
    btn.textContent = '✕'
    btn.addEventListener('click', () => void removeReviewedAction(action.id))
    row.appendChild(btn)
    list.appendChild(row)
  }
  return true
}

async function removeReviewedAction(actionId: string): Promise<void> {
  const ok = await askConfirm({
    title: t('removeActionTitle'),
    message: t('removeActionAsk'),
    confirmLabel: t('confirmDelete'),
    cancelLabel: t('cancel'),
  })
  if (!ok) return
  undoLiveAction(actionId)
  renderLiveGame()
  if (!paintActionReviewList()) {
    toggleDialog('action-review-dialog', false)
    showMessage(t('noActionsYet'), 'error')
  }
}

function renderActionReview(): void {
  if (!paintActionReviewList()) {
    showMessage(t('noActionsYet'), 'error')
    toggleDialog('action-review-dialog', false)
    return
  }
  toggleDialog('action-review-dialog', true)
}
