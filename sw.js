// Adds the headers for cross-origin isolation on servers that cannot send them. See isolate.js.
// Only pages and worker scripts need them. Everything else, above all the large core files, is left to
// Chrome, which streams, revalidates and caches it as usual. Only its cache of compiled WebAssembly stays
// off for pages with a service worker. Passing the file through here in any way did not bring it back.
// There is no offline cache on purpose: it could only serve outdated files.
const isolated = new Set(['document', 'iframe', 'frame', 'worker', 'sharedworker'])

addEventListener('install', () => skipWaiting())

addEventListener('fetch', (event) => {
  const { request } = event
  if (isolated.has(request.destination) && request.url.startsWith(registration.scope))
    event.respondWith(answer(request))
})

async function answer(request) {
  // Always ask for the current page, because it names the folders of the release it belongs to.
  const response = await fetch(request, request.mode === 'navigate' ? { cache: 'no-cache' } : undefined)
  if (!response.status) return response // A redirect, which Chrome follows itself.
  const headers = new Headers(response.headers)
  headers.set('Cross-Origin-Opener-Policy', 'same-origin')
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp')
  headers.set('Cross-Origin-Resource-Policy', 'same-origin')
  const { status, statusText } = response
  return new Response(response.body, { status, statusText, headers })
}
