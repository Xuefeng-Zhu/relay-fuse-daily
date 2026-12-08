import {setTimeout as delay} from 'node:timers/promises'
import {redis} from '@devvit/web/server'
import type {T3} from '@devvit/web/shared'
import {
  type BoardView,
  dayStart,
  HINT_LIMIT,
  type Hint,
  isDate,
  type Move,
  type Player,
  type Preview,
  type Receipt,
  shiftDate,
  type Today,
  utcDate,
} from '../shared/api.ts'
import {
  type Circuit,
  distanceAt,
  distanceTable,
  generatePuzzle,
  isDial,
  turn,
} from '../shared/puzzle.ts'

type Board = Omit<BoardView, 'date'> & {state: number; version: number}
type Streak = {date: string; count: number}
type StoredHint = {name: string; text: string}
type Transaction = Awaited<ReturnType<typeof redis.watch>>
type WritePlan<T> = {result: T; write?: (txn: Transaction) => Promise<unknown>}

export const STALE_PREVIEW =
  'Someone moved first and the board changed. Preview again: your turn is still yours.'

export class PlayError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export const dayKey = (date: string, suffix: string) =>
  `rf:day:${date}:${suffix}`
const boardKey = (date: string) => dayKey(date, 'board')
const circuitKey = (date: string) => dayKey(date, 'circuit')
const postDateKey = (postId: T3) => `rf:post:${postId}:date`
const receiptKey = (date: string, userId: string) =>
  dayKey(date, `player:${userId}`)
const streakKey = (userId: string) => `rf:user:${userId}:streak`
const hintKey = (date: string, userId: string) => dayKey(date, `hint:${userId}`)
const voteKey = (date: string, hintId: string, userId: string) =>
  dayKey(date, `vote:${hintId}:${userId}`)
export const shareKey = (date: string, userId: string) =>
  dayKey(date, `shared:${userId}`)
const decode = <T>(raw: string | null | undefined): T | null =>
  raw ? JSON.parse(raw) : null

export function initialCircuit(
  postId: T3,
  date: string,
): Record<string, string> {
  const circuit = generatePuzzle(date)
  const distance = distanceAt(
    distanceTable(circuit.links),
    circuit.initialState,
  )
  const board: Board = {
    state: circuit.initialState,
    distance,
    closest: distance,
    version: 0,
    turns: 0,
    status: 'armed',
    finisher: null,
  }
  return {
    [postDateKey(postId)]: date,
    [circuitKey(date)]: JSON.stringify(circuit),
    [boardKey(date)]: JSON.stringify(board),
  }
}

export async function getPostDate(
  postId: T3,
  postDataDate: unknown,
): Promise<string | null> {
  // Use the publication's index when a Devvit request omits postData.
  const published = await redis.get(postDateKey(postId))
  const date = postDataDate ?? published
  return isDate(date) && date === published ? date : null
}

function view(date: string, board: Board): BoardView {
  const {distance, closest, turns, finisher} = board
  const status =
    board.status === 'armed' && date < utcDate() ? 'expired' : board.status
  return {date, status, distance, closest, turns, finisher}
}

export async function getPreview(
  date: string,
  userId?: string,
): Promise<Preview | null> {
  const previousDate = shiftDate(date, -1)
  const keys = [boardKey(date), boardKey(previousDate)]
  if (userId) keys.push(receiptKey(date, userId))
  const [rawBoard, rawPrevious, rawReceipt] = await redis.mGet(keys)
  const board = decode<Board>(rawBoard)
  if (!board) return null
  const previous = decode<Board>(rawPrevious)
  return {
    ...view(date, board),
    previous: previous && view(previousDate, previous),
    signedIn: Boolean(userId),
    played: Boolean(rawReceipt),
    state: board.state,
  }
}

