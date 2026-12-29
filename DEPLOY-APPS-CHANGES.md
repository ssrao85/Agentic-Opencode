# Deploy-Apps: changes on top of `main`

**Branch:** `pragyan-deploy-apps`, built from Pragyan `main` at `90cb972`.
**Size:** 29 files, about 2,280 lines added and 130 removed.
**Tested in:** Docker image `opencode-local:deploy-apps-pragyan` (linux/amd64), run locally at http://localhost:3000.

---

## 1. The short version

Before this change, the agent could start an app with the `apps` command, but:

- The UI didn't show which apps were running.
- There was no way to start, stop or remove an app without a terminal.
- Two workspaces building "the same" app overwrote each other's URL.
- Apps that crashed, or that came back after a container restart, often looked alive but weren't. These were zombie processes.
- The agent often gave users `localhost:5173` links that only work inside the container.

After this change:

1. **opencode has an "Apps" tab** in the right session panel, next to Review. It lists every deployed app with its status, workspace, chat link and logs, plus Start, Stop, Copy link and Remove buttons.
2. **The server has a small REST API** (`/deployed-app`) behind that tab. Another front-end can use the same API.
3. **The `apps` command is more reliable.** It gives unique URLs, checks that an app really started, serves built front-ends correctly, offers auto-restart, and keeps working across restarts.
4. **The `deploy-app` skill is updated**, so the agent always deploys apps and gives a working `/apps/<name>/` link.
5. **The Docker image adds `tini`**, a tiny init process, so dead apps are cleaned up properly. It also restores apps on startup.

No extra services are needed: no Python dashboard, no FastAPI and no new ports. Everything runs inside the existing opencode server on port 3000.

---

## 2. How it works

```
 User in browser ──► opencode UI ── "Apps" tab
                         │
                         ▼  GET /deployed-app, POST /deployed-app/<name>/start ...
                    opencode server (port 3000)
                         │  runs the `apps` CLI / reads apps.json
                         ▼
              /all-workspaces/apps.json   (registry on the PVC)
                         │
                         ▼
   App processes on 127.0.0.1:8000-8999 ◄── /apps/<name>/  (existing proxy in opencode)
```

- **The registry** is `/all-workspaces/apps.json`. It lives on the persistent volume, so it survives pod restarts.
- **The existing proxy** in opencode already forwarded `/apps/<name>/` to the app's port. That part is unchanged.
- **The `apps` CLI is the only thing that starts or stops apps.** The agent uses it through the skill, and the server uses it for the UI buttons, so there is one source of truth.

---

## 3. Step-by-step changes

### Step 1: `apps` CLI, made reliable
**File:** `packages/opencode/container/apps`

| Problem | Fix |
|---|---|
| Two workspaces deploying "calculator" got the same URL and one replaced the other | **Collision-free slugs.** The second one becomes `calculator-2`, the third `calculator-3`, and so on. `apps slug <name>` shows the URL an app will get. |
| `apps deploy` said "launched" even when the app crashed right away | **Readiness check.** It waits up to 20 seconds for the app to answer HTTP. If it doesn't, it prints the last log lines and exits with an error, so the agent sees the failure and fixes it. |
| React/Vite builds showed a blank page under `/apps/<name>/` | **Static build detection.** It serves `dist/`, `build/` or `out/` directly, and refuses builds that use absolute asset paths (`/assets/...`), which can't work behind a path prefix. |
| No way to tell which chat or workspace created an app | **Origin recording.** It saves the workspace, project folder and chat session ID with each app. |
| Stopping an app from the UI wasn't remembered, so it came back after a restart | `apps stop` and `apps start` record a `stopped` flag; restore skips stopped apps. |
| One broken app stopped all the others from restoring | Restore now handles each app separately and tolerates failures. |
| Old process IDs after a container restart made apps look "running" | `apps reset-pids` clears them at startup. |
| Crashed apps stayed down | `apps set <name> auto-restart on` together with `apps supervise`, a 10-second watchdog that restarts them. |
| Hard to debug an app | `apps logs <name> [lines]`. |

**New commands:** `start`, `stop`, `set`, `logs`, `slug`, `reset-pids`, `supervise`.
**Existing commands, kept:** `deploy`, `run`, `add`, `ls`/`list`, `kill`, `rm`, `restore`.

