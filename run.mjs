import {closeSync, openSync, realpathSync, unlinkSync, writeFileSync} from 'node:fs'
import {basename, dirname, join} from 'node:path'
import {mayContinue} from './stop-file.mjs'
import {agents} from './model.mjs'
import {timer} from './feed-file.mjs'
import {feedWriter} from './feed-writer.mjs'
import {client, ready, socketTransport} from './daemon.mjs'
import {settings} from './settings.mjs'
import {agent} from './agent.mjs'

const drainMs = 400000
const stopSignals = ['SIGINT','SIGTERM','SIGHUP']

function openRun(feed,stopFile,run,wallets) {
  const failed = 'Could not create the lock for run '+run
  let dir
  try { dir = realpathSync.native(dirname(feed)) }
  catch { throw Error(failed) }
  const base = join(dir,'run'+run)
  const lock = base+'.lock', report = base+'.report.txt'
  const stop = join(realpathSync.native(dirname(stopFile)),basename(stopFile))
  if ([lock,report,join(dir,basename(feed))].includes(stop)) throw Error('Use a separate stopFile')
  try { closeSync(openSync(lock,'wx',0o600)) }
  catch (error) {
    if (error.code === 'EEXIST') throw Error('Cannot lock run '+run+'. Use a new run number.')
    throw Error(failed)
  }
  let fd, writer
  try {
    fd = openSync(report,'wx',0o600)
    writer = feedWriter(feed,{run,wallets})
  } catch (error) {
    if (fd !== undefined) { closeSync(fd); unlinkSync(report) }
    unlinkSync(lock)
    throw fd === undefined ? Error('Cannot create run report') : error
  }
  return {
    append:writer.append,
    finish(lines) {
      try { writeFileSync(fd,lines.join('\n')+'\n') }
      finally { closeSync(fd); writer.close() }
    }
  }
}

export async function runAgents(file, {clock=timer, transport=socketTransport, signals=process, print=console.log} = {}) {
  const {run,wallets,feed,stopFile,agents:plans,limits,maxFeeZats,pauseSeconds,retryWindowSeconds} = settings(file)
  const counts = {purchases:0, refusals:0, mismatched:0, unknown:0, unresolved:0, unpaid:0, unmapped:0, zats:0, counted:0}
  const orders = new AbortController()
  const controller = new AbortController()
  const daemon = client(clock,transport,controller.signal)
  const details = []
  let writer, start, deadline, pulse, drain, failure
  let inFlight = 0, nextReport = 60000, interrupted = false
  const cost = max => max + maxFeeZats
  const duration = limits.minutes*60000

  const totals = ()=>Object.entries(counts).map(([key,n])=>key+'='+n).join(' ')
  function report(line) {
    details.push(line)
    print(line)
  }
  function fail(message) {
    if (failure) return
    failure = Error(message)
    if (orders.signal.aborted) report(message)
    else stop(message)
  }
  function stop(cause) {
    if (orders.signal.aborted) return
    report('Stopping on '+cause)
    orders.abort()
    if (!writer) controller.abort()
    else drain = clock.set(()=>controller.abort('timeout'),drainMs)
  }
  function interrupt(signal) {
    if (!interrupted && signal === 'SIGINT' && orders.signal.aborted) {
      print('Press Ctrl+C again to end the wait.')
    }
    if (interrupted && signal !== 'SIGHUP') controller.abort()
    interrupted = true
    stop(signal)
  }
  function heartbeat() {
    if (!mayContinue(stopFile)) stop('stopFile')
    try { writer.append({what:'heartbeat'}) }
    catch (error) { return fail(error.message) }
    if (clock.now()-start >= nextReport) {
      print(totals())
      nextReport += 60000
    }
    pulse = clock.set(heartbeat,20000)
  }
  const session = {
    counts, print, fail, report, payments:new Set(), retryWindowSeconds,
    pause:()=>daemon.pause(pauseSeconds*1000,orders.signal),
    write(event) {
      try {
        writer.append({...event,t:Math.floor((clock.now()-start)/1000)})
      } catch (error) {
        fail(error.message)
        throw error
      }
    },
    count(max) { counts.counted += cost(max) },
    reserve(max) {
      if (orders.signal.aborted) return
      if (!mayContinue(stopFile)) return stop('stopFile')
      if (clock.now()-start >= duration) return stop('time limit')
      if (cost(max) > limits.zats-counts.counted) return stop('spending limit')
      this.count(max)
      inFlight++
      if (++counts.purchases === limits.purchases) stop('purchase limit')
      return counts.purchases
    },
    settle(max,spent) {
      inFlight--
      // An unknown amount keeps the full reservation, including the fee.
      if (spent !== undefined) {
        counts.counted -= max - spent
        if (spent === 0) counts.counted -= maxFeeZats
        counts.zats += spent
        if (spent > max) fail('Daemon payment exceeded the configured maximum')
      }
      if (!inFlight && counts.counted >= limits.zats) stop('spending limit')
    }
  }

  const handlers = stopSignals.map(signal=>[signal,()=>interrupt(signal)])
  for (const [signal,handler] of handlers) signals.on(signal,handler)
  try {
    if (!mayContinue(stopFile)) throw Error('Check stopFile and its directory')
    try { await Promise.all(agents.map(name=>ready(plans[name].socket,daemon.call))) }
    catch (error) { if (!orders.signal.aborted) throw error }
    if (orders.signal.aborted) return
    writer = openRun(feed,stopFile,run,wallets)
    start = clock.now()
    print('Stop file '+stopFile)
    deadline = clock.set(()=>stop('time limit'),duration)
    pulse = clock.set(heartbeat,20000)
    await Promise.all(agents.map(async name=>{
      try { await agent(name,plans[name],session,daemon) }
      catch (error) { fail(error.message) }
    }))
    if (failure) throw failure
    return counts
  } catch (error) {
    if (writer && !failure) report(error.message)
    failure = error
    throw error
  } finally {
    controller.abort()
    for (const id of [deadline,pulse,drain]) if (id !== undefined) clock.clear(id)
    report(totals())
    try {
      writer?.finish(details)
      if (writer && failure) failure.reported = true
    } catch (error) {
      const message = 'Cannot write run report ('+error.message+')'
      if (!failure) throw Error(message)
      print(message)
    } finally {
      for (const [signal,handler] of handlers) signals.off(signal,handler)
    }
  }
}

if (import.meta.main) {
  for (const stream of [process.stdout,process.stderr]) stream.on('error',()=>{})
  try {
    const counts = await runAgents(process.argv[2])
    if (counts?.unknown || counts?.unresolved || counts?.mismatched) process.exitCode = 1
  } catch (error) {
    if (!error.reported) console.error(error.message)
    process.exitCode = 1
  }
}
