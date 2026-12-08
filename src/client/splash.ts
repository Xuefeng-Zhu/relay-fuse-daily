import {requestExpandedMode} from '@devvit/web/client'
import {
  type BoardView,
  countLabel,
  dayStart,
  type Preview,
} from '../shared/api.ts'
import {DIALS, digits} from '../shared/puzzle.ts'
import {byId, element} from './dom.ts'
import {getPreview} from './fetch.ts'

const button = byId<HTMLButtonElement>('feed-open')
const date = byId<HTMLTimeElement>('feed-date')
const note = byId('feed-note')
const status = byId('feed-status')
const previous = byId('feed-previous')
const formatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})
let refreshing = false
let preview: Preview | undefined

function showPrevious(board: BoardView | null) {
  previous.hidden = !board
  if (!board) return
  previous.dataset.status = board.status
  if (board.status === 'defused' && board.finisher) {
    previous.replaceChildren(
      'Yesterday · Defused by ',
      element('b', '', `u/${board.finisher.name}`),
    )
  } else {
    previous.textContent = `Yesterday · Fuse burned out · Closest: ${countLabel(board.closest, 'move')}`
  }
}

function render(data: Preview) {
  date.dateTime = data.date
  date.textContent = `${formatter.format(dayStart(data.date))} · UTC`
  byId('feed-distance').textContent = String(data.distance)
  byId('feed-turns').textContent = String(data.turns)
  byId('feed-stats').hidden = false
  status.dataset.status = data.status
  byId('feed-status-label').textContent = {
    armed: 'ARMED',
    defused: 'DEFUSED',
    expired: 'BURNED OUT',
  }[data.status]
  byId('feed-nodes').replaceChildren(
    ...digits(data.state).map((value, index) => {
      const node = element('span', 'schematic-node', DIALS[index])
      node.dataset.phase = String(value)
      return node
    }),
  )
  note.textContent =
    data.status === 'expired'
      ? `Fuse burned out · Closest: ${countLabel(data.closest, 'move')}`
      : data.finisher
        ? `Key move by u/${data.finisher.name}`
        : data.turns === 0
          ? 'Be the first to cut in.'
          : data.turns <= 2
            ? 'Be one of the first to cut in.'
            : 'Turn one dial. Pass it on.'
  const label = button.firstChild
  if (label)
    label.nodeValue = data.played
      ? 'See your result '
      : data.status === 'armed' && data.signedIn
        ? 'Open the panel '
        : 'Watch the circuit '
  showPrevious(data.previous)
}

async function refresh() {
  if (refreshing || document.hidden || preview?.status === 'expired') return
  refreshing = true
  try {
    preview = await getPreview()
    render(preview)
  } catch {
    if (!preview) note.textContent = 'Live stats are temporarily unavailable.'
  } finally {
    refreshing = false
  }
}

button.addEventListener('click', event => {
  requestExpandedMode(event, 'game', {title: 'Relay Fuse'})
})

window.addEventListener('focus', () => void refresh())
document.addEventListener('visibilitychange', () => void refresh())
window.setInterval(() => void refresh(), 15_000)
void refresh()
