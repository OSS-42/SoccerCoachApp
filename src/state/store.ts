import { applyAction, createAction, revertAction } from '@/domain/actions'
import {
  MAX_TEAMS,
  REPORT_COMMENT_MAX_LENGTH,
  REPORT_MARK_MAX,
  REPORT_MARK_MIN,
  YELLOWS_FOR_RED,
} from '@/domain/config'
import {
  commitWallClock,
  currentPeriod,
  finishPeriodElapsed,
  periodOvertime,
  livePeriodNumber,
  wallElapsed,
  wallSubRemaining,
} from '@/domain/clock'
import { createGame, completeGame, capturePeriodScore } from '@/domain/game'
import { computedMinutesByPlayer } from '@/domain/playingTime'
import {
  asParentTeam,
  createParentGame,
  emptyParentProfile,
  isParentGame,
  moveParentKid,
  validateParentKid,
} from '@/domain/parent'
import {
  applyArrival,
  applyEnter,
  applyPositionSwap,
  applySubstitution,
  beginExtraTime as unlockExtraTime,
} from '@/domain/substitutions'
import type { NewGameInput } from '@/domain/game'
import { freshSave, migrateUnknown } from '@/domain/migrate'
import { TUTORIAL_COACH_REV, TUTORIAL_PARENT_REV, emptyTutorial } from '@/domain/tutorial'
import { canAddUserTeam, canSelectTeam } from '@/domain/entitlement'
import { canAddTeam, createPlayer, createTeam, findTeam, updatePlayer } from '@/domain/teams'
import {
  APP_VERSION,
  DEFAULT_CLOCK,
  DEMO_TEAM_ID,
  SAVE_VERSION,
  type ActionType,
  type AppRole,
  type AppSave,
  type AppTheme,
  type FormationSpot,
  type Game,
  type LiveView,
  type MatchType,
  type PlayerPosition,
  type ReportEdits,
  type ReportSection,
  type Team,
} from '@/domain/types'
import { setLocale, t, type Locale, type MessageKey } from '@/i18n'
import { applyTheme } from '@/lib/theme'
import {
  clearSaves,
  goodSnapshotVersion,
  loadSave,
  parseGoodSnapshot,
  readRawMainSave,
  writeGoodSnapshot,
  writeLiveClock,
  writeSave,
  type SaveSource,
} from '@/lib/storage'
import { deleteSaveMirror, readSaveMirror, writeSaveMirror } from '@/lib/saveMirror'

type Listener = () => void

let state: AppSave = freshSave()
let loadedFrom: SaveSource = 'fresh'
const listeners = new Set<Listener>()
const saveErrorListeners = new Set<Listener>()
let saveFailing = false

function emit(): void {
  for (const listener of listeners) listener()
}

function reportSaveResult(ok: boolean): void {
  if (!ok && !saveFailing) {
    for (const listener of saveErrorListeners) listener()
  }
  saveFailing = !ok
}

function persist(): void {
  state = { ...state, appVersion: APP_VERSION, saveVersion: SAVE_VERSION, updatedAt: new Date().toISOString() }
  reportSaveResult(writeSave(state))
  emit()
}

function snapshotGood(save: unknown): void {
  const json = writeGoodSnapshot(save)
  writeSaveMirror(json).catch((err) => console.warn('[save] mirror', err))
}

/** Fires once each time saving starts failing (storage full / unavailable). */
export function onSaveError(listener: Listener): () => void {
  saveErrorListeners.add(listener)
  return () => saveErrorListeners.delete(listener)
}

function updateCurrentTeam(mutator: (team: Team) => Team): void {
  const current = findTeam(state.teams, state.currentTeamId)
  if (!current) return
  state = {
    ...state,
    teams: state.teams.map((t) => (t.id === current.id ? mutator(t) : t)),
    currentTeamId: current.id,
  }
}

