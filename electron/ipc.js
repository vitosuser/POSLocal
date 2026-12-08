'use strict'

const { ipcMain, BrowserWindow, dialog, app, shell } = require('electron')
const store = require('./store.js')
const backup = require('./backup.js')
const facturas = require('./facturas.js')
const ticket = require('./printer/ticket.js')
const red = require('./printer/red.js')
const { exportarReportePdf } = require('./reporte-pdf.js')
const arca = require('./arca/facturador.js')
const arcaQr = require('./arca/qr.js')

const pkg = require('../package.json')

function registrarIpc (ctx) {
  const { db, app } = ctx
  const facturador = ctx.facturador || new arca.Facturador(db)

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

  const imprimirTicket = async (venta, settings, fiscal = null) => {
    const papel = settings.imp_papel
    if (papel === 'desactivada') return { ok: false, omitido: true }
    const datos = {
      fiscal,
      settings, ventaId: venta.id, fecha: venta.fecha_hora,
      operador: venta.operador, items: venta.items,
      subtotal: venta.subtotal, descuento: venta.descuento, total: venta.total,
      recibido: venta.recibido, cambio: venta.cambio, metodo_pago: venta.metodo_pago,
      es_fiado: venta.es_fiado, fiador_dni: venta.deudor_dni ?? venta.fiador_dni, deudor_dni: venta.deudor_dni ?? venta.fiador_dni, monto_fiado: venta.monto_fiado
    }

    try {
      if (papel === 'sistema') {
        if (fiscal && fiscal.qrUrl) datos.qrImg = await arcaQr.qrDataUrl(fiscal.qrUrl)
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

  // ---- Ventas ----
  ipcMain.handle('ventas:create', conOK((d) => {
    const r = store.crearVenta(db, d || {})
    // la venta ya quedo guardada: un problema con ARCA nunca la revierte
    try {
      const cbte = arca.encolarFactura(db, r.ventaId)
      if (cbte) {
        r.factura = 'pendiente'
        facturador.procesar(cbte.id)
      }
    } catch (e) {
      r.factura = 'error'
      r.facturaError = e.message
    }
    return r
  }))
  ipcMain.handle('ventas:list', conOK((d) => store.listarVentas(db, d || {})))
  ipcMain.handle('ventas:detail', conOK((id) => {
    const v = store.obtenerVenta(db, id)
    if (v) v.comprobantes = arca.comprobantesDeVenta(db, v.id).map(c => arca.datosFiscales(db, c))
    return v
  }))
  ipcMain.handle('ventas:annul', conOK((id) => {
    const r = store.anularVenta(db, id)
    try {
      const nc = arca.encolarNotaCredito(db, id)
      if (nc) {
        r.notaCredito = 'pendiente'
        facturador.procesar(nc.id)
      }
    } catch (e) {
      r.notaCreditoError = e.message
    }
    return r
  }))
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
  ipcMain.handle('settings:getAll', conOK(() => store.obtenerSettings(db)))
  ipcMain.handle('settings:setMany', conOK((d) => store.guardarSettings(db, d || {})))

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
    // si la venta se esta facturando, se espera el CAE un rato antes de imprimir
    let fiscal = null
    try {
      const cbte = await facturador.esperarVenta(venta.id, 8000)
      fiscal = arca.datosFiscales(db, cbte)
    } catch (_) {}
    const r = await imprimirTicket(venta, s, fiscal)
    if (fiscal && r && typeof r === 'object') r.factura = fiscal.estado
    return r
  }))

  // ---- ARCA (facturacion electronica) ----
  ipcMain.handle('arca:probar', conOKAsync(() => facturador.probarConexion()))
  ipcMain.handle('arca:resumen', conOK(() => arca.resumen(db)))
  ipcMain.handle('arca:pendientes', conOK(() => arca.pendientes(db)))
  ipcMain.handle('arca:reintentar', conOKAsync(async (id) => {
    arca.reintentar(db, id)
    return arca.datosFiscales(db, await facturador.procesar(id))
  }))
  ipcMain.handle('arca:reintentarTodos', conOKAsync(async () => {
    await facturador.procesarPendientes()
    return arca.resumen(db)
  }))
  ipcMain.handle('arca:generarCsr', conOKAsync(async () => {
    const csr = require('./arca/csr.js')
    const path = require('path')
    const s = store.obtenerSettings(db)
    const ambiente = s.arca_ambiente === 'prod' ? 'prod' : 'homo'
    const par = csr.generarClaveYCsr({ cuit: s.arca_cuit, nombre: 'vitpos', organizacion: s.arca_razon_social || s.nombre_negocio })
    const rutas = csr.guardarClaveYCsr(path.join(app.getPath('userData'), 'arca'), ambiente, s.arca_cuit, par)
    store.guardarSettings(db, { arca_key_path: rutas.keyPath })
    shell.showItemInFolder(rutas.csrPath)
    return { ...rutas, csrPem: par.csrPem, ambiente }
  }))

  // ---- Compras / Reposicion ----
  ipcMain.handle('compras:list', conOK((f) => store.listarCompras(db, f || {})))
  ipcMain.handle('compras:get', conOK((id) => store.obtenerCompra(db, id)))
  ipcMain.handle('compras:save', conOK((c) => store.guardarCompra(db, c || {})))
  ipcMain.handle('compras:remove', conOK((id) => store.eliminarCompra(db, id)))
  ipcMain.handle('compras:adjuntar', conOKAsync(async (id) => {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null
    const elegido = await dialog.showOpenDialog(win, {
      title: 'Adjuntar factura de compra',
      properties: ['openFile'],
      filters: [
        { name: 'Facturas', extensions: ['pdf', 'jpg', 'jpeg', 'png'] },
        { name: 'Todos', extensions: ['*'] }
      ]
    })
    if (elegido.canceled || !elegido.filePaths.length) return { cancelado: true }
    return facturas.adjuntarFactura(db, id, elegido.filePaths[0])
  }))
  ipcMain.handle('compras:verFactura', conOKAsync(async (id) => {
    const compra = store.obtenerCompra(db, id)
    if (!compra) throw new Error('Compra no encontrada')
    if (!compra.factura_archivo) throw new Error('La compra no tiene factura adjunta')
    const fs = require('fs')
    if (!fs.existsSync(compra.factura_archivo)) {
      throw new Error(`El archivo de factura ya no existe: ${compra.factura_archivo}`)
    }
    await shell.openPath(compra.factura_archivo)
    return { ok: true, archivo: compra.factura_archivo }
  }))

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
  ipcMain.handle('dialog:openFile', conOKAsync(async (opciones) => {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null
    const o = opciones || {}
    const result = await dialog.showOpenDialog(win, {
      title: o.titulo || 'Elegir archivo',
      properties: ['openFile'],
      filters: Array.isArray(o.extensiones) && o.extensiones.length
        ? [{ name: o.nombreFiltro || 'Archivos', extensions: o.extensiones }, { name: 'Todos', extensions: ['*'] }]
        : undefined
    })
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