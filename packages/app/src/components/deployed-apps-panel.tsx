import type { DeployedApp } from "@opencode-ai/sdk/v2/client"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { Button } from "@opencode-ai/ui/button"
import { Select } from "@opencode-ai/ui/select"
import { Switch } from "@opencode-ai/ui/switch"
import { TextField } from "@opencode-ai/ui/text-field"
import { useNavigate } from "@solidjs/router"
import { useQuery } from "@tanstack/solid-query"
import { createMemo, For, Match, Show, Switch as Branch } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import { useServerSDK } from "@/context/server-sdk"
import { useSessionLayout } from "@/pages/session/session-layout"
import { decode64 } from "@/utils/base64"
import { showToast } from "@/utils/toast"

// Apps change outside this page (crashes, the `apps` CLI, the agent), so keep polling.
const REFRESH_MS = 5000

type Status = "all" | DeployedApp["status"]
type Scope = "all" | "workspace"

// Shared by the Apps tab label (running count) and the panel; same key, one request.
export function useDeployedApps(paused: () => boolean = () => false) {
  const serverSDK = useServerSDK()
  const server = useServer()
  const language = useLanguage()
  return useQuery(() => ({
    queryKey: ["deployed-apps", server.current?.http.url ?? "none"] as const,
    queryFn: async () => {
      const response = await serverSDK().client.deployedApp.list()
      if (!response.data) throw new Error(errorMessage(response.error) ?? language.t("common.requestFailed"))
      return response.data
    },
    refetchInterval: () => (paused() ? false : REFRESH_MS),
    refetchIntervalInBackground: false,
  }))
}

