import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { and, desc, eq, sql } from "drizzle-orm"
import { Database } from "@opencode-ai/core/database/database"
import { ProjectDirectoryTable, ProjectTable } from "@opencode-ai/core/project/sql"
import { ManagedWorkspaceTable } from "@opencode-ai/core/project/managed-workspace.sql"
import { ProjectDirectories } from "@opencode-ai/core/project/directories"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { WorkspaceTable } from "@opencode-ai/core/control-plane/workspace.sql"
import { Flag } from "@opencode-ai/core/flag/flag"
import { GlobalBus } from "@/bus/global"
import { which } from "@opencode-ai/core/util/which"
import { Command } from "@/command"
import { InstanceState } from "@/effect/instance-state"
import { Cause, Effect, Layer, Scope, Context, Stream, Types, Schema } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import { isSqlError } from "effect/unstable/sql/SqlError"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { AppProcess } from "@opencode-ai/core/process"
import { ProjectV2 } from "@opencode-ai/core/project"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { AbsolutePath, NonNegativeInt, optionalOmitUndefined } from "@opencode-ai/core/schema"
import { serviceUse } from "@opencode-ai/core/effect/service-use"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { EventV2 } from "@opencode-ai/core/event"
import path from "path"
import { statfs } from "node:fs/promises"

const ProjectVcs = Schema.Literal("git")
const ManagedStorageState = Schema.Union([
  Schema.Literal("healthy"),
  Schema.Literal("warning"),
  Schema.Literal("critical"),
])

const ProjectIcon = Schema.Struct({
  url: optionalOmitUndefined(Schema.String),
  override: optionalOmitUndefined(Schema.String),
  color: optionalOmitUndefined(Schema.String),
})

const ProjectCommands = Schema.Struct({
  start: optionalOmitUndefined(
    Schema.String.annotate({ description: "Startup script to run when creating a new workspace (worktree)" }),
  ),
})

const ProjectTime = Schema.Struct({
  created: NonNegativeInt,
  updated: NonNegativeInt,
  initialized: optionalOmitUndefined(NonNegativeInt),
})

export const ManagedWorkspace = Schema.Struct({
  id: Schema.String,
  directory: Schema.String,
  name: optionalOmitUndefined(Schema.String),
  time: Schema.Struct({
    created: NonNegativeInt,
    updated: NonNegativeInt,
  }),
}).annotate({ identifier: "ManagedWorkspace" })
export type ManagedWorkspace = Schema.Schema.Type<typeof ManagedWorkspace>

export const ManagedWorkspaceRoot = Schema.Struct({
  directory: Schema.String,
}).annotate({ identifier: "ManagedWorkspaceRoot" })
export type ManagedWorkspaceRoot = Schema.Schema.Type<typeof ManagedWorkspaceRoot>

export const ManagedStorage = Schema.Struct({
  total: NonNegativeInt,
  used: NonNegativeInt,
  available: NonNegativeInt,
  remaining: NonNegativeInt,
  usedPercent: Schema.Finite,
  remainingPercent: Schema.Finite,
  state: ManagedStorageState,
  updatedAt: NonNegativeInt,
  refreshIntervalMs: NonNegativeInt,
}).annotate({ identifier: "ManagedStorage" })
export type ManagedStorage = Types.DeepMutable<Schema.Schema.Type<typeof ManagedStorage>>

export const Info = Schema.Struct({
  id: ProjectV2.ID,
  worktree: Schema.String,
  vcs: optionalOmitUndefined(ProjectVcs),
  name: optionalOmitUndefined(Schema.String),
  icon: optionalOmitUndefined(ProjectIcon),
  commands: optionalOmitUndefined(ProjectCommands),
  time: ProjectTime,
  sandboxes: Schema.Array(Schema.String),
}).annotate({ identifier: "Project" })
export type Info = Types.DeepMutable<Schema.Schema.Type<typeof Info>>

export const Event = {
  Updated: EventV2.define({ type: "project.updated", schema: Info.fields }),
}

export const ManagedWorkspaceEvent = {
  Created: EventV2.define({ type: "managed.workspace.created", schema: ManagedWorkspace.fields }),
  Updated: EventV2.define({ type: "managed.workspace.updated", schema: ManagedWorkspace.fields }),
  Deleted: EventV2.define({ type: "managed.workspace.deleted", schema: ManagedWorkspace.fields }),
}

type Row = typeof ProjectTable.$inferSelect
type ManagedWorkspaceRow = typeof ManagedWorkspaceTable.$inferSelect

