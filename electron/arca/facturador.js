'use strict'
// Orquesta la emision de comprobantes en ARCA.
//
// - Cada venta crea un comprobante 'pendiente' (en la misma PC, sin red).
// - Un unico emisor serializado pide los CAE en orden, para que la numeracion
//   sea correlativa.
// - Antes de reintentar un comprobante que ya tenia numero asignado (timeout,
//   corte de red) se consulta a ARCA si ese numero ya fue autorizado, para no
//   emitir dos facturas por la misma venta.

const { configDesdeSettings, validarConfig, TIPO } = require('./config.js')
const wsaa = require('./wsaa.js')
const wsfe = require('./wsfe.js')
const { urlQr } = require('./qr.js')
const { isoLocal } = require('../db.js')

function hoyYmd (d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`
}

function leerSettings (db) {
  const res = {}
  for (const f of db.prepare("SELECT clave, valor FROM settings WHERE clave LIKE 'arca_%'").all()) res[f.clave] = f.valor
  return res
}

function obtenerComprobante (db, id) {
  return db.prepare('SELECT * FROM comprobantes WHERE id = ?').get(Number(id)) || null
}

function comprobantesDeVenta (db, ventaId) {
  return db.prepare('SELECT * FROM comprobantes WHERE venta_id = ? ORDER BY id').all(Number(ventaId))
}

function facturaDeVenta (db, ventaId) {
  return db.prepare(`SELECT * FROM comprobantes WHERE venta_id = ? AND tipo = ? AND estado <> 'anulado'
                     ORDER BY id DESC LIMIT 1`).get(Number(ventaId), TIPO.FACTURA_C) || null
}

function actualizar (db, id, campos) {
  const claves = Object.keys(campos)
  const set = claves.map(k => `${k} = ?`).join(', ')
  db.prepare(`UPDATE comprobantes SET ${set}, actualizado = ? WHERE id = ?`)
    .run(...claves.map(k => campos[k]), isoLocal(), Number(id))
}

// Crea la Factura C pendiente de una venta. No hace nada si ARCA esta apagado.
function encolarFactura (db, ventaId) {
  const cfg = configDesdeSettings(leerSettings(db))
  if (!cfg.habilitado) return null
  const venta = db.prepare('SELECT id, total FROM ventas WHERE id = ?').get(Number(ventaId))
  if (!venta) throw new Error('Venta no encontrada')
  if (!(Number(venta.total) > 0)) return null
  const existente = facturaDeVenta(db, venta.id)
  if (existente) return existente
  const info = db.prepare(`INSERT INTO comprobantes (venta_id, tipo, pto_vta, fecha, importe, ambiente, cuit)
                           VALUES (?,?,?,?,?,?,?)`)
    .run(venta.id, TIPO.FACTURA_C, cfg.ptoVta || 0, hoyYmd(), Number(venta.total), cfg.ambiente, cfg.cuit)
  return obtenerComprobante(db, Number(info.lastInsertRowid))
}

// Al anular una venta: si la factura ya tiene (o pudo tener) CAE se emite una
// Nota de Credito C asociada; si nunca se envio, simplemente se anula.
function encolarNotaCredito (db, ventaId) {
  const factura = facturaDeVenta(db, ventaId)
  if (!factura) return null
  if (factura.estado === 'rechazado' || (factura.estado === 'pendiente' && factura.numero == null)) {
    actualizar(db, factura.id, { estado: 'anulado', ultimo_error: 'Venta anulada antes de emitir la factura' })
    return null
  }
  const ya = db.prepare(`SELECT * FROM comprobantes WHERE comprobante_asoc_id = ? AND tipo = ? AND estado <> 'anulado'`)
    .get(factura.id, TIPO.NOTA_CREDITO_C)
  if (ya) return ya
  const info = db.prepare(`INSERT INTO comprobantes (venta_id, tipo, pto_vta, fecha, importe, ambiente, cuit, comprobante_asoc_id)
                           VALUES (?,?,?,?,?,?,?,?)`)
    .run(factura.venta_id, TIPO.NOTA_CREDITO_C, factura.pto_vta, hoyYmd(), factura.importe, factura.ambiente, factura.cuit, factura.id)
  return obtenerComprobante(db, Number(info.lastInsertRowid))
}

function pendientes (db) {
  return db.prepare(`SELECT c.*, v.fecha_hora AS venta_fecha FROM comprobantes c JOIN ventas v ON v.id = c.venta_id
                     WHERE c.estado = 'pendiente' ORDER BY c.id`).all()
}

function resumen (db) {
  const filas = db.prepare('SELECT estado, COUNT(*) AS n FROM comprobantes GROUP BY estado').all()
  const r = { pendiente: 0, autorizado: 0, rechazado: 0, anulado: 0 }
  for (const f of filas) r[f.estado] = Number(f.n)
  return r
}

// Vuelve a poner en cola un comprobante rechazado (p. ej. despues de corregir la configuracion).
function reintentar (db, id) {
  const c = obtenerComprobante(db, id)
  if (!c) throw new Error('Comprobante no encontrado')
  if (c.estado === 'autorizado') throw new Error('El comprobante ya está autorizado')
  if (c.estado === 'anulado') throw new Error('El comprobante fue anulado')
  const cfg = configDesdeSettings(leerSettings(db))
  // si cambio el punto de venta / ambiente y nunca se numero, se toma la configuracion actual
  const campos = { estado: 'pendiente', ultimo_error: '' }
  if (c.numero == null) Object.assign(campos, { pto_vta: cfg.ptoVta || 0, ambiente: cfg.ambiente, cuit: cfg.cuit })
  actualizar(db, c.id, campos)
  return obtenerComprobante(db, c.id)
}

// Datos listos para imprimir (incluye la URL del QR si esta autorizado).
function datosFiscales (db, comprobante) {
  if (!comprobante) return null
  const c = comprobante
  const d = {
    id: c.id,
    estado: c.estado,
    tipo: c.tipo,
    ptoVta: c.pto_vta,
    numero: c.numero,
    fecha: c.fecha,
    importe: c.importe,
    cae: c.cae,
    caeVto: c.cae_vto,
    ambiente: c.ambiente,
    error: c.ultimo_error
  }
  if (c.estado === 'autorizado') {
    d.qrUrl = urlQr({ fecha: c.fecha, cuit: c.cuit, ptoVta: c.pto_vta, tipo: c.tipo, numero: c.numero, importe: c.importe, cae: c.cae })
  }
  return d
}

class Facturador {
  constructor (db, { fetchImpl, reloj = () => new Date() } = {}) {
    this.db = db
    this.opts = fetchImpl ? { fetchImpl } : {}
    this.reloj = reloj
    this.cola = Promise.resolve()
  }

  // Encola la emision de un comprobante. Devuelve una promesa con el comprobante final.
  procesar (id) {
    const tarea = this.cola.then(() => this._emitir(id)).catch((e) => {
      try { actualizar(this.db, id, { ultimo_error: e.message || String(e) }) } catch (_) {}
      return obtenerComprobante(this.db, id)
    })
    this.cola = tarea.then(() => {}, () => {})
    return tarea
  }

  procesarPendientes () {
    const ids = pendientes(this.db).map(c => c.id)
    return Promise.all(ids.map(id => this.procesar(id)))
  }

  // Espera hasta `ms` a que la factura de la venta salga de 'pendiente'.
  async esperarVenta (ventaId, ms = 8000) {
    const f = facturaDeVenta(this.db, ventaId)
    if (!f || f.estado !== 'pendiente') return f
    const tope = new Promise(resolve => setTimeout(resolve, ms))
    await Promise.race([this.procesar(f.id), tope])
    return obtenerComprobante(this.db, f.id)
  }

  async probarConexion () {
    const cfg = validarConfig(configDesdeSettings(leerSettings(this.db)))
    const servidores = await wsfe.dummy(cfg, this.opts)
    const ta = await wsaa.obtenerTa(this.db, cfg, this.opts)
    const ultimaFactura = await wsfe.ultimoAutorizado(cfg, ta, TIPO.FACTURA_C, this.opts)
    return { ambiente: cfg.ambiente, servidores, ptoVta: cfg.ptoVta, ultimaFactura }
  }

  async _emitir (id) {
    const db = this.db
    let c = obtenerComprobante(db, id)
    if (!c || c.estado !== 'pendiente') return c

    const cfg = validarConfig(configDesdeSettings(leerSettings(db)))
    if (c.ambiente !== cfg.ambiente || c.cuit !== cfg.cuit || c.pto_vta !== cfg.ptoVta) {
      if (c.numero == null) {
        // nunca se envio: se adopta la configuracion actual
        actualizar(db, c.id, { ambiente: cfg.ambiente, cuit: cfg.cuit, pto_vta: cfg.ptoVta })
        c = obtenerComprobante(db, c.id)
      } else {
        throw new Error(`Este comprobante se generó para ${c.ambiente} / CUIT ${c.cuit} / PV ${c.pto_vta}, distinto de la configuración actual`)
      }
    }

    let asociado
    if (c.tipo === TIPO.NOTA_CREDITO_C) {
      const fac = obtenerComprobante(db, c.comprobante_asoc_id)
      if (!fac || fac.estado === 'anulado' || fac.estado === 'rechazado') {
        actualizar(db, c.id, { estado: 'anulado', ultimo_error: 'La factura asociada no fue autorizada' })
        return obtenerComprobante(db, c.id)
      }
      if (fac.estado !== 'autorizado') {
        // la factura sigue pendiente: emitirla primero
        await this._emitir(fac.id)
        return this._emitir(c.id)
      }
      asociado = { tipo: fac.tipo, ptoVta: fac.pto_vta, numero: fac.numero, fecha: fac.fecha }
    }

    const ta = await wsaa.obtenerTa(db, cfg, this.opts)

    // Intento anterior sin respuesta: ¿ARCA lo autorizo igual?
    if (c.numero != null) {
      const previo = await wsfe.consultar(cfg, ta, c.tipo, c.numero, this.opts)
      if (previo && previo.cae && previo.importe === Number(c.importe)) {
        actualizar(db, c.id, { estado: 'autorizado', cae: previo.cae, cae_vto: previo.caeVto, fecha: previo.fecha, ultimo_error: '' })
        return obtenerComprobante(db, c.id)
      }
      actualizar(db, c.id, { numero: null })
    }

    const ultimo = await wsfe.ultimoAutorizado(cfg, ta, c.tipo, this.opts)
    // mientras se esperaba a ARCA la venta pudo anularse
    if (obtenerComprobante(db, c.id).estado !== 'pendiente') return obtenerComprobante(db, c.id)
    const numero = ultimo + 1
    const fecha = hoyYmd(this.reloj())
    // se guarda el numero ANTES de enviar: si se corta, el proximo intento lo consulta
    actualizar(db, c.id, { numero, fecha, intentos: Number(c.intentos) + 1 })

    const r = await wsfe.solicitarCae(cfg, ta, { tipo: c.tipo, numero, fecha, importe: c.importe, asociado }, this.opts)
    if (r.resultado === 'A' && r.cae) {
      actualizar(db, c.id, { estado: 'autorizado', cae: r.cae, cae_vto: r.caeVto, ultimo_error: r.observaciones.join(' | ') })
    } else {
      const motivo = [...r.errores, ...r.observaciones].join(' | ') || 'Rechazado por ARCA sin detalle'
      actualizar(db, c.id, { estado: 'rechazado', numero: null, ultimo_error: motivo })
    }
    return obtenerComprobante(db, c.id)
  }
}

module.exports = {
  Facturador,
  encolarFactura,
  encolarNotaCredito,
  reintentar,
  pendientes,
  resumen,
  obtenerComprobante,
  comprobantesDeVenta,
  facturaDeVenta,
  datosFiscales,
  hoyYmd
}
