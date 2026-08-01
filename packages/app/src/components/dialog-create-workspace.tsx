import type { ManagedWorkspace } from "@opencode-ai/sdk/v2/client"
import { Button } from "@opencode-ai/ui/button"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Dialog } from "@opencode-ai/ui/dialog"
import { TextField } from "@opencode-ai/ui/text-field"
import { useMutation } from "@tanstack/solid-query"
import { createMemo } from "solid-js"
import { createStore } from "solid-js/store"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { ServerConnection } from "@/context/server"
import { formatServerError, serverErrorStatus } from "@/utils/server-errors"

const NAME_MAX_LENGTH = 80

export function DialogCreateWorkspace(props: {
  server: ServerConnection.Any
  onCreated: (workspace: ManagedWorkspace) => void
}) {
  const dialog = useDialog()
  const global = useGlobal()
  const language = useLanguage()
  const serverCtx = createMemo(() => global.createServerCtx(props.server))
  const [store, setStore] = createStore({
    name: "",
    error: "",
  })

  const createMutation = useMutation(() => ({
    mutationFn: async () => {
      const result = await serverCtx().sdk.client.project.create({ name: store.name.trim() })
      if (!result.data) throw new Error(language.t("common.requestFailed"))
      return result.data
    },
    onSuccess: (workspace) => {
      dialog.close()
      props.onCreated(workspace)
    },
    onError: (error) => {
      const status = serverErrorStatus(error)
      if (status === 409) {
        setStore("error", language.t("dialog.workspace.create.nameConflict"))
        return
      }
      if (status === 400) {
        setStore("error", formatServerError(error, language.t, language.t("dialog.workspace.create.nameInvalid")))
        return
      }
      setStore("error", formatServerError(error, language.t, language.t("common.requestFailed")))
    },
  }))

  function handleSubmit(event: SubmitEvent) {
    event.preventDefault()
    if (createMutation.isPending) return
    const name = store.name.trim()
    if (!name) {
      setStore("error", language.t("dialog.workspace.create.nameRequired"))
      return
    }
    if ([...name.normalize("NFKC")].length > NAME_MAX_LENGTH) {
      setStore("error", language.t("dialog.workspace.create.nameTooLong"))
      return
    }
    createMutation.mutate()
  }

  return (
    <Dialog title={language.t("dialog.workspace.create.title")} class="w-full max-w-[480px] mx-auto">
      <form onSubmit={handleSubmit} class="flex flex-col gap-6 p-6 pt-0">
        <TextField
          autofocus
          required
          type="text"
          label={language.t("dialog.workspace.create.name")}
          placeholder={language.t("dialog.workspace.create.namePlaceholder")}
          description={language.t("dialog.workspace.create.nameDescription")}
          value={store.name}
          validationState={store.error ? "invalid" : undefined}
          error={store.error}
          disabled={createMutation.isPending}
          onChange={(value) => {
            setStore("name", value)
            if (store.error) setStore("error", "")
          }}
        />

        <div class="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="large" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" size="large" disabled={createMutation.isPending}>
            {createMutation.isPending
              ? language.t("dialog.workspace.create.creating")
              : language.t("dialog.workspace.create.create")}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