export function fromRow(row: Row): Info {
  const icon =
    row.icon_url || row.icon_url_override || row.icon_color
      ? {
          url: row.icon_url ?? undefined,
          override: row.icon_url_override ?? undefined,
          color: row.icon_color ?? undefined,
        }
      : undefined
  return {
    id: row.id,
    worktree: row.worktree,
    vcs: row.vcs ? Schema.decodeUnknownSync(ProjectVcs)(row.vcs) : undefined,
    name: row.name ?? undefined,
    icon,
    time: {
      created: row.time_created,
      updated: row.time_updated,
      initialized: row.time_initialized ?? undefined,
    },
    sandboxes: row.sandboxes,
    commands: row.commands ?? undefined,
  }
}

function managedWorkspaceFromRow(row: ManagedWorkspaceRow): ManagedWorkspace {
  return {
    id: row.id,
    directory: row.directory,
    name: row.name ?? undefined,
    time: {
      created: row.time_created,
      updated: row.time_updated,
    },
  }
}

const MANAGED_WORKSPACE_NAME_MAX_LENGTH = 80

function managedWorkspaceNameKey(value: string) {
  return value.normalize("NFKC").trim().toLowerCase()
}

function parseManagedWorkspaceName(
  value: string,
):
  | { name: string; key: string; error?: never }
  | { name?: never; key?: never; error: ManagedWorkspaceNameInvalidError } {
  const name = value.normalize("NFKC").trim()
  if (!name) return { error: new ManagedWorkspaceNameInvalidError({ reason: "empty" }) }
  if ([...name].length > MANAGED_WORKSPACE_NAME_MAX_LENGTH) {
    return { error: new ManagedWorkspaceNameInvalidError({ reason: "too_long" }) }
  }
  if (/[\u0000-\u001f\u007f]/u.test(name)) {
    return { error: new ManagedWorkspaceNameInvalidError({ reason: "control_character" }) }
  }
  return { name, key: managedWorkspaceNameKey(name) }
}

function isUniqueViolation(error: { cause: unknown }) {
  const cause = Cause.isCause(error.cause) ? Cause.squash(error.cause) : error.cause
  return isSqlError(cause) && cause.reason._tag === "UniqueViolation"
}

export const UpdateInput = Schema.Struct({
  projectID: ProjectV2.ID,
  name: Schema.optional(Schema.String),
  icon: Schema.optional(ProjectIcon),
  commands: Schema.optional(ProjectCommands),
})
export type UpdateInput = Types.DeepMutable<Schema.Schema.Type<typeof UpdateInput>>

export const UpdatePayload = Schema.Struct({
  name: Schema.optional(Schema.String),
  icon: Schema.optional(ProjectIcon),
  commands: Schema.optional(ProjectCommands),
}).annotate({ identifier: "ProjectUpdateInput" })
export type UpdatePayload = Types.DeepMutable<Schema.Schema.Type<typeof UpdatePayload>>

export class NotFoundError extends Schema.TaggedErrorClass<NotFoundError>()("Project.NotFoundError", {
  projectID: ProjectV2.ID,
}) {}

export class ManagedWorkspaceNotFoundError extends Schema.TaggedErrorClass<ManagedWorkspaceNotFoundError>()(
  "Project.ManagedWorkspaceNotFoundError",
  {
    workspaceID: Schema.String,
  },
) {}

export class ManagedWorkspaceNameInvalidError extends Schema.TaggedErrorClass<ManagedWorkspaceNameInvalidError>()(
  "Project.ManagedWorkspaceNameInvalidError",
  {
    reason: Schema.Literals(["empty", "too_long", "control_character"]),
  },
) {}

export class ManagedWorkspaceNameConflictError extends Schema.TaggedErrorClass<ManagedWorkspaceNameConflictError>()(
  "Project.ManagedWorkspaceNameConflictError",
  {
    name: Schema.String,
  },
) {}

export class ManagedWorkspaceUnsafePathError extends Schema.TaggedErrorClass<ManagedWorkspaceUnsafePathError>()(
  "Project.ManagedWorkspaceUnsafePathError",
  {
    workspaceID: Schema.String,
    directory: Schema.String,
    root: Schema.String,
  },
) {}

// ---------------------------------------------------------------------------
// Effect service
// ---------------------------------------------------------------------------

