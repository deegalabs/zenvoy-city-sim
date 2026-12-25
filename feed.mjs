// Connects the page to the stream from serve.mjs. The static build uses
// feed-sample.mjs instead, with the same interface: message(event) receives
// each step and lost() reports a dropped connection. The returned function
// sends a command and resolves to false when the balance is too low.
export function connect(message, lost) {
  const stream = new EventSource('/events')
  stream.onmessage = ({data}) => message(JSON.parse(data))
  stream.onerror = lost
  return async (session, action, target) => {
    const res = await fetch('/control?'+new URLSearchParams({action,target}),{
      method:'POST', headers:{'X-Session':session}
    })
    if (res.status === 422) return false
    if (!res.ok) throw Error()
    return true
  }
}