Start commands can use the placeholders `{port}`, `{prefix}` and `{name}`. For example, `uvicorn main:app --port {port} --root-path {prefix}`.

### Step 2: Container startup
**File:** `packages/opencode/container/entrypoint.sh`

When the container starts in `web` or `serve` mode, the entrypoint:

1. Runs `apps reset-pids` to forget the process IDs from the previous container.
2. Removes the old `dashboard` entry left by an earlier Python-dashboard prototype. This only happens if that entry exists.
3. Runs `apps restore` to relaunch every app that wasn't stopped on purpose. This step already existed and is controlled by `OPENCODE_APPS_AUTO_RESTORE`.
4. Starts `apps supervise &`, the auto-restart watchdog.
5. Starts opencode, as before.

One-off CLI runs (`opencode run ...`) skip all of this, so they never interfere with a running server.

### Step 3: Dockerfile
**File:** `packages/opencode/Dockerfile`

| Change | Why |
|---|---|
| `RUN apk add --no-cache tini` and `ENTRYPOINT ["/sbin/tini","--","opencode-entrypoint"]` | Deployed apps run detached. When one dies, someone has to reap the process; without an init process it becomes a zombie that still looks alive. tini is the standard fix and adds about 30 KB. |
| `ENV NPM_CONFIG_CACHE=/tmp/.npm` | OpenShift runs with a random user ID and `HOME=/`, which isn't writable. npm needs a cache it can write to. |
| `ARG REVISION` and an OCI `LABEL` | Records the git commit in the image, so you can always tell which code an image contains. |

The new lines are placed late in the Dockerfile on purpose. That way the large package layer (LibreOffice, Chromium, Java, Python packages) stays cached and rebuilds stay fast.

### Step 4: Server API
**New files:**

- `packages/opencode/src/deployed-app/index.ts`: reads the registry and works out each app's status, framework and workspace.
- `packages/opencode/src/server/routes/instance/httpapi/groups/deployed-app.ts`: the endpoint definitions.
- `packages/opencode/src/server/routes/instance/httpapi/handlers/deployed-app.ts`: runs the `apps` CLI for each action.

**Registered in:** `api.ts` and `server.ts`.

| Method | Path | What it does |
|---|---|---|
| GET | `/deployed-app` | List all apps, newest first |
| POST | `/deployed-app/{name}/start` | Start an app |
| POST | `/deployed-app/{name}/stop` | Stop an app (it stays stopped after restarts) |
| GET | `/deployed-app/{name}/logs` | Last 120 log lines |
| PATCH | `/deployed-app/{name}` | Body `{"autoRestart": true}`: turn auto-restart on or off |
| DELETE | `/deployed-app/{name}` | Stop and remove the app |

**Example item:**
```json
{
  "name": "calculator-2",
  "path": "/apps/calculator-2/",
  "port": 8004,
  "status": "running",
  "framework": "static",
  "deployedAt": 1763800000000,
  "autoRestart": false,
  "startable": true,
  "workspace": "0af1737b-2df1-4c8e-8adf-34ff2191b749",
  "directory": "/all-workspaces/0af1737b-.../calculator",
  "project": "/all-workspaces/0af1737b-...",
  "sessionID": "ses_..."
}
```

**Errors:**
- `404` if the app doesn't exist.
- `409` if the action isn't possible, for example an app with no recorded start command.
- `400` for a bad request body.

The API uses the same login as the rest of opencode and appears in the OpenAPI docs at `/doc`.

### Step 5: Link apps to their chat
**File:** `packages/opencode/src/tool/shell.ts`

Commands run by the agent now get two environment variables:

- `OPENCODE_SESSION_ID`: the current chat.
- `OPENCODE_PROJECT_DIR`: the current workspace.

`apps deploy` records them. That's how each card in the UI can show which workspace it came from and offer an **Open chat** link back to the conversation that built it.

### Step 6: UI, the "Apps" tab
**New files:**
- `packages/app/src/components/deployed-apps-panel.tsx`: the panel.
- `packages/app/src/pages/session/apps-tab.ts`: the tab id, and the signal that opens the tab.

