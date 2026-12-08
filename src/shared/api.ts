import type {Wiring} from './puzzle.ts'

export const DAY_MS = 86_400_000
export const HINT_LIMIT = 80

export const Endpoint = {
  Preview: '/api/preview',
  Today: '/api/today',
  Community: '/api/community',
  Turn: '/api/turn',
  Hint: '/api/hint',
  Vote: '/api/hint/vote',
  Share: '/api/share',
  Join: '/api/join',
  Next: '/api/next',
  NewPost: '/internal/on/menu/new-post',
  Install: '/internal/on/app/install',
  Daily: '/internal/scheduler/daily-post',
} as const

export type Player = {id: string; name: string}
export type CircuitStatus = 'armed' | 'defused' | 'expired'

export type Move = {
  id: number
  name: string
  dial: number
  before: number
  after: number
  effect: number
  bestStep: boolean
}

export type Receipt = {
  move: Move
  state: number
  streak: number
}

export type Hint = Player & {text: string; votes: number; voted: boolean}

export type BoardView = {
  date: string
  status: CircuitStatus
  distance: number
  closest: number
  turns: number
  finisher: Move | null
}

export type Preview = BoardView & {
  signedIn: boolean
  played: boolean
  state: number
  previous: BoardView | null
}

export type Today = BoardView & {
  links: Wiring
  state: number
  version: number
  history: Move[]
  hints: Hint[]
  hasHint: boolean
  receipt: Receipt | null
  streak: number
  signedIn: boolean
  subredditName: string
  resetAt: number
}

export type ErrorResponse = {error: string}
export type JoinResponse = {joined: boolean}
export type NextPost = {url: string | null}
export type ShareResponse = {status: 'posted' | 'copy' | 'pending'}

export function utcDate(time = Date.now()): string {
  return new Date(time).toISOString().slice(0, 10)
}

export function dayStart(date: string): number {
  return Date.parse(`${date}T00:00:00Z`)
}

export function shiftDate(date: string, days: number): string {
  return utcDate(dayStart(date) + DAY_MS * days)
}

export function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false
  const time = dayStart(value)
  return Number.isFinite(time) && utcDate(time) === value
}

export function signed(value: number): string {
  return value < 0 ? `−${Math.abs(value)}` : value > 0 ? `+${value}` : '0'
}

export function countLabel(value: number, word: string): string {
  return `${value} ${word}${value === 1 ? '' : 's'}`
}

export function shareText(date: string, {move, streak}: Receipt): string {
  const status =
    move.after === 0
      ? '🟢 Key move · defused'
      : move.effect < 0
        ? '🟢 Closer to zero'
        : move.effect > 0
          ? '🟠 A step back'
          : '🟠 Held steady'
  return [
    `⚡ Relay Fuse · ${date}`,
    `🔧 ${signed(move.effect)} to defuse · #${move.id}`,
    status,
    `🔥 ${countLabel(streak, 'day')} streak`,
  ].join('\n\n')
}
