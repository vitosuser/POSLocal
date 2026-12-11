'use strict'

// Archivos de facturas de compra (reposicion).
// Los archivos se COPIAN a la carpeta configurada (settings.facturas_carpeta);
// en la base solo se guarda la ruta del archivo copiado.

const fs = require('fs')
const path = require('path')

const FACTURA_MAX_BYTES = 10 * 1024 * 1024
const FACTURA_MIMES = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png'
}

function carpetaFacturas (db) {
  let carpeta = ''
  try {
    const fila = db.prepare('SELECT valor FROM settings WHERE clave = ?').get('facturas_carpeta')
    carpeta = String((fila && fila.valor) || '').trim()
  } catch (_) { carpeta = '' }
  if (!carpeta) {
    throw new Error('Configurá la carpeta de facturas en Configuración')
  }
  return carpeta
}

function nombreSeguro (s) {
  const base = path.basename(String(s || 'factura'))
  const sinAcentos = base.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  return sinAcentos.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'factura'
}

// Agrega una hoja de factura a la compra (una compra puede tener varias).
function adjuntarFactura (db, compraId, origen) {
  const compra = db.prepare('SELECT * FROM compras WHERE id = ?').get(Number(compraId))
  if (!compra) throw new Error('Compra no encontrada')
  if (!origen) throw new Error('No se eligió ningún archivo')

  const stat = fs.statSync(origen, { throwIfNoEntry: false })
  if (!stat || !stat.isFile()) throw new Error('El archivo elegido no existe')
  if (stat.size > FACTURA_MAX_BYTES) {
    throw new Error(`La factura supera el máximo de ${FACTURA_MAX_BYTES / 1024 / 1024} MB`)
  }
  const ext = path.extname(String(origen)).toLowerCase()
  const mime = FACTURA_MIMES[ext]
  if (!mime) throw new Error('Formato no admitido: usá PDF, JPG o PNG')

  const carpeta = carpetaFacturas(db)
  fs.mkdirSync(carpeta, { recursive: true })

  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  const ts = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  // el numero evita que dos hojas elegidas en el mismo segundo se pisen
  const n = Number(db.prepare('SELECT COUNT(*) AS n FROM compras_archivos WHERE compra_id = ?').get(compra.id).n) + 1
  let destino = path.join(carpeta, `compra-${compra.id}-${ts}-${n}-${nombreSeguro(origen)}`)
  for (let i = 2; fs.existsSync(destino); i++) {
    destino = path.join(carpeta, `compra-${compra.id}-${ts}-${n}_${i}-${nombreSeguro(origen)}`)
  }
  fs.copyFileSync(origen, destino)

  const { isoLocal } = require('./db.js')
  db.prepare('INSERT INTO compras_archivos (compra_id, archivo, nombre, mime) VALUES (?,?,?,?)')
    .run(compra.id, destino, path.basename(String(origen)), mime)
  db.prepare('UPDATE compras SET actualizado_en=? WHERE id=?').run(isoLocal(), compra.id)

  return require('./store.js').obtenerCompra(db, compra.id)
}

function obtenerArchivo (db, archivoId) {
  const a = db.prepare('SELECT * FROM compras_archivos WHERE id = ?').get(Number(archivoId))
  if (!a) throw new Error('Hoja de factura no encontrada')
  return a
}

function borrarCopia (ruta) {
  try { if (ruta && fs.existsSync(ruta)) fs.unlinkSync(ruta) } catch (_) {}
}

// Quita una hoja de la compra y borra su copia
function quitarArchivo (db, archivoId) {
  const a = obtenerArchivo(db, archivoId)
  db.prepare('DELETE FROM compras_archivos WHERE id = ?').run(a.id)
  borrarCopia(a.archivo)
  return require('./store.js').obtenerCompra(db, a.compra_id)
}

module.exports = { adjuntarFactura, quitarArchivo, obtenerArchivo, borrarCopia, carpetaFacturas, FACTURA_MAX_BYTES, FACTURA_MIMES }
