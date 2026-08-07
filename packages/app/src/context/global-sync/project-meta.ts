import type { Project } from "@opencode-ai/sdk/v2/client"
import type { ProjectMeta } from "./types"

export function mergeProjectMeta(input: {
  project: { worktree: string; expanded: boolean }
  metadata?: Project
  local?: ProjectMeta
  workspace?: { name?: string }
  icon?: string
}): Partial<Project> & { worktree: string; expanded: boolean } {
  // Browser metadata remains the fallback for non-git directories, while a
  // managed workspace's database-backed name is authoritative when available.
  const workspace = input.workspace?.name === undefined ? {} : { name: input.workspace.name }
  const base = { ...input.metadata, ...input.local, ...workspace, ...input.project }
  const icon = input.local?.icon ? { ...input.metadata?.icon, ...input.local.icon } : input.metadata?.icon
  if (input.icon) return { ...base, icon: { ...icon, override: input.icon } }
  if (icon) return { ...base, icon }
  return base
}
