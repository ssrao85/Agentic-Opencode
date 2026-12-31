# Important commands: Deploy-Apps

- **Code:** https://github.com/ssrao85/Agentic-Opencode, branch `pragyan-deploy-apps` (feature commit `4ea3fc7`)
- **Image:** `quay.io/pragyan-redhat/opencode:v1.17.8-0.0.12-deploy-apps` (linux/amd64)
- **Login (UI/API):** user `opencode`, password `<password>`

Run all commands from the repo root (`Agentic-Opencode/`) unless noted. Never put real passwords or API keys in this file.

---

## 1. Get the code

```bash
git clone -b pragyan-deploy-apps https://github.com/ssrao85/Agentic-Opencode.git
cd Agentic-Opencode

# Already cloned:
git fetch origin pragyan-deploy-apps && git checkout -B pragyan-deploy-apps origin/pragyan-deploy-apps
git log --oneline -1
```

---

## 2. Install dependencies

```bash
# macOS only (fixes "tapi error ... unknown architecture")
export SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk

bunx bun@1.3.14 install --frozen-lockfile
```

---

## 3. Build the opencode binaries (about 10 minutes; needed when TypeScript changes)

```bash
cd packages/opencode
bunx bun@1.3.14 ./script/build.ts          # on macOS keep SDKROOT exported
cd ../..
ls packages/opencode/dist/opencode-linux-x64-baseline-musl/bin/opencode
```

---

## 4. Docker build

```bash
REV=$(git rev-parse --short HEAD)

docker build --pull --no-cache --platform linux/amd64 \
  -f packages/opencode/Dockerfile \
  --build-arg REVISION="$REV" \
  -t opencode-local:$REV \
  -t opencode-local:deploy-apps \
  packages/opencode

# Check architecture and commit label
docker image inspect opencode-local:$REV \
  --format '{{.Architecture}} {{index .Config.Labels "org.opencontainers.image.revision"}}'
```

**If the build fails on a network error,** retry it automatically:
```bash
for i in 1 2 3; do docker build --pull --no-cache --platform linux/amd64 -f packages/opencode/Dockerfile \
  --build-arg REVISION="$REV" -t opencode-local:$REV packages/opencode && break; done
```

---

## 5. Docker run

### 5a. Pragyan style (the flags from `packages/command.md`), with login `<password>`
```bash
H=$HOME/opencode-test        # macOS: /Users/<you>/opencode-test   Linux: /home/<you>/opencode-test
docker rm -f opencode 2>/dev/null

docker run --rm -d --name opencode \
  --add-host=host.docker.internal:host-gateway \
  --user 1001:0 \
  -p 3000:3000 \
  -e OPENCODE_DB="opencode-feature-Auto-worksapce-path.db" \
  -e OPENCODE_SERVER_PASSWORD="<password>" \
  -e OPENCODE_APPS_BASE_URL="http://localhost:3000" \
  -e OPENCODE_WORKSPACE_ROOT="/all-workspaces" \
  -e STORAGE_REFRESH_INTERVAL_MS="60000" \
  -e STORAGE_STAT_TIMEOUT_MS="5000" \
  -e STORAGE_WARNING_PERCENT="20" \
  -e STORAGE_CRITICAL_PERCENT="10" \
  -e OPENCODE_APPS_AUTO_RESTORE="false" \
  -e OPENCODE_SERVER_MODE="serve" \
  -e GLOBAL_SKILLS_DIRETORY_SOURCE="/global-skills" \
  -e GLOBAL_SKILLS_DIRETORY_DESTINATION="/.config/opencode/skills" \
  -e OPENCODE_PRINT_LOGS="1" \
  -e OPENCODE_LOG_LEVEL="DEBUG" \
  -e OPENCODE_CLUSTER_DEBUG="1" \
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

### 5b. Recommended for local use: apps auto-start, survives Docker restarts, local-only port
```bash
H=$HOME/opencode-test
docker rm -f opencode 2>/dev/null

