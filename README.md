# Relay Fuse

Relay Fuse is a daily cooperative circuit puzzle on Reddit. One post holds one shared circuit for a UTC day. Each signed-in player gets one turn. Set all six dials to zero together before midnight.

## Daily loop

1. Open the panel to see the current circuit, the shortest distance to zero, and hints from earlier players. Guests can watch and preview a move.
2. Tap a dial to preview the new positions and distance. That dial and its linked dials advance together through `0 → 1 → 2 → 0`. Select **Use my turn** to submit the chosen dial to the current shared board.
3. Check your result card for your distance change and streak. Every turn that improves the distance ties for best step. The turn that reaches zero earns the key move.
4. Leave one hint of up to 80 characters after your turn. Signed-in readers can upvote each hint once. **Post to comments** shares an emoji result under your Reddit account, with a clipboard fallback. The share omits dial and wiring details.

The fuse counts down to midnight UTC. A solved circuit keeps its key-move credit. An unsolved circuit burns out and remembers the closest the community got. The next post shows that outcome alongside its own freshly scrambled circuit. A streak counts consecutive UTC days with a committed turn.

## Architecture

- `public/splash.html` is the inline post card. It shows distance, turn count, and yesterday’s outcome. Its button opens `public/game.html` in Devvit’s expanded mode. [Devvit entry points](https://developers.reddit.com/docs/capabilities/server/launch_screen_and_entry_points/view_modes_entry_points)
- `src/client` renders the panel, local previews, move log, hints, and result card. Visible game views refresh shared state every eight seconds. The sound button saves a mute preference in the browser.
- `src/shared/puzzle.ts` seeds wiring and the opening state from the UTC date. Reverse breadth-first search from zero computes exact forward distances. Only wiring that can solve all 729 dial states is accepted.
- `src/server` resolves the date from the Reddit post and the player from Reddit context. `POST /api/turn` accepts a dial index from 0 to 5. The server watches the versioned board, player receipt, and streak. A single Redis transaction writes the new board, receipt, streak, and sorted move log. If another request wins the race, the server rereads the board and retries. A repeat submission returns the stored receipt. [Devvit Redis](https://developers.reddit.com/docs/capabilities/server/redis)
- `devvit.json` schedules `daily-post` at `0 0 * * *` UTC. Its handler freezes yesterday’s circuit and creates today’s post with `postData: {date}`. The install trigger and the **Open today's Relay Fuse** moderator action use the same publication routine. A Redis lease coordinates publication and a retry can recover an existing post after a lost response. Edition numbers count UTC days from the first edition. [Devvit scheduler](https://developers.reddit.com/docs/capabilities/server/scheduler)

## Redis keys

Keys are scoped to the subreddit installation. Dates use `YYYY-MM-DD`.

| Key                                    | Value                                                                                     |
| -------------------------------------- | ----------------------------------------------------------------------------------------- |
| `rf:first-date`                        | UTC date of the first edition                                                             |
| `rf:post:<postId>:date`                | The post’s immutable UTC date                                                             |
| `rf:day:<date>:post`                   | Publication in progress, or the post ID and URL                                           |
| `rf:day:<date>:publish-lock`           | Short-lived publication lease                                                             |
| `rf:day:<date>:circuit`                | Generator version, wiring, and initial dial state                                         |
| `rf:day:<date>:board`                  | Current dial state, version, distance, closest distance, turn count, status, and key move |
| `rf:day:<date>:moves`                  | Move log with turn numbers as sorted set scores                                           |
| `rf:day:<date>:player:<userId>`        | Player’s turn receipt and resulting streak                                                |
| `rf:user:<userId>:streak`              | Last played UTC date and consecutive-day count                                            |
| `rf:day:<date>:hint:<userId>`          | Player’s hint text and Reddit username                                                    |
| `rf:day:<date>:hints`                  | Hint authors ranked by upvote count                                                       |
| `rf:day:<date>:vote:<hintId>:<userId>` | Marker for a viewer’s one upvote on a hint                                                |
| `rf:day:<date>:shared:<userId>`        | Short-lived comment claim or completed share                                              |

## Develop and playtest

Use Node 24 and Devvit CLI 0.15.6. In the provided workspace, prepend `/workspace/tools/node24/bin` to `PATH`.

```sh
npm install
npm test
```

The checks cover types, lint, the client and server builds, 90 days of puzzle generation, and Redis-backed server behavior with local test fixtures.

With a Reddit developer account and a test subreddit you moderate, run the following.

```sh
npx devvit login
npx devvit playtest r/<sub>
```

The install trigger opens the first edition. For an existing installation, use **Open today's Relay Fuse** from the subreddit moderator menu. Test the user-attributed comment flow with the app owner during playtest. Reddit enables user attribution for other accounts after app approval. [Devvit user actions](https://developers.reddit.com/docs/capabilities/server/userActions)
