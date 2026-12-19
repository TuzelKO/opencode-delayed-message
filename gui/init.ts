import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

type Job = {
  id: string
  fireAt: number
  preview: string
  text: string
  origin?: "user" | "agent"
}

type Session = {
  id: string
  serverId: string
  directory: string
}

type PendingJob = {
  id: string
  sessionID: string
  directory: string
  fireAt: number
  serverId?: string
}

type PendingResponse = { jobs: Job[] }
type CancelResponse = { ok: boolean }
type DeliverResponse = { status: string }
type UpdateResponse = { ok: boolean; error?: string; fireAt?: number }

const pad = (value: number) => String(value).padStart(2, "0")

const draftTime = (at: number) => {
  const date = new Date(at)
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  return date.getSeconds() === 0 ? `${day}T${time}` : `${day}T${time}:${pad(date.getSeconds())}`
}

const when = (i18n: I18nService, at: number) => {
  const target = new Date(at)
  const today = new Date()
  return i18n.Date(at, target.toDateString() === today.toDateString() ? "time" : "monthDayTime")
}

const left = (i18n: I18nService, at: number) => {
  const ms = at - Date.now()
  if (ms <= 0) return i18n.T("left.now")
  const minutes = Math.ceil(ms / 60_000)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  if (days > 0) return i18n.T("left.days", { days, hours: hours % 24 })
  if (hours > 0) return i18n.T("left.hours", { hours, minutes: minutes % 60 })
  return i18n.T("left.minutes", { minutes })
}