export interface Interface {
  /**
   * Per-instance setup. Subscribes to the `/init` slash command for the
   * current instance and stamps the project's initialized timestamp when it
   * fires. Subscription lifetime is tied to the per-instance state scope.
   */
  readonly init: () => Effect.Effect<void>
  readonly fromDirectory: (directory: string) => Effect.Effect<{ project: Info; sandbox: string }>
  readonly discover: (input: Info) => Effect.Effect<void>
  readonly list: () => Effect.Effect<Info[]>
  readonly managedRoot: () => Effect.Effect<ManagedWorkspaceRoot>
  readonly managedStorage: () => Effect.Effect<ManagedStorage>
  readonly listManaged: () => Effect.Effect<ManagedWorkspace[]>
  readonly createManaged: (input: {
    name: string
  }) => Effect.Effect<ManagedWorkspace, ManagedWorkspaceNameInvalidError | ManagedWorkspaceNameConflictError>
  readonly getManaged: (workspaceID: string) => Effect.Effect<ManagedWorkspace | undefined>
  readonly updateManaged: (input: {
    workspaceID: string
    name: string
  }) => Effect.Effect<
    ManagedWorkspace,
    ManagedWorkspaceNotFoundError | ManagedWorkspaceNameInvalidError | ManagedWorkspaceNameConflictError
  >
  readonly deleteManaged: (
    workspaceID: string,
  ) => Effect.Effect<ManagedWorkspace, ManagedWorkspaceNotFoundError | ManagedWorkspaceUnsafePathError>
  readonly get: (id: ProjectV2.ID) => Effect.Effect<Info | undefined>
  readonly update: (input: UpdateInput) => Effect.Effect<Info, NotFoundError>
  readonly initGit: (input: { directory: string; project: Info }) => Effect.Effect<Info>
  readonly setInitialized: (id: ProjectV2.ID) => Effect.Effect<void>
  readonly sandboxes: (id: ProjectV2.ID) => Effect.Effect<string[]>
  readonly addSandbox: (id: ProjectV2.ID, directory: string) => Effect.Effect<void>
  readonly removeSandbox: (id: ProjectV2.ID, directory: string) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Project") {}

type GitResult = { code: number; text: string; stderr: string }
type ManagedStorageConfig = ReturnType<typeof managedStorageConfig>
type ManagedStorageCache = {
  key: string
  expiresAt: number
  value: ManagedStorage
}

function managedStorageConfig() {
  return {
    directory: FSUtil.resolve(Flag.WORKSPACE_PATH),
    refreshIntervalMs: Math.max(1, Flag.STORAGE_REFRESH_INTERVAL_MS),
    timeoutMs: Math.max(1, Flag.STORAGE_STAT_TIMEOUT_MS),
    warningPercent: Flag.STORAGE_WARNING_PERCENT,
    criticalPercent: Flag.STORAGE_CRITICAL_PERCENT,
  }
}

function managedStorageCacheKey(input: ManagedStorageConfig) {
  return [
    input.directory,
    input.refreshIntervalMs,
    input.timeoutMs,
    input.warningPercent,
    input.criticalPercent,
  ].join("\0")
}

function managedStorageCacheMs(input: ManagedStorageConfig) {
  return Math.max(250, Math.min(1_000, input.refreshIntervalMs))
}

function managedStorageState(remainingPercent: number, input: ManagedStorageConfig) {
  if (remainingPercent <= input.criticalPercent) return "critical" as const
  if (remainingPercent <= input.warningPercent) return "warning" as const
  return "healthy" as const
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const proc = yield* AppProcess.Service
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const projectV2 = yield* ProjectV2.Service
    const projectDirectories = yield* ProjectDirectories.Service
    const events = yield* EventV2Bridge.Service
    const flags = yield* RuntimeFlags.Service
    const { db } = yield* Database.Service
    let managedStorageCache: ManagedStorageCache | undefined

    const git = Effect.fnUntraced(
      function* (args: string[], opts?: { cwd?: string }) {
        const handle = yield* spawner.spawn(
          ChildProcess.make("git", args, { cwd: opts?.cwd, extendEnv: true, stdin: "ignore" }),
        )
        const [text, stderr] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
          { concurrency: 2 },
        )
        const code = yield* handle.exitCode
        return { code, text, stderr } satisfies GitResult
      },
      Effect.scoped,
      Effect.catch(() => Effect.succeed({ code: 1, text: "", stderr: "" } satisfies GitResult)),
    )

    const emitUpdated = (data: Info) =>
      Effect.sync(() =>
        GlobalBus.emit("event", {
          directory: "global",
          project: data.id,
          payload: { type: Event.Updated.type, properties: data },
        }),
      )