export function hydrate(): void {
  const previousMain = readRawMainSave()
  const loaded = loadSave()
  state = loaded.save
  loadedFrom = loaded.source
  if (loaded.source !== 'fresh' && goodSnapshotVersion() !== APP_VERSION) {
    // First launch of this app version: keep what the previous version last wrote.
    snapshotGood(loaded.source === 'main' ? previousMain : state)
  }
  setLocale(state.language)
  applyTheme(state.theme ?? 'dark')
  if (state.clock?.running && !state.clock.runningStartedAt) {
    state = {
      ...state,
      clock: { ...state.clock, runningStartedAt: Date.now() },
    }
  }
  persist()
}

/**
 * When localStorage came up empty (e.g. the OS cleared WebView data), restore the
 * native mirror of the last good save. Resolves true when the app should reload.
 */
export async function recoverFromSaveMirror(): Promise<boolean> {
  if (loadedFrom !== 'fresh') return false
  const raw = await readSaveMirror()
  if (!raw) return false
  let parsed: unknown = null
  try {
    parsed = JSON.parse(raw)
  } catch {
    return false
  }
  const snapshot = parseGoodSnapshot(parsed)
  if (!snapshot) return false
  const restored = migrateUnknown(snapshot.save)
  const ok = writeSave(restored)
  if (ok) writeGoodSnapshot(snapshot.save)
  return ok
}

export function setLanguage(language: Locale): void {
  setLocale(language)
  state = { ...state, language }
  persist()
}

export function setTheme(theme: AppTheme): void {
  applyTheme(theme)
  state = { ...state, theme }
  persist()
}

export function setIntroVideo(introVideo: boolean): void {
  state = { ...state, introVideo }
  persist()
}

