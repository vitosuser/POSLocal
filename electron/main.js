'use strict'

const { app, BrowserWindow } = require('electron')
const path = require('path')

const dbModule = require('./db.js')
const store = require('./store.js')
const backup = require('./backup.js')

app.setName('VitPos')

// Windows: identifica la app para la barra de tareas (agrupacion y notificaciones).
// En Linux/macOS no se ejecuta, asi que no cambia el comportamiento.
if (process.platform === 'win32') {
  app.setAppUserModelId('com.vito.vitpos')
}

// En desarrollo recarga la ventana sola al guardar cambios (sin rebuildear).
// En la app instalada (empaquetada) no hace nada.
if (!app.isPackaged) {
  try {
    require('electron-reload')([
      path.join(__dirname, '..', 'src'),
      path.join(__dirname, 'preload.js')
    ])
  } catch (_) {}
}

let mainWindow = null
let db = null

const pkg = require('../package.json')

// En Windows sin empaquetar conviene el .ico (mejor en la barra de tareas).
// La app empaquetada y Linux siguen usando el PNG de siempre.
const iconoVentana = (process.platform === 'win32' && !app.isPackaged)
  ? path.join(__dirname, '..', 'build', 'icon.ico')
  : path.join(__dirname, '..', 'src', 'icon.png')

function crearVentana () {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#f5f7f6',
    autoHideMenuBar: true,
    show: false,
    title: 'VitPos',
    icon: iconoVentana,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  mainWindow.removeMenu()
  mainWindow.loadFile(path.join(__dirname, '..', 'src', 'index.html'))
  mainWindow.once('ready-to-show', () => mainWindow.show())
  mainWindow.on('closed', () => { mainWindow = null })
}

function programarBackupDiario () {
  setInterval(() => {
    try {
      db.exec('SELECT 1')
    } catch (_) { return }
    const s = store.obtenerSettings(db)
    if (s.backup_activado !== '1' || s.backup_frecuencia !== 'diario') return
    if (!s.backup_hora) return
    const hoy = new Date()
    const p = (n) => String(n).padStart(2, '0')
    const ahora = `${p(hoy.getHours())}:${p(hoy.getMinutes())}`
    const fechaHoy = `${hoy.getFullYear()}-${p(hoy.getMonth() + 1)}-${p(hoy.getDate())}`
    // solo un backup por dia
    if (/^\d{4}-\d{2}-\d{2}/.test(s.backup_ultimo) && s.backup_ultimo.startsWith(fechaHoy)) return
    if (ahora >= s.backup_hora) {
      const r = backup.ejecutarBackup(db, s.backup_carpeta)
      if (r.ok) {
        store.guardarSettings(db, { backup_ultimo: r.fecha, backup_ultimo_archivo: r.archivo })
      }
    }
  }, 60 * 1000)
}

// Reintenta los comprobantes que quedaron pendientes (sin conexion con ARCA).
function programarFacturasPendientes (facturador) {
  const correr = () => {
    try {
      if (store.obtenerSettings(db).arca_habilitado !== '1') return
      facturador.procesarPendientes().catch(() => {})
    } catch (_) {}
  }
  setTimeout(correr, 5 * 1000)
  setInterval(correr, 2 * 60 * 1000)
}

function backupAlCerrar () {
  try {
    db.exec('SELECT 1')
  } catch (_) { return }
  const s = store.obtenerSettings(db)
  if (s.backup_activado === '1' && s.backup_frecuencia === 'cierre') {
    const r = backup.ejecutarBackup(db, s.backup_carpeta)
    if (r.ok) {
      store.guardarSettings(db, { backup_ultimo: r.fecha, backup_ultimo_archivo: r.archivo })
    }
  }
}

app.whenReady().then(() => {
  db = dbModule.openDb(app.getPath('userData'))

  // expone db para que ipc.js y demas lo usen
  const { registrarIpc } = require('./ipc.js')
  const { Facturador } = require('./arca/facturador.js')
  const facturador = new Facturador(db)
  registrarIpc({ db, app, facturador })
  programarFacturasPendientes(facturador)

  crearVentana()
  programarBackupDiario()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) crearVentana()
  })
})

app.on('before-quit', () => {
  if (db) backupAlCerrar()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})