    const emitManagedCreated = (data: ManagedWorkspace) =>
      Effect.sync(() =>
        GlobalBus.emit("event", {
          directory: "global",
          payload: { type: ManagedWorkspaceEvent.Created.type, properties: data },
        }),
      )

    const emitManagedUpdated = (data: ManagedWorkspace) =>
      Effect.sync(() =>
        GlobalBus.emit("event", {
          directory: "global",
          payload: { type: ManagedWorkspaceEvent.Updated.type, properties: data },
        }),
      )

    const emitManagedDeleted = (data: ManagedWorkspace) =>
      Effect.sync(() =>
        GlobalBus.emit("event", {
          directory: "global",
          payload: { type: ManagedWorkspaceEvent.Deleted.type, properties: data },
        }),
      )

    const fakeVcs = Schema.decodeUnknownSync(Schema.optional(ProjectVcs))(Flag.OPENCODE_FAKE_VCS)

    const scope = yield* Scope.Scope

    const migrateProjectId = Effect.fn("Project.migrateProjectId")(function* (
      oldID: ProjectV2.ID | undefined,
      newID: ProjectV2.ID,
    ) {
      if (!oldID) return
      if (oldID === ProjectV2.ID.global) return
      if (oldID === newID) return

      yield* db
        .transaction(
          (d) =>
            Effect.gen(function* () {
              const oldProject = yield* d.select().from(ProjectTable).where(eq(ProjectTable.id, oldID)).get()
              const newProject = yield* d.select().from(ProjectTable).where(eq(ProjectTable.id, newID)).get()
              if (oldProject && !newProject) {
                yield* d
                  .insert(ProjectTable)
                  .values({
                    ...oldProject,
                    id: newID,
                    time_updated: Date.now(),
                  })
                  .run()
              }

              // Project directories may be shared across distinct
              // checkouts which have diverged. Clear the directory
              // list and rely on it being re-populated to ensure
              // accuracy
              yield* d.delete(ProjectDirectoryTable).where(eq(ProjectDirectoryTable.project_id, oldID)).run()

              yield* d
                .update(SessionTable)
                .set({ project_id: newID, time_updated: sql`${SessionTable.time_updated}` })
                .where(eq(SessionTable.project_id, oldID))
                .run()
              yield* d
                .update(WorkspaceTable)
                .set({ project_id: newID })
                .where(eq(WorkspaceTable.project_id, oldID))
                .run()

              if (oldProject) yield* d.delete(ProjectTable).where(eq(ProjectTable.id, oldID)).run()
            }),
          { behavior: "immediate" },
        )
        .pipe(Effect.orDie)
    })

    const saveProjectDirectory = Effect.fn("Project.saveProjectDirectory")(function* (input: {
      projectID: ProjectV2.ID
      directory: string
    }) {
      if (input.projectID === ProjectV2.ID.global) return
      const opened = AbsolutePath.make(FSUtil.resolve(input.directory))
      yield* projectDirectories
        .create({
          directory: opened,
          projectID: input.projectID,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("project directory persistence failed", { projectID: input.projectID, cause }),
          ),
        )
    })

