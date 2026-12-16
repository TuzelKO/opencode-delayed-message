import { createSignal, For, onCleanup } from "solid-js"
import { Schema } from "effect"
import { ComposerPill, createKeyed, Plugin, Style } from "@opencode/plugin/gui"
import { Delayed } from "./rpc"

type Job = { id: string; fireAt: number; preview: string; text: string; origin?: "user" | "agent" }

const MaxTimer = 2 ** 31 - 1

const pad = (value: number) => String(value).padStart(2, "0")

// Local wall-clock time in the command's ISO form, seconds only when they are
// not zero so a relative schedule keeps its exact target.
const draftTime = (at: number) => {
  const date = new Date(at)
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  return date.getSeconds() === 0 ? `${day}T${time}` : `${day}T${time}:${pad(date.getSeconds())}`
}

const css = `
[data-slot="session-plugin-pill-popover"]:has(.dm) > div:first-child:not(.dm) { display: none; }
.dm { display: flex; flex-direction: column; gap: 1px; }
.dm:focus { outline: none; }
.dm-row { position: relative; display: flex; align-items: center; gap: 8px; height: 28px; padding: 0 6px 0 12px; border-radius: 4px; font-size: 13px; font-weight: 440; line-height: var(--line-height-compact); letter-spacing: -.04px; }
.dm-row:hover { background: var(--v2-overlay-simple-overlay-hover); }
.dm-time { flex: none; font-weight: 530; font-variant-numeric: tabular-nums; }
.dm-origin { flex: none; width: 12px; text-align: center; color: var(--v2-text-text-muted); font-size: 11px; opacity: .8; }
.dm-text { flex: 1 1 auto; min-width: 0; color: var(--v2-text-text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dm-left { flex: none; min-width: 52px; text-align: right; color: var(--v2-text-text-muted); font-size: 11px; font-weight: 440; letter-spacing: .05px; font-variant-numeric: tabular-nums; white-space: nowrap; transition: opacity .12s ease; }
.dm-actions { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); display: flex; gap: 2px; opacity: 0; pointer-events: none; transition: opacity .12s ease; }
.dm-row:hover .dm-left, .dm-row:has(.dm-action:focus-visible) .dm-left { opacity: 0; }
.dm-row:hover .dm-actions, .dm-row:has(.dm-action:focus-visible) .dm-actions { opacity: 1; pointer-events: auto; }
.dm-action { flex: none; width: 22px; height: 22px; border: 0; border-radius: 4px; background: transparent; color: inherit; opacity: .55; cursor: pointer; font: inherit; line-height: 1; }
.dm-action:hover { opacity: 1; background: var(--v2-overlay-simple-overlay-hover); }
`

