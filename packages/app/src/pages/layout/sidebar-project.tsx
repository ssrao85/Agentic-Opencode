import { createMemo, Show, type Accessor, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { DropdownMenu } from "@opencode-ai/ui/dropdown-menu"
import { Icon } from "@opencode-ai/ui/icon"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { Spinner } from "@opencode-ai/ui/spinner"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import { createSortable } from "@thisbeyond/solid-dnd"
import { type LocalProject } from "@/context/layout"
import { useServerSync } from "@/context/server-sync"
import { useLanguage } from "@/context/language"
import { useNotification } from "@/context/notification"
import { displayName } from "./helpers"

export type ProjectSidebarContext = {
  currentProject: Accessor<LocalProject | undefined>
  sidebarHovering: Accessor<boolean>
  navigateToProject: (directory: string) => void
  closeProject: (directory: string) => void
  showEditProjectDialog: (project: LocalProject) => void
  showDeleteManagedWorkspaceDialog: (project: LocalProject) => void
  toggleProjectWorkspaces: (project: LocalProject) => void
  canDeleteProject: (project: LocalProject) => boolean
  workspacesEnabled: (project: LocalProject) => boolean
  workspaceIds: (project: LocalProject) => string[]
  projectExpanded: (project: LocalProject) => boolean
  setProjectExpanded: (project: LocalProject, value: boolean) => void
  renderProjectContent: (project: LocalProject, mobile?: boolean) => JSX.Element
}

export const ProjectDragOverlay = (props: {
  projects: Accessor<LocalProject[]>
  activeProject: Accessor<string | undefined>
}): JSX.Element => {
  const project = createMemo(() => props.projects().find((item) => item.worktree === props.activeProject()))

  return (
    <Show when={project()}>
      {(item) => (
        <div class="flex max-w-72 items-center gap-2 rounded-md bg-background-base px-2 py-1.5 shadow-[var(--shadow-lg-border-base)]">
          <Icon name="folder" size="small" class="shrink-0 text-icon-base" />
          <span class="min-w-0 truncate text-14-medium text-text-strong">{displayName(item())}</span>
        </div>
      )}
    </Show>
  )
}

export const SortableProject = (props: {
  project: LocalProject
  mobile?: boolean
  ctx: ProjectSidebarContext
  sortNow: Accessor<number>
}): JSX.Element => {
  const serverSync = useServerSync()
  const language = useLanguage()
  const notification = useNotification()
  const sortable = createSortable(props.project.worktree)
  const [state, setState] = createStore({ menu: false })
  const selected = createMemo(() => props.ctx.currentProject()?.worktree === props.project.worktree)
  const expanded = createMemo(() => props.ctx.projectExpanded(props.project))
  const dirs = createMemo(() => props.ctx.workspaceIds(props.project))
  const name = createMemo(() => displayName(props.project))
  const unseenCount = createMemo(() =>
    dirs().reduce((total, directory) => total + notification.project.unseenCount(directory), 0),
  )
  const isWorking = createMemo(() =>
    dirs().some((directory) => {
      const [store] = serverSync().child(directory, { bootstrap: false })
      return Object.keys(store.session_status).some((id) => store.session_working(id))
    }),
  )

  const clearNotifications = () =>
    dirs()
      .filter((directory) => notification.project.unseenCount(directory) > 0)
      .forEach((directory) => notification.project.markViewed(directory))

  return (
    // @ts-ignore
    <div
      use:sortable
      class="min-w-0"
      classList={{
        "opacity-30": sortable.isActiveDraggable,
      }}
    >
      <div
        data-component="workspace-project"
        data-project={base64Encode(props.project.worktree)}
        class="group/project flex min-w-0 items-center gap-1 rounded-md border transition-colors"
        classList={{
          "border-border-strong-base bg-surface-base-active": selected(),
          "border-transparent hover:border-border-weak-base hover:bg-surface-raised-base-hover": !selected(),
          "bg-surface-raised-base-hover": state.menu && !selected(),
        }}
      >
        <button
          type="button"
          data-action="project-switch"
          data-project={base64Encode(props.project.worktree)}
          class="flex min-w-0 flex-1 items-center gap-2 rounded-md py-1.5 pl-2 text-left focus:outline-none"
          aria-current={selected() ? "page" : undefined}
          onClick={() => {
            if (selected()) {
              props.ctx.setProjectExpanded(props.project, !expanded())
              return
            }
            props.ctx.setProjectExpanded(props.project, true)
            props.ctx.navigateToProject(props.project.worktree)
          }}
        >
          <div class="relative flex size-6 shrink-0 items-center justify-center">
            <Show when={isWorking()} fallback={<Icon name="folder" size="small" class="text-icon-base" />}>
              <Spinner class="size-[15px]" />
            </Show>
            <Show when={!isWorking() && unseenCount() > 0}>
              <div class="absolute right-0 top-0 size-1.5 rounded-full bg-text-interactive-base" />
            </Show>
          </div>
          <Tooltip value={name()} placement={props.mobile ? "bottom" : "right"} class="min-w-0 flex-1">
            <span class="block min-w-0 truncate text-14-medium text-text-strong">{name()}</span>
          </Tooltip>
        </button>

        <DropdownMenu
          modal={!props.ctx.sidebarHovering()}
          open={state.menu}
          onOpenChange={(value) => setState("menu", value)}
        >
          <Tooltip value={language.t("common.moreOptions")} placement="top">
            <DropdownMenu.Trigger
              as={IconButton}
              icon="dot-grid"
              variant="ghost"
              class="size-6 shrink-0 rounded-md transition-opacity group-hover/project:opacity-100 group-focus-within/project:opacity-100 data-[expanded]:opacity-100"
              classList={{
                "opacity-100": !!props.mobile,
                "opacity-0": !props.mobile,
              }}
              aria-label={language.t("common.moreOptions")}
            />
          </Tooltip>
          <DropdownMenu.Portal>
            <DropdownMenu.Content>
              <DropdownMenu.Item onSelect={() => props.ctx.showEditProjectDialog(props.project)}>
                <DropdownMenu.ItemLabel>{language.t("common.edit")}</DropdownMenu.ItemLabel>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                data-action="project-workspaces-toggle"
                data-project={base64Encode(props.project.worktree)}
                disabled={props.project.vcs !== "git" && !props.ctx.workspacesEnabled(props.project)}
                onSelect={() => props.ctx.toggleProjectWorkspaces(props.project)}
              >
                <DropdownMenu.ItemLabel>
                  {props.ctx.workspacesEnabled(props.project)
                    ? language.t("sidebar.workspaces.disable")
                    : language.t("sidebar.workspaces.enable")}
                </DropdownMenu.ItemLabel>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                data-action="project-clear-notifications"
                data-project={base64Encode(props.project.worktree)}
                disabled={unseenCount() === 0}
                onSelect={clearNotifications}
              >
                <DropdownMenu.ItemLabel>{language.t("sidebar.project.clearNotifications")}</DropdownMenu.ItemLabel>
              </DropdownMenu.Item>
              <DropdownMenu.Separator />
              <DropdownMenu.Item
                data-action="project-delete-menu"
                data-project={base64Encode(props.project.worktree)}
                disabled={!props.ctx.canDeleteProject(props.project)}
                onSelect={() => props.ctx.showDeleteManagedWorkspaceDialog(props.project)}
              >
                <DropdownMenu.ItemLabel>{language.t("common.delete")}</DropdownMenu.ItemLabel>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                data-action="project-close-menu"
                data-project={base64Encode(props.project.worktree)}
                onSelect={() => props.ctx.closeProject(props.project.worktree)}
              >
                <DropdownMenu.ItemLabel>{language.t("common.close")}</DropdownMenu.ItemLabel>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu>

        <Tooltip
          value={
            expanded()
              ? language.t("sidebar.workspace.collapse", { name: name() })
              : language.t("sidebar.workspace.expand", { name: name() })
          }
          placement="top"
        >
          <IconButton
            type="button"
            icon={expanded() ? "chevron-down" : "chevron-right"}
            variant="ghost"
            class="mr-1 size-6 shrink-0 rounded-md"
            aria-expanded={expanded()}
            aria-label={
              expanded()
                ? language.t("sidebar.workspace.collapse", { name: name() })
                : language.t("sidebar.workspace.expand", { name: name() })
            }
            onClick={() => props.ctx.setProjectExpanded(props.project, !expanded())}
          />
        </Tooltip>
      </div>

      <Show when={expanded()}>
        <div class="min-w-0 pb-2 pl-3 pt-1">{props.ctx.renderProjectContent(props.project, props.mobile)}</div>
      </Show>
    </div>
  )
}