    const fromDirectory = Effect.fn("Project.fromDirectory")(function* (directory: string) {
      yield* Effect.logInfo("fromDirectory", { directory })

      const data = yield* projectV2.resolve(AbsolutePath.make(directory))
      const worktree = data.id === ProjectV2.ID.make("global") && !data.vcs ? "/" : data.directory

      // Phase 2: upsert
      const projectID = ProjectV2.ID.make(data.id)
      yield* migrateProjectId(data.previous ? ProjectV2.ID.make(data.previous) : undefined, projectID)
      const row = yield* db.select().from(ProjectTable).where(eq(ProjectTable.id, projectID)).get().pipe(Effect.orDie)
      const existing = row
        ? fromRow(row)
        : {
            id: projectID,
            worktree,
            vcs: data.vcs?.type ?? fakeVcs,
            sandboxes: [] as string[],
            time: { created: Date.now(), updated: Date.now() },
          }

      if (flags.experimentalIconDiscovery) yield* discover(existing).pipe(Effect.ignore, Effect.forkIn(scope))

      const result: Info = {
        ...existing,
        worktree: projectID === ProjectV2.ID.global ? worktree : existing.worktree,
        vcs: data.vcs?.type ?? fakeVcs,
        time: { ...existing.time, updated: Date.now() },
      }
      if (
        projectID !== ProjectV2.ID.global &&
        data.directory !== result.worktree &&
        !result.sandboxes.includes(data.directory)
      )
        result.sandboxes.push(data.directory)
      result.sandboxes = yield* Effect.forEach(
        result.sandboxes,
        (s) =>
          fs.exists(s).pipe(
            Effect.orDie,
            Effect.map((exists) => (exists ? s : undefined)),
          ),
        { concurrency: "unbounded" },
      ).pipe(Effect.map((arr) => arr.filter((x): x is string => x !== undefined)))

      yield* db
        .insert(ProjectTable)
        .values({
          id: result.id,
          worktree: AbsolutePath.make(result.worktree),
          vcs: result.vcs ?? null,
          name: result.name,
          icon_url: result.icon?.url,
          icon_url_override: result.icon?.override,
          icon_color: result.icon?.color,
          time_created: result.time.created,
          time_updated: result.time.updated,
          time_initialized: result.time.initialized,
          sandboxes: result.sandboxes.map((sandbox) => AbsolutePath.make(sandbox)),
          commands: result.commands,
        })
        .onConflictDoUpdate({
          target: ProjectTable.id,
          set: {
            worktree: AbsolutePath.make(result.worktree),
            vcs: result.vcs ?? null,
            name: result.name,
            icon_url: result.icon?.url,
            icon_url_override: result.icon?.override,
            icon_color: result.icon?.color,
            time_updated: result.time.updated,
            time_initialized: result.time.initialized,
            sandboxes: result.sandboxes.map((sandbox) => AbsolutePath.make(sandbox)),
            commands: result.commands,
          },
        })
        .run()
        .pipe(Effect.orDie)

      if (projectID !== ProjectV2.ID.global) {
        yield* db
          .update(SessionTable)
          .set({ project_id: projectID })
          .where(and(eq(SessionTable.project_id, ProjectV2.ID.global), eq(SessionTable.directory, data.directory)))
          .run()
          .pipe(Effect.orDie)
      }

      yield* saveProjectDirectory({
        projectID,
        directory: data.directory,
      })

      yield* emitUpdated(result)
      if (projectID !== ProjectV2.ID.global && data.vcs?.type === "git") {
        yield* projectV2.commit({ store: data.vcs.store, id: data.id })
      }
      return { project: result, sandbox: data.vcs ? data.directory : worktree }
    })

    const discover = Effect.fn("Project.discover")(function* (input: Info) {
      if (input.vcs !== "git") return
      if (input.icon?.override) return
      if (input.icon?.url) return

      const matches = yield* fs
        .glob("**/favicon.{ico,png,svg,jpg,jpeg,webp}", {
          cwd: input.worktree,
          absolute: true,
          include: "file",
        })
        .pipe(Effect.orDie)
      const shortest = matches.sort((a, b) => a.length - b.length)[0]
      if (!shortest) return

      const buffer = yield* fs.readFile(shortest).pipe(Effect.orDie)
      const base64 = Buffer.from(buffer).toString("base64")
      const mime = FSUtil.mimeType(shortest)
      const url = `data:${mime};base64,${base64}`
      yield* update({ projectID: input.id, icon: { url } }).pipe(
        Effect.catchTag("Project.NotFoundError", () => Effect.void),
      )
    })

    const list = Effect.fn("Project.list")(function* () {
      return (yield* db.select().from(ProjectTable).all().pipe(Effect.orDie)).map(fromRow)
    })

    const managedRoot = Effect.fn("Project.managedRoot")(function* () {
      return { directory: FSUtil.resolve(Flag.OPENCODE_WORKSPACE_ROOT) }
    })

    const managedStorage = Effect.fn("Project.managedStorage")(function* () {
      const config = managedStorageConfig()
      const key = managedStorageCacheKey(config)
      const now = Date.now()
      if (managedStorageCache?.key === key && managedStorageCache.expiresAt > now) return managedStorageCache.value

      const stats = yield* Effect.promise(() => statfs(config.directory)).pipe(
        Effect.timeoutOrElse({
          duration: config.timeoutMs,
          orElse: () => Effect.die(new Error(`Storage stat timed out after ${config.timeoutMs}ms`)),
        }),
      )
      const total = Math.max(0, Math.floor(stats.blocks * stats.bsize))
      const remaining = Math.max(0, Math.floor(stats.bavail * stats.bsize))
      const used = Math.max(0, total - remaining)
      const remainingPercent = total === 0 ? 0 : (remaining / total) * 100
      const result: ManagedStorage = {
        total,
        used,
        available: remaining,
        remaining,
        usedPercent: total === 0 ? 0 : (used / total) * 100,
        remainingPercent,
        state: managedStorageState(remainingPercent, config),
        updatedAt: now,
        refreshIntervalMs: config.refreshIntervalMs,
      }
      managedStorageCache = {
        key,
        expiresAt: now + managedStorageCacheMs(config),
        value: result,
      }
      return result
    })