docker run -d --name opencode \
  --restart unless-stopped \
  --platform linux/amd64 \
  --add-host=host.docker.internal:host-gateway \
  --user 1001:0 \
  -p 127.0.0.1:3000:3000 \
  -v $H/.config:/.config \
  -v $H/.local:/.local \
  -v $H/.cache:/.cache \
  -v $H/global-skills:/global-skills \
  -v $H/all-workspaces:/all-workspaces \
  -e OPENCODE_SERVER_MODE=serve \
  -e OPENCODE_SERVER_PASSWORD="<password>" \
  -e OPENCODE_CONFIG_ONLY=/.config/opencode/opencode.jsonc \
  -e OPENCODE_WORKSPACE_ROOT=/all-workspaces \
  -e OPENCODE_APPS_BASE_URL=http://localhost:3000 \
  -e OPENCODE_APPS_AUTO_RESTORE=true \
  -e OPENCODE_DB=opencode.db \
  -e GLOBAL_SKILLS_DIRETORY_SOURCE=/global-skills \
  -e GLOBAL_SKILLS_DIRETORY_DESTINATION=/.config/opencode/skills \
  -e OPENCODE_DISABLE_SHARE=1 \
  -e OPENCODE_DISABLE_EXTERNAL_SKILLS=1 \
  -e OPENCODE_DISABLE_DEFAULT_PLUGINS=1 \
  -e OPENCODE_PURE=1 \
  -e OPENCODE_DISABLE_MODELS_FETCH=1 \
  -e OPENCODE_DISABLE_AUTOUPDATE=1 \
  -e OPENCODE_DISABLE_LSP_DOWNLOAD=1 \
  opencode-local:deploy-apps
```

### 5c. Run the quay.io image instead of a local build
In 5a or 5b, replace the image name with:
```
quay.io/pragyan-redhat/opencode:v1.17.8-0.0.12-deploy-apps
```

### Linux only: folder permissions for user 1001
```bash
sudo chown -R 1001:0 $HOME/opencode-test && sudo chmod -R g+rwX $HOME/opencode-test
```

Open http://localhost:3000 and log in as `opencode` / `<password>`.

---

## 6. Container management

```bash
docker ps --filter name=opencode                                  # running?
docker logs -f opencode                                           # live logs
docker logs opencode 2>&1 | grep -i error                         # errors only
docker exec -it opencode sh                                       # shell inside
docker restart opencode                                           # restart (not with --rm)
docker stop opencode                                              # stop
docker rm -f opencode                                             # remove
docker inspect opencode --format '{{.Config.Image}}'              # which image is running
docker exec opencode ps -o pid,args | grep -E 'tini|supervise'    # tini + watchdog running
```

---

## 7. Deployed apps: `apps` CLI (inside the container)

```bash
docker exec opencode apps ls                         # list apps
docker exec opencode apps logs <name> 50             # last 50 log lines
docker exec opencode apps start <name>               # start
docker exec opencode apps stop <name>                # stop (stays stopped after restart)
docker exec opencode apps set <name> auto-restart on # restart automatically if it crashes
docker exec opencode apps restore                    # start all apps not stopped on purpose
docker exec opencode apps slug <name>                # show the URL name an app would get
docker exec opencode apps kill <name>                # stop and remove
docker exec opencode apps rm <name>                  # remove from list

# Deploy a quick test app
docker exec opencode sh -c 'mkdir -p /all-workspaces/test/hello && cd /all-workspaces/test/hello \
  && echo "<h1>It works</h1>" > index.html && apps deploy hello'
curl -u opencode:<password> http://localhost:3000/apps/hello/
docker exec opencode sh -c 'apps kill hello; rm -rf /all-workspaces/test'
```

---

## 8. Deployed apps: REST API (what the Apps tab and the front-end use)

```bash
U=opencode:<password>; B=http://localhost:3000

curl -u $U $B/deployed-app                                  # list (JSON array)
curl -u $U -X POST $B/deployed-app/<name>/start             # start
curl -u $U -X POST $B/deployed-app/<name>/stop              # stop
curl -u $U $B/deployed-app/<name>/logs                      # logs {name, lines}
curl -u $U -X PATCH $B/deployed-app/<name> \
  -H 'Content-Type: application/json' -d '{"autoRestart":true}'   # auto-restart on/off
curl -u $U -X DELETE $B/deployed-app/<name>                 # remove

curl -u $U $B/doc                                           # OpenAPI docs
```

---

## 9. Checks after start

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3000/                        # 401 (login needed)
curl -s -o /dev/null -w '%{http_code}\n' -u opencode:<password> http://localhost:3000/  # 200
docker exec opencode sh -c 'cd /all-workspaces && opencode debug skill' | grep deploy-app   # skill loaded
docker exec opencode opencode --version
```

