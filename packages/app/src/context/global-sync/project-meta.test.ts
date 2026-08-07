import { describe, expect, test } from "bun:test"
import type { Project } from "@opencode-ai/sdk/v2/client"
import { mergeProjectMeta } from "./project-meta"

const metadata: Project = {
  id: "global",
  worktree: "/",
  name: "Shared project",
  icon: {
    url: "https://example.com/icon.png",
    override: "server icon",
    color: "pink",
  },
  commands: { start: "server start" },
  time: { created: 1, updated: 1 },
  sandboxes: [],
}

describe("mergeProjectMeta", () => {
  test("uses the cached workspace name before server metadata finishes loading", () => {
    expect(
      mergeProjectMeta({
        project: { worktree: "/workspace/550e8400-e29b-41d4-a716-446655440000", expanded: true },
        local: { name: "Renamed workspace" },
      }).name,
    ).toBe("Renamed workspace")
  })

  test("applies persisted workspace metadata over shared project metadata", () => {
    expect(
      mergeProjectMeta({
        project: { worktree: "/workspace/demo", expanded: true },
        metadata,
        local: {
          name: "Renamed workspace",
          icon: { color: "mint", override: "workspace icon" },
          commands: { start: "workspace start" },
        },
      }),
    ).toMatchObject({
      id: "global",
      worktree: "/workspace/demo",
      expanded: true,
      name: "Renamed workspace",
      icon: {
        url: "https://example.com/icon.png",
        override: "workspace icon",
        color: "mint",
      },
      commands: { start: "workspace start" },
    })
  })

  test("keeps the dedicated workspace icon override highest priority", () => {
    expect(
      mergeProjectMeta({
        project: { worktree: "/workspace/demo", expanded: true },
        metadata,
        local: { icon: { color: "mint", override: "workspace icon" } },
        icon: "cached icon",
      }).icon,
    ).toEqual({
      url: "https://example.com/icon.png",
      override: "cached icon",
      color: "mint",
    })
  })

  test("uses the database-backed managed workspace name over browser metadata", () => {
    expect(
      mergeProjectMeta({
        project: { worktree: "/workspace/demo", expanded: true },
        metadata,
        local: { name: "Browser name" },
        workspace: { name: "Database name" },
      }).name,
    ).toBe("Database name")
  })
})