    const registerManaged = Effect.fn("Project.registerManaged")(function* (directory: string) {
      const now = Date.now()
      const row = yield* db
        .insert(ManagedWorkspaceTable)
        .values({
          id: crypto.randomUUID(),
          directory: AbsolutePath.make(FSUtil.resolve(directory)),
          time_created: now,
          time_updated: now,
        })
        .onConflictDoNothing({ target: ManagedWorkspaceTable.directory })
        .returning()
        .get()
        .pipe(Effect.orDie)
      if (row) return managedWorkspaceFromRow(row)
      const existing = yield* db
        .select()
        .from(ManagedWorkspaceTable)
        .where(eq(ManagedWorkspaceTable.directory, AbsolutePath.make(FSUtil.resolve(directory))))
        .get()
        .pipe(Effect.orDie)
      if (!existing) return yield* Effect.die(new Error(`Managed workspace registration failed: ${directory}`))
      return managedWorkspaceFromRow(existing)
    })

    const listManaged = Effect.fn("Project.listManaged")(function* () {
      const root = FSUtil.resolve(Flag.OPENCODE_WORKSPACE_ROOT)
      const entries = yield* fs.readDirectoryEntries(root).pipe(Effect.catch(() => Effect.succeed([])))
      const directories = yield* Effect.forEach(
        entries.filter((entry) => entry.type === "directory" || entry.type === "symlink"),
        (entry) => {
          const directory = path.join(root, entry.name)
          return fs.isDir(directory).pipe(Effect.map((exists) => (exists ? directory : undefined)))
        },
        { concurrency: "unbounded" },
      )
      yield* Effect.forEach(
        directories.filter((directory): directory is string => directory !== undefined),
        registerManaged,
        { concurrency: 1, discard: true },
      )
      const rows = yield* db
        .select()
        .from(ManagedWorkspaceTable)
        .orderBy(desc(ManagedWorkspaceTable.time_created), desc(ManagedWorkspaceTable.directory))
        .all()
        .pipe(Effect.orDie)
      return yield* Effect.filter(rows, (row) => fs.isDir(row.directory)).pipe(
        Effect.map((items) => items.map(managedWorkspaceFromRow)),
      )
    })

    const assertManagedWorkspaceNameAvailable = Effect.fn("Project.assertManagedWorkspaceNameAvailable")(
      function* (input: { key: string; workspaceID?: string; name: string }) {
        const rows = yield* db
          .select({
            id: ManagedWorkspaceTable.id,
            name: ManagedWorkspaceTable.name,
            name_key: ManagedWorkspaceTable.name_key,
          })
          .from(ManagedWorkspaceTable)
          .all()
          .pipe(Effect.orDie)
        const conflict = rows.some(
          (row) =>
            row.id !== input.workspaceID &&
            (row.name_key === input.key || (row.name !== null && managedWorkspaceNameKey(row.name) === input.key)),
        )
        if (conflict) return yield* new ManagedWorkspaceNameConflictError({ name: input.name })
      },
    )

    const createManaged = Effect.fn("Project.createManaged")(function* (input: { name: string }) {
      const parsed = parseManagedWorkspaceName(input.name)
      if (parsed.error) return yield* parsed.error
      yield* assertManagedWorkspaceNameAvailable(parsed)

      const id = crypto.randomUUID()
      const directory = path.join(Flag.OPENCODE_WORKSPACE_ROOT, id)
      const now = Date.now()
      const result = yield* db
        .transaction((tx) =>
          Effect.gen(function* () {
            const row = yield* tx
              .insert(ManagedWorkspaceTable)
              .values({
                id,
                directory: AbsolutePath.make(FSUtil.resolve(directory)),
                name: parsed.name,
                name_key: parsed.key,
                time_created: now,
                time_updated: now,
              })
              .returning()
              .get()
            yield* fs.ensureDir(directory).pipe(Effect.orDie)
            return managedWorkspaceFromRow(row)
          }),
        )
        .pipe(
          Effect.catchTag("EffectDrizzleQueryError", (error) =>
            isUniqueViolation(error)
              ? Effect.fail(new ManagedWorkspaceNameConflictError({ name: parsed.name }))
              : Effect.die(error),
          ),
          Effect.catchTag("SqlError", (error) =>
            error.reason._tag === "UniqueViolation"
              ? Effect.fail(new ManagedWorkspaceNameConflictError({ name: parsed.name }))
              : Effect.die(error),
          ),
          Effect.onError(() => fs.remove(directory, { recursive: true, force: true }).pipe(Effect.ignore)),
        )
      yield* emitManagedCreated(result)
      return result
    })

