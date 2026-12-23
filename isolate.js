// The emulator's threads need a cross-origin isolated page. Where the server does not send the headers for
// that, sw.js adds them, and one reload brings the page under its control. A forced reload (Shift+Reload)
// skips the service worker, so it ends up here again and gets the same single extra reload.
{
  const folder = new URL('./', document.currentScript.src)
  const key = `isolate:${folder.pathname}` // Storage is shared with the domain's other projects.
  const root = document.documentElement

  const active = (worker) =>
    new Promise((ok, fail) => {
      const look = () => {
        if (worker.state === 'activating' || worker.state === 'activated') ok()
        else if (worker.state === 'redundant') fail(Error('The service worker was not installed.'))
      }
      worker.addEventListener('statechange', look)
      look()
    })

  const isolate = async () => {
    // Do not use serviceWorker.ready: it also accepts a worker of a parent folder, from another project.
    const registration = await navigator.serviceWorker.register(new URL('sw.js', folder), { scope: folder.pathname })
    await active(registration.installing ?? registration.waiting ?? registration.active)
    sessionStorage.setItem(key, 'tried') // Without storage this throws, and there is no reload to repeat.
    location.reload()
  }

  if (crossOriginIsolated) {
    try {
      sessionStorage.removeItem(key)
    } catch {}
  } else if (navigator.serviceWorker) {
    // Hidden, or the page would show its error for the moment before the reload.
    root.style.visibility = 'hidden'
    Promise.resolve()
      .then(() => {
        if (!sessionStorage.getItem(key)) return isolate()
        // The reload did not help. Stop here, but let the next reload by hand try once more.
        sessionStorage.removeItem(key)
        root.style.visibility = ''
      })
      .catch((error) => {
        console.warn('Cross-origin isolation is not available:', error)
        root.style.visibility = ''
      })
  }
}
