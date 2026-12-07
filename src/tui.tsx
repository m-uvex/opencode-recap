import { Show } from "solid-js"
import { Plugin } from "@opencode/plugin/tui"

/**
 * opencode-recap
 *
 * Away recap: when you come back to a session that has sat idle for a while,
 * a short "where we left off" line appears above the prompt. It disappears as
 * soon as the session moves again (you send a prompt, the agent runs).
 *
 * "Coming back" is either the terminal regaining focus, or switching to the
 * session (tab or route change). Terminals without focus reporting fall back
 * to a periodic check while the session is on screen.
 *
 * Options (cli.json plugins entry):
 *   awayMinutes  idle time before a recap is offered, default 1
 *   minMessages  minimum messages in the session, default 2
 *   maxWords     length budget given to the model, default 40
 */

interface Options {
  awayMinutes?: number
  minMessages?: number
  maxWords?: number
}

interface Recap {
  text: string
  /** The lastActive stamp this recap covers. One recap per idle gap. */
  covers: number
  /** /recap in progress: render the placeholder instead of text. */
  loading?: boolean
}

// Events that are bookkeeping, not work. They must not reset the idle clock.
const PASSIVE = new Set(["session.viewed", "session.renamed", "session.metadata.updated"])

const TICK_MS = 2_000

// Same left bar opencode draws on its own blocks (permission, tool output).
const SPLIT_BORDER = {
  topLeft: "",
  topRight: "",
  bottomLeft: "",
  bottomRight: "",
  horizontal: " ",
  vertical: "┃",
  topT: "",
  bottomT: "",
  leftT: "",
  rightT: "",
  cross: "",
}

function eventSessionID(details: unknown): string | undefined {
  const id = (details as { data?: { sessionID?: unknown } })?.data?.sessionID
  return typeof id === "string" ? id : undefined
}

function clean(text: string): string {
  return text
    .replace(/^\s*(recap|summary)\s*:\s*/i, "")
    .replace(/\s+/g, " ")
    .trim()
}