// Deployed Apps list, shown as the Apps tab of the session side panel.
export function DeployedAppsPanel() {
  const serverSDK = useServerSDK()
  const server = useServer()
  const language = useLanguage()
  const navigate = useNavigate()
  const session = useSessionLayout()
  const [state, setState] = createStore({
    search: "",
    status: "all" as Status,
    scope: "all" as Scope,
    busy: undefined as string | undefined,
    confirming: undefined as string | undefined,
    logs: {} as Record<string, string | undefined>,
  })
  const apps = useDeployedApps(() => !!state.busy)

  // The open chat's project folder; apps deployed from it (or living inside it) belong here.
  const directory = createMemo(() => decode64(session.params.dir))
  const inWorkspace = (app: DeployedApp) => {
    const dir = directory()
    if (!dir) return false
    return app.project === dir || app.directory === dir || !!app.directory?.startsWith(dir + "/")
  }

  const visible = createMemo(() => {
    const query = state.search.trim().toLowerCase()
    return (apps.data ?? []).filter(
      (app) =>
        (state.status === "all" || app.status === state.status) &&
        (state.scope === "all" || inWorkspace(app)) &&
        (!query ||
          [app.name, title(app.name), app.workspace ?? ""].some((text) => text.toLowerCase().includes(query))),
    )
  })

  const statusOptions = createMemo(() =>
    (["all", "running", "stopped"] as const).map((value) => ({
      value,
      label: language.t(`deployedApps.filter.${value}`),
    })),
  )
  const scopeOptions = createMemo(() =>
    (["all", "workspace"] as const).map((value) => ({ value, label: language.t(`deployedApps.scope.${value}`) })),
  )

  const act = async (name: string, run: () => Promise<{ error?: unknown }>) => {
    setState("busy", name)
    const response = await run().catch((error: unknown) => ({ error }))
    if (response.error)
      showToast({
        variant: "error",
        title: language.t("common.requestFailed"),
        description: errorMessage(response.error),
      })
    setState("busy", undefined)
    await apps.refetch()
  }

  const client = () => serverSDK().client.deployedApp
  const openUrl = (app: DeployedApp) =>
    new URL(app.path, server.current?.http.url ?? window.location.origin).toString()

  const toggleLogs = async (name: string) => {
    if (state.logs[name] !== undefined) return setState("logs", name, undefined)
    await loadLogs(name)
  }
  const loadLogs = async (name: string) => {
    const response = await client()
      .logs({ name })
      .catch((error: unknown) => ({ data: undefined, error }))
    setState("logs", name, response.data?.lines || errorMessage(response.error) || language.t("deployedApps.logs.empty"))
  }

  const copyLink = (app: DeployedApp) =>
    navigator.clipboard
      .writeText(openUrl(app))
      .then(() => showToast({ variant: "success", title: language.t("deployedApps.copied") }))
      .catch(() => showToast({ title: openUrl(app) }))

  const openChat = (app: DeployedApp) => navigate(`/${base64Encode(app.project!)}/session/${app.sessionID}`)

  return (
    <div data-component="deployed-apps" class="size-full overflow-y-auto bg-background-base">
      <div class="flex flex-col gap-3 px-4 pt-3 pb-6">
        <div class="flex flex-wrap items-center gap-2">
          <div class="min-w-[180px] flex-1">
            <TextField
              type="search"
              value={state.search}
              onChange={(value) => setState("search", value)}
              placeholder={language.t("deployedApps.search")}
              aria-label={language.t("deployedApps.search")}
              spellcheck={false}
              autocomplete="off"
            />
          </div>
          <Select
            options={scopeOptions()}
            current={scopeOptions().find((option) => option.value === state.scope)}
            value={(option) => option.value}
            label={(option) => option.label}
            onSelect={(option) => option && setState("scope", option.value)}
            variant="secondary"
            size="normal"
            aria-label={language.t("deployedApps.scope.label")}
          />
          <Select
            options={statusOptions()}
            current={statusOptions().find((option) => option.value === state.status)}
            value={(option) => option.value}
            label={(option) => option.label}
            onSelect={(option) => option && setState("status", option.value)}
            variant="secondary"
            size="normal"
            aria-label={language.t("deployedApps.filter.label")}
          />
          <span class="whitespace-nowrap text-13-regular text-text-weak">
            {language.t("deployedApps.count", { shown: visible().length, total: apps.data?.length ?? 0 })}
          </span>
        </div>

        <Branch>
          <Match when={apps.isError && !apps.data}>
            <Empty>{apps.error?.message}</Empty>
          </Match>
          <Match when={apps.isPending}>
            <Empty>{language.t("deployedApps.loading")}</Empty>
          </Match>
          <Match when={!visible().length}>
            <Empty>
              {apps.data?.length ? language.t("deployedApps.noMatch") : language.t("deployedApps.empty")}
            </Empty>
          </Match>
          <Match when={visible().length}>
            <div class="grid grid-cols-[repeat(auto-fill,minmax(min(100%,360px),1fr))] gap-3">
              <For each={visible()}>
                {(app) => {
                  const running = () => app.status === "running"
                  const locked = () => state.busy === app.name
                  const thisChat = () => !!app.sessionID && app.sessionID === session.params.id
                  return (
                    <article
                      data-slot="deployed-app"
                      class="flex min-w-0 flex-col gap-3 rounded-xl border border-border-weak-base bg-surface-raised-base p-4"
                    >
                      <div class="flex items-start justify-between gap-3">
                        <div class="min-w-0">
                          <h2 class="break-words text-14-medium text-text-strong">{title(app.name)}</h2>
                          <div class="break-all text-13-regular text-text-weak">{app.path}</div>
                        </div>
                        <span class="flex shrink-0 items-center gap-1.5 text-13-regular text-text-weak">
                          <span
                            class="size-2 rounded-full"
                            classList={{
                              "bg-icon-success-base": running(),
                              "bg-icon-weak-base": !running(),
                            }}
                          />
                          <span classList={{ "text-text-strong": running() }}>
                            {language.t(running() ? "deployedApps.status.running" : "deployedApps.status.stopped")}
                          </span>
                        </span>
                      </div>

                      <dl class="flex flex-wrap gap-x-5 gap-y-1 text-13-regular">
                        <Meta label={language.t("deployedApps.workspace")}>
                          <span title={app.directory}>{shortWorkspace(app.workspace) ?? language.t("deployedApps.unknown")}</span>
                        </Meta>
                        <Meta label={language.t("deployedApps.framework")}>
                          {app.framework ?? language.t("deployedApps.unknown")}
                        </Meta>
                        <Meta label={language.t("deployedApps.port")}>{app.port}</Meta>
                        <Meta label={language.t("deployedApps.deployed")}>
                          {relative(app.deployedAt, language.locale()) ?? language.t("deployedApps.unknown")}
                        </Meta>
                      </dl>

                      <div class="flex flex-wrap items-center justify-between gap-2">
                        <Switch
                          checked={app.autoRestart}
                          disabled={locked() || !app.startable}
                          onChange={(autoRestart) =>
                            act(app.name, () => client().update({ name: app.name, autoRestart }))
                          }
                        >
                          {language.t("deployedApps.autoRestart")}
                        </Switch>
                        <Show
                          when={thisChat()}
                          fallback={
                            <Show when={app.sessionID && app.project}>
                              <Button variant="ghost" size="small" onClick={() => openChat(app)}>
                                {language.t("deployedApps.openChat")} →
                              </Button>
                            </Show>
                          }
                        >
                          <span class="rounded-md bg-surface-base px-2 py-0.5 text-12-medium text-text-weak">
                            {language.t("deployedApps.thisChat")}
                          </span>
                        </Show>
                      </div>

                      <div class="flex flex-wrap items-center gap-2">
                        <Show
                          when={running()}
                          fallback={
                            <Button variant="secondary" size="small" disabled>
                              {language.t("deployedApps.open")} ↗
                            </Button>
                          }
                        >
                          <a href={openUrl(app)} target="_blank" rel="noopener">
                            <Button variant="secondary" size="small" tabIndex={-1}>
                              {language.t("deployedApps.open")} ↗
                            </Button>
                          </a>
                        </Show>
                        <Button
                          variant="secondary"
                          size="small"
                          disabled={locked() || (!running() && !app.startable)}
                          title={app.startable ? undefined : language.t("deployedApps.notStartable")}
                          onClick={() =>
                            act(app.name, () =>
                              running() ? client().stop({ name: app.name }) : client().start({ name: app.name }),
                            )
                          }
                        >
                          {running() ? `■ ${language.t("deployedApps.stop")}` : `▶ ${language.t("deployedApps.start")}`}
                        </Button>
                        <Button variant="secondary" size="small" onClick={() => copyLink(app)}>
                          {language.t("deployedApps.copyLink")}
                        </Button>
                        <Button
                          variant="secondary"
                          size="small"
                          aria-expanded={state.logs[app.name] !== undefined}
                          onClick={() => toggleLogs(app.name)}
                        >
                          {language.t("deployedApps.logs")}
                        </Button>
                        <Show
                          when={state.confirming === app.name}
                          fallback={
                            <Button
                              variant="secondary"
                              size="small"
                              disabled={locked()}
                              onClick={() => setState("confirming", app.name)}
                            >
                              {/* Colored label: the variant sets the button's own color, and
                                  text-on-critical is black in some themes, so use the critical icon red. */}
                              <span class="text-icon-critical-base">{language.t("deployedApps.remove")}</span>
                            </Button>
                          }
                        >
                          <Button
                            variant="primary"
                            size="small"
                            disabled={locked()}
                            onClick={() => {
                              setState("confirming", undefined)
                              act(app.name, () => client().remove({ name: app.name }))
                            }}
                          >
                            {language.t("deployedApps.remove.confirm")}
                          </Button>
                          <Button variant="ghost" size="small" onClick={() => setState("confirming", undefined)}>
                            {language.t("common.cancel")}
                          </Button>
                          <span class="text-13-regular text-text-weak">{language.t("deployedApps.remove.note")}</span>
                        </Show>
                      </div>

                      <Show when={state.logs[app.name] !== undefined}>
                        <div class="flex flex-col gap-1.5">
                          <div class="flex items-center justify-between text-12-medium text-text-weak">
                            <span>{language.t("deployedApps.logs.title")}</span>
                            <Button variant="ghost" size="small" onClick={() => loadLogs(app.name)}>
                              {language.t("deployedApps.logs.refresh")}
                            </Button>
                          </div>
                          <pre class="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-md bg-background-stronger p-3 font-mono text-12-regular text-text-base">
                            {state.logs[app.name]}
                          </pre>
                        </div>
                      </Show>
                    </article>
                  )
                }}
              </For>
            </div>
          </Match>
        </Branch>
      </div>
    </div>
  )
}