**Changed files:**
- `session-side-panel.tsx`: adds the "Apps" tab next to Review.
- `helpers.ts` and `context/layout.tsx`: treat "apps" as a built-in tab, like Review.
- `pages/layout.tsx`, `layout/sidebar-shell.tsx` and `home.tsx`: the sidebar "Deployed Apps" button opens the Apps tab. From the home screen, it first opens your most recent project.
- `i18n/en.ts`: all labels.

**What the user sees on each app card:**
- Name and a status badge (running or stopped), the framework, and when the app was deployed.
- **Workspace** (short id) and **Open chat**, or "Deployed from this chat" when you're already in that chat.
- **Open** (the `/apps/<name>/` link) and **Copy link**.
- **Start** / **Stop**, an **Auto-restart** toggle, and **Logs** (shown inline).
- **Remove**, in red, with a confirmation.

**Filters:** "This workspace / All workspaces" and status (all, running, stopped).

The list refreshes every 5 seconds.

### Step 7: `deploy-app` skill (agent behaviour)
**File:** `packages/opencode/container/skills/deploy-app/SKILL.md`

- **Triggers** whenever the user asks to create, build or change any web app, not only when they say "deploy".
- **Never gives `localhost:<port>` links.** It always deploys and gives `/apps/<name>/`.
- **One app per folder.** It doesn't merge a new app into an existing one, and it redeploys after every change.
- **Front-end recipe:** Vite `base: './'`, hash routing and relative `fetch()` calls, so the app works under `/apps/<name>/`.
- **Full-stack recipe:** FastAPI serves `/api/*` and also the built `frontend/dist`, so it's one app, one deploy and one URL.
- Explains slugs (`calculator` vs `calculator-2`), the readiness check and `apps logs`, so the agent can fix its own failures.

**Required config (already in our sample):**
```jsonc
"skills": { "paths": ["/.agents/skills", "/.config/opencode/skills"] }
```
This is needed because `OPENCODE_CONFIG_ONLY` turns off automatic skill folders.

### Step 8: SDK and docs
- **`packages/sdk/js/src/v2/gen/*`:** the JavaScript SDK was regenerated with `./packages/sdk/js/script/build.ts`. It now includes `client.deployedApp.list/start/stop/logs/update/remove`.
- **`packages/opencode/DOCKER.md` (new):** how to build, run and deploy the image.
- **`packages/opencode/container/README.md` and `README.md`:** updated `apps` docs and sample config.

### Step 9: Tests
| File | What it checks |
|---|---|
| `test/deployed-app/deployed-app.test.ts` (new, 5 tests) | List, start, stop, auto-restart, logs, remove, workspace/chat recording, and error codes. It runs against the **real** `apps` CLI with no mocks. |
| `test/tool/shell.test.ts` | Session and project environment variables are passed to commands |
| `src/pages/session/helpers.test.ts` | The Apps tab behaves as a built-in tab |
| `httpapi-global` and `httpapi-control-plane` tests | Updated for the new API group |

---

## 4. Test results (on this branch)

| Check | Result |
|---|---|
| `bun typecheck` (opencode + app) | ✅ clean |
| Unit tests | ✅ 45 pass, 0 fail |
| Docker image build (linux/amd64) | ✅ |
| UI at http://localhost:3000 | ✅ |
| API: list, stop, start, logs | ✅ |
| Fresh deploy (`apps deploy`), readiness check and page served at `/apps/<name>/` | ✅ |
| Existing apps (dictionary, calculator, calculator-2, aramco-dashboard) | ✅ all HTTP 200 |
| Container restart: apps restored automatically | ✅ |
| `deploy-app` skill loaded; tini (PID 1) and the supervisor running | ✅ |

**End-to-end agent test:** the prompt *"create a dictionary app using fullstack with react"*, run with DeepSeek V4.1 Flash on OpenRouter. The agent built a React + FastAPI app, deployed it once and replied with `/apps/dictionary/`. That took about 2 minutes and cost about $0.02.

---

## 5. How to build and run

```bash
# 1. Build opencode binaries (only when TypeScript changed, ~10 min)
cd packages/opencode && bun ./script/build.ts && cd ../..

# 2. Build the image for OpenShift
docker build --platform linux/amd64 -f packages/opencode/Dockerfile \
  --build-arg REVISION=$(git rev-parse --short HEAD) \
  -t opencode:deploy-apps packages/opencode
```