export default Plugin.define({
  id: "opencode-recap",
  setup(ctx: Plugin.Context) {
    const raw = (ctx.options ?? {}) as Options
    const awayMs = (typeof raw.awayMinutes === "number" ? raw.awayMinutes : 1) * 60_000
    const minMessages = typeof raw.minMessages === "number" ? raw.minMessages : 2
    const maxWords = typeof raw.maxWords === "number" ? raw.maxWords : 40

    const [recaps, setRecaps] = ctx.storage.memory<Record<string, Recap>>("recap.shown", { initial: {} })
    const lastActive = new Map<string, number>()
    const covered = new Map<string, number>()
    const inflight = new Set<string>()

    let blurred = false
    let focusReporting = false
    let lastRoute: string | undefined

    const activeSession = (): string | undefined => {
      const route = ctx.ui.router.current()
      return route.type === "session" ? route.sessionID : undefined
    }

    const activityOf = (sessionID: string): number | undefined => {
      const known = lastActive.get(sessionID)
      if (known !== undefined) return known
      // Not seen this run: fall back to the session's own update time.
      const info = ctx.data.session.get(sessionID) as { time?: { updated?: number } } | undefined
      const updated = info?.time?.updated
      return typeof updated === "number" ? updated : undefined
    }

    const prompt = [
      "The user is returning to this session after a break.",
      `Write a recap in at most ${maxWords} words, 1-2 sentences:`,
      "what was being worked on, where it stands now, and the next step if one is open.",
      "Plain text. No preamble, no markdown, no greeting. Match the language of the conversation.",
    ].join(" ")

    // Our own generate call emits session events. Ignore them (plus a short
    // tail) so the recap does not reset the idle clock and erase itself.
    const muteUntil = new Map<string, number>()
    const MUTE_TAIL_MS = 3_000

    async function recap(sessionID: string, stamp: number, force: boolean): Promise<void> {
      covered.set(sessionID, stamp)
      inflight.add(sessionID)
      muteUntil.set(sessionID, Number.POSITIVE_INFINITY)
      if (force) {
        setRecaps((d) => {
          d[sessionID] = { text: "", covers: stamp, loading: true }
        })
      }
      const drop = () => {
        if (recaps[sessionID]?.loading) {
          setRecaps((d) => {
            delete d[sessionID]
          })
        }
      }
      try {
        const res = await ctx.client.session.generate({ sessionID, prompt })
        const text = clean(res.text ?? "")
        if (!text) {
          drop()
          if (force) ctx.ui.toast.show({ title: "Recap", message: "model returned nothing", variant: "warning" })
          return
        }
        // Real work resumed while we were generating: the recap is stale.
        if (!force && lastActive.get(sessionID) !== undefined && lastActive.get(sessionID)! > stamp) return
        setRecaps((d) => {
          d[sessionID] = { text, covers: stamp }
        })
      } catch (err) {
        drop()
        // Automatic path stays quiet; covered stays set so a failing model is not hammered.
        if (force) {
          ctx.ui.toast.show({ title: "Recap failed", message: String((err as Error)?.message ?? err), variant: "error" })
        }
      } finally {
        inflight.delete(sessionID)
        muteUntil.set(sessionID, Date.now() + MUTE_TAIL_MS)
      }
    }

    async function check(sessionID: string): Promise<void> {
      if (inflight.has(sessionID)) return
      if (ctx.data.session.status(sessionID) !== "idle") return
      const stamp = activityOf(sessionID)
      if (stamp === undefined || Date.now() - stamp < awayMs) return
      if (covered.get(sessionID) === stamp) return
      if (ctx.data.session.message.list(sessionID).length < minMessages) return
      await recap(sessionID, stamp, false)
    }

    const checkActive = () => {
      const sid = activeSession()
      if (sid) void check(sid)
    }

    const offListen = ctx.data.listen(({ details }) => {
      const type = String((details as { type?: unknown }).type ?? "")
      if (!type.startsWith("session.") || PASSIVE.has(type)) return
      const sid = eventSessionID(details)
      if (!sid) return
      if (Date.now() < (muteUntil.get(sid) ?? 0)) return
      lastActive.set(sid, Date.now())
      if (recaps[sid]) {
        setRecaps((d) => {
          delete d[sid]
        })
      }
      if (type === "session.deleted") {
        lastActive.delete(sid)
        covered.delete(sid)
      }
    })

    const onFocus = () => {
      focusReporting = true
      blurred = false
      checkActive()
    }
    const onBlur = () => {
      focusReporting = true
      blurred = true
    }
    ctx.renderer.on("focus", onFocus)
    ctx.renderer.on("blur", onBlur)

    const timer = setInterval(() => {
      const sid = activeSession()
      const routeChanged = sid !== lastRoute
      lastRoute = sid
      if (!sid) return
      // Switched to a session: that is a return. Otherwise only check when
      // the terminal cannot tell us about focus at all.
      if (routeChanged || (!focusReporting && !blurred)) void check(sid)
    }, TICK_MS)

    // /recap: the same recap, on demand, skipping the idle and size gates.
    ctx.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "recap.now",
          title: "Recap this session",
          group: "Session",
          palette: true,
          slash: { name: "recap" },
          run: () => {
            const sid = activeSession()
            if (!sid) {
              ctx.ui.toast.show({ title: "Recap", message: "open a session first", variant: "warning" })
              return
            }
            if (inflight.has(sid)) return
            void recap(sid, activityOf(sid) ?? Date.now(), true)
          },
        },
      ],
    }))

    const offSlot = ctx.ui.slot({
      prepend: "session.composer.top",
      render: (input) => (
        <Show when={recaps[input.sessionID]}>
          {(r) => (
            <box
              border={["left"]}
              customBorderChars={SPLIT_BORDER}
              borderColor={ctx.theme.text.faint}
              backgroundColor={ctx.theme.background.raised.base}
              paddingLeft={2}
              paddingRight={2}
              paddingTop={1}
              paddingBottom={1}
              marginBottom={1}
              flexDirection="column"
            >
              <text fg={ctx.theme.text.muted}>Recap</text>
              <Show when={!r().loading} fallback={<text fg={ctx.theme.text.faint}>Generating recap…</text>}>
                <text fg={ctx.theme.text.base}>{r().text}</text>
              </Show>
            </box>
          )}
        </Show>
      ),
    })

    return () => {
      clearInterval(timer)
      offListen()
      offSlot()
      ctx.renderer.off("focus", onFocus)
      ctx.renderer.off("blur", onBlur)
    }
  },
})
