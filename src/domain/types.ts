import {
  DEFAULT_SUB_MINUTES,
  ELEVEN_V11_OFFICIAL_MINUTES,
  ELEVEN_V11_PERIODS,
  SAVE_VERSION,
} from './config'

export {
  APP_NAME,
  APP_VERSION,
  SAVE_VERSION,
  MAX_TEAMS,
  LEGACY_SAVE_KEY,
  LEGACY_SAVE_KEY_V1,
  SAVE_KEY,
  SAVE_BACKUP_KEY,
  DEMO_TEAM_ID,
  DEFAULT_SUB_MINUTES,
} from './config'

export type MatchType = '5v5' | '7v7' | '9v9' | '11v11'

export const MATCH_TYPES: MatchType[] = ['5v5', '7v7', '9v9', '11v11']

export function isMatchType(value: string): value is MatchType {
  return (MATCH_TYPES as readonly string[]).includes(value)
}

export const ON_FIELD_COUNT: Record<MatchType, number> = {
  '5v5': 5,
  '7v7': 7,
  '9v9': 9,
  '11v11': 11,
}

/**
 * Fewest players (goalkeeper included) a team may start or continue with.
 * 11v11: IFAB Laws of the Game, Law 3. 9v9 / 7v7: Quebec league rules (e.g. LDSE 2024,
 * ARS Québec Loi 3). 5v5: common small-sided rule (Soccer Québec runs no official U4–U8 matches).
 */
export const MIN_ON_FIELD_COUNT: Record<MatchType, number> = {
  '5v5': 4,
  '7v7': 5,
  '9v9': 6,
  '11v11': 7,
}

/** Usual period setup for each format. Coaches can still edit the fields. */
export const MATCH_PERIOD_DEFAULTS: Record<MatchType, { numPeriods: number; periodDuration: number }> = {
  '5v5': { numPeriods: 4, periodDuration: 10 },
  '7v7': { numPeriods: 4, periodDuration: 12 },
  '9v9': { numPeriods: 3, periodDuration: 20 },
  '11v11': { numPeriods: ELEVEN_V11_PERIODS, periodDuration: ELEVEN_V11_OFFICIAL_MINUTES },
}

export const PLAYER_POSITIONS = [
  'GK',
  'SW',
  'LB',
  'LCB',
  'CB',
  'RCB',
  'RB',
  'LWB',
  'CDM',
  'RWB',
  'LM',
  'LCM',
  'CM',
  'RCM',
  'RM',
  'LW',
  'CAM',
  'RW',
  'SS',
  'CF',
  'ST',
] as const

export type PlayerPosition = (typeof PLAYER_POSITIONS)[number]

export type ActionType =
  | 'goal'
  | 'assist'
  | 'save'
  | 'goal_allowed'
  | 'shot_on_goal'
  | 'blocked_shot'
  | 'interception'
  | 'fault'
  | 'yellow_card'
  | 'red_card'
  | 'own_goal'
  | 'opp_yellow'
  | 'opp_red'
  | 'injury'
  | 'late_to_game'
  | 'note'
  | 'game_note'
  | 'substitution'
  /** A bench player takes an open spot (team was short); nobody goes off. */
  | 'enter'

export type SubstitutionRegulation = 'rolling' | 'official'

export type GameAction = {
  id: string
  actionType: ActionType
  playerId: string | null
  gameSecond: number
  timestamp: string
  noteText?: string
  /** Player leaving the field when actionType is substitution. */
  relatedPlayerId?: string
  /** Pitch spot the incoming player takes (copied from the player going off). */
  position?: string
  /** 1-based period in which the action was recorded (stamped at save time). */
  period?: number
  /** late_to_game recorded when a player marked absent arrived (moved from absent to the bench). */
  arrived?: boolean
}

export type Player = {
  id: string
  name: string
  jerseyNumber: number
  position: PlayerPosition
}

export type FormationSpot = {
  playerId: string
  position: string
  x: number
  y: number
}

export type PeriodScore = {
  home: number
  away: number
  /** Elapsed seconds when this period was confirmed ended. */
  endedAt?: number
  /** Seconds played past the scheduled end; the next period restarts on schedule. */
  overtime?: number
}

