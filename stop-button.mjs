import {actions, notice} from './app.mjs'

const button = document.querySelector('#stop-run')
button.onclick = async () => {
  if (button.disabled || !await actions.confirm(button,'Stop new orders?',
    'Payments already sent are still followed.','Keep running')) return
  button.disabled = true
  notice()
  try {
    const response = await fetch('/stop',{
      method:'POST', headers:{'x-stop-token':button.dataset.stopToken}, redirect:'error'
    })
    if (response.status !== 204) throw Error()
    button.textContent = 'Stop requested'
  } catch {
    button.disabled = false
    notice("Could not stop the run. Press Ctrl+C in the runner's terminal.")
  }
}
