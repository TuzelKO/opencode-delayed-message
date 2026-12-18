import plugin from "@opencode/plugin"

type PendingJob = {
  id: string
  sessionID: string
  directory: string
  fireAt: number
  serverId?: string
}

const MaxTimer = 2 ** 31 - 1

const withServer = (job: PendingJob): PendingJob & { serverId: string } => ({
  ...job,
  serverId: job.serverId ?? "local",
})

const sameJob = (left: PendingJob, right: PendingJob) =>
  left.fireAt === right.fireAt &&
  left.directory === right.directory &&
  (left.serverId ?? "local") === (right.serverId ?? "local")

const signature = (job: PendingJob) => `${job.fireAt}\n${job.directory}\n${job.serverId ?? "local"}`

export default plugin.defineApp((ctx) => {
  const { Server, Store } = ctx.services
  const jobs = Store.Value<PendingJob[]>("pending", [])
  const timers = new Map<string, number>()
  const active = new Map<string, PendingJob>()
  const generations = new Map<string, number>()
  const failures = new Map<string, number>()
  const stale = new Map<string, string>()
  const recoveryAttempts = new Map<string, number>()

  const generationOf = (id: string) => generations.get(id) ?? 0

  const stop = (id: string) => {
    const timer = timers.get(id)
    if (timer !== undefined) clearTimeout(timer)
    timers.delete(id)
  }

  const bump = (id: string) => {
    generations.set(id, (generations.get(id) ?? 0) + 1)
  }

  const removeStored = (id: string) => {
    const current = jobs.Get()
    if (current.some((job) => job.id === id)) jobs.Set(current.filter((job) => job.id !== id))
  }

  const forget = (id: string) => {
    stop(id)
    active.delete(id)
    failures.delete(id)
    stale.delete(id)
    recoveryAttempts.delete(id)
    bump(id)
    removeStored(id)
  }

  const recordFailure = (id: string) => {
    const count = (failures.get(id) ?? 0) + 1
    if (count < 5) {
      failures.set(id, count)
      return true
    }
    forget(id)
    return false
  }

  const schedule = (job: PendingJob, generation: number, delay: number) => {
    if (generation !== generationOf(job.id)) return
    stop(job.id)
    timers.set(job.id, setTimeout(() => void fire(job, generation), delay))
  }

  const scheduleRecovery = (job: PendingJob, generation: number, delay: number) => {
    if (generation !== generationOf(job.id)) return
    if (stale.get(job.id) !== signature(job)) return
    stop(job.id)
    timers.set(job.id, setTimeout(() => void recover(job, generation), delay))
  }

  const retryRecovery = (job: PendingJob, generation: number, failed: boolean) => {
    if (generation !== generationOf(job.id)) return
    if (stale.get(job.id) !== signature(job)) return
    const current = jobs.Get().find((item) => item.id === job.id)
    if (!current || !sameJob(current, job)) {
      stale.delete(job.id)
      recoveryAttempts.delete(job.id)
      return
    }
    const attempt = (recoveryAttempts.get(job.id) ?? 0) + 1
    recoveryAttempts.set(job.id, attempt)
    if (failed && !recordFailure(job.id)) return
    if (attempt >= 5) {
      stale.delete(job.id)
      recoveryAttempts.delete(job.id)
      return
    }
    scheduleRecovery(job, generation, Math.min(1_000 * 2 ** (attempt - 1), 15_000))
  }

  const arm = (job: PendingJob) => {
    const normalized = withServer(job)
    stop(normalized.id)
    active.set(normalized.id, normalized)
    const generation = generationOf(normalized.id)
    const delay = normalized.fireAt - Date.now()
    if (delay > MaxTimer - 1) schedule(normalized, generation, MaxTimer - 1)
    else schedule(normalized, generation, Math.max(0, delay))
  }

  const fire = async (job: PendingJob, generation: number) => {
    if (generation !== generationOf(job.id)) return
    stop(job.id)
    if (Date.now() < job.fireAt) {
      arm(job)
      return
    }
    try {
      const response = await Server.RpcAsync<{ output?: { status: string } }>(
        "delayed-message",
        "deliver",
        { sessionID: job.sessionID, id: job.id, expectedFireAt: job.fireAt },
        { server: job.serverId ?? "local", directory: job.directory },
      )
      if (generation !== generationOf(job.id)) return
      const output = response.json?.output
      if (!response.ok || !output) throw new Error(response.error ?? "Delayed message RPC failed")
      const { status } = output
      if (status === "delivered" || status === "missing") {
        forget(job.id)
        return
      }
      if (status === "stale") {
        stop(job.id)
        active.delete(job.id)
        failures.delete(job.id)
        stale.set(job.id, signature(job))
        recoveryAttempts.set(job.id, 0)
        bump(job.id)
        void recover(job, generationOf(job.id))
        return
      }
      if (status === "failed" && !recordFailure(job.id)) return
      schedule(job, generation, status === "busy" ? 2_000 : 30_000)
    } catch {
      if (generation !== generationOf(job.id)) return
      if (recordFailure(job.id)) schedule(job, generation, 15_000)
    }
  }

  const recover = async (job: PendingJob, generation: number) => {
    if (generation !== generationOf(job.id)) return
    const marked = signature(job)
    if (stale.get(job.id) !== marked) return
    stop(job.id)
    const stored = jobs.Get().find((item) => item.id === job.id)
    if (!stored || !sameJob(stored, job)) {
      stale.delete(job.id)
      recoveryAttempts.delete(job.id)
      return
    }
    const version = jobs.Version()
    try {
      const response = await Server.RpcAsync<{ output?: { jobs: Array<{ id: string; fireAt: number }> } }>(
        "delayed-message",
        "pending",
        { sessionID: job.sessionID },
        { server: job.serverId ?? "local", directory: job.directory },
      )
      if (generation !== generationOf(job.id)) return
      if (stale.get(job.id) !== marked) return
      const current = jobs.Get().find((item) => item.id === job.id)
      if (!current || !sameJob(current, job)) {
        stale.delete(job.id)
        recoveryAttempts.delete(job.id)
        return
      }
      const output = response.json?.output
      if (!response.ok || !output) throw new Error(response.error ?? "Delayed message RPC failed")
      if (jobs.Version() !== version) {
        retryRecovery(job, generation, false)
        return
      }
      syncSession(job, output.jobs)
      stale.delete(job.id)
      failures.delete(job.id)
      recoveryAttempts.delete(job.id)
    } catch {
      retryRecovery(job, generation, true)
    }
  }

  const syncSession = (session: PendingJob, list: Array<{ id: string; fireAt: number }>) => {
    const current = jobs.Get()
    const keep = current.filter(
      (job) =>
        !((job.serverId ?? "local") === (session.serverId ?? "local") && job.sessionID === session.sessionID),
    )
    jobs.Set(
      [
        ...keep,
        ...list.map((job) => ({
          id: job.id,
          sessionID: session.sessionID,
          directory: session.directory,
          fireAt: job.fireAt,
          serverId: session.serverId ?? "local",
        })),
      ].sort((a, b) => a.fireAt - b.fireAt),
    )
  }

  const reconcile = () => {
    const list = jobs.Get().map(withServer)
    const current = new Map(list.map((job) => [job.id, job]))
    for (const [id, scheduled] of active) {
      const next = current.get(id)
      if (!next || !sameJob(scheduled, next)) {
        stop(id)
        active.delete(id)
        failures.delete(id)
        stale.delete(id)
        recoveryAttempts.delete(id)
        bump(id)
      }
    }
    for (const job of list) {
      const marked = stale.get(job.id)
      if (marked === signature(job)) continue
      if (marked !== undefined) {
        stale.delete(job.id)
        recoveryAttempts.delete(job.id)
      }
      const scheduled = active.get(job.id)
      if (!scheduled || !sameJob(scheduled, job)) arm(job)
    }
  }

  const poll = setInterval(reconcile, 250)
  reconcile()

  ctx.Disposing.Connect(() => {
    clearInterval(poll)
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    active.clear()
    stale.clear()
    recoveryAttempts.clear()
  })
})
