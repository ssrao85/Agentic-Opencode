import { createEffect, createMemo, Show, type Accessor, type JSX } from "solid-js"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { Tooltip, TooltipKeybind } from "@opencode-ai/ui/tooltip"

export const SidebarContent = (props: {
  mobile?: boolean
  opened: Accessor<boolean>
  aimMove: (event: MouseEvent) => void
  workspaceLabel: Accessor<string>
  onOpenWorkspaces: () => void
  settingsLabel: Accessor<string>
  settingsKeybind: Accessor<string | undefined>
  onOpenSettings: () => void
  helpLabel: Accessor<string>
  onOpenHelp: () => void
  renderPanel: () => JSX.Element
}): JSX.Element => {
  const expanded = createMemo(() => !!props.mobile || props.opened())
  let panel: HTMLDivElement | undefined

  createEffect(() => {
    const el = panel
    if (!el) return
    if (expanded()) {
      el.removeAttribute("inert")
      return
    }
    el.setAttribute("inert", "")
  })

  return (
    <div class="flex h-full w-full min-w-0 overflow-hidden">
      <Show when={!props.mobile}>
        <div
          data-component="sidebar-rail"
          class="flex w-16 shrink-0 flex-col items-center overflow-hidden bg-background-base"
          onMouseMove={props.aimMove}
        >
          <div class="flex min-h-0 w-full flex-1 flex-col items-center px-3 py-3">
            <Tooltip placement="right" value={props.workspaceLabel()}>
              <IconButton
                icon="folder"
                variant="ghost"
                size="large"
                class="rounded-lg border-2 border-icon-strong-base bg-surface-base-active"
                onClick={props.onOpenWorkspaces}
                aria-label={props.workspaceLabel()}
              />
            </Tooltip>
          </div>
          <div class="shrink-0 w-full pt-3 pb-6 flex flex-col items-center gap-2">
            <TooltipKeybind placement="right" title={props.settingsLabel()} keybind={props.settingsKeybind() ?? ""}>
              <IconButton
                icon="settings-gear"
                variant="ghost"
                size="large"
                onClick={props.onOpenSettings}
                aria-label={props.settingsLabel()}
              />
            </TooltipKeybind>
            <Tooltip placement="right" value={props.helpLabel()}>
              <IconButton
                icon="help"
                variant="ghost"
                size="large"
                onClick={props.onOpenHelp}
                aria-label={props.helpLabel()}
              />
            </Tooltip>
          </div>
        </div>
      </Show>

      <div
        ref={(el) => {
          panel = el
        }}
        classList={{ "flex-1 flex h-full min-h-0 min-w-0 overflow-hidden": true, "pointer-events-none": !expanded() }}
        aria-hidden={!expanded()}
      >
        {props.renderPanel()}
      </div>
    </div>
  )
}
