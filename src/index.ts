import { Plugin } from "@opencode/plugin"

// Server half is a no-op: the recap lives entirely in the TUI.
export default Plugin.define({
  id: "opencode-recap",
  setup() {},
})