export type Game = {
  id: string
  date: string
  teamName: string
  opponentName: string
  matchType: MatchType
  numPeriods: number
  periodDuration: number
  homeScore: number
  awayScore: number
  startTime: string
  endTime: string | null
  actions: GameAction[]
  formation: FormationSpot[]
  /** Kickoff XI. `formation` is the live/final XI after substitutions. */
  startingFormation: FormationSpot[]
  substitutes: string[]
  unavailablePlayers: string[]
  isCompleted: boolean
  elapsedSeconds: number
  periodScores: PeriodScore[]
  useSubstitutionTimer: boolean
  substitutionSeconds: number
  /** Youth + friendly 11v11 = rolling returns. Official 11v11 = one-way, capped. */
  substitutionRegulation: SubstitutionRegulation
  extraTime: boolean
  source?: GameSource
  /** Coach corrections made on the report after the final whistle. */
  reportEdits?: ReportEdits
}

/** Report sections a coach can leave out of the match PDF. The score header is always printed. */
export const REPORT_SECTIONS = ['timeline', 'matchLog', 'notes', 'players', 'comments', 'marks', 'dnp'] as const

export type ReportSection = (typeof REPORT_SECTIONS)[number]

export function isReportSection(value: unknown): value is ReportSection {
  return (REPORT_SECTIONS as readonly unknown[]).includes(value)
}

export type ReportEdits = {
  /** Whole minutes typed by the coach, replacing the computed playing time. */
  minutes: Record<string, number>
  comments: Record<string, string>
  /** Coach's mark out of 10 (1–10), only for the players the coach chose to mark. */
  marks?: Record<string, number>
}

export type ClockState = {
  elapsedSeconds: number
  running: boolean
  /** Date.now() when Play was last pressed or the wall clock was committed. */
  runningStartedAt: number | null
  subRemaining: number
  subDuration: number
  subRunning: boolean
  useSubstitutionTimer: boolean
}

export type TeamSettings = {
  defaultSubstitutionSeconds: number | null
  /** Sections unticked the last time a match PDF was exported. */
  pdfHiddenSections?: ReportSection[]
  /** Marks are opt-in on the PDF: it is often sent to parents. */
  pdfShowMarks?: boolean
}

export type Team = {
  id: string
  name: string
  players: Player[]
  games: Game[]
  settings: TeamSettings
  defaultFormations: Partial<Record<MatchType, FormationSpot[]>>
  defaultUnavailable: Partial<Record<MatchType, string[]>>
}

export type AppLanguage = 'en' | 'fr'
export type AppTheme = 'dark' | 'light'
export type AppEntitlement = 'lite' | 'pro'
export type AppRole = 'coach' | 'parent'
export type GameSource = 'coach' | 'parent'

export type ParentProfile = {
  kid: Player
  games: Game[]
  pdfHiddenSections?: ReportSection[]
  pdfShowMarks?: boolean
}

export type TutorialSave = {
  coachRev: number | null
  parentRev: number | null
}

/** Live roster layout for the coach: today's grid, or players on a half field. */
export type LiveView = 'grid' | 'field'

export type AppSave = {
  saveVersion: typeof SAVE_VERSION
  appVersion: string
  updatedAt: string
  language: AppLanguage
  theme: AppTheme
  /** Play the intro video at launch. Off skips straight to the app. */
  introVideo: boolean
  /** Coach live screen layout. Missing on older saves means the grid. */
  liveView?: LiveView
  entitlement: AppEntitlement
  role: AppRole
  roleChosen: boolean
  parent: ParentProfile
  teams: Team[]
  currentTeamId: string
  currentGame: Game | null
  clock: ClockState
  tutorial: TutorialSave
  changelogSeenVersion: string | null
}

export const DEFAULT_CLOCK: ClockState = {
  elapsedSeconds: 0,
  running: false,
  runningStartedAt: null,
  subRemaining: DEFAULT_SUB_MINUTES * 60,
  subDuration: DEFAULT_SUB_MINUTES * 60,
  subRunning: false,
  useSubstitutionTimer: false,
}

export function emptyLiveStats() {
  return {
    goals: 0,
    assists: 0,
    saves: 0,
    goalsAllowed: 0,
    shotOnGoal: 0,
    blockedShot: 0,
    interceptions: 0,
    faults: 0,
    yellowCards: 0,
    redCards: 0,
    ownGoals: 0,
    injured: false,
    lateToGame: false,
  }
}

export type LiveStats = ReturnType<typeof emptyLiveStats>