---

## 10. quay.io: login, tag, push, verify

```bash
# Login (asks for the robot password; do not type it into files)
docker login quay.io -u 'pragyan-redhat+srinirobot'

# Tag and push
REV=$(git rev-parse --short HEAD)
TAG=quay.io/pragyan-redhat/opencode:v1.17.8-0.0.12-deploy-apps
docker tag opencode-local:$REV $TAG
docker push $TAG

# Verify it exists on quay, with its architecture
docker manifest inspect $TAG | grep -m1 architecture        # "amd64"

# Pull it back
docker pull --platform linux/amd64 $TAG

# Image size: on disk after pull (uncompressed, about 6.2 GB)
docker image inspect $TAG --format '{{.Size}}' | awk '{printf "%.2f GB\n",$1/1e9}'

# Logout
docker logout quay.io
```

**Image size:** about **1.64 GB** to download (compressed, 23 layers) and about **6.22 GB** on disk.

List the tags on quay. This reads the password from an environment variable, so it doesn't end up in the file:
```bash
read -rs QUAY_PASS                                         # paste the robot password, press Enter
TOKEN=$(curl -s -u "pragyan-redhat+srinirobot:$QUAY_PASS" \
  "https://quay.io/v2/auth?service=quay.io&scope=repository:pragyan-redhat/opencode:pull" \
  | python3 -c 'import json,sys;print(json.load(sys.stdin)["token"])')
curl -s -H "Authorization: Bearer $TOKEN" https://quay.io/v2/pragyan-redhat/opencode/tags/list | python3 -m json.tool
unset QUAY_PASS TOKEN
```

---

## 11. OpenShift

```bash
NS=<project>; DEP=<deployment>; CTR=<container>

oc login <cluster-url>
oc project $NS

# One replica, Recreate strategy (apps run inside the pod)
oc patch deployment/$DEP -p '{"spec":{"replicas":1,"strategy":{"type":"Recreate","rollingUpdate":null}}}'

# Secrets and config
oc create secret generic opencode-login --from-literal=OPENCODE_SERVER_PASSWORD='<password>'
oc create secret generic opencode-auth  --from-file=auth.json=./auth.json
oc create configmap opencode-config     --from-file=opencode.jsonc=./opencode.jsonc

# Env vars
oc set env deployment/$DEP --from=secret/opencode-login
oc set env deployment/$DEP \
  OPENCODE_APPS_BASE_URL=https://<route-host> \
  OPENCODE_WORKSPACE_ROOT=/all-workspaces \
  OPENCODE_APPS_AUTO_RESTORE=true \
  OPENCODE_CONFIG_ONLY=/.config/opencode/opencode.jsonc

# Roll out the new image
oc set image deployment/$DEP $CTR=quay.io/pragyan-redhat/opencode:v1.17.8-0.0.12-deploy-apps
oc rollout status deployment/$DEP

# Expose (first time only)
oc expose deployment $DEP --port=3000
oc create route edge $DEP --service=$DEP
oc get route $DEP

# Check
oc get pods
oc logs deployment/$DEP | tail -30
oc exec deploy/$DEP -- apps list
oc exec deploy/$DEP -- ps -o pid,args | grep -E 'tini|supervise'

# Roll back
oc rollout undo deployment/$DEP
```

---

## 12. Git (how the branch was pushed)

```bash
# Remotes: origin = github.com/ssrao85/Agentic-Opencode, pragyan = github.com/PragyanBhatt/opencode
git remote -v

# Branch from Pragyan main
git fetch pragyan main
git checkout -b pragyan-deploy-apps pragyan/main

# Push to origin
# If a large push fails with HTTP 401, retry with: git -c http.postBuffer=157286400 push origin pragyan-deploy-apps
git push origin pragyan-deploy-apps

# Check
git ls-remote origin refs/heads/pragyan-deploy-apps
```

---

## 13. Tests and typecheck (run from the package folders, not the repo root)

```bash
cd packages/opencode
bunx bun@1.3.14 typecheck
bunx bun@1.3.14 test test/deployed-app test/tool/shell.test.ts

cd ../app
bunx bun@1.3.14 typecheck
bunx bun@1.3.14 test src/pages/session/helpers.test.ts
```

Regenerate the SDK after API changes:
```bash
./packages/sdk/js/script/build.ts
```
