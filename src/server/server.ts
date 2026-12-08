import type {IncomingMessage, ServerResponse} from 'node:http'
import {context, reddit, type TaskResponse} from '@devvit/web/server'
import type {TriggerResponse, UiResponse} from '@devvit/web/shared'
import {
  Endpoint,
  type ErrorResponse,
  type JoinResponse,
  type NextPost,
  type Player,
  type Today,
  utcDate,
} from '../shared/api.ts'
import {
  getPostDate,
  getPreview,
  getToday,
  leaveHint,
  PlayError,
  submitTurn,
  voteHint,
} from './db.ts'
import {createDailyPost, getDailyPost} from './posts.ts'
import {postReceipt} from './share.ts'

export async function onReq(
  req: IncomingMessage,
  rsp: ServerResponse,
): Promise<void> {
  try {
    await route(req, rsp)
  } catch (error) {
    if (error instanceof PlayError)
      return fail(rsp, error.status, error.message)
    console.error('Relay Fuse request failed', {
      method: req.method,
      url: req.url,
      error,
    })
    if (!rsp.headersSent)
      fail(rsp, 500, 'The circuit is temporarily unavailable.')
  }
}

async function route(req: IncomingMessage, rsp: ServerResponse): Promise<void> {
  const path = req.url?.split('?', 1)[0]
  const {postId, userId, postData, subredditName} = context
  const routeName = `${req.method} ${path}`
  switch (routeName) {
    case `POST ${Endpoint.NewPost}`: {
      const post = await createDailyPost()
      return writeJson<UiResponse>(
        rsp,
        post
          ? {
              showToast: {
                text: 'Today’s circuit is open.',
                appearance: 'success',
              },
              navigateTo: post.url,
            }
          : {
              showToast: {
                text: 'Today’s circuit is opening. Try again in a moment.',
              },
            },
      )
    }
    case `POST ${Endpoint.Install}`:
      await createDailyPost()
      return writeJson<TriggerResponse>(rsp, {})
    case `POST ${Endpoint.Daily}`:
      await createDailyPost()
      return writeJson<TaskResponse>(rsp, {status: 'ok'})
    case `GET ${Endpoint.Next}`: {
      const current = await getDailyPost(utcDate())
      return writeJson<NextPost>(rsp, {
        url: current && current.id !== postId ? current.url : null,
      })
    }
  }
  const date = postId && (await getPostDate(postId, postData?.date))
  if (!postId || !date) return fail(rsp, 404, 'Circuit not found.')
  switch (routeName) {
    case `GET ${Endpoint.Preview}`: {
      const preview = await getPreview(date, userId)
      return preview
        ? writeJson(rsp, preview)
        : fail(rsp, 404, 'Circuit not found.')
    }
    case `GET ${Endpoint.Today}`:
    case `GET ${Endpoint.Community}`: {
      const today = await getToday(date, userId)
      return today
        ? writeJson<Today>(rsp, {...today, subredditName})
        : fail(rsp, 404, 'Circuit not found.')
    }
    case `POST ${Endpoint.Turn}`: {
      const player = await currentPlayer()
      const {dial, version} = await readBody(req)
      return writeJson(rsp, await submitTurn(date, player, dial, version))
    }
    case `POST ${Endpoint.Hint}`: {
      const player = await currentPlayer()
      const {text} = await readBody(req)
      await leaveHint(date, player, text)
      return writeJson(rsp, {})
    }
    case `POST ${Endpoint.Vote}`: {
      if (!userId) return fail(rsp, 401, 'Log in to upvote a hint.')
      const {hintId} = await readBody(req)
      await voteHint(date, userId, hintId)
      return writeJson(rsp, {})
    }
    case `POST ${Endpoint.Share}`:
      if (!userId) return fail(rsp, 401, 'Log in to post your result.')
      return writeJson(rsp, await postReceipt(postId, date, userId))
    case `POST ${Endpoint.Join}`: {
      if (!userId) return fail(rsp, 401, 'Log in to join.')
      const joined = await reddit.subscribeToCurrentSubreddit().then(
        () => true,
        () => false,
      )
      return writeJson<JoinResponse>(rsp, {joined})
    }
    default:
      return fail(rsp, 404, 'Not found.')
  }
}

async function currentPlayer(): Promise<Player> {
  const {userId, username} = context
  if (!userId) throw new PlayError('Log in to play.', 401)
  const name = username || (await reddit.getCurrentUsername())
  if (!name)
    throw new PlayError(
      'Couldn’t confirm your Reddit username. Log in again.',
      401,
    )
  return {id: userId, name}
}

async function readBody(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes <= 1024) chunks.push(chunk)
  }
  if (bytes > 1024) throw new PlayError('Request is too large.', 413)
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString())
    if (body && typeof body === 'object' && !Array.isArray(body))
      return body as Record<string, unknown>
  } catch {
    // Malformed JSON and non-object payloads use the same error.
  }
  throw new PlayError('Send a JSON object.', 400)
}

function fail(rsp: ServerResponse, status: number, error: string) {
  writeJson<ErrorResponse>(rsp, {error}, status)
}

function writeJson<T>(rsp: ServerResponse, json: T, status = 200): void {
  const body = JSON.stringify(json)
  rsp.writeHead(status, {
    'Content-Length': Buffer.byteLength(body),
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  })
  rsp.end(body)
}