export default Plugin.define({
  i18n: {
    en: {
      "pill.count.one": "{{count}} delayed",
      "pill.count.other": "{{count}} delayed",
      "menu.title": "Scheduled messages",
      "row.cancel": "Cancel",
      "row.edit": "Edit",
      "row.editMessage": "Edit message",
      "row.reschedule": "Reschedule",
      "row.save": "Save",
      "row.updated": "Updated",
      "row.updateFailed": "Could not update",
      "row.timeHint": "HH:MM, YYYY-MM-DDTHH:MM, or 30m / 2h / 1d",
      "row.send": "Send now",
      "row.sent": "Sent",
      "row.sendBusy": "Already delivering",
      "row.sendFailed": "Could not send",
      "row.cancelFailed": "Could not cancel",
      "row.agent": "Scheduled by agent",
      "row.user": "Scheduled by you",
      "left.now": "now",
      "left.days": "{{days}}d {{hours}}h",
      "left.hours": "{{hours}}h {{minutes}}m",
      "left.minutes": "{{minutes}}m",
    },
    ru: {
      "pill.count.one": "{{count}} отложено",
      "pill.count.other": "{{count}} отложено",
      "menu.title": "Отложенные сообщения",
      "row.cancel": "Отменить",
      "row.edit": "Изменить",
      "row.editMessage": "Изменить сообщение",
      "row.reschedule": "Перенести",
      "row.save": "Сохранить",
      "row.updated": "Обновлено",
      "row.updateFailed": "Не удалось обновить",
      "row.timeHint": "HH:MM, YYYY-MM-DDTHH:MM или 30m / 2h / 1d",
      "row.send": "Отправить сейчас",
      "row.sent": "Отправлено",
      "row.sendBusy": "Уже отправляется",
      "row.sendFailed": "Не удалось отправить",
      "row.cancelFailed": "Не удалось отменить",
      "row.agent": "Запланировано агентом",
      "row.user": "Запланировано вами",
      "left.now": "сейчас",
      "left.days": "{{days}} д {{hours}} ч",
      "left.hours": "{{hours}} ч {{minutes}} мин",
      "left.minutes": "{{minutes}} мин",
    },
    de: {
      "pill.count.one": "{{count}} geplant",
      "pill.count.other": "{{count}} geplant",
      "menu.title": "Geplante Nachrichten",
      "row.cancel": "Abbrechen",
      "row.edit": "Bearbeiten",
      "row.editMessage": "Nachricht bearbeiten",
      "row.reschedule": "Verschieben",
      "row.save": "Speichern",
      "row.updated": "Aktualisiert",
      "row.updateFailed": "Aktualisieren fehlgeschlagen",
      "row.timeHint": "HH:MM, YYYY-MM-DDTHH:MM oder 30m / 2h / 1d",
      "row.send": "Jetzt senden",
      "row.sent": "Gesendet",
      "row.sendBusy": "Wird bereits gesendet",
      "row.sendFailed": "Senden fehlgeschlagen",
      "row.cancelFailed": "Abbrechen fehlgeschlagen",
      "row.agent": "Vom Agenten geplant",
      "row.user": "Von Ihnen geplant",
      "left.now": "jetzt",
      "left.days": "{{days}} T {{hours}} Std.",
      "left.hours": "{{hours}} Std. {{minutes}} Min.",
      "left.minutes": "{{minutes}} Min.",
    },
    fr: {
      "pill.count.one": "{{count}} programmé",
      "pill.count.other": "{{count}} programmés",
      "menu.title": "Messages programmés",
      "row.cancel": "Annuler",
      "row.edit": "Modifier",
      "row.editMessage": "Modifier le message",
      "row.reschedule": "Reporter",
      "row.save": "Enregistrer",
      "row.updated": "Mis à jour",
      "row.updateFailed": "Échec de la mise à jour",
      "row.timeHint": "HH:MM, YYYY-MM-DDTHH:MM ou 30m / 2h / 1d",
      "row.send": "Envoyer maintenant",
      "row.sent": "Envoyé",
      "row.sendBusy": "Envoi déjà en cours",
      "row.sendFailed": "Échec de l'envoi",
      "row.cancelFailed": "Échec de l'annulation",
      "row.agent": "Programmé par l'agent",
      "row.user": "Programmé par vous",
      "left.now": "maintenant",
      "left.days": "{{days}} j {{hours}} h",
      "left.hours": "{{hours}} h {{minutes}} min",
      "left.minutes": "{{minutes}} min",
    },
    zh: {
      "pill.count.one": "{{count}} 个已安排",
      "pill.count.other": "{{count}} 个已安排",
      "menu.title": "已安排的消息",
      "row.cancel": "取消",
      "row.edit": "编辑",
      "row.editMessage": "编辑消息",
      "row.reschedule": "重新安排",
      "row.save": "保存",
      "row.updated": "已更新",
      "row.updateFailed": "更新失败",
      "row.timeHint": "HH:MM、YYYY-MM-DDTHH:MM 或 30m / 2h / 1d",
      "row.send": "立即发送",
      "row.sent": "已发送",
      "row.sendBusy": "正在发送",
      "row.sendFailed": "发送失败",
      "row.cancelFailed": "取消失败",
      "row.agent": "由代理安排",
      "row.user": "由你安排",
      "left.now": "现在",
      "left.days": "{{days}} 天 {{hours}} 小时",
      "left.hours": "{{hours}} 小时 {{minutes}} 分钟",
      "left.minutes": "{{minutes}} 分钟",
    },
  },
  setup(ctx) {
    const [jobs, setJobs] = createSignal<Record<string, Job[]>>({})

    const put = (sessionID: string, job: Job) =>
      setJobs((prev) => ({
        ...prev,
        [sessionID]: [...(prev[sessionID] ?? []).filter((item) => item.id !== job.id), job].sort(
          (a, b) => a.fireAt - b.fireAt,
        ),
      }))

    const drop = (sessionID: string, id: string) =>
      setJobs((prev) => ({
        ...prev,
        [sessionID]: (prev[sessionID] ?? []).filter((item) => item.id !== id),
      }))

    const clock = (at: number) =>
      new Date(at).toLocaleTimeString(ctx.locale.locale(), { hour: "2-digit", minute: "2-digit" })

    const day = (at: number) =>
      new Date(at).toLocaleDateString(ctx.locale.locale(), { day: "2-digit", month: "2-digit" })

    const when = (at: number) => {
      const target = new Date(at)
      const today = new Date()
      const time = clock(at)
      return target.toDateString() === today.toDateString() ? time : `${day(at)} ${time}`
    }

    const left = (at: number) => {
      const ms = at - Date.now()
      if (ms <= 0) return ctx.t("left.now")
      const minutes = Math.ceil(ms / 60_000)
      const hours = Math.floor(minutes / 60)
      const days = Math.floor(hours / 24)
      if (days > 0) return ctx.t("left.days", { days, hours: hours % 24 })
      if (hours > 0) return ctx.t("left.hours", { hours, minutes: minutes % 60 })
      return ctx.t("left.minutes", { minutes })
    }

    const rpc = ctx.client.rpc(Delayed)

    const releases = [
      rpc.events.on("scheduled", (event) => {
        const { sessionID, id, fireAt, preview, text, origin } = event.data as {
          sessionID: string
          id: string
          fireAt: number
          preview: string
          text: string
          origin?: "user" | "agent"
        }
        put(sessionID, { id, fireAt, preview, text, origin })
      }),
      rpc.events.on("fired", (event) => {
        const { sessionID, id } = event.data as { sessionID: string; id: string }
        drop(sessionID, id)
      }),
      rpc.events.on("cancelled", (event) => {
        const { sessionID, id } = event.data as { sessionID: string; id: string }
        drop(sessionID, id)
      }),
    ]
    onCleanup(() => {
      for (const release of releases) release()
    })

    const cancel = async (sessionID: string, id: string) => {
      try {
        const { ok } = (await rpc.cancel({ sessionID, id })) as { ok: boolean }
        if (!ok) {
          ctx.toast.show({ title: ctx.t("row.cancelFailed"), variant: "error" })
          return
        }
        drop(sessionID, id)
      } catch {
        ctx.toast.show({ title: ctx.t("row.cancelFailed"), variant: "error" })
      }
    }

    const sendNow = async (sessionID: string, id: string) => {
      try {
        const { status } = (await rpc.deliver({ sessionID, id })) as { status: string }
        if (status === "delivered" || status === "missing") {
          drop(sessionID, id)
          ctx.toast.show({ title: ctx.t("row.sent"), variant: "success" })
          return
        }
        ctx.toast.show({
          title: ctx.t("row.sendFailed"),
          description: status === "busy" ? ctx.t("row.sendBusy") : undefined,
          variant: "error",
        })
      } catch {
        ctx.toast.show({ title: ctx.t("row.sendFailed"), variant: "error" })
      }
    }

    const apply = async (sessionID: string, id: string, patch: { text?: string; time?: string }) => {
      try {
        const { ok, error } = (await rpc.update({ sessionID, id, ...patch })) as { ok: boolean; error?: string }
        if (!ok) {
          ctx.toast.show({
            title: ctx.t("row.updateFailed"),
            description: error,
            variant: "error",
          })
          return
        }
        ctx.toast.show({ title: ctx.t("row.updated"), variant: "success" })
      } catch {
        ctx.toast.show({ title: ctx.t("row.updateFailed"), variant: "error" })
      }
    }

    const editText = async (sessionID: string, job: Job) => {
      let text: string | undefined
      try {
        text = await ctx.dialogs.prompt({
          title: ctx.t("row.editMessage"),
          value: job.text,
          submit: ctx.t("row.save"),
        })
      } catch {
        return
      }
      if (text === undefined || text === job.text) return
      await apply(sessionID, job.id, { text })
    }

    const reschedule = async (sessionID: string, job: Job) => {
      const current = draftTime(job.fireAt)
      let time: string | undefined
      try {
        time = await ctx.dialogs.prompt({
          title: ctx.t("row.reschedule"),
          description: ctx.t("row.timeHint"),
          value: current,
          submit: ctx.t("row.save"),
        })
      } catch {
        return
      }
      if (time === undefined || time === current) return
      await apply(sessionID, job.id, { time })
    }

    createKeyed(
      () => ctx.sessions.current()?.id,
      (sessionID) => {
        void rpc
          .pending({ sessionID })
          .then((value) => {
            const { jobs: list } = value as { jobs: Job[] }
            setJobs((prev) => ({ ...prev, [sessionID]: list }))
          })
          .catch(() => {})
      },
    )

    ctx.add(Style, css)

    ctx.add(ComposerPill, {
      id: "pending",
      show(input) {
        const list = jobs()[input.session.id] ?? []
        if (list.length === 0) return undefined

        return {
          label: ctx.plural("pill.count", list.length),
          icon: "notifications",
          title: ctx.t("menu.title"),
        }
      },
      menu: (props) => (
        <div class="dm" tabIndex={0}>
          <For each={jobs()[props.session.id] ?? []}>
            {(job) => (
              <div class="dm-row">
                <span class="dm-time">{when(job.fireAt)}</span>
                <span
                  class="dm-origin"
                  title={job.origin === "agent" ? ctx.t("row.agent") : ctx.t("row.user")}
                  aria-label={job.origin === "agent" ? ctx.t("row.agent") : ctx.t("row.user")}
                >
                  {job.origin === "agent" ? "✦" : "•"}
                </span>
                <span class="dm-text">{job.preview}</span>
                <span class="dm-left">{left(job.fireAt)}</span>
                <span class="dm-actions">
                  <button
                    class="dm-action"
                    title={ctx.t("row.send")}
                    aria-label={ctx.t("row.send")}
                    onClick={() => void sendNow(props.session.id, job.id)}
                  >
                    »
                  </button>
                  <button
                    class="dm-action"
                    title={ctx.t("row.edit")}
                    aria-label={ctx.t("row.edit")}
                    onClick={() => void editText(props.session.id, job)}
                  >
                    ✎
                  </button>
                  <button
                    class="dm-action"
                    title={ctx.t("row.reschedule")}
                    aria-label={ctx.t("row.reschedule")}
                    onClick={() => void reschedule(props.session.id, job)}
                  >
                    ↻
                  </button>
                  <button
                    class="dm-action"
                    title={ctx.t("row.cancel")}
                    aria-label={ctx.t("row.cancel")}
                    onClick={() => void cancel(props.session.id, job.id)}
                  >
                    ×
                  </button>
                </span>
              </div>
            )}
          </For>
        </div>
      ),
    })
  },
  // The server timer lives in a location service, and an idle location is
  // evicted after 60 minutes; its cleanup takes every pending timer with it.
  // The desktop app's main process outlives locations, so it keeps the clock
  // and asks the location to deliver when the time comes.
  main(ctx) {
    const PendingSchema = Schema.Struct({
      id: Schema.String,
      sessionID: Schema.String,
      directory: Schema.String,
      fireAt: Schema.Number,
    })
    type PendingJob = typeof PendingSchema.Type

    const jobs = ctx.storage.store("pending", { schema: Schema.Array(PendingSchema), initial: [] })
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const failures = new Map<string, number>()

    const stop = (id: string) => {
      const timer = timers.get(id)
      if (timer) clearTimeout(timer)
      timers.delete(id)
    }

    const forget = (id: string) => {
      stop(id)
      failures.delete(id)
      if (jobs.value.some((job) => job.id === id)) jobs.set(jobs.value.filter((job) => job.id !== id))
    }

    // A permanently unreachable location must not keep a job alive forever, so
    // every failed attempt spends the same budget and the fifth forgets the job.
    const recordFailure = (id: string) => {
      const count = (failures.get(id) ?? 0) + 1
      if (count < 5) {
        failures.set(id, count)
        return true
      }
      forget(id)
      return false
    }

    const arm = (job: PendingJob) => {
      stop(job.id)
      const delay = job.fireAt - Date.now()
      if (delay > MaxTimer - 1) {
        timers.set(job.id, setTimeout(() => arm(job), MaxTimer - 1))
        return
      }
      timers.set(job.id, setTimeout(() => void fire(job), Math.max(0, delay)))
    }

    const fire = async (job: PendingJob) => {
      stop(job.id)
      if (Date.now() < job.fireAt) {
        arm(job)
        return
      }
      try {
        const { status } = (await ctx.client.rpc(Delayed).deliver(
          { sessionID: job.sessionID, id: job.id },
          { location: { directory: job.directory } },
        )) as { status: string }
        if (status === "delivered" || status === "missing") {
          failures.delete(job.id)
          forget(job.id)
          return
        }
        if (status === "failed" && !recordFailure(job.id)) return
        timers.set(job.id, setTimeout(() => void fire(job), status === "busy" ? 2_000 : 30_000))
      } catch {
        if (recordFailure(job.id)) timers.set(job.id, setTimeout(() => void fire(job), 15_000))
      }
    }

    const upsert = (job: PendingJob) => {
      jobs.set([...jobs.value.filter((item) => item.id !== job.id), job])
      arm(job)
    }

    const handle = (event: { type: string; data?: unknown }) => {
      if (event.type === "rpc.delayed-message.scheduled") {
        const data = event.data as
          | { id?: string; sessionID?: string; fireAt?: number; directory?: string }
          | undefined
        if (!data?.id || !data.sessionID || !data.fireAt || !data.directory) return
        upsert({ id: data.id, sessionID: data.sessionID, directory: data.directory, fireAt: data.fireAt })
        return
      }
      if (event.type === "rpc.delayed-message.fired" || event.type === "rpc.delayed-message.cancelled") {
        const data = event.data as { id?: string } | undefined
        if (data?.id) forget(data.id)
      }
    }

    for (const job of jobs.value) arm(job)

    void (async () => {
      while (!ctx.signal.aborted) {
        try {
          for await (const event of ctx.client.event.subscribe({ signal: ctx.signal })) handle(event)
        } catch {}
        if (ctx.signal.aborted) break
        await new Promise((resolve) => setTimeout(resolve, 3_000))
      }
    })()

    ctx.onCleanup(() => {
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    })
  },
})
