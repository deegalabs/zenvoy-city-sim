import {actions, notice} from './app.mjs'

const button = document.querySelector('#stop-run')
const ready = button.textContent
let run = 0
actions.onNewRun = () => {
  run++
  button.textContent = ready
  button.disabled = false
  notice()
}
button.onclick = async () => {
  if (button.disabled || !await actions.confirm(button,'Stop new orders?',
    'Payments already sent are still followed.','Keep running')) return
  const requested = run
  button.disabled = true
  notice('Requesting stop…',button).focus()
  try {
    const response = await fetch('/stop',{
      method:'POST', headers:{'x-stop-token':button.dataset.stopToken}, redirect:'error', signal:AbortSignal.timeout(5000)
    })
    if (response.status !== 204) throw Error()
    if (requested !== run) return
    button.textContent = 'Stop requested'
    notice('Stop requested. The runner confirms it in its terminal.',button)
  } catch {
    if (requested !== run) return
    button.disabled = false
    notice("Stop not confirmed. Press Ctrl+C in the runner's terminal or create the stop file by hand. If the reader was restarted, reload the page.",button)
  }
}
