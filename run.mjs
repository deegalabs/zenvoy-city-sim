import {closeSync, openSync, realpathSync} from 'node:fs'
import {basename, dirname, join} from 'node:path'
import {mayContinue} from './stop-file.mjs'
import {agents} from './model.mjs'
import {timer} from './feed-file.mjs'
import {feedWriter} from './feed-writer.mjs'
import {client, ready, socketTransport} from './daemon.mjs'
import {settings} from './settings.mjs'
import {agent} from './agent.mjs'

const drainMs = 240000
const stopSignals = ['SIGINT','SIGTERM','SIGHUP']

function lockRun(feed,run,stopFile) {
  const dir = realpathSync.native(dirname(feed))
  const lock = join(dir,'run'+run+'.lock')
  const stop = join(realpathSync.native(dirname(stopFile)),basename(stopFile))
  if (stop===lock || stop===join(dir,basename(feed))) throw Error('Use a separate stopFile')
  try { closeSync(openSync(lock,'wx',0o600)) }
  catch { throw Error('Cannot lock run '+run+'. Use a new run number.') }
}

export async function runAgents(file, {clock=timer, transport=socketTransport, signals=process, print=console.log} = {}) {
  const {run,wallets,feed,stopFile,agents:plans,limits,maxFeeZats,pauseSeconds,retryWindowSeconds} = settings(file)
  const counts = {purchases:0, refusals:0, mismatched:0, unknown:0, unresolved:0, unpaid:0, unmapped:0, zats:0, counted:0}
  const orders = new AbortController()
  const controller = new AbortController()
  const daemon = client(clock,transport,controller.signal)
  let writer, start, deadline, pulse, drain, failure
  let inFlight = 0, nextReport = 60000, interrupted = false
  const cost = max => max + maxFeeZats

  function report() {
    print(Object.entries(counts).map(([key,n])=>key+'='+n).join(' '))
  }
  function stop(message) {
    if (message) failure ??= Error(message)
    if (orders.signal.aborted) return
    orders.abort()
    if (!writer) controller.abort()
    else drain = clock.set(()=>controller.abort(),drainMs)
  }
  function interrupt() {
    if (interrupted) controller.abort()
    interrupted = true
    stop()
  }
  function heartbeat() {
    if (!mayContinue(stopFile)) stop()
    try { writer.append({what:'heartbeat'}) }
    catch (error) { return stop(error.message) }
    if (clock.now()-start >= nextReport) {
      report()
      nextReport += 60000
    }
    pulse = clock.set(heartbeat,20000)
  }
  const session = {
    counts, print, stop, payments:new Set(), number:run, retryWindowSeconds,
    pause:()=>daemon.pause(pauseSeconds*1000,orders.signal),
    write(event) {
      try {
        writer.append({...event,t:Math.floor((clock.now()-start)/1000)})
      } catch (error) {
        stop(error.message)
        throw error
      }
    },
    count(max) { counts.counted += cost(max) },
    reserve(max) {
      if (orders.signal.aborted) return
      if (!mayContinue(stopFile)) return stop()
      if (clock.now()-start >= limits.minutes*60000 || cost(max) > limits.zats-counts.counted) return stop()
      this.count(max)
      inFlight++
      if (++counts.purchases === limits.purchases) stop()
      return counts.purchases
    },
    settle(max,spent) {
      inFlight--
      // An unknown amount keeps the full reservation, including the fee.
      if (spent !== undefined) {
        counts.counted -= max - spent
        if (spent === 0) counts.counted -= maxFeeZats
        counts.zats += spent
        if (spent > max) stop('Daemon payment exceeded the configured maximum')
      }
      if (!inFlight && counts.counted >= limits.zats) stop()
    }
  }

  for (const signal of stopSignals) signals.on(signal,interrupt)
  try {
    if (!mayContinue(stopFile)) throw Error('Check stopFile and its directory')
    try { await Promise.all(agents.map(name=>ready(plans[name].socket,daemon.call))) }
    catch (error) { if (!orders.signal.aborted) throw error }
    if (orders.signal.aborted) return
    lockRun(feed,run,stopFile)
    writer = feedWriter(feed,{run,wallets})
    start = clock.now()
    deadline = clock.set(stop,limits.minutes*60000)
    pulse = clock.set(heartbeat,20000)
    await Promise.all(agents.map(async name=>{
      try { await agent(name,plans[name],session,daemon) }
      catch (error) { stop(error.message) }
    }))
    if (failure) throw failure
    return counts
  } finally {
    controller.abort()
    for (const id of [deadline,pulse,drain]) if (id !== undefined) clock.clear(id)
    for (const signal of stopSignals) signals.off(signal,interrupt)
    writer?.close()
    report()
  }
}

if (import.meta.main) {
  try {
    const counts = await runAgents(process.argv[2])
    if (counts?.unknown || counts?.unresolved) process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