export default plugin.defineWindow((ctx) => {
  const { Server, Sessions, Servers, Store, Dialog, Toast, I18n } = ctx.services
  const changed = ctx.CreateSignal()
  const tick = ctx.CreateSignal()
  const jobs: Record<string, Job[]> = {}
  const revisions = new Map<string, number>()
  const loaded = new Set<string>()
  const requests = new Map<string, number>()
  const inFlight = new Set<string>()
  const retries = new Map<string, number>()
  const retryAttempts = new Map<string, number>()
  const pending = Store.Value<PendingJob[]>("pending", [])
  let pill: Contribution | undefined
  let clock: number | undefined

  const keyFor = (sessionID: string, serverID = Servers.Current() ?? "local") => `${serverID}\n${sessionID}`

  const clearRetry = (key: string) => {
    const timer = retries.get(key)
    if (timer !== undefined) clearTimeout(timer)
    retries.delete(key)
  }

  const retryLoad = (session: Session) => {
    const key = keyFor(session.id, session.serverId)
    if (loaded.has(key)) return
    clearRetry(key)
    const attempt = (retryAttempts.get(key) ?? 0) + 1
    retryAttempts.set(key, attempt)
    retries.set(
      key,
      setTimeout(() => {
        retries.delete(key)
        if (!loaded.has(key)) startLoad(session)
      }, Math.min(1_000 * 2 ** (attempt - 1), 30_000)),
    )
  }

  const syncClock = () => {
    const hasJobs = Object.values(jobs).some((list) => list.length > 0)
    if (hasJobs && clock === undefined) clock = setInterval(() => tick.Fire(), 30_000)
    else if (!hasJobs && clock !== undefined) {
      clearInterval(clock)
      clock = undefined
    }
  }

  const refresh = () => {
    changed.Fire()
    pill?.Refresh()
    syncClock()
  }

  const bump = (key: string) => {
    revisions.set(key, (revisions.get(key) ?? 0) + 1)
  }

  const relayPut = (job: PendingJob) => {
    const current = pending.Get()
    pending.Set([...current.filter((item) => item.id !== job.id), job].sort((a, b) => a.fireAt - b.fireAt))
  }

  const relayDrop = (id: string) => {
    const current = pending.Get()
    if (current.some((job) => job.id === id)) pending.Set(current.filter((job) => job.id !== id))
  }

  const syncPending = (session: Session, list: Job[]) => {
    const current = pending.Get()
    const keep = current.filter(
      (job) => !((job.serverId ?? "local") === session.serverId && job.sessionID === session.id),
    )
    pending.Set(
      [
        ...keep,
        ...list.map((job) => ({
          id: job.id,
          sessionID: session.id,
          directory: session.directory,
          fireAt: job.fireAt,
          serverId: session.serverId,
        })),
      ].sort((a, b) => a.fireAt - b.fireAt),
    )
  }

  const put = (key: string, job: Job) => {
    jobs[key] = [...(jobs[key] ?? []).filter((item) => item.id !== job.id), job].sort(
      (a, b) => a.fireAt - b.fireAt,
    )
    bump(key)
    refresh()
  }

  const drop = (key: string, id: string) => {
    jobs[key] = (jobs[key] ?? []).filter((item) => item.id !== id)
    relayDrop(id)
    bump(key)
    refresh()
  }

  const load = async (session: Session) => {
    const key = keyFor(session.id, session.serverId)
    const request = (requests.get(key) ?? 0) + 1
    requests.set(key, request)
    const revision = revisions.get(key) ?? 0
    const version = pending.Version()
    try {
      const response = await Server.RpcAsync<{ output?: PendingResponse }>(
        "delayed-message",
        "pending",
        { sessionID: session.id },
        { server: session.serverId, directory: session.directory },
      )
      if (request !== requests.get(key)) return
      const output = response.json?.output
      if (!response.ok || !output) {
        loaded.delete(key)
        retryLoad(session)
        return
      }
      if ((revisions.get(key) ?? 0) !== revision) {
        void load(session)
        return
      }
      if (pending.Version() !== version) {
        loaded.delete(key)
        retryLoad(session)
        return
      }
      jobs[key] = [...output.jobs].sort((a, b) => a.fireAt - b.fireAt)
      syncPending(session, output.jobs)
      loaded.add(key)
      retryAttempts.delete(key)
      clearRetry(key)
      refresh()
    } catch {
      if (request !== requests.get(key)) return
      loaded.delete(key)
      retryLoad(session)
    } finally {
      if (request === requests.get(key)) inFlight.delete(key)
    }
  }

  const startLoad = (session: Session, force = false) => {
    const key = keyFor(session.id, session.serverId)
    if (inFlight.has(key) && !force) return
    clearRetry(key)
    inFlight.add(key)
    task.spawn(() => load(session))
  }

  const ensureLoaded = (session: Session) => {
    const key = keyFor(session.id, session.serverId)
    if (loaded.has(key) || retries.has(key)) return
    startLoad(session)
  }

  const forceLoad = (session: Session) => {
    loaded.delete(keyFor(session.id, session.serverId))
    startLoad(session, true)
  }

  const loadRouted = (force: boolean) => {
    const session = Sessions.Routed()
    if (!session) return
    if (force) forceLoad(session)
    else ensureLoaded(session)
  }

  const current = (props: ComposerPillProps): Session => {
    const routed = Sessions.Routed()
    if (routed?.id === props.sessionId) return routed
    const known = Sessions.Get(props.sessionId)
    return {
      id: props.sessionId,
      serverId: known?.serverId ?? Servers.Current() ?? "local",
      directory: known?.directory ?? props.directory,
    }
  }

  const rpc = async <T>(method: string, input: unknown, session: Session): Promise<T> => {
    const response = await Server.RpcAsync<{ output?: T }>(
      "delayed-message",
      method,
      input,
      { server: session.serverId, directory: session.directory },
    )
    const output = response.json?.output
    if (!response.ok || output == null) throw new Error(response.error ?? "Delayed message RPC failed")
    return output
  }

  const cancel = async (session: Session, id: string) => {
    try {
      const result = await rpc<CancelResponse>("cancel", { sessionID: session.id, id }, session)
      if (!result.ok) {
        Toast.Show({ title: I18n.T("row.cancelFailed"), variant: "error" })
        return
      }
      drop(keyFor(session.id, session.serverId), id)
    } catch {
      Toast.Show({ title: I18n.T("row.cancelFailed"), variant: "error" })
    }
  }

  const sendNow = async (session: Session, id: string) => {
    try {
      const result = await rpc<DeliverResponse>("deliver", { sessionID: session.id, id }, session)
      if (result.status === "delivered" || result.status === "missing") {
        drop(keyFor(session.id, session.serverId), id)
        Toast.Show({ title: I18n.T("row.sent"), variant: "success" })
        return
      }
      Toast.Show({
        title: I18n.T("row.sendFailed"),
        description: result.status === "busy" ? I18n.T("row.sendBusy") : undefined,
        variant: "error",
      })
    } catch {
      Toast.Show({ title: I18n.T("row.sendFailed"), variant: "error" })
    }
  }

  const apply = async (session: Session, id: string, patch: { text?: string; time?: string }) => {
    try {
      const result = await rpc<UpdateResponse>("update", { sessionID: session.id, id, ...patch }, session)
      if (!result.ok) {
        Toast.Show({ title: I18n.T("row.updateFailed"), description: result.error, variant: "error" })
        return
      }
      forceLoad(session)
      Toast.Show({ title: I18n.T("row.updated"), variant: "success" })
    } catch {
      Toast.Show({ title: I18n.T("row.updateFailed"), variant: "error" })
    }
  }

  const editText = async (session: Session, job: Job) => {
    let text: string | null
    try {
      text = await Dialog.PromptAsync({
        title: I18n.T("row.editMessage"),
        initial: job.text,
        confirmLabel: I18n.T("row.save"),
      })
    } catch {
      return
    }
    if (text == null || text === job.text) return
    await apply(session, job.id, { text })
  }

  const reschedule = async (session: Session, job: Job) => {
    const current = draftTime(job.fireAt)
    let time: string | null
    try {
      time = await Dialog.PromptAsync({
        title: I18n.T("row.reschedule"),
        body: I18n.T("row.timeHint"),
        initial: current,
        confirmLabel: I18n.T("row.save"),
      })
    } catch {
      return
    }
    if (time == null || time === current) return
    await apply(session, job.id, { time })
  }

  Server.OnEvent("rpc.delayed-message.scheduled", { allServers: true }).Connect((event) => {
    const data = event.data as
      | {
          sessionID?: string
          id?: string
          fireAt?: number
          preview?: string
          text?: string
          directory?: string
          origin?: "user" | "agent"
        }
      | undefined
    if (!data?.sessionID || !data.id || !data.fireAt || !data.preview || !data.text || !data.directory) return
    put(keyFor(data.sessionID, event.serverId), {
      id: data.id,
      fireAt: data.fireAt,
      preview: data.preview,
      text: data.text,
      origin: data.origin,
    })
    relayPut({
      id: data.id,
      sessionID: data.sessionID,
      directory: data.directory,
      fireAt: data.fireAt,
      serverId: event.serverId,
    })
  })

  const forget = (event: ServerEvent) => {
    const data = event.data as { sessionID?: string; id?: string } | undefined
    if (data?.sessionID && data.id) drop(keyFor(data.sessionID, event.serverId), data.id)
  }

  Server.OnEvent("rpc.delayed-message.fired", { allServers: true }).Connect(forget)
  Server.OnEvent("rpc.delayed-message.cancelled", { allServers: true }).Connect(forget)
  Sessions.RoutedChanged.Connect((session) => {
    if (session) forceLoad(session)
  })
  Server.Connected.Connect((live) => {
    if (live) loadRouted(true)
  })
  loadRouted(false)

  ctx.Disposing.Connect(() => {
    if (clock !== undefined) clearInterval(clock)
    for (const timer of retries.values()) clearTimeout(timer)
    retries.clear()
    retryAttempts.clear()
  })

  pill = ctx.AddComposerPill({
    id: "pending",
    show(props) {
      const session = current(props)
      ensureLoaded(session)
      const list = jobs[keyFor(session.id, session.serverId)] ?? []
      if (list.length === 0) return undefined
      return {
        label: I18n.T("pill.count", { count: list.length }),
        icon: "notifications",
        title: I18n.T("menu.title"),
      }
    },
    renderMenu(view, props) {
      const session = current(props)
      const key = keyFor(session.id, session.serverId)
      const list = jobs[key] ?? []
      return view.Memo(
        `delayed-message:${key}`,
        `${changed.Version()}:${tick.Version()}:${I18n.Locale().tag}:${session.serverId}:${session.directory}`,
        () =>
          ui.col({ w: "full", gap: 4, pad: 4 }, [
            ui.text(I18n.T("menu.title"), { size: 12, color: "text-weak", px: 8, py: 4 }),
            ...ui.each(
              list,
              (job) => job.id,
              (job) =>
                `${I18n.Locale().tag}:${session.directory}:${tick.Version()}:${JSON.stringify(job)}`,
              (job) =>
                ui.row(
                  {
                    key: job.id,
                    w: "full",
                    minH: 28,
                    px: 4,
                    gap: 6,
                    align: "center",
                    radius: 4,
                    hover: "surface-hover",
                    hoverGroup: true,
                  },
                  [
                    ui.text(when(I18n, job.fireAt), { minW: 42, weight: "medium", tabular: true }),
                    ui.text(job.origin === "agent" ? "✦" : "•", {
                      w: 12,
                      size: 11,
                      color: "text-muted",
                      textAlign: "center",
                      label: I18n.T(job.origin === "agent" ? "row.agent" : "row.user"),
                      help: I18n.T(job.origin === "agent" ? "row.agent" : "row.user"),
                    }),
                    ui.text(job.preview, {
                      grow: 1,
                      shrink: true,
                      minW: 0,
                      color: "text-muted",
                      noWrap: true,
                      truncate: true,
                    }),
                    ui.row({ w: 104, minW: 104, h: 20, shrink: false, justify: "end", align: "center" }, [
                      ui.text(left(I18n, job.fireAt), {
                        w: "full",
                        size: 11,
                        color: "text-muted",
                        textAlign: "end",
                        tabular: true,
                        hoverGroupColor: "#00000000",
                      }),
                      ui.row(
                        {
                          pin: { right: 0, top: 0, bottom: 0 },
                          align: "center",
                          gap: 2,
                          revealOnHover: true,
                        },
                        [
                          ui.iconButton({
                            icon: "enter",
                            size: "small",
                            variant: "ghost",
                            color: "text-muted",
                            label: I18n.T("row.send"),
                            help: I18n.T("row.send"),
                            onPress: view.Handler(() => void sendNow(session, job.id)),
                          }),
                          ui.iconButton({
                            icon: "edit",
                            size: "small",
                            variant: "ghost",
                            color: "text-muted",
                            label: I18n.T("row.edit"),
                            help: I18n.T("row.edit"),
                            onPress: view.Handler(() => void editText(session, job)),
                          }),
                          ui.iconButton({
                            icon: "refresh",
                            size: "small",
                            variant: "ghost",
                            color: "text-muted",
                            label: I18n.T("row.reschedule"),
                            help: I18n.T("row.reschedule"),
                            onPress: view.Handler(() => void reschedule(session, job)),
                          }),
                          ui.iconButton({
                            icon: "xmark-small",
                            size: "small",
                            variant: "ghost",
                            color: "text-muted",
                            label: I18n.T("row.cancel"),
                            help: I18n.T("row.cancel"),
                            onPress: view.Handler(() => void cancel(session, job.id)),
                          }),
                        ],
                      ),
                    ]),
                  ],
                ),
            ),
          ]),
      )
    },
  })
})
