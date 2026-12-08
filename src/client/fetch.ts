import {
  Endpoint,
  type ErrorResponse,
  type JoinResponse,
  type NextPost,
  type Preview,
  type Receipt,
  type ShareResponse,
  type Today,
} from '../shared/api.ts'

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options)
  if (!response.ok) {
    const problem = (await response
      .json()
      .catch(() => null)) as ErrorResponse | null
    throw new Error(problem?.error ?? 'Try again in a moment.')
  }
  return response.json() as Promise<T>
}

function post<T>(path: string, body?: object): Promise<T> {
  return request<T>(
    path,
    body
      ? {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(body),
        }
      : {method: 'POST'},
  )
}

export const getPreview = () => request<Preview>(Endpoint.Preview)
export const getToday = () => request<Today>(Endpoint.Today)
export const getCommunity = () => request<Today>(Endpoint.Community)
export const getNextPost = () => request<NextPost>(Endpoint.Next)
export const submitTurn = (dial: number, version: number) =>
  post<Receipt>(Endpoint.Turn, {dial, version})
export const leaveHint = (text: string) => post<void>(Endpoint.Hint, {text})
export const voteHint = (hintId: string) => post<void>(Endpoint.Vote, {hintId})
export const postResultComment = () => post<ShareResponse>(Endpoint.Share)
export const joinSubreddit = () => post<JoinResponse>(Endpoint.Join)