export async function getToday(
  date: string,
  userId?: string,
): Promise<Omit<Today, 'subredditName'> | null> {
  const keys = [boardKey(date), circuitKey(date)]
  if (userId)
    keys.push(
      receiptKey(date, userId),
      streakKey(userId),
      hintKey(date, userId),
    )
  const [rawBoard, rawCircuit, rawReceipt, rawStreak, rawHint] =
    await redis.mGet(keys)
  const board = decode<Board>(rawBoard)
  const circuit = decode<Circuit>(rawCircuit)
  if (!board || !circuit) return null
  const receipt = decode<Receipt>(rawReceipt)
  const streak = decode<Streak>(rawStreak)
  const [moves, hints] = await Promise.all([
    board.turns ? redis.zRange(dayKey(date, 'moves'), 0, board.turns - 1) : [],
    topHints(date, userId),
  ])
  return {
    ...view(date, board),
    version: board.version,
    state: board.state,
    links: circuit.links,
    history: moves.map(({member}) => JSON.parse(member) as Move),
    hints,
    hasHint: Boolean(rawHint),
    receipt,
    streak:
      receipt?.streak ??
      (streak?.date === shiftDate(date, -1) ? streak.count : 0),
    signedIn: Boolean(userId),
    resetAt: dayStart(shiftDate(date, 1)),
  }
}

export async function getReceipt(
  date: string,
  userId: string,
): Promise<Receipt | null> {
  return decode(await redis.get(receiptKey(date, userId)))
}

export async function submitTurn(
  date: string,
  player: Player,
  dial: unknown,
  version?: unknown,
): Promise<Receipt> {
  if (!isDial(dial)) throw new PlayError('Choose a dial from A to F.', 400)
  // Wiring is immutable once published. The board and its version change in
  // the same transaction as the receipt, move log, and streak.
  const circuit = decode<Circuit>(await redis.get(circuitKey(date)))
  const links = circuit?.links[dial]
  if (!circuit || !links) throw new PlayError('Circuit not found.', 404)
  const distances = distanceTable(circuit.links)
  const boardId = boardKey(date)
  const playerId = receiptKey(date, player.id)
  const streakId = streakKey(player.id)
  return transact([boardId, playerId, streakId], async () => {
    const [rawBoard, rawReceipt, rawStreak] = await redis.mGet([
      boardId,
      playerId,
      streakId,
    ])
    const existing = decode<Receipt>(rawReceipt)
    if (existing) return {result: existing}
    requireToday(date)
    const board = decode<Board>(rawBoard)
    if (!board) throw new PlayError('Circuit not found.', 404)
    if (board.status === 'defused')
      throw new PlayError('The circuit is already defused.', 409)
    if (board.status !== 'armed')
      throw new PlayError('This fuse has burned out.', 409)
    // The player previewed an older board. Reject before writing anything so
    // their one turn is not spent on an outcome they never saw.
    if (typeof version === 'number' && version !== board.version)
      throw new PlayError(STALE_PREVIEW, 409)

    const state = turn(board.state, links)
    const after = distanceAt(distances, state)
    const move: Move = {
      id: board.turns + 1,
      name: player.name,
      dial,
      before: board.distance,
      after,
      effect: after - board.distance,
      // A turn can improve an exact shortest-path distance by at most one.
      bestStep: after < board.distance,
    }
    const next: Board = {
      state,
      distance: after,
      closest: Math.min(board.closest, after),
      turns: move.id,
      version: board.version + 1,
      status: after === 0 ? 'defused' : 'armed',
      finisher: after === 0 ? move : null,
    }
    const prior = decode<Streak>(rawStreak)
    const streak = prior?.date === shiftDate(date, -1) ? prior.count + 1 : 1
    const result = {move, state, streak}
    return {
      result,
      async write(txn) {
        await txn.mSet({
          [boardId]: JSON.stringify(next),
          [playerId]: JSON.stringify(result),
          [streakId]: JSON.stringify({date, count: streak} satisfies Streak),
        })
        await txn.zAdd(dayKey(date, 'moves'), {
          member: JSON.stringify(move),
          score: move.id,
        })
        requireToday(date)
      },
    }
  })
}

export async function freezeCircuit(date: string): Promise<void> {
  const key = boardKey(date)
  await transact([key], async () => {
    const board = decode<Board>(await redis.get(key))
    if (board?.status !== 'armed') return {result: undefined}
    const frozen: Board = {
      ...board,
      status: 'expired',
      version: board.version + 1,
    }
    return {
      result: undefined,
      write: txn => txn.set(key, JSON.stringify(frozen)),
    }
  })
}

