'use strict'

const { ipcMain, BrowserWindow, dialog, app, shell, safeStorage, nativeImage } = require('electron')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const store = require('./store.js')
const backup = require('./backup.js')
const facturas = require('./facturas.js')
const lector = require('./lector-facturas.js')
const ticket = require('./printer/ticket.js')
const red = require('./printer/red.js')
const { exportarReportePdf } = require('./reporte-pdf.js')

const pkg = require('../package.json')

function registrarIpc (ctx) {
  const { db, app } = ctx

  const enviarBuffer = async (settings, buffer) => {
    const modo = settings.imp_papel === 'serie' || settings.imp_papel === 'red'
      ? settings.imp_papel
      : settings.imp_tipo_conexion
    if (modo === 'red') {
      return red.imprimirPorRed(settings.imp_ip, settings.imp_puerto_red, buffer)
    }
    if (modo === 'serie') {
      return imprimirPorSerie(settings.imp_serie_puerto, settings.imp_serie_baudrate, buffer)
    }
    throw new Error('Tipo de impresora no soportado: usa Red o Serie')
  }

  const imprimirTicket = async (venta, settings) => {
    const papel = settings.imp_papel
    if (papel === 'desactivada') return { ok: false, omitido: true }

    const datos = {
      settings, ventaId: venta.id, fecha: venta.fecha_hora,
      operador: venta.operador, items: venta.items,
      subtotal: venta.subtotal, descuento: venta.descuento, total: venta.total,
      recibido: venta.recibido, cambio: venta.cambio, metodo_pago: venta.metodo_pago,
      es_fiado: venta.es_fiado, fiador_dni: venta.deudor_dni ?? venta.fiador_dni, deudor_dni: venta.deudor_dni ?? venta.fiador_dni, monto_fiado: venta.monto_fiado
    }

    try {
      if (papel === 'sistema') {
        await imprimirComoSistema(ticket.ticketVentaHtml(datos))
      } else {
        await enviarBuffer(settings, ticket.ticketVenta(datos))
      }
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  }

  const conOK = (f) => async (_e, arg) => {
    try { return { ok: true, datos: f(arg) } }
    catch (err) { return { ok: false, error: err.message } }
  }
  const conOKAsync = (f) => async (_e, arg) => {
    try { return { ok: true, datos: await f(arg) } }
    catch (err) { return { ok: false, error: err.message } }
  }

  // ---- Productos ----
  ipcMain.handle('productos:list', conOK((filtro) => store.listarProductos(db, filtro || {})))
  ipcMain.handle('productos:get', conOK((codigo) => store.obtenerProducto(db, codigo)))
  ipcMain.handle('productos:save', conOK((p) => store.guardarProducto(db, p || {})))
  ipcMain.handle('productos:remove', conOK((codigo) => store.eliminarProducto(db, codigo)))
  ipcMain.handle('productos:renombrarCategoria', conOK((d) => store.renombrarCategoria(db, (d || {}).desde, (d || {}).hasta)))

  // ---- Busquedas sin resultado ----
  ipcMain.handle('busquedas:registrar', conOK((t) => store.registrarBusquedaFallida(db, t)))
  ipcMain.handle('busquedas:listar', conOK(() => store.listarBusquedasFallidas(db)))
  ipcMain.handle('busquedas:eliminar', conOK((t) => store.eliminarBusquedaFallida(db, t)))

  // ---- Ventas ----
  ipcMain.handle('ventas:create', conOK((d) => store.crearVenta(db, d || {})))
  ipcMain.handle('ventas:list', conOK((d) => store.listarVentas(db, d || {})))
  ipcMain.handle('ventas:detail', conOK((id) => store.obtenerVenta(db, id)))
  ipcMain.handle('ventas:annul', conOK((id) => store.anularVenta(db, id)))
  ipcMain.handle('ventas:totales', conOK((d) => store.totalesDelDia(db, d || {})))

  // ---- Stock ----
  ipcMain.handle('stock:adjust', conOK((d) => store.ajustarStock(db, d || {})))
  ipcMain.handle('stock:movimientos', conOK((d) => store.movimientosStock(db, d && d.codigo_barras, d && d.limite)))

  // ---- Deudores ----
  ipcMain.handle('deudores:list', conOK((f) => store.listarDeudores(db, f || {})))
  ipcMain.handle('deudores:get', conOK((dni) => store.obtenerDeudor(db, dni)))
  ipcMain.handle('deudores:save', conOK((f) => store.guardarDeudor(db, f || {})))
  ipcMain.handle('deudores:remove', conOK((dni) => store.eliminarDeudor(db, dni)))
  ipcMain.handle('deudores:pago', conOK((d) => store.registrarPagoDeudor(db, d || {})))
  ipcMain.handle('deudores:ajustar', conOK((d) => store.ajustarDeudaDeudor(db, d || {})))

  // ---- Proveedores ----
  ipcMain.handle('proveedores:list', conOK(() => store.listarProveedores(db)))
  ipcMain.handle('proveedores:get', conOK((id) => store.obtenerProveedor(db, id)))
  ipcMain.handle('proveedores:save', conOK((p) => store.guardarProveedor(db, p || {})))
  ipcMain.handle('proveedores:remove', conOK((id) => store.eliminarProveedor(db, id)))

  // ---- Settings ----
  // la clave de API nunca viaja a la pantalla: solo se informa si esta cargada
  const settingsParaPantalla = (s) => ({ ...s, ia_api_key: '', ia_api_key_configurada: s.ia_api_key ? '1' : '0' })
  ipcMain.handle('settings:getAll', conOK(() => settingsParaPantalla(store.obtenerSettings(db))))
  ipcMain.handle('settings:setMany', conOK((d) => {
    const datos = { ...(d || {}) }
    delete datos.ia_api_key // se cambia solo con ia:guardarClave
    return settingsParaPantalla(store.guardarSettings(db, datos))
  }))

  // ---- Lectura de facturas con IA ----
  const leerClaveApi = () => {
    const guardada = String(store.obtenerSettings(db).ia_api_key || '')
    if (!guardada) return ''
    if (guardada.startsWith('enc:')) {
      try { return safeStorage.decryptString(Buffer.from(guardada.slice(4), 'base64')) } catch (_) { return '' }
    }
    return guardada.startsWith('txt:') ? guardada.slice(4) : guardada
  }
  // la libreria se instala con npm ci: si falta, el mensaje dice como arreglarlo
  const cargarSdk = () => {
    try {
      return require('@anthropic-ai/sdk')
    } catch (e) {
      if (e && e.code === 'MODULE_NOT_FOUND') {
        throw new Error('Falta instalar la librería de la IA en esta PC. Cerrá VitPos, ejecutá actualizar.bat y volvé a abrirlo.')
      }
      throw e
    }
  }
  const crearClienteIa = () => {
    const Anthropic = cargarSdk()
    const clave = leerClaveApi()
    try {
      return clave ? new Anthropic({ apiKey: clave }) : new Anthropic()
    } catch (_) {
      throw new Error('Cargá la clave de API de Claude en Configuración → Lectura de facturas')
    }
  }
  const modeloIa = () => {
    const m = String(store.obtenerSettings(db).ia_modelo || '')
    return lector.MODELOS[m] ? m : lector.MODELO_DEFECTO
  }

  ipcMain.handle('ia:estado', conOK(() => ({
    configurada: !!leerClaveApi(),
    modelo: modeloIa(),
    modelos: lector.MODELOS
  })))
  ipcMain.handle('ia:guardarClave', conOK((clave) => {
    const c = String(clave || '').trim()
    if (!c) throw new Error('Pegá la clave de API')
    if (!/^sk-ant-/.test(c)) throw new Error('La clave de API de Anthropic empieza con "sk-ant-"')
    const valor = safeStorage.isEncryptionAvailable()
      ? 'enc:' + safeStorage.encryptString(c).toString('base64')
      : 'txt:' + c
    store.guardarSettings(db, { ia_api_key: valor })
    return { configurada: true }
  }))
  ipcMain.handle('ia:borrarClave', conOK(() => {
    store.guardarSettings(db, { ia_api_key: '' })
    return { configurada: false }
  }))
  ipcMain.handle('ia:probar', conOKAsync(async () => {
    const Anthropic = cargarSdk()
    const client = crearClienteIa()
    try {
      const m = await client.models.retrieve(modeloIa())
      return { ok: true, modelo: m.display_name || m.id }
    } catch (e) {
      throw new Error(lector.mensajeError(e, Anthropic))
    }
  }))

  // archivo elegido al leer una factura, hasta que se guarde la compra
  const facturasLeidas = new Map()
  const asegurarCarpetaFacturas = () => {
    const s = store.obtenerSettings(db)
    if (String(s.facturas_carpeta || '').trim()) return
    store.guardarSettings(db, { facturas_carpeta: path.join(app.getPath('userData'), 'facturas') })
  }
  const archivoParaIa = (ruta) => {
    const ext = path.extname(ruta).toLowerCase()
    const stat = fs.statSync(ruta)
    if (stat.size > facturas.FACTURA_MAX_BYTES) {
      throw new Error(`La factura supera el máximo de ${facturas.FACTURA_MAX_BYTES / 1024 / 1024} MB`)
    }
    if (ext === '.pdf') return { mime: 'application/pdf', data: fs.readFileSync(ruta).toString('base64') }
    if (!facturas.FACTURA_MIMES[ext]) throw new Error('Formato no admitido: usá PDF, JPG o PNG')
    // las fotos del celular se achican: se leen igual de bien y la consulta sale mas barata
    let img = nativeImage.createFromPath(ruta)
    if (img.isEmpty()) throw new Error('No se pudo abrir la imagen de la factura')
    const { width, height } = img.getSize()
    const LADO = 2000
    if (Math.max(width, height) > LADO) {
      img = width >= height ? img.resize({ width: LADO, quality: 'best' }) : img.resize({ height: LADO, quality: 'best' })
    }
    return { mime: 'image/jpeg', data: img.toJPEG(88).toString('base64') }
  }

  ipcMain.handle('compras:leerFactura', conOKAsync(async (opciones) => {
    const proveedorId = Number((opciones || {}).proveedor_id) || null
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null
    const elegido = await dialog.showOpenDialog(win, {
      title: 'Elegí las fotos o el PDF de la factura (podés marcar varias hojas)',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Facturas', extensions: ['jpg', 'jpeg', 'png', 'pdf'] }]
    })
    if (elegido.canceled || !elegido.filePaths.length) return { cancelado: true }
    // las hojas van en el orden de sus nombres (foto1, foto2... o los numeros del celular)
    const rutas = [...elegido.filePaths].sort((a, b) => path.basename(a).localeCompare(path.basename(b), 'es', { numeric: true }))
    if (rutas.length > lector.MAX_HOJAS) throw new Error(`Elegí como máximo ${lector.MAX_HOJAS} hojas por vez`)
    const archivos = rutas.map(archivoParaIa)
    const Anthropic = cargarSdk()
    const client = crearClienteIa()
    const { productos, categorias } = store.catalogoParaLectura(db)
    let lectura
    try {
      lectura = await lector.leerFactura({ client, modelo: modeloIa(), archivos, catalogo: productos, categorias })
    } catch (e) {
      throw new Error(lector.mensajeError(e, Anthropic))
    }
    const token = crypto.randomUUID()
    facturasLeidas.set(token, rutas)
    return {
      token,
      archivo_nombre: rutas.map(r => path.basename(r)).join(', '),
      hojas: rutas.length,
      cabecera: {
        proveedor: lectura.proveedor, numero: lectura.numero, fecha: lectura.fecha, tipo: lectura.tipo,
        total: lectura.total_cents, precios_incluyen_iva: lectura.precios_incluyen_iva,
        observaciones: lectura.observaciones, modelo: lectura.modelo
      },
      renglones: lectura.renglones,
      filas: store.prepararLectura(db, proveedorId, lectura)
    }
  }))
  // al cambiar de proveedor se vuelven a cruzar los renglones con sus vinculos
  ipcMain.handle('compras:recruzar', conOK((d) => store.prepararLectura(db, (d || {}).proveedor_id, { renglones: (d || {}).renglones || [] })))

  // ---- Backup ----
  ipcMain.handle('backup:now', conOK(() => {
    const s = store.obtenerSettings(db)
    const r = backup.ejecutarBackup(db, s.backup_carpeta)
    if (r.ok) {
      store.guardarSettings(db, { backup_ultimo: r.fecha, backup_ultimo_archivo: r.archivo })
    }
    return r
  }))
  ipcMain.handle('backup:estado', conOK(() => {
    const s = store.obtenerSettings(db)
    return {
      activado: s.backup_activado === '1',
      carpeta: s.backup_carpeta,
      frecuencia: s.backup_frecuencia,
      hora: s.backup_hora,
      ultimo: s.backup_ultimo,
      ultimoArchivo: s.backup_ultimo_archivo
    }
  }))

  // ---- Impresora ----
  ipcMain.handle('printer:estado', conOK(() => {
    const s = store.obtenerSettings(db)
    return descripcionImpresora(s)
  }))
  ipcMain.handle('printer:probar', conOKAsync(async () => {
    const s = store.obtenerSettings(db)
    if (s.imp_papel === 'desactivada') {
      throw new Error('La impresora esta desactivada. Activala en Configuracion')
    }
    if (s.imp_papel === 'sistema') {
      await imprimirComoSistema(ticket.ticketVentaHtml({ settings: s, ventaId: 'TEST', fecha: new Date().toLocaleString(), operador: '', items: [{ nombre: 'Prueba de impresion', cantidad: 1, precio_unitario: 12345, total_linea: 12345 }], subtotal: 12345, descuento: 0, total: 12345, recibido: 12345, cambio: 0, metodo_pago: 'PRUEBA' }))
      return { ok: true }
    }
    await enviarBuffer(s, ticket.ticketPrueba(s))
    return { ok: true }
  }))
  ipcMain.handle('printer:imprimirVenta', conOKAsync(async (id) => {
    const venta = store.obtenerVenta(db, id)
    if (!venta) throw new Error('Venta no encontrada')
    const s = store.obtenerSettings(db)
    return imprimirTicket(venta, s)
  }))

  // ---- Compras / Reposicion ----
  ipcMain.handle('compras:list', conOK((f) => store.listarCompras(db, f || {})))
  ipcMain.handle('compras:get', conOK((id) => store.obtenerCompra(db, id)))
  ipcMain.handle('compras:save', conOK((c) => {
    const datos = { ...(c || {}) }
    const tokens = [].concat(datos.factura_tokens || [], datos.factura_token || []).filter(Boolean)
    delete datos.factura_token
    delete datos.factura_tokens
    const compra = store.guardarCompra(db, datos)
    const rutas = []
    for (const t of tokens) {
      rutas.push(...[].concat(facturasLeidas.get(t) || []))
      facturasLeidas.delete(t)
    }
    if (!rutas.length) return compra
    const errores = []
    try { asegurarCarpetaFacturas() } catch (_) {}
    for (const ruta of rutas) {
      // la compra ya quedo guardada: si una hoja no se puede copiar solo se avisa
      try { facturas.adjuntarFactura(db, compra.id, ruta) } catch (e) { errores.push(`${path.basename(ruta)}: ${e.message}`) }
    }
    const final = store.obtenerCompra(db, compra.id)
    return errores.length ? { ...final, aviso_factura: errores.join(' · ') } : final
  }))
  ipcMain.handle('compras:estadisticas', conOK((f) => store.estadisticasCompras(db, f || {})))
  ipcMain.handle('compras:remove', conOK((id) => store.eliminarCompra(db, id)))
  ipcMain.handle('compras:adjuntar', conOKAsync(async (id) => {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null
    const elegido = await dialog.showOpenDialog(win, {
      title: 'Agregar hojas de la factura',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Facturas', extensions: ['pdf', 'jpg', 'jpeg', 'png'] },
        { name: 'Todos', extensions: ['*'] }
      ]
    })
    if (elegido.canceled || !elegido.filePaths.length) return { cancelado: true }
    asegurarCarpetaFacturas()
    const rutas = [...elegido.filePaths].sort((a, b) => path.basename(a).localeCompare(path.basename(b), 'es', { numeric: true }))
    let compra = null
    for (const r of rutas) compra = facturas.adjuntarFactura(db, id, r)
    return compra
  }))
  const abrirArchivo = async (ruta) => {
    if (!fs.existsSync(ruta)) throw new Error(`El archivo de factura ya no existe: ${ruta}`)
    const err = await shell.openPath(ruta)
    if (err) throw new Error(err)
    return { ok: true, archivo: ruta }
  }
  ipcMain.handle('compras:verFactura', conOKAsync(async (id) => {
    const compra = store.obtenerCompra(db, id)
    if (!compra) throw new Error('Compra no encontrada')
    if (!compra.factura_archivo) throw new Error('La compra no tiene factura adjunta')
    return abrirArchivo(compra.factura_archivo)
  }))
  ipcMain.handle('compras:verArchivo', conOKAsync(async (archivoId) => abrirArchivo(facturas.obtenerArchivo(db, archivoId).archivo)))
  ipcMain.handle('compras:quitarArchivo', conOK((archivoId) => facturas.quitarArchivo(db, archivoId)))

  // ---- Reportes ----
  ipcMain.handle('reportes:generar', conOK((f) => store.generarReporte(db, f || {})))
  ipcMain.handle('reportes:pdf', conOKAsync(async (f) => {
    const reporte = store.generarReporte(db, f || {})
    return exportarReportePdf(reporte, app)
  }))

  // ---- App ----
  ipcMain.handle('app:info', conOK(() => ({
    version: pkg.version,
    nombre: 'VitPos',
    userData: app.getPath('userData'),
    dbPath: db.vitposPath || (typeof db.location === 'function' ? db.location() : db.location) || db.name || '',
    plataforma: process.platform
  })))

  // ---- Folder picker ----
  ipcMain.handle('dialog:openFolder', conOKAsync(async (opciones) => {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null
    const inicial = String((opciones && opciones.inicial) || '').trim()
    const props = { properties: ['openDirectory'] }
    if (inicial) {
      try {
        const fs = require('fs')
        const base = fs.existsSync(inicial) ? inicial : require('path').dirname(inicial)
        if (fs.existsSync(base)) props.defaultPath = base
      } catch (_) {}
    }
    const result = await dialog.showOpenDialog(win, props)
    if (result.canceled || !result.filePaths.length) return { cancelado: true }
    return { path: result.filePaths[0] }
  }))
  ipcMain.handle('dialog:verificarCarpeta', conOK((ruta) => {
    const { verificarCarpeta } = require('./carpetas.js')
    return verificarCarpeta(ruta)
  }))
}

