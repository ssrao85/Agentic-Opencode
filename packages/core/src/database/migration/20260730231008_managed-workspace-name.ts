import { sql } from "drizzle-orm"
import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260730231008_managed-workspace-name",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`managed_workspace\` ADD \`name_key\` text;`)
      const used = new Set<string>()
      const rows = yield* tx.all<{ id: string; name: string | null }>(
        sql`SELECT id, name FROM managed_workspace ORDER BY time_created, id`,
      )
      yield* Effect.forEach(
        rows,
        (row) => {
          if (row.name === null) return Effect.void
          const name = row.name.normalize("NFKC").trim()
          if (!name) {
            return tx.run(sql`UPDATE managed_workspace SET name = NULL, name_key = NULL WHERE id = ${row.id}`)
          }
          const available = availableManagedWorkspaceName(name, used)
          used.add(available.key)
          return tx.run(
            sql`UPDATE managed_workspace SET name = ${available.name}, name_key = ${available.key} WHERE id = ${row.id}`,
          )
        },
        { discard: true },
      )
      yield* tx.run(`CREATE UNIQUE INDEX \`managed_workspace_name_key_idx\` ON \`managed_workspace\` (\`name_key\`);`)
    })
  },
} satisfies DatabaseMigration.Migration

function availableManagedWorkspaceName(name: string, used: Set<string>, suffix = 1): { name: string; key: string } {
  const candidate = suffix === 1 ? name : `${name} (${suffix})`
  const key = candidate.normalize("NFKC").trim().toLowerCase()
  if (!used.has(key)) return { name: candidate, key }
  return availableManagedWorkspaceName(name, used, suffix + 1)
}
