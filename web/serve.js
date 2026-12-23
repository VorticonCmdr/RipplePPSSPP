import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'

const project = resolve(fileURLToPath(import.meta.url), '../..')

const types = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json'],
  ['.map', 'application/json'],
  ['.wasm', 'application/wasm'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.woff2', 'font/woff2'],
  ['.txt', 'text/plain; charset=utf-8'],
])

// Resolve links as well, so nothing outside the root can be served.
async function inside(root, parts) {
  if (!parts.length || parts.some((part) => !part || part.startsWith('.') || /[\\/\0]/.test(part)))
    return null
  const base = await realpath(root)
  const file = await realpath(join(base, ...parts))
  return file.startsWith(base + sep) ? file : null
}

async function locate(path, games, fixtures, builds) {
  const [first, ...rest] = path.slice(1).split('/').map(decodeURIComponent)
  if (Object.hasOwn(builds, first)) {
    if (rest[0] === 'build') return inside(builds[first], rest.slice(1))
    return locate('/' + rest.join('/'), games, fixtures, {})
  }
  if (first === 'games') {
    const name = rest.join('/')
    return Object.hasOwn(games, name) ? games[name] : null
  }
  if (first === 'build') return inside(join(project, 'build/web'), rest)
  if (path === '/LICENSE.TXT') return join(project, 'LICENSE.TXT')
  if (first === 'fixtures') return fixtures ? inside(join(project, 'checks/fixtures'), rest) : null
  return inside(join(project, 'web'), path === '/' ? ['index.html'] : [first, ...rest])
}

// The isolation headers are what makes SharedArrayBuffer available to the page.
// `games` maps URL names to absolute paths. Nothing is listed or served by default.
// `builds` maps folder names to other builds of the emulator: /name/ is the player with that build.
export async function serve({ port = 0, games = {}, fixtures = false, builds = {} } = {}) {
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end()
    try {
      const file = await locate(req.url.split('?')[0], games, fixtures, builds)
      const info = file && (await stat(file))
      if (info?.isFile()) {
        if (/^\/([^/]+\/)?build\//.test(req.url)) {
          // Chrome keeps compiled WebAssembly only for responses it may store.
          const tag = `"${info.size}-${info.mtimeMs}"`
          res.setHeader('Cache-Control', 'no-cache')
          res.setHeader('ETag', tag)
          if (req.headers['if-none-match'] === tag) return res.writeHead(304).end()
        }
        res.writeHead(200, {
          'Content-Type': types.get(extname(file).toLowerCase()) ?? 'application/octet-stream',
          'Content-Length': info.size,
        })
        if (req.method === 'HEAD') return res.end()
        return pipeline(createReadStream(file), res, () => {})
      }
    } catch {
      // Missing files and malformed URLs are both simply not found.
    }
    // The browser gave up on the file just before it was sent.
    if (res.headersSent) return res.destroy()
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found\n')
  })
  await new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok))
  return { server, url: `http://127.0.0.1:${server.address().port}/` }
}

if (process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href) {
  const { url } = await serve({ port: Number(process.env.RIPPLE_PORT || 5198) })
  console.log('RipplePPSSPP at', url)
}
