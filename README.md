# opencode-recap

An OpenCode plugin that shows a short "where we left off" recap when you come back to an idle session.

When a session has been idle for a while, recap generates a one or two sentence summary of what was being worked on, where it stands, and the next open step. It shows up above the prompt and clears itself as soon as the session moves again.

## What it does

- Detects when you return to a session after a break (terminal focus return, session/tab switch, or a periodic check when focus reporting is unavailable).
- Generates a short recap from the session context using `session.generate`.
- Hides the recap when you send a prompt or the agent starts working again.
- Adds a `/recap` command to generate one on demand.

## Install

Clone the repo and point OpenCode at it as a local plugin.

`~/.config/opencode/plugins/recap/index.ts`:

```ts
export { default } from "/path/to/opencode-recap/src/index.ts"
```

`~/.config/opencode/plugins/recap/tui.tsx`:

```ts
export { default } from "/path/to/opencode-recap/src/tui.tsx"
```

Replace `/path/to/opencode-recap` with where you cloned the repo.

## Options

Plugin options:

| Option | Default | Description |
| --- | --- | --- |
| `awayMinutes` | `1` | Minutes idle before an automatic recap is offered |
| `minMessages` | `2` | Minimum messages in the session before recapping |
| `maxWords` | `40` | Word budget passed to the model |

## Command

- `/recap` generates a recap for the current session on demand.

## Development

```bash
bun install
bunx tsc --noEmit
```

## License

MIT