async function imprimirComoSistema (html) {
  return new Promise((resolve, reject) => {
    const ventana = new BrowserWindow({
      show: false,
      webPreferences: { offscreen: false }
    })
    const terminar = (error, res) => {
      try { ventana.destroy() } catch (_) {}
      error ? reject(error) : resolve(res)
    }
    ventana.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(terminar)
    ventana.webContents.once('did-finish-load', () => {
      ventana.webContents.print({
        printBackground: true,
        silent: true,
        copies: 1,
        margins: { marginType: 'none' }
      }, (exito, motivo) => {
        if (exito) terminar(null, { ok: true })
        else terminar(new Error('La impresora del sistema no respondio: ' + (motivo || '?')))
      })
    })
  })
}

function imprimirPorSerie (puerto, baudrate, buffer) {
  return new Promise((resolve, reject) => {
    let SerialPort
    try {
      SerialPort = require('serialport').SerialPort
    } catch (_) {
      return reject(new Error('El driver de impresora por Serie/USB no esta instalado. Usa el modo "Red" o "Sistema", o ejecuta: npm install serialport'))
    }
    const port = new SerialPort({ path: puerto, baudRate: Number(baudrate) || 9600 })
    port.on('open', () => {
      port.write(buffer, (err) => {
        port.close()
        err ? reject(err) : resolve({ ok: true })
      })
    })
    port.on('error', (e) => reject(new Error('Error en puerto serie: ' + e.message)))
  })
}

function descripcionImpresora (s) {
  const papel = s.imp_papel
  let descripcion
  if (papel === 'desactivada') descripcion = 'Impresora desactivada'
  else if (papel === 'red') descripcion = `Red TCP/IP -> ${s.imp_ip}:${s.imp_puerto_red}`
  else if (papel === 'sistema') descripcion = 'Impresora del sistema (Windows/Linux)'
  else if (papel === 'serie') descripcion = `Serie/USB -> ${s.imp_serie_puerto} @ ${s.imp_serie_baudrate}`
  else descripcion = 'Desconocido'
  return { papel, tipo: s.imp_tipo_conexion, descripcion, ancho: s.imp_ancho }
}

module.exports = { registrarIpc, imprimirComoSistema }