export function setLiveView(liveView: LiveView): void {
  state = { ...state, liveView }
  persist()
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getSave(): AppSave {
  return state
}

export function getCurrentTeam(): Team | null {
  return findTeam(state.teams, state.currentTeamId)
}

export function getCurrentGame(): Game | null {
  return state.currentGame
}

export function hasInProgressGame(): boolean {
  return Boolean(state.currentGame && !state.currentGame.isCompleted)
}

export function getRole(): AppRole {
  return state.role === 'parent' ? 'parent' : 'coach'
}

export function hasChosenRole(): boolean {
  return Boolean(state.roleChosen)
}

export function setRole(role: AppRole): void {
  state = { ...state, role, roleChosen: true }
  persist()
}

export function completeTutorial(role: AppRole): void {
  const key = role === 'parent' ? 'parentRev' : 'coachRev'
  const rev = role === 'parent' ? TUTORIAL_PARENT_REV : TUTORIAL_COACH_REV
  state = {
    ...state,
    tutorial: { ...(state.tutorial ?? emptyTutorial()), [key]: rev },
    changelogSeenVersion: APP_VERSION,
  }
  persist()
}

export function markChangelogSeen(): void {
  state = { ...state, changelogSeenVersion: APP_VERSION }
  persist()
}

export function getParentProfile() {
  return state.parent ?? emptyParentProfile()
}

export function parentRosterTeam(): Team {
  return asParentTeam(getParentProfile(), t('homeTeam'))
}

export function isParentLive(): boolean {
  return isParentGame(state.currentGame)
}

export function hasInProgressGameFor(role: AppRole): boolean {
  if (!hasInProgressGame() || !state.currentGame) return false
  const source = state.currentGame.source ?? 'coach'
  return source === role
}

export function saveParentKid(
  name: string,
  jerseyNumber: number,
  position: PlayerPosition,
): { ok: boolean; message: string } {
  const result = validateParentKid(name, jerseyNumber, position)
  if (!result.ok) return { ok: false, message: t(result.message) }
  state = { ...state, parent: { ...getParentProfile(), kid: result.kid } }
  persist()
  return { ok: true, message: t('playerUpdated', { name: result.kid.name }) }
}

export function startParentGame(input: {
  opponentName: string
  date: string
  numPeriods: number
  periodDuration: number
  startsOnField: boolean
  matchType?: MatchType
}): { ok: boolean; message: string } {
  const kid = getParentProfile().kid
  if (!kid.name) return { ok: false, message: t('playerNameRequired') }
  if (!input.opponentName.trim()) return { ok: false, message: t('needOpponent') }
  if (!input.date) return { ok: false, message: t('needDate') }
  if (input.numPeriods < 1) return { ok: false, message: t('needPeriod') }
  if (input.periodDuration < 1) return { ok: false, message: t('needPeriodTime') }
  if (hasInProgressGame()) discardCurrentGame()
  const game = createParentGame({
    kid,
    opponentName: input.opponentName,
    date: input.date,
    numPeriods: input.numPeriods,
    periodDuration: input.periodDuration,
    startsOnField: input.startsOnField,
    matchType: input.matchType,
  })
  state = {
    ...state,
    currentGame: game,
    clock: {
      elapsedSeconds: 0,
      running: false,
      runningStartedAt: null,
      subDuration: game.substitutionSeconds,
      subRemaining: game.substitutionSeconds,
      subRunning: false,
      useSubstitutionTimer: false,
    },
  }
  persist()
  return { ok: true, message: t('gameStarted') }
}

export function moveParentKidLive(dest: string | null): { ok: boolean; message?: string } {
  const game = state.currentGame
  const kid = getParentProfile().kid
  if (!game || !isParentGame(game)) return { ok: false, message: t('noGame') }
  const next = moveParentKid(game, kid.id, dest, wallElapsed(state.clock), livePeriodNumber(game))
  state = { ...state, currentGame: { ...next, elapsedSeconds: wallElapsed(state.clock) } }
  persist()
  return { ok: true }
}

export function findCompletedGame(gameId: string): { game: Game; team: Team } | null {
  const parent = getParentProfile()
  const parentGame = parent.games.find((g) => g.id === gameId)
  if (parentGame) return { game: parentGame, team: parentRosterTeam() }
  for (const team of state.teams) {
    const game = team.games.find((g) => g.id === gameId)
    if (game) return { game, team }
  }
  return null
}

export function selectTeam(teamId: string): void {
  if (!state.teams.some((t) => t.id === teamId)) return
  if (!canSelectTeam(state, teamId)) return
  state = { ...state, currentTeamId: teamId }
  persist()
}

export function renameTeam(name: string): { ok: boolean; message: string } {
  const trimmed = name.trim().toUpperCase()
  if (!trimmed) return { ok: false, message: t('teamNameRequired') }
  updateCurrentTeam((team) => ({ ...team, name: trimmed }))
  persist()
  return { ok: true, message: t('teamNameSaved') }
}

export function addTeam(name: string): { ok: boolean; message: string } {
  if (!canAddTeam(state.teams)) {
    return {
      ok: false,
      message: t('maxTeams', { max: MAX_TEAMS }),
    }
  }
  // Same rule as the team pickers: a team Lite could never select must not be created.
  if (!canAddUserTeam(state)) {
    return { ok: false, message: t('liteTeamLimit') }
  }
  const team = createTeam(name)
  state = { ...state, teams: [...state.teams, team], currentTeamId: team.id }
  persist()
  return { ok: true, message: t('teamCreated', { name: team.name }) }
}

export function deleteCurrentTeam(): { ok: boolean; message: string } {
  if (state.teams.length <= 1) return { ok: false, message: t('needOneTeam') }
  const current = getCurrentTeam()
  if (!current) return { ok: false, message: t('noTeamToDelete') }
  const teams = state.teams.filter((t) => t.id !== current.id)
  const nextGame =
    state.currentGame && state.currentGame.teamName === current.name ? null : state.currentGame
  state = {
    ...state,
    teams,
    currentTeamId: teams[0].id,
    currentGame: nextGame,
    clock: nextGame ? state.clock : { ...DEFAULT_CLOCK },
  }
  persist()
  return { ok: true, message: t('teamDeleted', { name: current.name }) }
}

export function addPlayerToTeam(
  name: string,
  jerseyNumber: number,
  position: PlayerPosition,
): { ok: boolean; message: string } {
  const team = getCurrentTeam()
  if (!team) return { ok: false, message: t('noTeamSelected') }
  const result = createPlayer(name, jerseyNumber, position, team.players)
  if (!result.ok) return { ok: false, message: t(result.message as MessageKey) }
  updateCurrentTeam((t) => ({ ...t, players: [...t.players, result.player] }))
  persist()
  return { ok: true, message: t('playerAdded', { name: result.player.name }) }
}

export function editPlayerOnTeam(
  playerId: string,
  name: string,
  jerseyNumber: number,
  position: PlayerPosition,
): { ok: boolean; message: string } {
  const team = getCurrentTeam()
  if (!team) return { ok: false, message: t('noTeamSelected') }
  const result = updatePlayer(team.players, playerId, name, jerseyNumber, position)
  if (!result.ok) return { ok: false, message: t(result.message as MessageKey) }
  updateCurrentTeam((t) => ({ ...t, players: result.players }))
  persist()
  return { ok: true, message: t('playerUpdated', { name: name.trim().toUpperCase() }) }
}

export function deleteCompletedGames(gameIds: string[]): { ok: boolean; message: string } {
  const ids = new Set(gameIds)
  const parent = getParentProfile()
  if (parent.games.some((game) => ids.has(game.id))) {
    state = {
      ...state,
      parent: { ...parent, games: parent.games.filter((game) => !ids.has(game.id)) },
    }
    persist()
    return { ok: true, message: t('reportsRemoved', { count: gameIds.length }) }
  }
  const team = getCurrentTeam()
  if (!team) return { ok: false, message: t('noTeamSelected') }
  updateCurrentTeam((current) => ({
    ...current,
    games: current.games.filter((game) => !ids.has(game.id)),
  }))
  persist()
  return { ok: true, message: t('reportsRemoved', { count: gameIds.length }) }
}

export function deletePlayers(playerIds: string[]): { ok: boolean; message: string } {
  const team = getCurrentTeam()
  if (!team) return { ok: false, message: t('noTeamSelected') }
  const ids = new Set(playerIds)
  updateCurrentTeam((t) => ({ ...t, players: t.players.filter((p) => !ids.has(p.id)) }))
  persist()
  return {
    ok: true,
    message: t('playersRemoved', { count: playerIds.length }),
  }
}

export function startPreparedGame(
  input: NewGameInput,
  saveDefault = false,
): { ok: boolean; message: string } {
  const team = getCurrentTeam()
  if (!team) return { ok: false, message: t('noTeamSelected') }
  if (hasInProgressGame()) discardCurrentGame()
  const game = createGame(team, input)
  if (saveDefault) {
    saveDefaultFormation(input.matchType, input.formation, input.unavailablePlayers)
  }
  state = {
    ...state,
    currentGame: game,
    clock: {
      elapsedSeconds: 0,
      running: false,
      runningStartedAt: null,
      subDuration: game.substitutionSeconds,
      subRemaining: game.substitutionSeconds,
      subRunning: false,
      useSubstitutionTimer: game.useSubstitutionTimer,
    },
  }
  persist()
  return { ok: true, message: t('gameStarted') }
}

export function saveDefaultFormation(
  matchType: MatchType,
  formation: FormationSpot[],
  unavailablePlayers: string[] = [],
): void {
  updateCurrentTeam((t) => ({
    ...t,
    defaultFormations: { ...t.defaultFormations, [matchType]: formation },
    defaultUnavailable: { ...t.defaultUnavailable, [matchType]: unavailablePlayers },
  }))
  persist()
}

export function recordLiveAction(
  actionType: ActionType,
  playerId: string | null,
  noteText?: string,
): { ok: boolean; message?: string; convertedToRed?: boolean } {
  if (!state.currentGame) return { ok: false, message: t('noGame') }
  const action = createAction(actionType, playerId, wallElapsed(state.clock), {
    noteText,
    period: livePeriodNumber(state.currentGame),
  })
  const beforeYellows =
    playerId && actionType === 'yellow_card'
      ? state.currentGame.actions.filter((a) => a.playerId === playerId && a.actionType === 'yellow_card')
          .length
      : 0
  const game = applyAction(state.currentGame, action)
  state = {
    ...state,
    currentGame: { ...game, elapsedSeconds: wallElapsed(state.clock) },
  }
  persist()
  return {
    ok: true,
    convertedToRed: actionType === 'yellow_card' && beforeYellows + 1 >= YELLOWS_FOR_RED,
  }
}

export function undoLiveAction(actionId: string): { ok: boolean } {
  if (!state.currentGame) return { ok: false }
  state = { ...state, currentGame: revertAction(state.currentGame, actionId) }
  persist()
  return { ok: true }
}

export function substituteLivePlayers(
  offId: string,
  onId: string,
): { ok: boolean; reason?: string } {
  if (!state.currentGame) return { ok: false, reason: 'no_game' }
  const elapsed = wallElapsed(state.clock)
  const result = applySubstitution(
    state.currentGame,
    offId,
    onId,
    elapsed,
    livePeriodNumber(state.currentGame),
  )
  if (!result.ok) return { ok: false, reason: result.reason }
  const clock = commitWallClock(state.clock)
  state = {
    ...state,
    currentGame: { ...result.game, elapsedSeconds: elapsed },
    clock: {
      ...clock,
      subRemaining: clock.subDuration,
      subRunning: clock.running && clock.useSubstitutionTimer,
    },
  }
  persist()
  return { ok: true }
}

/** Two field players trade spots. Not a substitution, so the sub timer and the official cap are untouched. */
export function swapLivePositions(aId: string, bId: string): { ok: boolean; reason?: string } {
  if (!state.currentGame) return { ok: false, reason: 'no_game' }
  const result = applyPositionSwap(state.currentGame, aId, bId)
  if (!result.ok) return { ok: false, reason: result.reason }
  state = { ...state, currentGame: result.game }
  persist()
  return { ok: true }
}

/** A player marked absent at kickoff arrives: they go to the bench and the late arrival is logged. */
export function markLivePlayerArrived(playerId: string): { ok: boolean } {
  if (!state.currentGame) return { ok: false }
  const elapsed = wallElapsed(state.clock)
  const result = applyArrival(state.currentGame, playerId, elapsed, livePeriodNumber(state.currentGame))
  if (!result.ok) return { ok: false }
  state = { ...state, currentGame: { ...result.game, elapsedSeconds: elapsed } }
  persist()
  return { ok: true }
}

/** A bench player takes an open spot while the team is short-handed. */
export function enterLivePlayer(playerId: string): { ok: boolean; reason?: string; position?: string } {
  const game = state.currentGame
  if (!game) return { ok: false, reason: 'no_game' }
  const player = getCurrentTeam()?.players.find((p) => p.id === playerId)
  const elapsed = wallElapsed(state.clock)
  const result = applyEnter(game, playerId, player?.position, elapsed, livePeriodNumber(game))
  if (!result.ok) return { ok: false, reason: result.reason }
  state = { ...state, currentGame: { ...result.game, elapsedSeconds: elapsed } }
  persist()
  return { ok: true, position: result.game.formation.find((spot) => spot.playerId === playerId)?.position }
}

export function startExtraTime(): { ok: boolean; message: string } {
  const game = state.currentGame
  if (!game) return { ok: false, message: t('noGame') }
  if (game.substitutionRegulation !== 'official') {
    return { ok: false, message: t('noGame') }
  }
  if (game.extraTime) return { ok: false, message: t('extraTimeAlready') }
  const next = unlockExtraTime(game)
  state = { ...state, currentGame: next }
  persist()
  return { ok: true, message: t('extraTimeStarted') }
}

export function liveElapsedSeconds(): number {
  return wallElapsed(state.clock)
}

export function liveSubRemaining(): number {
  return wallSubRemaining(state.clock)
}

export function persistClock(): void {
  const clock = commitWallClock(state.clock)
  const game = state.currentGame
  if (!game) {
    state = { ...state, clock }
    persist()
    return
  }
  state = { ...state, clock, currentGame: { ...game, elapsedSeconds: clock.elapsedSeconds } }
  reportSaveResult(writeLiveClock(game.id, clock, clock.elapsedSeconds))
  emit()
}

export function playClock(): void {
  const now = Date.now()
  state = {
    ...state,
    clock: {
      ...state.clock,
      running: true,
      runningStartedAt: now,
      subRunning: state.clock.useSubstitutionTimer && state.clock.subRemaining > 0,
    },
  }
  persist()
}

export function pauseClock(): void {
  const clock = commitWallClock(state.clock)
  state = {
    ...state,
    clock: { ...clock, running: false, subRunning: false, runningStartedAt: null },
  }
  persist()
}

export function resetSubTimer(): void {
  const clock = commitWallClock(state.clock)
  state = {
    ...state,
    clock: {
      ...clock,
      subRemaining: clock.subDuration,
      subRunning: clock.running && clock.useSubstitutionTimer,
    },
  }
  persist()
}

export function finishCurrentPeriod(): { ok: boolean; message: string; ended?: boolean } {
  const game = state.currentGame
  if (!game) return { ok: false, message: t('noGame') }
  const live = wallElapsed(state.clock)
  if (game.periodScores.length >= game.numPeriods - 1) {
    return endCurrentGame()
  }
  const nextElapsed = finishPeriodElapsed(
    live,
    game.periodDuration,
    game.numPeriods,
    game.periodScores.length,
  )
  const overtime = periodOvertime(live, game.periodDuration, game.periodScores.length)
  const withScore = capturePeriodScore({ ...game, elapsedSeconds: nextElapsed }, live, overtime)
  state = {
    ...state,
    currentGame: withScore,
    clock: {
      ...state.clock,
      elapsedSeconds: nextElapsed,
      running: false,
      runningStartedAt: null,
      subRunning: false,
      subRemaining: state.clock.subDuration,
    },
  }
  persist()
  return { ok: true, message: t('periodFinished') }
}

export function discardCurrentGame(): void {
  if (!state.currentGame) return
  state = {
    ...state,
    currentGame: null,
    clock: { ...DEFAULT_CLOCK },
  }
  persist()
}

export function endCurrentGame(): { ok: boolean; message: string; ended: boolean; gameId?: string } {
  const game = state.currentGame
  if (!game) return { ok: false, message: t('noGame'), ended: false }
  const live = wallElapsed(state.clock)
  const finished = completeGame(capturePeriodScore(game, live), live)
  if (isParentGame(finished)) {
    const parent = getParentProfile()
    state = {
      ...state,
      parent: { ...parent, games: [...parent.games, finished] },
      currentGame: null,
      clock: { ...DEFAULT_CLOCK },
    }
  } else {
    updateCurrentTeam((t) => ({ ...t, games: [...t.games, finished] }))
    state = {
      ...state,
      currentGame: null,
      clock: { ...DEFAULT_CLOCK },
    }
  }
  persist()
  snapshotGood(state)
  return { ok: true, message: t('gameEnded'), ended: true, gameId: finished.id }
}

export function exportBackupJson(): string {
  persistClock()
  return JSON.stringify(
    {
      ...state,
      appVersion: APP_VERSION,
      saveVersion: SAVE_VERSION,
      updatedAt: new Date().toISOString(),
    },
    null,
    2,
  )
}

/** @deprecated team-only export kept for older callers; prefer exportBackupJson */
export function exportCurrentTeamJson(): string {
  return exportBackupJson()
}

export function importBackup(
  imported: AppSave,
  kind: 'full' | 'team',
): { ok: boolean; message: string } {
  // Keep the pre-import data as the known-good copy so a wrong file can be undone.
  snapshotGood(state)
  if (kind === 'full') {
    state = {
      ...imported,
      entitlement: state.entitlement,
      role: state.role,
      roleChosen: state.roleChosen,
      introVideo: state.introVideo,
      liveView: state.liveView,
      appVersion: APP_VERSION,
      saveVersion: SAVE_VERSION,
      updatedAt: new Date().toISOString(),
    }
    setLocale(state.language)
    applyTheme(state.theme ?? 'dark')
    persist()
    return { ok: true, message: t('importOk') }
  }
  const source = imported.teams[0]
  if (!source) return { ok: false, message: t('invalidImport') }
  updateCurrentTeam((t) => ({
    ...t,
    name: source.name || t.name,
    players: source.players,
    games: source.games,
    settings: source.settings,
    defaultFormations: source.defaultFormations,
    defaultUnavailable: source.defaultUnavailable,
  }))
  persist()
  return { ok: true, message: t('importOk') }
}

export function importIntoCurrentTeam(imported: AppSave): { ok: boolean; message: string } {
  return importBackup(imported, 'team')
}

function trimPeriodScores(game: Game, elapsedSeconds: number): Game {
  const hasEndedAt = game.periodScores.some((row) => typeof row.endedAt === 'number')
  const periodScores = hasEndedAt
    ? game.periodScores.filter(
        // A period that ran over ended at 21:54 but the next one restarted at 20:00.
        (row, i) => Math.min(row.endedAt ?? 0, (i + 1) * game.periodDuration * 60) <= elapsedSeconds,
      )
    : game.periodScores.slice(
        0,
        Math.max(0, currentPeriod(elapsedSeconds, game.periodDuration, game.numPeriods) - 1),
      )
  return {
    ...game,
    elapsedSeconds,
    periodScores,
  }
}

export function setLiveElapsed(seconds: number): { ok: boolean; message: string } {
  const game = state.currentGame
  if (!game) return { ok: false, message: t('noGame') }
  const safe = Math.max(0, Math.floor(seconds))
  const clock = commitWallClock(state.clock)
  const next = trimPeriodScores(game, safe)
  state = {
    ...state,
    currentGame: next,
    clock: {
      ...clock,
      elapsedSeconds: safe,
      runningStartedAt: clock.running ? Date.now() : null,
    },
  }
  persist()
  return { ok: true, message: t('timeUpdated') }
}

/** Replace a finished game wherever it lives (any coach team or the parent profile). */
function replaceCompletedGame(gameId: string, mutator: (game: Game) => Game): boolean {
  const found = findCompletedGame(gameId)
  if (!found) return false
  const next = mutator(found.game)
  if (isParentGame(found.game)) {
    const parent = getParentProfile()
    state = {
      ...state,
      parent: {
        ...parent,
        games: parent.games.map((g) => (g.id === gameId ? next : g)),
      },
    }
  } else {
    state = {
      ...state,
      teams: state.teams.map((team) =>
        team.id === found.team.id
          ? { ...team, games: team.games.map((g) => (g.id === gameId ? next : g)) }
          : team,
      ),
    }
  }
  persist()
  return true
}

export function setCompletedGameElapsed(
  gameId: string,
  seconds: number,
): { ok: boolean; message: string } {
  const safe = Math.max(0, Math.floor(seconds))
  const ok = replaceCompletedGame(gameId, (game) => trimPeriodScores(game, safe))
  return ok ? { ok: true, message: t('timeUpdated') } : { ok: false, message: t('reportMissing') }
}

function withReportEdits(game: Game, mutator: (edits: ReportEdits) => ReportEdits): Game {
  const current = game.reportEdits ?? { minutes: {}, comments: {} }
  const next = mutator({
    minutes: { ...current.minutes },
    comments: { ...current.comments },
    marks: { ...current.marks },
  })
  const { reportEdits: _old, ...rest } = game
  const { marks, ...kept } = next
  const edits: ReportEdits = marks && Object.keys(marks).length ? { ...kept, marks } : kept
  if (!Object.keys(edits.minutes).length && !Object.keys(edits.comments).length && !edits.marks) return rest
  return { ...rest, reportEdits: edits }
}

/** Set a player's minutes on a finished game. `null`, or the computed value, clears the edit. */
export function setReportPlayerMinutes(gameId: string, playerId: string, minutes: number | null): boolean {
  return replaceCompletedGame(gameId, (game) =>
    withReportEdits(game, (edits) => {
      const computed = computedMinutesByPlayer(game).get(playerId) ?? 0
      const value = minutes == null ? null : Math.max(0, Math.round(minutes))
      if (value == null || value === computed) delete edits.minutes[playerId]
      else edits.minutes[playerId] = value
      return edits
    }),
  )
}

export function setReportPlayerComment(gameId: string, playerId: string, text: string): boolean {
  return replaceCompletedGame(gameId, (game) =>
    withReportEdits(game, (edits) => {
      const value = text.trim().slice(0, REPORT_COMMENT_MAX_LENGTH)
      if (value) edits.comments[playerId] = value
      else delete edits.comments[playerId]
      return edits
    }),
  )
}

/** Mark out of 10 for a player on a finished game. `null` clears it. */
export function setReportPlayerMark(gameId: string, playerId: string, mark: number | null): boolean {
  return replaceCompletedGame(gameId, (game) =>
    withReportEdits(game, (edits) => {
      const marks = { ...edits.marks }
      if (mark == null || !Number.isFinite(mark)) delete marks[playerId]
      else marks[playerId] = Math.min(REPORT_MARK_MAX, Math.max(REPORT_MARK_MIN, Math.round(mark)))
      return { ...edits, marks }
    }),
  )
}

/** Sections to leave out of a match PDF: saved choice, with marks off unless the coach opted in. */
export function pdfHiddenSectionsFor(team: Team): ReportSection[] {
  const hidden = [...(team.settings.pdfHiddenSections ?? [])]
  if (!team.settings.pdfShowMarks) hidden.push('marks')
  return hidden
}

/** Remember which sections were left out, on the team (or parent profile) that owns the game. */
export function setPdfHiddenSections(gameId: string, hidden: ReportSection[]): void {
  const found = findCompletedGame(gameId)
  if (!found) return
  const pdfHiddenSections = [...new Set(hidden)].filter((section) => section !== 'marks')
  const pdfShowMarks = !hidden.includes('marks')
  if (isParentGame(found.game)) {
    state = { ...state, parent: { ...getParentProfile(), pdfHiddenSections, pdfShowMarks } }
  } else {
    state = {
      ...state,
      teams: state.teams.map((team) =>
        team.id === found.team.id
          ? { ...team, settings: { ...team.settings, pdfHiddenSections, pdfShowMarks } }
          : team,
      ),
    }
  }
  persist()
}

export function resetAllData(): void {
  const language = state.language
  const theme = state.theme
  const introVideo = state.introVideo
  const liveView = state.liveView
  clearSaves()
  void deleteSaveMirror()
  const next = freshSave()
  setLocale(language)
  applyTheme(theme)
  state = { ...next, currentTeamId: DEMO_TEAM_ID, language, theme, introVideo, liveView }
  persist()
}

export function setDefaultSubstitution(seconds: number | null): void {
  updateCurrentTeam((t) => ({
    ...t,
    settings: { ...t.settings, defaultSubstitutionSeconds: seconds },
  }))
  persist()
}