    const getManaged = Effect.fn("Project.getManaged")(function* (workspaceID: string) {
      const row = yield* db
        .select()
        .from(ManagedWorkspaceTable)
        .where(eq(ManagedWorkspaceTable.id, workspaceID))
        .get()
        .pipe(Effect.orDie)
      return row ? managedWorkspaceFromRow(row) : undefined
    })

    const updateManaged = Effect.fn("Project.updateManaged")(function* (input: {
      workspaceID: string
      name: string
    }) {
      const parsed = parseManagedWorkspaceName(input.name)
      if (parsed.error) return yield* parsed.error
      const existing = yield* getManaged(input.workspaceID)
      if (!existing) return yield* new ManagedWorkspaceNotFoundError({ workspaceID: input.workspaceID })
      yield* assertManagedWorkspaceNameAvailable({ ...parsed, workspaceID: input.workspaceID })

      const row = yield* db
        .update(ManagedWorkspaceTable)
        .set({ name: parsed.name, name_key: parsed.key, time_updated: Date.now() })
        .where(eq(ManagedWorkspaceTable.id, input.workspaceID))
        .returning()
        .get()
        .pipe(
          Effect.catchTag("EffectDrizzleQueryError", (error) =>
            isUniqueViolation(error)
              ? Effect.fail(new ManagedWorkspaceNameConflictError({ name: parsed.name }))
              : Effect.die(error),
          ),
        )
      if (!row) return yield* new ManagedWorkspaceNotFoundError({ workspaceID: input.workspaceID })
      const data = managedWorkspaceFromRow(row)
      yield* emitManagedUpdated(data)
      return data
    })

    const deleteManaged = Effect.fn("Project.deleteManaged")(function* (workspaceID: string) {
      const workspace = yield* getManaged(workspaceID)
      if (!workspace) return yield* new ManagedWorkspaceNotFoundError({ workspaceID })

      const root = FSUtil.resolve(Flag.OPENCODE_WORKSPACE_ROOT)
      const directory = FSUtil.resolve(workspace.directory)
      if (path.dirname(directory) !== root || path.basename(directory).length === 0) {
        return yield* new ManagedWorkspaceUnsafePathError({ workspaceID, directory, root })
      }

      yield* fs.remove(directory, { recursive: true, force: true }).pipe(Effect.orDie)
      yield* db.delete(ManagedWorkspaceTable).where(eq(ManagedWorkspaceTable.id, workspaceID)).run().pipe(Effect.orDie)
      yield* emitManagedDeleted(workspace)
      return workspace
    })

    const get = Effect.fn("Project.get")(function* (id: ProjectV2.ID) {
      const row = yield* db.select().from(ProjectTable).where(eq(ProjectTable.id, id)).get().pipe(Effect.orDie)
      return row ? fromRow(row) : undefined
    })

    const update = Effect.fn("Project.update")(function* (input: UpdateInput) {
      const result = yield* db
        .update(ProjectTable)
        .set({
          name: input.name,
          icon_url: input.icon?.url,
          icon_url_override: input.icon?.override,
          icon_color: input.icon?.color,
          commands: input.commands,
          time_updated: Date.now(),
        })
        .where(eq(ProjectTable.id, input.projectID))
        .returning()
        .get()
        .pipe(Effect.orDie)
      if (!result) return yield* new NotFoundError({ projectID: input.projectID })
      const data = fromRow(result)
      yield* emitUpdated(data)
      return data
    })

    const initGit = Effect.fn("Project.initGit")(function* (input: { directory: string; project: Info }) {
      if (input.project.vcs === "git") return input.project
      if (!(yield* Effect.sync(() => which("git")))) throw new Error("Git is not installed")
      const result = yield* git(["init", "--quiet"], { cwd: input.directory })
      if (result.code !== 0) {
        throw new Error(result.stderr.trim() || result.text.trim() || "Failed to initialize git repository")
      }
      const { project } = yield* fromDirectory(input.directory)
      return project
    })

