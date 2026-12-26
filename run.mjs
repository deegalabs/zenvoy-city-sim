import {agents} from './model.mjs'
import {timer} from './feed-file.mjs'
import {feedWriter} from './feed-writer.mjs'
import {client, ready, socketTransport} from './daemon.mjs'
import {settings} from './settings.mjs'
import {agent} from './agent.mjs'

export async function runAgents(file, {clock=timer, transport=socketTransport, signals=process, print=console.log} = {}) {
  const {run,wallets,feed,agents:plans,limits,maxFeeZats,pauseSeconds,retryWindowSeconds} = settings(file)
  const counts = {purchases:0, refusals:0, unknown:0, unresolved:0, unpaid:0, unmapped:0, zats:0, counted:0}
  const orders = new AbortController()
  const controller = new AbortController()
  const daemon = client(clock,transport,controller.signal)
  const payments = new Set()
  let writer, start, deadline, pulse, drain, failure
  let inFlight = 0, nextReport = 60000

  function report() {
    print(Object.entries(counts).map(([key,n])=>key+'='+n).join(' '))
  }
  function stop(message) {
    if (message) failure ??= Error(message)
    if (orders.signal.aborted) return
    orders.abort()
    if (!writer) controller.abort()
    else drain = clock.set(()=>controller.abort(),60000)
  }
  const interrupt = ()=>stop()
  function heartbeat() {
    try { writer.append({what:'heartbeat'}) }
    catch (error) { return stop(error.message) }
    if (clock.now()-start >= nextReport) {
      report()
      nextReport += 60000
    }
    pulse = clock.set(heartbeat,20000)
  }
  const session = {
    counts, print, stop, number:run, retryWindowSeconds,
    pause:()=>daemon.pause(pauseSeconds*1000,orders.signal),
    write(event) {
      try {
        if (event.what === 'paid') {
          if (payments.has(event.txid)) throw Error('Payment already counted')
          payments.add(event.txid)
        }
        writer.append({...event,t:Math.floor((clock.now()-start)/1000)})
      } catch (error) {
        stop(error.message)
        throw error
      }
    },
    count(max) { counts.counted += max + maxFeeZats },
    reserve(max) {
      if (orders.signal.aborted) return
      const cost = max + maxFeeZats
      if (clock.now()-start >= limits.minutes*60000 || cost > limits.zats-counts.counted) return stop()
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

  signals.on('SIGINT',interrupt)
  signals.on('SIGTERM',interrupt)
  try {
    try { await Promise.all(agents.map(name=>ready(plans[name].socket,daemon.call))) }
    catch (error) { if (!orders.signal.aborted) throw error }
    if (orders.signal.aborted) return
    writer = feedWriter(feed,{run,wallets})
    start = clock.now()
    deadline = clock.set(interrupt,limits.minutes*60000)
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
    signals.off('SIGINT',interrupt)
    signals.off('SIGTERM',interrupt)
    writer?.close()
    report()
  }
}

if (import.meta.main) {
  try { await runAgents(process.argv[2]) }
  catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
