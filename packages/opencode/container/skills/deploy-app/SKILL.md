---
name: deploy-app
description: Use WHENEVER you create, build, scaffold, change or fix a web app, dashboard, calculator, website, UI, API or server, and whenever the user wants to run, start, deploy, preview, open, host, publish, share or see one — FastAPI/Flask/Django, React/Vue/Svelte with Vite, Next.js, Streamlit, Gradio, or plain Node/static. Building it is not done until it is deployed with the `apps` CLI and the user has its /apps/<slug>/ link. opencode is the only port the platform exposes; it reverse-proxies /apps/<slug>/* to the app. localhost:<port> links and dev servers (npm run dev, vite, uvicorn started by hand) are NOT reachable by the user.
---

# Deploy an app under /apps/<slug>/

> **THE ONE RULE — read first.** Expose an app **only** by registering it with the
> `apps` CLI: `apps deploy <name>` (automatic) or `apps run <name> -- <cmd>` (manual).
> That both starts the process **and** registers it so opencode proxies it and it
> shows in the **Apps** tab. If you start the server any other way — `uvicorn …`,
> `npm run dev`, `python -m http.server`, a trailing `&`, `nohup` — the app is **NOT**
> exposed: its URL returns **"unknown app"** and the port is unreachable.
> **Never start a web server yourself.**
>
> **Finish every web app with a deploy.** When you create or change an app the user will
> look at, the task ends with `apps deploy` (or `apps run`) and the `/apps/<slug>/` link
> the CLI printed. **Never tell the user `http://localhost:<port>`** (5173, 3000, 8000, …):
> the user's browser is not inside this container, so those links never open. Do not run
> `npm run dev`, `vite`, `npm start` or `vite preview` to "show" an app.
>
> **One app, one folder, one deploy.** A request for a new app ("create a dictionary")
> gets its **own folder** and its own `apps deploy <name>`, even when another app already
> exists in the workspace. Never add a new app into an existing app's code. After
> **changing** an app, rebuild it and deploy it again so the live URL shows the change.

The platform (OpenShift) exposes **only opencode's port**. opencode reverse-proxies
`/apps/<slug>/*` to a loopback app in the same container. There is no separate
hosting step and no OpenShift change — deploying is always "register it with `apps`."

## Name vs. slug — the URL may not be exactly the name you pick

All workspaces share one app registry. The `<name>` you pass is a **request**; the
CLI turns it into a unique **slug**, which is the URL segment:

- name free → slug = name (`aramco-dashboard` → `/apps/aramco-dashboard/`)
- name already used by an app from **another folder** → next free suffix
  (`/apps/aramco-dashboard-2/`), and the CLI prints a `note:` line saying so
- redeploying from the **same folder** with the same name → same slug, same URL

So: **never hard-code `/apps/<name>`**. Use the `{prefix}` placeholder in commands,
read the prefix at runtime, or ask the CLI first with `apps slug <name>`. Always give
the user the URL the CLI printed, not one you built yourself.

## Quickest path — `apps deploy`

From the app's directory, run **one** command:

```sh
cd <app-dir>          # where the app's files live, e.g. /all-workspaces/<id>/<app>
apps deploy <name>    # <name>: short kebab-case, e.g. aramco-dashboard
```

`apps deploy` auto-detects the app, makes it prefix-aware for its slug, launches it
on a free port, registers it, waits until it answers, and prints the URL on its
`open:` line. It handles:

- **FastAPI / ASGI**: `uvicorn <module>:<app> … --root-path /apps/<slug>`, preferring
  `<name>.py` (so multiple apps in one folder deploy by name).
- **Built front-ends** (`dist/`, `build/` or `out/` with an `index.html`): served
  as static files. See "Front-end apps" below.
- **Static sites** (`index.html` in the folder).

Success looks like `ready: <slug> is answering (HTTP 200)`. If it prints an error
or exits non-zero, fix what it says and run it again. Then go to step 6 (URL).

If `apps deploy` can't auto-detect your app, it prints the exact `apps run` command —
use the manual steps below.

## Front-end apps (React, Vue, Svelte with Vite, Create React App, …)

Build them and let `apps deploy` serve the build. Do not run a dev server and do not
use `npx serve`, `http-server` or similar.

1. Make asset paths **relative**, because the app lives under `/apps/<slug>/`:
   - Vite: `base: './'` in `vite.config.*`
   - Create React App: `"homepage": "."` in `package.json`
   - Client-side routing: use hash routing (`HashRouter`, `createWebHashHistory`)
2. Fetch data with relative URLs or full `https://` URLs, never `/api/...`.
3. `npm install && npm run build`
4. `apps deploy <name>` from the folder that contains `package.json`.

`apps deploy` refuses a build whose `index.html` still loads `/assets/...` and tells
you what to change.

## Full-stack apps (React front end + API)

Ship them as **one app**: a FastAPI backend that serves the API **and** the built
front end, deployed once.

```
<app>/
  frontend/          # Vite + React; vite.config: base: './'; fetch('./api/...')
  main.py            # FastAPI: API routes under /api, then the built front end
```

```python
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

app = FastAPI()

@app.get("/api/define/{word}")
def define(word: str): ...

# Last: serve the React build for every other path.
app.mount("/", StaticFiles(directory="frontend/dist", html=True), name="frontend")
```

```sh
cd <app>/frontend && npm install && npm run build
cd <app> && apps deploy <name>     # detects FastAPI, runs uvicorn with --root-path {prefix}
```

The front end must call the API with **relative** URLs (`./api/define/word`), never
`/api/...` or `http://localhost:8000`, so it works under `/apps/<slug>/`.

## Manual deploy — `apps run` (custom apps)

1. **Identify** the app: framework, entrypoint (e.g. `main.py`, `app.py`,
   `package.json` script). Vibe-coded apps live under `/all-workspaces/<id>/`.
   Put each app in **its own folder** — the folder is part of the app's identity.

2. **Pick a short, descriptive name** (kebab-case, e.g. `aramco-dashboard`) and check
   the slug it will get:

   ```sh
   cd <app-dir>
   apps slug <name>      # prints the slug, URL and prefix this folder will get
   ```

3. **Make the app prefix-aware** and bind it to **127.0.0.1** (never 0.0.0.0). An app
   written for `/` breaks under a sub-path unless told its prefix. Prefer runtime
   options with the `{prefix}` placeholder; for build-time config use the prefix that
   `apps slug` printed:

   | Framework | How to set the prefix |
   | --- | --- |
   | FastAPI / uvicorn | `--root-path {prefix}` |
   | Flask / gunicorn | `env SCRIPT_NAME={prefix} gunicorn …` (or `ProxyFix`) |
   | Streamlit | `--server.baseUrlPath {prefix}` |
   | Gradio | `demo.launch(root_path=os.environ["OPENCODE_APP_PREFIX"])` |
   | Vite / CRA | build and use `apps deploy` (see "Front-end apps") |
   | Next.js | `basePath: process.env.OPENCODE_APP_PREFIX` |
   | Plain Node / Express | mount the router at `process.env.OPENCODE_APP_PREFIX`, or read `X-Forwarded-Prefix` |

   The CLI exports `PORT` and `OPENCODE_APP_PREFIX=/apps/<slug>` to the app, and
   opencode forwards `X-Forwarded-Prefix: /apps/<slug>` on every request. In
   server-rendered HTML and front-end code, make links, form `action`s and `fetch()`
   URLs **relative** (`./api/data`, not `/api/data`).

4. **Deploy** with the `apps` CLI. **Do not stop or kill other running apps to free a
   port** — `apps run` auto-allocates a free port. In the command, write `{port}`
   for the port, `{prefix}` for `/apps/<slug>` and `{name}` for the slug:

   ```sh
   cd <app-dir>
   apps run <name> -- <command that binds 127.0.0.1:{port} with prefix {prefix}>
   ```

   Example — a FastAPI dashboard in `/all-workspaces/<id>/aramco-dashboard/main.py`:
   ```sh
   cd /all-workspaces/<id>/aramco-dashboard
   apps run aramco-dashboard -- uvicorn main:app --host 127.0.0.1 --port {port} --root-path {prefix}
   ```

   Each app gets its own port and runs alongside the others. Re-running with the
   **same `<name>` from the same folder** replaces just that app; other apps are
   never touched.

5. **Verify.** `apps run`/`apps deploy` already wait for the app and print
   `ready: … (HTTP 200)`, or the crash and its last log lines with a non-zero exit.
   To check again through opencode, use the slug the CLI printed (not the app's port):
   ```sh
   apps list
   curl -s -u opencode:"$OPENCODE_SERVER_PASSWORD" http://127.0.0.1:3000/apps/<slug>/ | head
   ```
   Troubleshoot:
   - **"unknown app"** → it is not in the registry. You started the server without
     `apps run`. Stop that stray process and relaunch it via `apps run <name> -- …`.
   - **opencode UI** instead of the app → wrong slug; check `apps list`.
   - blank page, assets or API calls 404 → an absolute path ignores the prefix; make
     it relative and rebuild.
   - app errors → `apps logs <slug>` (use this instead of reading the log file).

6. **Give the user the complete URL as a clickable link that opens in a new tab.**
   - Reuse the exact `open:` line from the CLI output. It is absolute
     (`https://<host>/apps/<slug>/`) when the deployment sets `OPENCODE_APPS_BASE_URL`,
     otherwise root-relative (`/apps/<slug>/`).
   - If the CLI printed a `note:` that the name was taken, tell the user the app got
     its own URL so it does not replace the other one.
   - Present it as a Markdown link whose **text is the URL itself**, and mention the
     app is also listed in the **Apps** tab (sidebar → Deployed Apps):

     > ✅ Deployed. Open in a new tab: **[https://&lt;host&gt;/apps/aramco-dashboard-2/](https://&lt;host&gt;/apps/aramco-dashboard-2/)**

## Managing deployed apps

Users can do all of this from the **Apps** tab, which also shows each app's workspace,
links back to the chat that deployed it, and shows its logs. A deploy from this chat is
linked automatically (opencode passes `OPENCODE_SESSION_ID` and `OPENCODE_PROJECT_DIR`
to your commands). From the shell:

```sh
apps list                          # registered apps + live status
apps logs <slug>                   # last 50 log lines
apps stop <slug>                   # stop it; stays stopped across restarts
apps start <slug>                  # start it again with its recorded command and port
apps set <slug> auto-restart on    # relaunch it automatically if it crashes
apps kill <slug>                   # stop and unregister (files are kept)
apps restore                       # relaunch registered apps that aren't running
```

## Notes

- Registry: `/all-workspaces/apps.json`. Logs: `apps logs <slug>`.
  Both live on the persistent volume, so registrations survive across sessions.
- Bind apps to **127.0.0.1** only — they must be reachable solely through opencode.
- After a **pod restart** the container runs `apps restore` automatically, so
  deployed apps come back up on their own (except ones stopped on purpose).
- Data apps (dashboards): fetch live data from a real public source where possible,
  show where the data came from and when it was fetched, and never present made-up
  numbers as real.