**On OpenShift:**
- **Replicas and strategy:** keep 1 replica with the `Recreate` strategy, because the registry and the apps are local to the pod.
- **Storage:** mount the PVC at `/all-workspaces`.
- **Base URL:** set `OPENCODE_APPS_BASE_URL` to the route URL.
- **Entrypoint:** keep the image's own entrypoint, so tini, restore and the supervisor run.

---

## 6. Risk and rollback

- **Additive.** It adds a new API group, a new UI tab and new CLI commands. Existing `apps` commands and the `/apps/<name>/` proxy behave as before.
- **No database changes.** The state is the existing `apps.json` file, extended with optional fields. Old entries still work: their workspace is worked out from their folder.
- **Rollback:** deploy the previous image tag. `apps.json` stays compatible; older images simply ignore the new fields.

---

## 7. File-by-file reference

**Legend:** 🆕 = new file, ✏️ = changed file. The numbers are lines added / removed.

### A. Container: what runs inside the Docker image (`packages/opencode/`)

#### ✏️ `container/apps` (+276 / −28)
The `apps` command-line tool that starts and manages deployed apps. It is a Node script copied to `/usr/local/bin/apps` in the image.
- **Before:** it had `deploy`, `run`, `add`, `ls`/`list`, `kill`, `rm` and `restore`. It launched an app and recorded its port in `/all-workspaces/apps.json`, and that was all.
- **Added:**
  - **`slugFor()`:** if a name is already used by an app from another folder, it picks `name-2`, `name-3` and so on, so URLs never collide. The `slug` command previews the name.
  - **`waitReady()`:** after a launch, it polls `http://127.0.0.1:<port><prefix>` for up to 20 seconds. If the app never answers, it prints the log tail (`tail()`) and exits 1.
  - **`staticSite()`:** detects `dist/`, `build/` or `out/` with an `index.html` and serves it as a static site. It refuses HTML that loads `/assets/...` with absolute paths, which break under `/apps/<name>/`.
  - **`fillCommand()`:** replaces `{port}`, `{prefix}` and `{name}` in the start command.
  - **`origin()`:** saves `workspace`, `project` and `session` from `OPENCODE_PROJECT_DIR` and `OPENCODE_SESSION_ID`, so the UI can link an app to its chat.
  - **`start` / `stop`:** relaunch an app from its saved command, or stop it. Stop writes `stopped: true` so the app stays down after restarts; start clears it.
  - **`set <name> auto-restart on|off`:** a per-app flag.
  - **`supervise`:** a loop that runs every 10 seconds and relaunches dead apps that have auto-restart on.
  - **`logs <name> [n]`:** shows the last *n* lines of the app's log file.
  - **`reset-pids`:** wipes process IDs saved by a previous container, so dead apps aren't reported as running.
  - **`restore`:** now handles each app separately (one failure doesn't stop the rest) and skips apps marked `stopped`.

#### ✏️ `container/entrypoint.sh` (+22)
The startup script the container runs before opencode.
- In `web` or `serve` mode it now:
  1. runs `apps reset-pids`;
  2. removes the leftover `dashboard` entry from the old Python-dashboard prototype, if present;
  3. runs the existing `apps restore`;
  4. starts `apps supervise &` in the background;
  5. runs `exec opencode`.
- In one-off CLI mode it skips the new steps, so it doesn't touch a live server's apps.

#### ✏️ `Dockerfile` (+15 / −1)
| Line | Purpose |
|---|---|
| `RUN apk add --no-cache tini` | Installs a tiny init process |
| `ENTRYPOINT ["/sbin/tini","--","opencode-entrypoint"]` | tini becomes PID 1 and cleans up dead child processes (zombies) |
| `ENV NPM_CONFIG_CACHE=/tmp/.npm` | Gives npm a writable cache under OpenShift's random user ID |
| `ARG REVISION` + `LABEL org.opencontainers.image.revision` | Stamps the git commit into the image |

The new lines sit after the big package layer, so rebuilds reuse the cache.

#### ✏️ `container/skills/deploy-app/SKILL.md` (+167 / −80)
Instructions the AI agent follows whenever it builds a web app.
- **Description:** rewritten so the skill triggers on *create / build / change any web app*, not only on "deploy".
- **New rules:**
  - Never reply with `localhost:<port>`.
  - One app per folder; never merge a new app into an existing one.
  - Redeploy after every change.
- **New sections:**
  - Name vs slug (`apps slug`).
  - Front-end recipe: Vite `base: './'`, hash routing, relative `fetch`.
  - Full-stack recipe: FastAPI serves `/api` plus `frontend/dist` through `StaticFiles`, so one deploy.
  - The readiness check and how to read `apps logs`.
  - Where apps appear in the UI (the Apps tab).

#### ✏️ `container/README.md` (+59 / −1)
- Documents the new `apps` commands, slugs and placeholders.
- Adds a "Deployed Apps panel" section.
- Updates the sample config with the required `"skills": { "paths": [...] }`.

#### 🆕 `DOCKER.md` (+273)
A step-by-step guide:
- Build the binaries.
- Build the linux/amd64 image.
- Run it locally (volumes, environment variables, config).
- Push it to a registry.
- Deploy it on OpenShift: 1 replica, the Recreate strategy, the PVC at `/all-workspaces` and `OPENCODE_APPS_BASE_URL`.
- Troubleshooting.

#### ✏️ `README.md` (+2)
Adds a link to `DOCKER.md`.

### B. Server: opencode backend (`packages/opencode/src/`)

#### 🆕 `deployed-app/index.ts` (+132)
Reads `apps.json` and turns each entry into a clean `Info` object for the API.
- **Schemas:**
  - `Info`: name, path, port, status, framework, deployedAt, autoRestart, startable, workspace, directory, project, sessionID.
  - `Logs`.
  - `Framework`: fastapi, flask, streamlit, vite, next, node, static.
- **Functions:**
  - `list()`: all apps, newest first; skips broken entries with no port.
  - `get(name)`: one app.
  - `inferFramework()`: guesses the framework from the start command (`uvicorn` → fastapi, `gunicorn` → flask, `vite`, `http.server` → static, and so on).
  - `workspaceOf()`: works out the workspace from the folder for old apps that don't have one recorded.
  - `alive(pid)`: checks whether the process is really running, which gives the "running" or "stopped" status.
  - `registryPath()` / `cli()`: the locations of the registry and the `apps` CLI. Both can be overridden with environment variables, which the tests use.

#### 🆕 `server/routes/instance/httpapi/groups/deployed-app.ts` (+93)
Declares the REST endpoints: their paths, inputs, outputs and error types. They are what appears in `/doc` (OpenAPI) and in the generated SDK.
- `GET /deployed-app`: list
- `POST /deployed-app/:name/start`
- `POST /deployed-app/:name/stop`
- `GET /deployed-app/:name/logs`
- `PATCH /deployed-app/:name` with `{ autoRestart }`
- `DELETE /deployed-app/:name`

#### 🆕 `server/routes/instance/httpapi/handlers/deployed-app.ts` (+56)
The code behind each endpoint.
- Every action runs the **`apps` CLI** (with a 30-second timeout), so start and stop logic exists in one place only.
- **Errors:**
  - unknown app → **404**;
  - CLI refusal → **409**, with the CLI's message (for example "no recorded start command").
- After start, stop or update it returns the app's fresh `Info`. Remove runs `apps kill` (stop plus remove) and returns `true`.

#### ✏️ `server/routes/instance/httpapi/api.ts` (+2)
Registers the new API group: `.addHttpApi(DeployedAppApi)`.

#### ✏️ `server/routes/instance/httpapi/server.ts` (+2 / −1)
Plugs `deployedAppHandlers` into the running server.

#### ✏️ `tool/shell.ts` (+6 / −2)
When the agent runs a shell command, two environment variables are now set:
- `OPENCODE_SESSION_ID`: the current chat.
- `OPENCODE_PROJECT_DIR`: the current project folder.

`apps deploy` reads them, so every app knows which chat built it.

### C. UI: opencode web app (`packages/app/src/`)

#### 🆕 `components/deployed-apps-panel.tsx` (+386)
The **Apps tab** content.
- **Data:** loads `GET /deployed-app` and refreshes every 5 seconds.
- **Filters:** *This workspace / All workspaces*, and *All / Running / Stopped*.
- **Each card shows:**
  - name, status badge, framework, and a relative deploy time ("5 min ago");
  - workspace (short id) and an **Open chat** link, or *Deployed from this chat*;
  - an **Auto-restart** toggle;
  - **Open**, **Copy link**, **Start/Stop**, **Logs** (shown inline) and **Remove** (red, asks for confirmation).
- **Feedback:** errors from the API appear on the card; buttons are disabled while an action runs.

#### 🆕 `pages/session/apps-tab.ts` (+19)
- `APPS_TAB = "apps"`: the tab id.
- A small signal (`requestAppsTab` / `clearAppsTabRequest`). The sidebar button can ask for the Apps tab before the session page has even loaded, and the panel opens the tab once it is ready.

#### ✏️ `pages/session/session-side-panel.tsx` (+21)
- Adds the **"Apps"** tab trigger next to Review, with `DeployedAppsPanel` as its content.
- Adds an effect that opens the panel on the Apps tab when the sidebar asked for it.

#### ✏️ `pages/session/helpers.ts` (+2 / −1)
Treats `apps` like `review`: a built-in tab, not a file tab, so it can't be closed like one and never shows up in the file-tab list.

#### ✏️ `context/layout.tsx` (+4 / −4)
Keeps `apps` out of the saved file-tab list and handles it the same way as `review` when tabs are opened or restored.

#### ✏️ `pages/layout.tsx` (+31)
- **`openDeployedApps()`:** requests the Apps tab. If no project is open, it first goes to the most recently used project; if there is none, it shows a toast.
- **`deployedAppsActive()`:** highlights the sidebar button while the Apps tab is showing.
- Adds a command-palette entry, **"Open Deployed Apps"**.

#### ✏️ `pages/layout/sidebar-shell.tsx` (+15)
Adds the **Deployed Apps** button (window icon) to the left sidebar, with active highlighting.

#### ✏️ `pages/home.tsx` (+15)
Adds a **Deployed Apps** row to the home-screen navigation. It opens a project and then the Apps tab.

#### ✏️ `i18n/en.ts` (+39)
All English labels for the panel, buttons, filters, statuses, errors and the command palette, plus the `session.tab.apps` label "Apps".

### D. SDK (`packages/sdk/js/src/v2/gen/`)

#### ✏️ `sdk.gen.ts` (+142) and ✏️ `types.gen.ts` (+238 / −13)
Generated by `./packages/sdk/js/script/build.ts`; not hand-written.
- Adds `client.deployedApp.list()`, `.start()`, `.stop()`, `.logs()`, `.update()` and `.remove()`.
- Adds their TypeScript types (`DeployedApp`, `DeployedAppLogs`, and the error shapes).
- The UI panel uses this client.

### E. Tests (`packages/opencode/test/`, `packages/app/src/`)

#### 🆕 `test/deployed-app/deployed-app.test.ts` (+225, 5 tests)
These run the real HTTP API against the **real `apps` CLI** and a temporary registry, with no mocks.
1. **List:** newest first, framework guessed, defaults filled in, broken entries skipped.
2. **Lifecycle:** start, stop (the `stopped` flag is saved), auto-restart toggle, start again (the flag is cleared), and remove.
3. **Origin and logs:** a real `apps deploy` records workspace, folder, project and chat; an old entry gets its workspace from its folder; the logs endpoint works.
4. **Errors:** unknown app → 404; an app with no start command → 409 with the message.
5. **Framework detection:** a recorded framework beats guessing from the command.

#### ✏️ `test/tool/shell.test.ts` (+14)
Checks that shell commands receive `OPENCODE_SESSION_ID` and `OPENCODE_PROJECT_DIR`.

#### ✏️ `test/server/httpapi-global.test.ts` and ✏️ `httpapi-control-plane.test.ts` (+2 / −1 each)
Add `deployedAppHandlers` to their test server, because the API now includes the new group.

#### ✏️ `packages/app/src/pages/session/helpers.test.ts` (+19)
Checks that the Apps tab stays out of the file tabs, can be the active tab, and isn't closable like a file.

### Summary count
| Area | New | Changed |
|---|---|---|
| Container (`apps`, entrypoint, Dockerfile, skill, docs) | 1 | 6 |
| Server | 3 | 3 |
| UI | 2 | 7 |
| SDK (generated) | 0 | 2 |
| Tests | 1 | 4 |
| **Total: 29 files** | **7** | **22** |
