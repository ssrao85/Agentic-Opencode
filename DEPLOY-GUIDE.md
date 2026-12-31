# Deploy-Apps: build and deploy guide (macOS and Linux)

This guide covers building the `pragyan-deploy-apps` branch into a Docker image, running it locally, pushing it to quay.io, and deploying it on OpenShift.

- **Repo:** https://github.com/ssrao85/Agentic-Opencode, branch **`pragyan-deploy-apps`**
- **Output:** a `linux/amd64` image that runs on OpenShift
- **Time:** about 10 minutes for the binaries, plus image build time (fast on Linux x86_64, 30–60 minutes the first time on a Mac)

Every step is marked **🍎 macOS**, **🐧 Linux**, or **both**.

---

## Step 1: Install the prerequisites

| Tool | Version | Why |
|---|---|---|
| git | any | clone the code |
| Bun | **1.3.14 exactly** | builds opencode (newer versions fail on the repo's patches) |
| Docker | Docker Desktop (Mac) or Docker Engine (Linux) | builds and runs the image |
| curl, python3 | any | testing |

### 🍎 macOS
```bash
xcode-select --install                     # Command Line Tools (skip if already installed)
brew install git                           # if needed
curl -fsSL https://bun.sh/install | bash -s "bun-v1.3.14"
# Install Docker Desktop from https://www.docker.com/products/docker-desktop/ and start it
```

### 🐧 Linux (Ubuntu/Debian; use dnf/yum on RHEL)
```bash
sudo apt-get update && sudo apt-get install -y git curl unzip python3 build-essential
curl -fsSL https://bun.sh/install | bash -s "bun-v1.3.14"
source ~/.bashrc                           # puts bun on PATH

# Docker Engine
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER              # use docker without sudo
newgrp docker                              # or log out and back in
```

### Check (both)
```bash
git --version
bunx bun@1.3.14 --version                  # 1.3.14
docker version                             # shows both Client and Server
```

> Prefixing commands with `bunx bun@1.3.14` guarantees the right Bun version, even if another version is installed.

---

## Step 2: Get the code (both)

```bash
git clone -b pragyan-deploy-apps https://github.com/ssrao85/Agentic-Opencode.git
cd Agentic-Opencode
git log --oneline -3                       # includes 4ea3fc7 feat: deployed apps in the opencode UI ...
```

If you already have a clone:
```bash
git fetch origin pragyan-deploy-apps
git checkout -B pragyan-deploy-apps origin/pragyan-deploy-apps
```

---

## Step 3: Install dependencies

### 🍎 macOS
Newer Command Line Tools SDKs can break native module linking (`tapi error ... unknown architecture`). Point the build at an SDK that links. Keep this variable set for steps 3 and 4.
```bash
ls /Library/Developer/CommandLineTools/SDKs/           # see which SDKs you have
export SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk
bunx bun@1.3.14 install --frozen-lockfile
```

### 🐧 Linux
```bash
bunx bun@1.3.14 install --frozen-lockfile
```

---

## Step 4: Build the opencode binaries (both, about 10 minutes)

This builds the binaries for every platform into `packages/opencode/dist/` and embeds the web UI. The Docker image needs `dist/opencode-linux-x64-baseline-musl`, so run the full build (not `--single`) on both macOS and Linux.

```bash
cd packages/opencode
bunx bun@1.3.14 ./script/build.ts          # on Mac, keep SDKROOT exported from step 3
cd ../..
ls packages/opencode/dist/opencode-linux-x64-baseline-musl/bin/opencode   # must exist
```

> Repeat this step whenever TypeScript code changes. If you only changed `container/apps`, `entrypoint.sh` or the skills, skip it and go straight to step 5.

---

## Step 5: Build the Docker image (both)

```bash
REV=$(git rev-parse --short HEAD)

docker build --pull --no-cache --platform linux/amd64 \
  -f packages/opencode/Dockerfile \
  --build-arg REVISION="$REV" \
  -t opencode-local:deploy-apps \
  -t opencode-local:$REV \
  packages/opencode
```

| | 🍎 macOS (Apple Silicon) | 🐧 Linux x86_64 | 🐧 Linux arm64 |
|---|---|---|---|
| Build speed | slow (emulation), 30–60 min the first time | fast (native) | slow (emulation) |
| Extra setup | none, Docker Desktop includes emulation | none | `docker run --privileged --rm tonistiigi/binfmt --install amd64` once |

Always use `--platform linux/amd64`, because OpenShift nodes are x86_64. If a step fails on a network error, such as a pip or npm download, run the same command again; finished layers are cached.

Check the image:
```bash
docker image inspect opencode-local:deploy-apps \
  --format '{{.Architecture}} {{index .Config.Labels "org.opencontainers.image.revision"}}'
# amd64 <commit you built, from: git rev-parse --short HEAD>
```

---

## Step 6: Prepare local folders and config

The container keeps its data in folders on your machine, so nothing is lost when the container is recreated.

### Create the folders (both)
```bash
H=$HOME/opencode-test                      # 🍎 e.g. /Users/<you>/opencode-test   🐧 /home/<you>/opencode-test
mkdir -p $H/all-workspaces $H/.local/share/opencode $H/.config/opencode $H/global-skills
```

### 🐧 Linux only: give the container user write access
The container runs as user `1001`, group `0`, the same way OpenShift runs it. On Linux, bind-mounted folders keep their host permissions, so allow that user to write to them:
```bash
sudo chown -R 1001:0 $H
sudo chmod -R g+rwX $H
```
(Docker Desktop on Mac handles this automatically, so Mac users skip this.)

### Config file (both): `$H/.config/opencode/opencode.jsonc`
```bash
cat > $H/.config/opencode/opencode.jsonc <<'EOF'
{
  "$schema": "https://opencode.ai/config.json",
  // OPENCODE_CONFIG_ONLY turns off automatic skill folders, so list them here.
  // /.agents/skills holds the built-in deploy-app skill.
  "skills": { "paths": ["/.agents/skills", "/.config/opencode/skills"] },
  "model": "openrouter/deepseek/deepseek-v4.1-flash-1017",
  "small_model": "openrouter/deepseek/deepseek-v4.1-flash-1017",
  "provider": {
    "openrouter": {
      "npm": "@openrouter/ai-sdk-provider",
      "models": {
        "deepseek/deepseek-v4.1-flash-1017": {
          "name": "DeepSeek V4.1 Flash",
          "reasoning": true,
          "tool_call": true,
          "limit": { "context": 1000000, "output": 16384 }
        }
      }
    }
  }
}
EOF
```

### API key (both): `$H/.local/share/opencode/auth.json`
Replace `sk-or-v1-...` with your OpenRouter key. **Never commit this file.**
```bash
cat > $H/.local/share/opencode/auth.json <<'EOF'
{ "openrouter": { "type": "api", "key": "sk-or-v1-..." } }
EOF
chmod 600 $H/.local/share/opencode/auth.json
```
🐧 On Linux, re-run `sudo chown -R 1001:0 $H` after creating these files.

---

## Step 7: Run the container (both)

This uses the same flags as `packages/command.md` on `main`, with the login set to `opencode` / `<password>`.

```bash
H=$HOME/opencode-test
docker rm -f opencode 2>/dev/null

docker run --rm -d --name opencode \
  --platform linux/amd64 \
  --add-host=host.docker.internal:host-gateway \
  --user 1001:0 \
  -p 3000:3000 \
  -e OPENCODE_DB="opencode.db" \
  -e OPENCODE_SERVER_PASSWORD="<password>" \
  -e OPENCODE_APPS_BASE_URL="http://localhost:3000" \
  -e OPENCODE_WORKSPACE_ROOT="/all-workspaces" \
  -e STORAGE_REFRESH_INTERVAL_MS="60000" \
  -e STORAGE_STAT_TIMEOUT_MS="5000" \
  -e STORAGE_WARNING_PERCENT="20" \
  -e STORAGE_CRITICAL_PERCENT="10" \
  -e OPENCODE_APPS_AUTO_RESTORE="true" \
  -e OPENCODE_SERVER_MODE="serve" \
  -e GLOBAL_SKILLS_DIRETORY_SOURCE="/global-skills" \
  -e GLOBAL_SKILLS_DIRETORY_DESTINATION="/.config/opencode/skills" \
  -e OPENCODE_PRINT_LOGS="1" \
  -e OPENCODE_LOG_LEVEL="INFO" \
  -e OPENCODE_DISABLE_AUTOUPDATE=1 \
  -e OPENCODE_DISABLE_MODELS_FETCH=1 \
  -e OPENCODE_DISABLE_SHARE=1 \
  -e OPENCODE_MAX_FILE_UPLOAD_BYTES=68157440 \
  -e OPENCODE_MAX_IMAGES=3 \
  -e OPENCODE_MAX_IMAGE_BYTES=100MiB \
  -e OPENCODE_CONFIG_ONLY=/.config/opencode/opencode.jsonc \
  -v $H/all-workspaces:/all-workspaces \
  -v $H/.local:/.local \
  -v $H/.config:/.config \
  -v $H/global-skills:/global-skills \
  opencode-local:deploy-apps web --hostname 0.0.0.0 --port 3000
```

Notes:
- **`OPENCODE_APPS_AUTO_RESTORE="true"`** relaunches deployed apps whenever the container starts. With `"false"`, as in `command.md`, apps come up stopped and you start them from the Apps tab.
- **Live logs:** to watch logs in the terminal, use `--rm -it` instead of `--rm -d`. Ctrl+C then stops the container.
- **Debug logging:** for more detail, set `OPENCODE_LOG_LEVEL="DEBUG"` and add `-e OPENCODE_CLUSTER_DEBUG="1"`.
- **🐧 Linux remote server:** replace `localhost` in `OPENCODE_APPS_BASE_URL` with the server's hostname or IP, for example `http://10.0.0.5:3000`.

---

## Step 8: Verify (both)

```bash
# 1. Container is running, with tini as PID 1 and the app watchdog
docker ps --filter name=opencode
docker exec opencode ps -o pid,args | grep -E 'tini|supervise'

# 2. UI and API answer (401 without login, 200 with)
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3000/
curl -s -o /dev/null -w '%{http_code}\n' -u opencode:<password> http://localhost:3000/
curl -s -u opencode:<password> http://localhost:3000/deployed-app

# 3. deploy-app skill is loaded
docker exec opencode sh -c 'cd /all-workspaces && opencode debug skill' | grep deploy-app

# 4. Deploy a test app and open it
docker exec opencode sh -c 'mkdir -p /all-workspaces/test/hello && cd /all-workspaces/test/hello \
  && echo "<h1>It works</h1>" > index.html && apps deploy hello'
curl -s -u opencode:<password> http://localhost:3000/apps/hello/      # <h1>It works</h1>

# 5. Clean up the test app
docker exec opencode sh -c 'apps rm hello && rm -rf /all-workspaces/test'
```

**In the browser:**
1. Open http://localhost:3000 and log in as `opencode` / `<password>`.
2. Open a project and click **Deployed Apps** in the left sidebar. The **Apps** tab opens in the right panel.
3. Ask the agent: *"create a dictionary app using fullstack with react"*. When it finishes it replies with `/apps/dictionary/`, and the app appears in the Apps tab.

---

## Step 9: Push the image to quay.io (both)

```bash
REV=$(git rev-parse --short HEAD)
TAG=quay.io/pragyan-redhat/opencode:v1.17.8-0.0.12-deploy-apps     # choose the next version

docker login quay.io -u 'pragyan-redhat+srinirobot'               # asks for the robot password
docker tag opencode-local:$REV $TAG
docker push $TAG
```

Check it:
```bash
docker manifest inspect $TAG | grep -m1 architecture               # "amd64"
```

---

## Step 10: Deploy on OpenShift

Run these commands from macOS or Linux with the `oc` CLI installed and logged in (`oc login ...`).

```bash
NS=<your-project>
DEP=<opencode-deployment>
CTR=<container-name>

# 1. One replica, Recreate strategy (apps run inside the pod; the registry is on the PVC)
oc -n $NS patch deployment/$DEP -p '{"spec":{"replicas":1,"strategy":{"type":"Recreate","rollingUpdate":null}}}'

# 2. Environment variables
oc -n $NS set env deployment/$DEP \
  OPENCODE_APPS_BASE_URL=https://<your-route-host> \
  OPENCODE_WORKSPACE_ROOT=/all-workspaces \
  OPENCODE_APPS_AUTO_RESTORE=true \
  OPENCODE_CONFIG_ONLY=/.config/opencode/opencode.jsonc

# 3. Password from a Secret (not plain text in the YAML)
oc -n $NS create secret generic opencode-login --from-literal=OPENCODE_SERVER_PASSWORD='<password>'
oc -n $NS set env deployment/$DEP --from=secret/opencode-login

# 4. Roll out the new image
oc -n $NS set image deployment/$DEP $CTR=quay.io/pragyan-redhat/opencode:v1.17.8-0.0.12-deploy-apps
oc -n $NS rollout status deployment/$DEP

# 5. Verify
oc -n $NS logs deployment/$DEP | tail -20
oc -n $NS exec deploy/$DEP -- apps list
oc -n $NS exec deploy/$DEP -- ps -o pid,args | grep -E 'tini|supervise'
```

**Checklist:**
- **Storage:** the PVC is mounted at `/all-workspaces`; it holds the projects, `apps.json` and app logs.
- **Config:** `opencode.jsonc` comes from a ConfigMap mounted at `/.config/opencode/` and includes `skills.paths`.
- **API keys:** `auth.json` comes from a Secret mounted at `/.local/share/opencode/auth.json`, or lives on a persistent volume at that path.
- **Entrypoint:** don't override `command:` in the deployment, so tini, restore and the watchdog run.
- **Route:** the route points to port 3000.

**Roll back:**
```bash
oc -n $NS rollout undo deployment/$DEP
```

---

## Day-to-day commands (both)

| Task | Command |
|---|---|
| Logs | `docker logs -f opencode` |
| Shell inside | `docker exec -it opencode sh` |
| List apps | `docker exec opencode apps ls` |
| Start all apps | `docker exec opencode apps restore` |
| App logs | `docker exec opencode apps logs <name>` |
| Restart | `docker restart opencode` (only without `--rm`; with `--rm`, run the `docker run` again) |
| Stop | `docker stop opencode` |
| Update to new code | `git pull`, then steps 4, 5 and 7 |

---

## Troubleshooting

| Problem | Where | Fix |
|---|---|---|
| `bun install` fails on patches | both | Use `bunx bun@1.3.14` exactly |
| `tapi error ... unknown architecture` | 🍎 | `export SDKROOT=/Library/Developer/CommandLineTools/SDKs/<older SDK>` |
| `permission denied` while connecting to the Docker socket | 🐧 | `sudo usermod -aG docker $USER && newgrp docker` |
| `EACCES` / `permission denied` on `/all-workspaces` or `/.local` | 🐧 | `sudo chown -R 1001:0 $H && sudo chmod -R g+rwX $H` |
| `exec format error` | 🐧 arm64 | `docker run --privileged --rm tonistiigi/binfmt --install amd64` |
| `COPY dist/opencode-linux-x64-baseline-musl ... not found` | both | Step 4 wasn't run, or used `--single`; run the full build |
| Network timeout during `docker build` | both | Run the build again (layers are cached) |
| Browser keeps asking for a login | both | User `opencode`, password `OPENCODE_SERVER_PASSWORD` (`<password>`) |
| Apps show **stopped** after restart | both | Set `OPENCODE_APPS_AUTO_RESTORE=true`, or `docker exec opencode apps restore` |
| `/apps/<name>/` returns 500 or 502 | both | The app is stopped or crashed: `apps logs <name>`, then Start in the Apps tab |
| Agent gives `localhost:5173` links | both | The skill isn't loaded: check `skills.paths` in `opencode.jsonc` (step 6) |
| Chat reply stays empty | both | Check the API key or credits: `docker logs opencode 2>&1 \| grep -i error` |
| "Open chat" link finds no chat | both | Apps deployed under a different `OPENCODE_DB`; keep one DB name |
| Port 3000 already in use | both | `docker rm -f opencode`, or map another port: `-p 3001:3000` (and update `OPENCODE_APPS_BASE_URL`) |
