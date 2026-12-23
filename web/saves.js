// The Saves dialog: save states of the running game, and export and import of the whole Memory Stick.
import { exportStick, readBackup, readStick, writeBackup } from './backup.js'

const $ = (id) => document.getElementById(id)
const size = (bytes) => (bytes < 1e5 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`)
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`

// ask(load, slot) sends a request to the emulator. canImport() tells whether no program is open.
export function createSaves({ ask, canImport }) {
  let slots = null // null until a program runs
  let waiting = false // One request at a time.
  let storage = 'saved' // saving, saved or failed
  let unstored = false // A state was made but is not in storage yet.
  let backup = null // Read and checked, waiting for the player's yes.
  let pictures = []

  const say = (text, bad = false) => {
    $('savesMessage').textContent = text
    $('savesMessage').className = bad ? 'bad' : ''
  }

  function drawSlots() {
    pictures.forEach((url) => URL.revokeObjectURL(url))
    pictures = []
    $('noSlots').hidden = Boolean(slots)
    $('slots').replaceChildren(
      ...(slots ?? []).map((state, slot) => {
        const item = document.createElement('li')
        const picture = document.createElement('div')
        picture.className = 'picture'
        if (state?.picture) {
          const image = document.createElement('img')
          image.alt = ''
          image.src = URL.createObjectURL(new Blob([state.picture], { type: 'image/jpeg' }))
          pictures.push(image.src)
          picture.append(image)
        } else picture.textContent = state ? 'No picture' : 'Empty'
        const time = document.createElement('p')
        time.textContent = state
          ? new Date(state.time).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })
          : `Slot ${slot + 1}`
        const button = (text, act) => {
          const element = document.createElement('button')
          element.textContent = text
          element.disabled = waiting
          element.ariaLabel = `${text} slot ${slot + 1}`
          element.onclick = () => act(element)
          return element
        }
        const save = button('Save', (element) => {
          // Replacing a state cannot be undone, so it takes a second click.
          if (state && element.textContent === 'Save') {
            element.textContent = 'Replace?'
            element.ariaLabel = `Replace slot ${slot + 1}?`
            element.onblur = drawSlots
          } else request(false, slot)
        })
        const load = button('Load', () => request(true, slot))
        load.disabled ||= !state
        const row = document.createElement('div')
        row.append(save, load)
        item.append(picture, time, row)
        return item
      }),
    )
  }

  function request(load, slot) {
    waiting = true
    say(load ? 'Loading…' : 'Saving…')
    drawSlots()
    ask(load, slot)
  }

  async function drawStick() {
    const files = await readStick()
    const saves = new Set(files.map(({ path }) => /^PSP\/SAVEDATA\/([^/]+)\//.exec(path)?.[1]).filter(Boolean))
    const states = files.filter(({ path }) => path.endsWith('.ppst')).length
    const total = files.reduce((sum, { file }) => sum + file.size, 0)
    $('stick').textContent = files.length
      ? `${count(saves.size, 'saved game', 'saved games')} and ${count(states, 'save state', 'save states')}, ${size(total)}`
      : 'No saves yet'
    $('export').disabled = !files.length
    $('import').disabled = !canImport()
    $('importNote').hidden = canImport()
  }
  const refresh = () => drawStick().catch((error) => say(`Your saves could not be read: ${error.message}`, true))

  $('saves').onclick = () => {
    say('')
    endImport()
    drawSlots()
    refresh()
    $('savesDialog').showModal()
  }
  $('closeSaves').onclick = () => $('savesDialog').close()

  $('export').onclick = async () => {
    try {
      say('Preparing the export…')
      const link = document.createElement('a')
      link.href = URL.createObjectURL(await exportStick())
      link.download = `psp-saves-${new Date().toISOString().slice(0, 10)}.zip`
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 60000)
      say('Exported.')
    } catch (error) {
      say(error.message, true)
    }
  }

  function endImport() {
    backup = null
    $('confirmImport').hidden = true
  }
  $('import').onclick = () => $('backup').click()
  $('backup').onchange = async () => {
    const [file] = $('backup').files
    $('backup').value = ''
    if (!file) return
    endImport()
    say('Checking the file…')
    try {
      backup = await readBackup(file)
      say('')
      $('importText').textContent =
        `Import ${count(backup.files.size, 'file', 'files')}?` +
        (backup.replaced ? ` This replaces ${backup.replaced} that you already have.` : '')
      $('confirmImport').hidden = false
    } catch (error) {
      say(error.message, true)
    }
  }
  $('cancelImport').onclick = endImport
  $('doImport').onclick = async () => {
    const chosen = backup
    endImport()
    try {
      say('Importing…')
      await writeBackup(chosen)
      say('Imported.')
    } catch (error) {
      say(`The import failed: ${error.message}`, true)
    }
    refresh()
  }

  // Leaving now would lose what is still being written.
  addEventListener('beforeunload', (event) => storage === 'saving' && event.preventDefault())

  // Handles the emulator's messages about saves. Returns a text for the player if something went wrong.
  return function receive(message) {
    if (message.type === 'slots') {
      slots = message.slots
      // A redraw would take away the "Replace?" the player is about to click.
      if ($('savesDialog').open && !$('slots').contains(document.activeElement)) drawSlots()
    } else if (message.type === 'state') {
      waiting = false
      unstored = message.ok && !message.load && storage === 'saving'
      if (!message.ok) say(message.message || 'That did not work.', true)
      else if (!unstored) say(message.load ? 'Loaded.' : 'Saved.')
      if (message.ok && message.load) $('savesDialog').close()
      else drawSlots()
    } else if (message.type === 'storage') {
      storage = message.state
      if (unstored && storage !== 'saving') {
        unstored = false
        say(storage === 'saved' ? 'Saved.' : 'This save could not be stored.', storage === 'failed')
      }
      if (storage === 'saved') {
        navigator.storage.persist() // Ask Chrome not to clear the saves when the disk gets full.
        if ($('savesDialog').open) refresh()
      }
      if (storage === 'failed') return `Your last save was not stored: ${message.error}. Export your saves before you close this page.`
    }
  }
}