    const setInitialized = Effect.fn("Project.setInitialized")(function* (id: ProjectV2.ID) {
      yield* db
        .update(ProjectTable)
        .set({ time_initialized: Date.now() })
        .where(eq(ProjectTable.id, id))
        .run()
        .pipe(Effect.orDie)
    })

    const initState = yield* InstanceState.make(
      Effect.fn("Project.initState")(function* (ctx) {
        const unsubscribe = yield* events.listen((event) => {
          if (event.type !== Command.Event.Executed.type || event.location?.directory !== ctx.directory)
            return Effect.void
          const data = event.data as EventV2.Data<typeof Command.Event.Executed>
          return data.name === Command.Default.INIT ? setInitialized(ctx.project.id) : Effect.void
        })
        yield* Effect.addFinalizer(() => unsubscribe)
      }),
    )

    const init = Effect.fn("Project.init")(function* () {
      yield* InstanceState.get(initState)
    })

    const sandboxes = Effect.fn("Project.sandboxes")(function* (id: ProjectV2.ID) {
      const row = yield* db.select().from(ProjectTable).where(eq(ProjectTable.id, id)).get().pipe(Effect.orDie)
      if (!row) return []
      const data = fromRow(row)
      return yield* Effect.forEach(
        data.sandboxes,
        (dir) =>
          fs.isDir(dir).pipe(
            Effect.orDie,
            Effect.map((ok) => (ok ? dir : undefined)),
          ),
        { concurrency: "unbounded" },
      ).pipe(Effect.map((arr) => arr.filter((x): x is string => x !== undefined)))
    })

    const addSandbox = Effect.fn("Project.addSandbox")(function* (id: ProjectV2.ID, directory: string) {
      const row = yield* db.select().from(ProjectTable).where(eq(ProjectTable.id, id)).get().pipe(Effect.orDie)
      if (!row) throw new Error(`Project not found: ${id}`)
      const sandbox = AbsolutePath.make(directory)
      const sboxes = [...row.sandboxes]
      if (!sboxes.includes(sandbox)) sboxes.push(sandbox)
      const result = yield* db
        .update(ProjectTable)
        .set({ sandboxes: sboxes, time_updated: Date.now() })
        .where(eq(ProjectTable.id, id))
        .returning()
        .get()
        .pipe(Effect.orDie)
      if (!result) throw new Error(`Project not found: ${id}`)
      yield* emitUpdated(fromRow(result))
    })

    const removeSandbox = Effect.fn("Project.removeSandbox")(function* (id: ProjectV2.ID, directory: string) {
      const row = yield* db.select().from(ProjectTable).where(eq(ProjectTable.id, id)).get().pipe(Effect.orDie)
      if (!row) throw new Error(`Project not found: ${id}`)
      const sandbox = AbsolutePath.make(directory)
      const sboxes = row.sandboxes.filter((s) => s !== sandbox)
      const result = yield* db
        .update(ProjectTable)
        .set({ sandboxes: sboxes, time_updated: Date.now() })
        .where(eq(ProjectTable.id, id))
        .returning()
        .get()
        .pipe(Effect.orDie)
      if (!result) throw new Error(`Project not found: ${id}`)
      yield* emitUpdated(fromRow(result))
    })

    return Service.of({
      init,
      fromDirectory,
      discover,
      list,
      managedRoot,
      managedStorage,
      listManaged,
      createManaged,
      getManaged,
      updateManaged,
      deleteManaged,
      get,
      update,
      initGit,
      setInitialized,
      sandboxes,
      addSandbox,
      removeSandbox,
    })
  }),
)

export const defaultLayer = layer.pipe(
  Layer.provide(EventV2Bridge.defaultLayer),
  Layer.provide(ProjectV2.defaultLayer),
  Layer.provide(ProjectDirectories.defaultLayer),
  Layer.provide(AppProcess.defaultLayer),
  Layer.provide(CrossSpawnSpawner.defaultLayer),
  Layer.provide(FSUtil.defaultLayer),
  Layer.provide(Database.defaultLayer),
  Layer.provide(RuntimeFlags.defaultLayer),
)

export const use = serviceUse(Service)

export const node = LayerNode.make(layer, [
  FSUtil.node,
  AppProcess.node,
  CrossSpawnSpawner.node,
  ProjectV2.node,
  ProjectDirectories.node,
  EventV2Bridge.node,
  RuntimeFlags.node,
  Database.node,
])

export * as Project from "./project"