// Workspace folders are often UUIDs; the first block is enough to tell them apart.
function shortWorkspace(workspace: string | undefined) {
  if (!workspace) return undefined
  return /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(workspace) ? workspace.slice(0, 8) : workspace
}

function Empty(props: { children: unknown }) {
  return (
    <div class="rounded-xl border border-dashed border-border-weak-base px-4 py-10 text-center text-14-regular text-text-weak">
      {props.children as string}
    </div>
  )
}

function Meta(props: { label: string; children: unknown }) {
  return (
    <div class="flex gap-1">
      <dt class="text-text-weak">{props.label}:</dt>
      <dd class="text-text-base">{props.children as string}</dd>
    </div>
  )
}

// "prism-chat" -> "Prism Chat"
function title(name: string) {
  return name
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(" ")
}

function relative(ms: number | undefined, locale: string) {
  if (!ms) return undefined
  const seconds = Math.max(0, (Date.now() - ms) / 1000)
  const step = (
    [
      [60, "second", 1],
      [3600, "minute", 60],
      [86400, "hour", 3600],
      [2592000, "day", 86400],
      [31536000, "month", 2592000],
      [Infinity, "year", 31536000],
    ] as const
  ).find(([limit]) => seconds < limit)!
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-Math.floor(seconds / step[2]), step[1])
}

function errorMessage(error: unknown) {
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string") return error.message
  if (error instanceof Error) return error.message
  return undefined
}