async function topHints(date: string, userId?: string): Promise<Hint[]> {
  const ranked = await redis.zRange(dayKey(date, 'hints'), 0, 9, {
    by: 'rank',
    reverse: true,
  })
  if (!ranked.length) return []
  const ids = ranked.map(({member}) => member)
  const [hints, votes] = await Promise.all([
    redis.mGet(ids.map(id => hintKey(date, id))),
    userId ? redis.mGet(ids.map(id => voteKey(date, id, userId))) : [],
  ])
  return ranked.flatMap(({member: id, score}, index) => {
    const hint = decode<StoredHint>(hints[index])
    return hint
      ? [{id, ...hint, votes: score, voted: Boolean(votes[index])}]
      : []
  })
}

export async function leaveHint(
  date: string,
  player: Player,
  text: unknown,
): Promise<void> {
  if (typeof text !== 'string') throw new PlayError('Write a short hint.', 400)
  const trimmed = text.trim()
  if (
    !trimmed ||
    Array.from(trimmed).length > HINT_LIMIT ||
    /\p{Cc}/u.test(trimmed)
  )
    throw new PlayError(
      `Use 1–${HINT_LIMIT} plain-text characters for your hint.`,
      400,
    )
  requireToday(date)
  const key = hintKey(date, player.id)
  await transact([key], async () => {
    const [played, existing] = await redis.mGet([
      receiptKey(date, player.id),
      key,
    ])
    if (!played)
      throw new PlayError('Make your turn before leaving a hint.', 403)
    if (existing) {
      if (decode<StoredHint>(existing)?.text !== trimmed)
        throw new PlayError('You already left a hint for this circuit.', 409)
      return {result: undefined}
    }
    requireToday(date)
    return {
      result: undefined,
      async write(txn) {
        await txn.set(
          key,
          JSON.stringify({
            name: player.name,
            text: trimmed,
          } satisfies StoredHint),
        )
        await txn.zAdd(dayKey(date, 'hints'), {member: player.id, score: 0})
        requireToday(date)
      },
    }
  })
}

export async function voteHint(
  date: string,
  userId: string,
  hintId: unknown,
): Promise<void> {
  if (typeof hintId !== 'string' || !/^t2_[a-z0-9]+$/i.test(hintId))
    throw new PlayError('Choose a hint to upvote.', 400)
  requireToday(date)
  const key = voteKey(date, hintId, userId)
  await transact([key], async () => {
    const [hint, voted] = await redis.mGet([hintKey(date, hintId), key])
    if (!hint) throw new PlayError('Hint not found.', 404)
    if (voted) return {result: undefined}
    requireToday(date)
    return {
      result: undefined,
      async write(txn) {
        await txn.set(key, '1')
        await txn.zIncrBy(dayKey(date, 'hints'), hintId, 1)
        requireToday(date)
      },
    }
  })
}

function requireToday(date: string) {
  if (date !== utcDate())
    throw new PlayError(
      'This relay has closed. Open today’s circuit to play.',
      409,
    )
}

async function transact<T>(
  keys: string[],
  plan: () => Promise<WritePlan<T>>,
): Promise<T> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const txn = await redis.watch(...keys)
    let inMulti = false
    let finished = false
    try {
      const {result, write} = await plan()
      if (!write) return result
      await txn.multi()
      inMulti = true
      await write(txn)
      const replies: unknown[] | null = await txn.exec()
      finished = true
      // Devvit exposes a lost WATCH as an empty or nil reply.
      if (replies?.length && replies[0] != null) return result
    } finally {
      if (!finished) {
        const cleanup = inMulti ? txn.discard() : txn.unwatch()
        await cleanup.catch(() => {})
      }
    }
    if (attempt < 7) await delay(10 * (attempt + 1) + Math.random() * 25)
  }
  throw new PlayError('The relay is busy. Try again in a moment.', 503)
}
