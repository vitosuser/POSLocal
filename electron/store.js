'use strict'

const { SETTING_DEFAULTS, isoLocal } = require('./db.js')

function transaccion (db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const r = fn()
    db.exec('COMMIT')
    return r
  } catch (e) {
    try { db.exec('ROLLBACK') } catch (_) {}
    throw e
  }
}

// ---------------- Productos ----------------

function listarProductos (db, { incluirInactivos = true } = {}) {
  let sql = `SELECT * FROM productos`
  if (!incluirInactivos) sql += ` WHERE activo = 1`
  sql += ` ORDER BY activo DESC, nombre COLLATE NOCASE`
  return db.prepare(sql).all()
}

function obtenerProducto (db, codigo) {
  return db.prepare('SELECT * FROM productos WHERE codigo_barras = ?').get(String(codigo).trim())
}

function guardarProducto (db, datos) {
  return transaccion(db, () => guardarProductoTx(db, datos))
}

function guardarProductoTx (db, datos) {
  const codigo = String(datos.codigo_barras || '').trim()
  const nombre = String(datos.nombre || '').trim()
  if (!codigo) throw new Error('El codigo de barras es obligatorio')
  if (!nombre) throw new Error('El nombre es obligatorio')

  // renombrado: cambiar el codigo de un producto existente por otro
  const original = String(datos.codigo_original || '').trim()
  let filaOriginal = null
  if (original && original !== codigo) {
    filaOriginal = obtenerProducto(db, original)
    if (!filaOriginal) throw new Error(`El producto con código ${original} ya no existe`)
    if (obtenerProducto(db, codigo)) {
      throw new Error(`Ya existe un producto con el código ${codigo}`)
    }
  }

  // en un renombrado, los valores por defecto salen de la fila original
  const existente = filaOriginal || obtenerProducto(db, codigo)

  const precio = centsValido(datos.precio, 'precio', existente ? existente.precio : 0)
  const costo = centsValido(datos.costo, 'costo', existente ? existente.costo : 0)
  const stock = numValido(datos.stock, 'stock', existente ? existente.stock : 0)
  const stockMinimo = numValido(datos.stock_minimo, 'stock minimo', existente ? existente.stock_minimo : 0)
  const stockPrevio = existente ? Number(existente.stock) : null
  if (stock < 0) throw new Error('El stock no puede ser negativo')
  if (stockMinimo < 0) throw new Error('El stock mínimo no puede ser negativo')
  const categoria = String(datos.categoria || '').trim()
  const marca = String(datos.marca || '').trim()
  const activo = datos.activo === false || datos.activo === 0 ? 0 : 1
  // controla_stock: por defecto si; si no viene al editar se conserva
  const controlaStock = datos.controla_stock === undefined || datos.controla_stock === null
    ? (existente ? (Number(existente.controla_stock) === 0 ? 0 : 1) : 1)
    : (datos.controla_stock === false || datos.controla_stock === 0 || datos.controla_stock === '0' ? 0 : 1)
  // por_peso: si no viene en los datos se conserva el valor actual
  const porPeso = datos.por_peso === undefined || datos.por_peso === null
    ? (existente ? Number(existente.por_peso) || 0 : 0)
    : (datos.por_peso === true || datos.por_peso === 1 || datos.por_peso === '1' ? 1 : 0)

  if (filaOriginal) {
    db.prepare(`UPDATE productos SET codigo_barras=?, nombre=?, categoria=?, marca=?, precio=?, costo=?, stock=?, stock_minimo=?, activo=?, por_peso=?, controla_stock=?, actualizado_en=? WHERE codigo_barras=?`)
      .run(codigo, nombre, categoria, marca, precio, costo, stock, stockMinimo, activo, porPeso, controlaStock, isoLocal(), original)
    // mantener vinculado el historial (ventas, movimientos, compras) al nuevo codigo
    for (const tabla of ['ventas_items', 'stock_movimientos', 'compras_items', 'proveedor_productos']) {
      db.prepare(`UPDATE ${tabla} SET codigo_barras = ? WHERE codigo_barras = ?`).run(codigo, original)
    }
  } else if (existente) {
    db.prepare(`UPDATE productos SET nombre=?, categoria=?, marca=?, precio=?, costo=?, stock=?, stock_minimo=?, activo=?, por_peso=?, controla_stock=?, actualizado_en=? WHERE codigo_barras=?`)
      .run(nombre, categoria, marca, precio, costo, stock, stockMinimo, activo, porPeso, controlaStock, isoLocal(), codigo)
  } else {
    db.prepare(`INSERT INTO productos (codigo_barras, nombre, categoria, marca, precio, costo, stock, stock_minimo, activo, por_peso, controla_stock)
                VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(codigo, nombre, categoria, marca, precio, costo, stock, stockMinimo, activo, porPeso, controlaStock)
  }
  // todo cambio de stock desde el formulario queda auditado
  if (stockPrevio !== null && controlaStock) {
    const delta = Number((stock - stockPrevio).toFixed(3))
    if (delta !== 0) {
      db.prepare(`INSERT INTO stock_movimientos (codigo_barras, tipo, cantidad, stock_resultante, nota, fecha)
                  VALUES (?,?,?,?,?,?)`)
        .run(codigo, 'ajuste', delta, stock, 'Edición de producto', isoLocal())
    }
  }
  return obtenerProducto(db, codigo)
}

// ---- busquedas sin resultado ----
function normalizarBusquedaServidor (texto) {
  return String(texto == null ? '' : texto).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

function registrarBusquedaFallida (db, texto) {
  const t = normalizarBusquedaServidor(texto).slice(0, 80)
  if (t.length < 2 || /^\d+$/.test(t)) return false // vacias y codigos de barras no sirven
  db.prepare(`INSERT INTO busquedas_sin_resultado (texto) VALUES (?)
              ON CONFLICT(texto) DO UPDATE SET veces = veces + 1, ultima = datetime('now','localtime')`).run(t)
  return true
}

function listarBusquedasFallidas (db) {
  return db.prepare('SELECT texto, veces, primera, ultima FROM busquedas_sin_resultado ORDER BY veces DESC, ultima DESC LIMIT 200').all()
}

function eliminarBusquedaFallida (db, texto) {
  db.prepare('DELETE FROM busquedas_sin_resultado WHERE texto = ?').run(String(texto || ''))
  return true
}

// Renombra una categoria en todos los productos. Si "hasta" ya existe, se fusionan;
// si queda vacia, los productos quedan sin categoria.
function renombrarCategoria (db, desde, hasta) {
  const origen = String(desde == null ? '' : desde).trim()
  const destino = String(hasta == null ? '' : hasta).trim()
  if (!origen) throw new Error('Categoría de origen inválida')
  const info = db.prepare(`UPDATE productos SET categoria = ?, actualizado_en = ? WHERE categoria = ?`)
    .run(destino, isoLocal(), origen)
  return { actualizados: Number(info.changes) }
}

function eliminarProducto (db, codigo) {
  const p = obtenerProducto(db, codigo)
  if (!p) throw new Error('Producto no encontrado')
  const cod = String(codigo).trim()
  const conVentas = db.prepare('SELECT COUNT(*) AS n FROM ventas_items WHERE codigo_barras = ?').get(cod)
  if (conVentas && Number(conVentas.n) > 0) {
    throw new Error(`No se puede eliminar "${p.nombre}" porque tiene ventas asociadas. Desactívalo en su lugar.`)
  }
  db.prepare('DELETE FROM productos WHERE codigo_barras = ?').run(cod)
  return { ok: true }
}

// ---------------- Ventas ----------------

// codigo con el que se guardan en ventas_items los productos agregados a mano
const CODIGO_MANUAL = 'MANUAL'

function crearVenta (db, datos) {
  const todos = Array.isArray(datos.items) ? datos.items : []
  if (!todos.length) throw new Error('No hay productos en la venta')
  // items "de emergencia": solo nombre y precio, no existen en productos
  const manuales = todos.filter(it => it && it.manual)
  const items = todos.filter(it => !(it && it.manual))

  return transaccion(db, () => {
    // consolidar por codigo: si el mismo producto viene en varias lineas,
    // se valida el stock contra la cantidad total y se descuenta una sola vez
    const consolidados = new Map()
    const montos = new Map() // monto fijo (centavos) para productos por peso
    const getProdNombre = db.prepare('SELECT nombre FROM productos WHERE codigo_barras = ?')
    for (const it of items) {
      const cod = String(it && it.codigo != null ? it.codigo : '').trim()
      const cant = Number(it && it.cantidad)
      if (!(cant > 0) || !Number.isFinite(cant)) {
        const p = getProdNombre.get(cod)
        throw new Error(`Cantidad invalida para "${p ? p.nombre : cod}"`)
      }
      consolidados.set(cod, (consolidados.get(cod) || 0) + cant)
      if (it.monto !== undefined && it.monto !== null && Number.isFinite(Number(it.monto))) {
        montos.set(cod, (montos.get(cod) || 0) + Math.round(Number(it.monto)))
      }
    }
    const getProd = db.prepare('SELECT * FROM productos WHERE codigo_barras = ?')
    const filas = []
    let subtotal = 0
    for (const [codigo, cantidadTotal] of consolidados) {
      const p = getProd.get(codigo)
      if (!p) throw new Error(`Producto no encontrado: ${codigo}`)
      if (!p.activo) throw new Error(`El producto "${p.nombre}" esta desactivado`)
      const cantidad = Number(Number(cantidadTotal).toFixed(3))
      if (!(cantidad > 0) || !Number.isFinite(cantidad)) {
        throw new Error(`Cantidad invalida para "${p.nombre}"`)
      }
      const controla = Number(p.controla_stock) !== 0
      if (controla && p.stock < cantidad) {
        throw new Error(`Stock insuficiente de "${p.nombre}" (disponible: ${fmtStock(p.stock)})`)
      }
      const totalLinea = totalDeLinea(p, cantidad, montos.get(codigo))
      subtotal += totalLinea
      filas.push({ p, cantidad, totalLinea, controla })
    }
    for (const it of manuales) {
      const nombre = String(it.nombre || '').trim().slice(0, 120)
      const precio = Math.round(Number(it.precio))
      const cantidad = Number(Number(it.cantidad ?? 1).toFixed(3))
      if (!nombre) throw new Error('Falta el nombre del producto agregado a mano')
      if (!(precio > 0) || !Number.isFinite(precio)) throw new Error(`Precio invalido para "${nombre}"`)
      if (!(cantidad > 0) || !Number.isFinite(cantidad)) throw new Error(`Cantidad invalida para "${nombre}"`)
      const totalLinea = Math.round(precio * cantidad)
      subtotal += totalLinea
      filas.push({ p: { codigo_barras: CODIGO_MANUAL, nombre, precio, costo: 0 }, cantidad, totalLinea, controla: false })
    }

    const descuento = Math.min(Math.max(Math.round(Number(datos.descuento) || 0), 0), subtotal)
    const total = subtotal - descuento
    const metodo = String(datos.metodo_pago || '').trim() || 'Efectivo'
    // compat: si no se indica recibido (tests viejos / API), asumir pago completo
    const recibido = (datos.recibido === undefined || datos.recibido === null || datos.recibido === '')
      ? total
      : Math.max(0, Math.round(Number(datos.recibido) || 0))
    const cambio = Math.max(0, recibido - total)
    const operador = String(datos.operador || '').trim().slice(0, 80) || ''

    // fiado opcional: total - recibido = monto a cuenta del deudor
    const esFiado = datos.es_fiado === true || datos.es_fiado === 1 || datos.es_fiado === '1'
    const deudorDni = String(datos.deudor_dni ?? datos.fiador_dni ?? '').trim()
    let montoFiado = 0
    if (esFiado) {
      montoFiado = Math.max(0, total - recibido)
      if (montoFiado <= 0) throw new Error('El fiado no aplica: el dinero entregado ya cubre el total')
      if (!deudorDni) throw new Error('Seleccioná un deudor para registrar el fiado')
      const deudor = obtenerDeudor(db, deudorDni)
      if (!deudor) throw new Error(`Deudor no encontrado: ${deudorDni}`)
    } else if (recibido < total) {
      throw new Error(`Dinero insuficiente: faltan ${fmtMoneda(total - recibido)}. Activá el fiado o ajustá el monto entregado.`)
    }

    // fecha opcional (para tests / importaciones); formato 'YYYY-MM-DD HH:MM:SS'
    const fecha = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(datos.fecha || '') ? datos.fecha : isoLocal()
    const info = db.prepare(`INSERT INTO ventas (fecha_hora, subtotal, descuento, total, metodo_pago, recibido, cambio, estado, operador, es_fiado, fiador_dni, deudor_dni, monto_fiado)
                             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(fecha, subtotal, descuento, total, metodo, recibido, cambio, 'completada', operador, esFiado ? 1 : 0, esFiado ? deudorDni : '', esFiado ? deudorDni : '', montoFiado)
    const ventaId = Number(info.lastInsertRowid)

    const insItem = db.prepare(`INSERT INTO ventas_items (venta_id, codigo_barras, nombre, cantidad, precio_unitario, costo_unitario, total_linea)
                                VALUES (?,?,?,?,?,?,?)`)
    const updStock = db.prepare(`UPDATE productos SET stock = ?, actualizado_en = ? WHERE codigo_barras = ?`)
    const mov = db.prepare(`INSERT INTO stock_movimientos (codigo_barras, tipo, cantidad, stock_resultante, nota, fecha)
                            VALUES (?,?,?,?,?,?)`)
    for (const f of filas) {
      insItem.run(ventaId, f.p.codigo_barras, f.p.nombre, f.cantidad, f.p.precio, f.p.costo, f.totalLinea)
      if (!f.controla) continue // producto sin control de stock
      const nuevo = Number((f.p.stock - f.cantidad).toFixed(3))
      updStock.run(nuevo, isoLocal(), f.p.codigo_barras)
      mov.run(f.p.codigo_barras, 'venta', f.cantidad, nuevo, '', fecha)
    }

    if (esFiado && montoFiado > 0) {
      sumarDeudaDeudor(db, deudorDni, montoFiado)
    }

    return { ventaId, subtotal, descuento, total, cambio, metodo, fecha, es_fiado: esFiado ? 1 : 0, deudor_dni: esFiado ? deudorDni : '', fiador_dni: esFiado ? deudorDni : '', monto_fiado: montoFiado }
  })
}

// Total de una linea. Productos por peso: se redondea al peso entero; si el
// cajero ingreso un monto (en lugar de gramos) se respeta ese monto siempre que
// sea coherente con la cantidad (diferencia dentro de la precision de 1 gramo).
function totalDeLinea (p, cantidad, monto) {
  if (!Number(p.por_peso)) return Math.round(p.precio * cantidad)
  const calculado = Math.round((p.precio * cantidad) / 100) * 100
  if (monto !== undefined && monto >= 0) {
    const tolerancia = Math.ceil(p.precio * 0.001) + 100
    if (Math.abs(monto - p.precio * cantidad) <= tolerancia) return monto
  }
  return calculado
}

function obtenerVenta (db, id) {
  const venta = db.prepare('SELECT * FROM ventas WHERE id = ?').get(Number(id))
  if (!venta) return null
  venta.items = db.prepare('SELECT * FROM ventas_items WHERE venta_id = ? ORDER BY id').all(venta.id)
  adjuntarNombresFiadores(db, [venta])
  return venta
}

function adjuntarNombresFiadores (db, ventas) {
  const dnis = [...new Set((ventas || []).map(v => String(v.deudor_dni ?? v.fiador_dni ?? '').trim()).filter(Boolean))]
  if (!dnis.length) {
    for (const v of ventas || []) { v.deudor_nombre = ''; v.fiador_nombre = '' }
    return
  }
  const placeholders = dnis.map(() => '?').join(',')
  const filas = db.prepare(`SELECT dni, nombre FROM deudores WHERE dni IN (${placeholders})`).all(...dnis)
  const mapa = new Map(filas.map(f => [String(f.dni), f.nombre]))
  for (const v of ventas) {
    const nombre = mapa.get(String(v.deudor_dni ?? v.fiador_dni ?? '').trim()) || ''
    v.deudor_nombre = nombre
    v.fiador_nombre = nombre
  }
}

function listarVentas (db, { desde, hasta, estado, sinItems = false } = {}) {
  const conds = []
  const params = []
  // rango sobre la columna cruda para que SQLite use idx_ventas_fecha
  if (desde) { conds.push(`v.fecha_hora >= date(?)`); params.push(desde) }
  if (hasta) { conds.push(`v.fecha_hora < date(?, '+1 day')`); params.push(hasta) }
  if (estado) { conds.push(`v.estado = ?`); params.push(estado) }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
  const ventas = db.prepare(`SELECT v.*, (SELECT COUNT(*) FROM ventas_items i WHERE i.venta_id = v.id) AS cant_items
                             FROM ventas v ${where} ORDER BY v.id DESC`).all(...params)
  if (!ventas.length) return ventas
  if (sinItems) {
    adjuntarNombresFiadores(db, ventas)
    return ventas
  }
  const ids = ventas.map(v => v.id)
  const placeholders = ids.map(() => '?').join(',')
  const items = db.prepare(`SELECT * FROM ventas_items WHERE venta_id IN (${placeholders}) ORDER BY id`).all(...ids)
  const porVenta = new Map()
  for (const it of items) {
    if (!porVenta.has(it.venta_id)) porVenta.set(it.venta_id, [])
    porVenta.get(it.venta_id).push(it)
  }
  for (const v of ventas) v.items = porVenta.get(v.id) || []
  adjuntarNombresFiadores(db, ventas)
  return ventas
}

function anularVenta (db, id) {
  return transaccion(db, () => {
    const venta = db.prepare('SELECT * FROM ventas WHERE id = ?').get(Number(id))
    if (!venta) throw new Error('Venta no encontrada')
    if (venta.estado !== 'completada') throw new Error('La venta ya fue anulada')

    const items = db.prepare('SELECT * FROM ventas_items WHERE venta_id = ?').all(venta.id)
    const getProd = db.prepare('SELECT stock, controla_stock FROM productos WHERE codigo_barras = ?')
    const updStock = db.prepare(`UPDATE productos SET stock = ?, actualizado_en = ? WHERE codigo_barras = ?`)
    const mov = db.prepare(`INSERT INTO stock_movimientos (codigo_barras, tipo, cantidad, stock_resultante, nota, fecha)
                            VALUES (?,?,?,?,?,?)`)
    const fecha = isoLocal()
    for (const it of items) {
      const prod = getProd.get(it.codigo_barras)
      if (prod && Number(prod.controla_stock) !== 0) {
        const nuevo = Number((prod.stock + it.cantidad).toFixed(3))
        updStock.run(nuevo, isoLocal(), it.codigo_barras)
        mov.run(it.codigo_barras, 'anulacion', it.cantidad, nuevo, `Anulacion de venta N° ${venta.id}`, fecha)
      }
    }
    // si la venta era a fiado, descontar la deuda del deudor
    const dniDeuda = venta.deudor_dni ?? venta.fiador_dni
    if (Number(venta.es_fiado) === 1 && Number(venta.monto_fiado) > 0 && dniDeuda) {
      restarDeudaDeudor(db, dniDeuda, Number(venta.monto_fiado))
    }
    db.prepare(`UPDATE ventas SET estado = 'anulada' WHERE id = ?`).run(venta.id)
    return { ok: true, venta: obtenerVenta(db, venta.id) }
  })
}

function totalesDelDia (db, { desde, hasta } = {}) {
  // agregado en SQL: no hace falta traer ventas ni items para sumar
  const conds = [`estado = 'completada'`]
  const params = []
  if (desde) { conds.push(`fecha_hora >= date(?)`); params.push(desde) }
  if (hasta) { conds.push(`fecha_hora < date(?, '+1 day')`); params.push(hasta) }
  const filas = db.prepare(`SELECT metodo_pago, COUNT(*) AS n, COALESCE(SUM(total), 0) AS t
                            FROM ventas WHERE ${conds.join(' AND ')} GROUP BY metodo_pago`).all(...params)
  const res = { cantidad: 0, total: 0, porMetodo: {} }
  for (const f of filas) {
    res.cantidad += Number(f.n)
    res.total += Number(f.t)
    res.porMetodo[f.metodo_pago] = Number(f.t)
  }
  return res
}

// ---------------- Stock ----------------

function ajustarStock (db, datos) {
  const codigo = String(datos.codigo_barras || '').trim()
  const cantidad = numValido(datos.cantidad, 'cantidad')
  const tipo = String(datos.tipo || 'ajuste').trim()
  const nota = String(datos.nota || '').trim().slice(0, 200)

  return transaccion(db, () => {
    const p = obtenerProducto(db, codigo)
    if (!p) throw new Error('Producto no encontrado')
    if (Number(p.controla_stock) === 0) throw new Error(`"${p.nombre}" no lleva control de stock`)
    const nuevo = Number((p.stock + cantidad).toFixed(3))
    if (nuevo < 0) throw new Error(`El stock no puede quedar negativo (actual: ${fmtStock(p.stock)})`)
    db.prepare(`UPDATE productos SET stock = ?, actualizado_en = ? WHERE codigo_barras = ?`)
      .run(nuevo, isoLocal(), codigo)
    db.prepare(`INSERT INTO stock_movimientos (codigo_barras, tipo, cantidad, stock_resultante, nota, fecha)
                VALUES (?,?,?,?,?,?)`)
      .run(codigo, tipo, cantidad, nuevo, nota, isoLocal())
    return { codigo_barras: codigo, stock: nuevo }
  })
}

function movimientosStock (db, codigo, limite = 100) {
  if (codigo) {
    return db.prepare(`SELECT * FROM stock_movimientos WHERE codigo_barras = ? ORDER BY id DESC LIMIT ?`)
      .all(String(codigo).trim(), Number(limite))
  }
  return db.prepare(`SELECT * FROM stock_movimientos ORDER BY id DESC LIMIT ?`).all(Number(limite))
}

// ---------------- Deudores ----------------

function listarDeudores (db, { soloConDeuda = false } = {}) {
  let sql = `SELECT * FROM deudores`
  if (soloConDeuda) sql += ` WHERE debe = 1`
  sql += ` ORDER BY debe DESC, nombre COLLATE NOCASE`
  return db.prepare(sql).all()
}

function obtenerDeudor (db, dni) {
  if (!dni) return undefined
  return db.prepare('SELECT * FROM deudores WHERE dni = ?').get(String(dni).trim())
}

function guardarDeudor (db, datos) {
  const dni = String(datos.dni || '').trim()
  const nombre = String(datos.nombre || '').trim()
  if (!dni) throw new Error('El DNI es obligatorio')
  if (!nombre) throw new Error('El nombre es obligatorio')
  const nota = String(datos.nota || '').trim().slice(0, 200)

  const existente = obtenerDeudor(db, dni)
  if (existente) {
    db.prepare(`UPDATE deudores SET nombre=?, nota=?, actualizado_en=? WHERE dni=?`)
      .run(nombre, nota, isoLocal(), dni)
  } else {
    db.prepare(`INSERT INTO deudores (dni, nombre, nota, deuda, debe) VALUES (?,?,?,?,?)`)
      .run(dni, nombre, nota, 0, 0)
  }
  return obtenerDeudor(db, dni)
}

function eliminarDeudor (db, dni) {
  const f = obtenerDeudor(db, dni)
  if (!f) throw new Error('Deudor no encontrado')
  if (Number(f.deuda) > 0) throw new Error(`No se puede eliminar "${f.nombre}" porque aún debe ${fmtMoneda(f.deuda)}`)
  const conVentas = db.prepare(`SELECT COUNT(*) AS n FROM ventas WHERE (deudor_dni = ? OR fiador_dni = ?) AND estado = 'completada'`).get(String(dni).trim(), String(dni).trim())
  if (conVentas && Number(conVentas.n) > 0) {
    throw new Error(`No se puede eliminar "${f.nombre}" porque tiene ventas fiadas asociadas`)
  }
  db.prepare('DELETE FROM deudores WHERE dni = ?').run(String(dni).trim())
  return { ok: true }
}

function sumarDeudaDeudor (db, dni, monto) {
  const f = obtenerDeudor(db, dni)
  if (!f) throw new Error(`Deudor no encontrado: ${dni}`)
  const m = Math.round(Number(monto) || 0)
  if (!(m > 0)) throw new Error('Monto de fiado inválido')
  const nueva = Number(f.deuda) + m
  db.prepare(`UPDATE deudores SET deuda=?, debe=1, actualizado_en=? WHERE dni=?`)
    .run(nueva, isoLocal(), String(dni).trim())
  return obtenerDeudor(db, dni)
}

function restarDeudaDeudor (db, dni, monto) {
  const f = obtenerDeudor(db, dni)
  if (!f) return null
  const m = Math.round(Number(monto) || 0)
  if (!(m > 0)) return f
  const nueva = Math.max(0, Number(f.deuda) - m)
  db.prepare(`UPDATE deudores SET deuda=?, debe=?, actualizado_en=? WHERE dni=?`)
    .run(nueva, nueva > 0 ? 1 : 0, isoLocal(), String(dni).trim())
  return obtenerDeudor(db, dni)
}

function registrarPagoDeudor (db, datos) {
  const dni = String(datos.dni || '').trim()
  const monto = Math.round(Number(datos.monto) || 0)
  if (!dni) throw new Error('Falta el DNI del deudor')
  if (!(monto > 0)) throw new Error('El monto del pago debe ser mayor a cero')
  return transaccion(db, () => {
    const f = obtenerDeudor(db, dni)
    if (!f) throw new Error('Deudor no encontrado')
    if (Number(f.deuda) <= 0) throw new Error(`"${f.nombre}" no tiene deuda pendiente`)
    if (monto > Number(f.deuda)) throw new Error(`El pago supera la deuda (debe ${fmtMoneda(f.deuda)})`)
    return restarDeudaDeudor(db, dni, monto)
  })
}

// Ajuste manual de deuda sin venta: suma (monto > 0) o resta (monto < 0, con piso en 0)
function ajustarDeudaDeudor (db, datos) {
  const dni = String(datos.dni || '').trim()
  const monto = Math.round(Number(datos.monto) || 0)
  if (!dni) throw new Error('Falta el DNI del deudor')
  if (!Number.isFinite(monto) || monto === 0) throw new Error('El monto del ajuste debe ser distinto de cero')
  return transaccion(db, () => {
    const f = obtenerDeudor(db, dni)
    if (!f) throw new Error('Deudor no encontrado')
    const nueva = Math.max(0, Number(f.deuda) + monto)
    db.prepare(`UPDATE deudores SET deuda=?, debe=?, actualizado_en=? WHERE dni=?`)
      .run(nueva, nueva > 0 ? 1 : 0, isoLocal(), String(dni).trim())
    return obtenerDeudor(db, dni)
  })
}

// ---------------- Proveedores ----------------

function listarProveedores (db) {
  return db.prepare(`SELECT * FROM proveedores ORDER BY nombre COLLATE NOCASE`).all()
}

function obtenerProveedor (db, id) {
  if (id === undefined || id === null || id === '') return undefined
  return db.prepare('SELECT * FROM proveedores WHERE id = ?').get(Number(id))
}

function guardarProveedor (db, datos) {
  const nombre = String(datos.nombre || '').trim()
  if (!nombre) throw new Error('El nombre es obligatorio')
  const rubro = String(datos.rubro || '').trim().slice(0, 80)
  const contacto = String(datos.contacto || '').trim().slice(0, 120)
  const nota = String(datos.nota || '').trim().slice(0, 200)

  const id = datos.id === undefined || datos.id === null || datos.id === '' ? null : Number(datos.id)
  if (id !== null) {
    const existente = obtenerProveedor(db, id)
    if (!existente) throw new Error('Proveedor no encontrado')
    const rubro = datos.rubro === undefined || datos.rubro === null ? existente.rubro : String(datos.rubro).trim().slice(0, 80)
    const contacto = datos.contacto === undefined || datos.contacto === null ? existente.contacto : String(datos.contacto).trim().slice(0, 120)
    const nota = datos.nota === undefined || datos.nota === null ? existente.nota : String(datos.nota).trim().slice(0, 200)
    db.prepare(`UPDATE proveedores SET nombre=?, rubro=?, contacto=?, nota=?, actualizado_en=? WHERE id=?`)
      .run(nombre, rubro, contacto, nota, isoLocal(), id)
    return obtenerProveedor(db, id)
  }
  const info = db.prepare(`INSERT INTO proveedores (nombre, rubro, contacto, nota) VALUES (?,?,?,?)`)
    .run(nombre, rubro, contacto, nota)
  return obtenerProveedor(db, Number(info.lastInsertRowid))
}

function eliminarProveedor (db, id) {
  const p = obtenerProveedor(db, id)
  if (!p) throw new Error('Proveedor no encontrado')
  const conCompras = db.prepare('SELECT COUNT(*) AS n FROM compras WHERE proveedor_id = ?').get(Number(id))
  if (conCompras && Number(conCompras.n) > 0) {
    throw new Error(`No se puede eliminar "${p.nombre}" porque tiene compras asociadas`)
  }
  db.prepare('DELETE FROM proveedores WHERE id = ?').run(Number(id))
  return { ok: true }
}

// ---------------- Compras / Reposicion ----------------
// Por defecto solo registra; con aplicar_stock suma stock y actualiza costos/precios.

function listarCompras (db, { desde, hasta, proveedor_id, soloSinFactura = false } = {}) {
  const conds = []
  const params = []
  if (desde) { conds.push(`c.fecha >= date(?)`); params.push(desde) }
  if (hasta) { conds.push(`c.fecha < date(?, '+1 day')`); params.push(hasta) }
  if (proveedor_id !== undefined && proveedor_id !== null && proveedor_id !== '') {
    conds.push(`c.proveedor_id = ?`); params.push(Number(proveedor_id))
  }
  if (soloSinFactura) { conds.push(`NOT EXISTS (SELECT 1 FROM compras_archivos a WHERE a.compra_id = c.id)`) }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
  const compras = db.prepare(
    `SELECT c.*, p.nombre AS proveedor_nombre FROM compras c
     LEFT JOIN proveedores p ON p.id = c.proveedor_id
     ${where} ORDER BY c.id DESC`).all(...params)
  if (!compras.length) return compras
  adjuntarItemsCompra(db, compras)
  return compras
}

function obtenerCompra (db, id) {
  const compra = db.prepare(
    `SELECT c.*, p.nombre AS proveedor_nombre FROM compras c
     LEFT JOIN proveedores p ON p.id = c.proveedor_id
     WHERE c.id = ?`).get(Number(id))
  if (!compra) return null
  adjuntarItemsCompra(db, [compra])
  return compra
}

function adjuntarItemsCompra (db, compras) {
  const ids = compras.map(c => c.id)
  const placeholders = ids.map(() => '?').join(',')
  const items = db.prepare(`SELECT * FROM compras_items WHERE compra_id IN (${placeholders}) ORDER BY id`).all(...ids)
  const porCompra = new Map()
  for (const it of items) {
    if (!porCompra.has(it.compra_id)) porCompra.set(it.compra_id, [])
    porCompra.get(it.compra_id).push(it)
  }
  for (const c of compras) c.items = porCompra.get(c.id) || []
  // hojas de factura (una compra puede tener varias); factura_* queda como la primera
  const archivos = db.prepare(`SELECT * FROM compras_archivos WHERE compra_id IN (${placeholders}) ORDER BY id`).all(...ids)
  const archPorCompra = new Map()
  for (const a of archivos) {
    if (!archPorCompra.has(a.compra_id)) archPorCompra.set(a.compra_id, [])
    archPorCompra.get(a.compra_id).push(a)
  }
  for (const c of compras) {
    c.archivos = archPorCompra.get(c.id) || []
    const primero = c.archivos[0]
    c.factura_archivo = primero ? primero.archivo : ''
    c.factura_nombre = primero ? primero.nombre : ''
    c.factura_mime = primero ? primero.mime : ''
  }
}

function fechaCompraValida (v, defecto) {
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v || '')) return v
  if (/^\d{4}-\d{2}-\d{2}$/.test(v || '')) return `${v} 12:00:00`
  return defecto
}

// Guarda una compra. Con aplicar_stock = true ademas:
//  - suma la cantidad al stock (movimiento tipo 'compra'),
//  - actualiza el costo del producto y, si viene precio_nuevo, el precio de venta,
//  - crea los productos nuevos (item.nuevo) y recuerda el vinculo con el proveedor (item.vinculo).
// Al editar una compra que ya habia sumado stock, primero se revierte lo anterior.
function guardarCompra (db, datos) {
  const items = Array.isArray(datos.items) ? datos.items : []
  if (!items.length) throw new Error('La compra no tiene productos')
  const proveedorId = Number(datos.proveedor_id)
  if (!(proveedorId > 0)) throw new Error('Seleccioná un proveedor')
  const proveedor = obtenerProveedor(db, proveedorId)
  if (!proveedor) throw new Error('Proveedor no encontrado')
  const aplicar = datos.aplicar_stock === true || datos.aplicar_stock === 1 || datos.aplicar_stock === '1'

  return transaccion(db, () => {
    const id = datos.id === undefined || datos.id === null || datos.id === '' ? null : Number(datos.id)
    let existente = null
    const anterioresPrevios = new Map() // al editar, el costo "anterior" sigue siendo el de antes de la compra
    if (id !== null) {
      existente = db.prepare('SELECT * FROM compras WHERE id = ?').get(id)
      if (!existente) throw new Error('Compra no encontrada')
      for (const it of db.prepare('SELECT codigo_barras, costo_anterior FROM compras_items WHERE compra_id = ?').all(id)) {
        anterioresPrevios.set(it.codigo_barras, Number(it.costo_anterior) || 0)
      }
      if (Number(existente.stock_aplicado) === 1) revertirStockCompra(db, existente, 'Edición de compra')
    }

    // productos nuevos: se crean primero (sin stock; la compra se lo suma)
    const codigosNuevos = new Set()
    for (const it of items) {
      if (!it || !it.nuevo) continue
      const nombre = String(it.nuevo.nombre || '').trim()
      if (!nombre) throw new Error('Falta el nombre de un producto nuevo')
      let codigo = String(it.codigo || '').trim()
      if (!codigo) codigo = generarCodigoInterno(db)
      if (codigosNuevos.has(codigo) || obtenerProducto(db, codigo)) {
        throw new Error(`Ya existe un producto con el código ${codigo} ("${nombre}"). Vinculá el renglón a ese producto.`)
      }
      codigosNuevos.add(codigo)
      guardarProductoTx(db, {
        codigo_barras: codigo,
        nombre,
        categoria: it.nuevo.categoria,
        marca: it.nuevo.marca,
        precio: it.nuevo.precio,
        costo: it.costo_unitario,
        stock: 0,
        stock_minimo: it.nuevo.stock_minimo
      })
      it.codigo = codigo
    }

    const filas = []
    let total = 0
    for (const it of items) {
      const p = obtenerProducto(db, it.codigo)
      if (!p) throw new Error(`Producto no encontrado: ${it.codigo}`)
      const cantidad = Number(it.cantidad)
      if (!(cantidad > 0) || !Number.isFinite(cantidad)) {
        throw new Error(`Cantidad inválida para "${p.nombre}"`)
      }
      const costo = centsValido(it.costo_unitario, `costo de "${p.nombre}"`, 0)
      const precioNuevo = it.precio_nuevo === undefined || it.precio_nuevo === null || it.precio_nuevo === ''
        ? null
        : centsValido(it.precio_nuevo, `precio de "${p.nombre}"`)
      const totalLinea = Math.round(costo * cantidad)
      total += totalLinea
      const costoAnterior = it.nuevo
        ? 0
        : (anterioresPrevios.has(p.codigo_barras) ? anterioresPrevios.get(p.codigo_barras) : Number(p.costo) || 0)
      filas.push({ p, cantidad, costo, costoAnterior, precioNuevo, totalLinea, vinculo: it.vinculo })
    }

    const fecha = fechaCompraValida(datos.fecha, isoLocal())
    const nota = String(datos.nota || '').trim().slice(0, 500)
    const facturaNumero = String(datos.factura_numero || '').trim().slice(0, 40)
    const facturaTotal = centsValido(datos.factura_total, 'total de la factura', 0)

    let compraId
    if (existente) {
      db.prepare(`UPDATE compras SET proveedor_id=?, fecha=?, total=?, nota=?, factura_numero=?, factura_total=?, stock_aplicado=?, actualizado_en=? WHERE id=?`)
        .run(proveedorId, fecha, total, nota, facturaNumero, facturaTotal, aplicar ? 1 : 0, isoLocal(), existente.id)
      db.prepare('DELETE FROM compras_items WHERE compra_id = ?').run(existente.id)
      compraId = existente.id
    } else {
      const info = db.prepare(`INSERT INTO compras (proveedor_id, fecha, total, nota, factura_numero, factura_total, stock_aplicado) VALUES (?,?,?,?,?,?,?)`)
        .run(proveedorId, fecha, total, nota, facturaNumero, facturaTotal, aplicar ? 1 : 0)
      compraId = Number(info.lastInsertRowid)
    }

    const insItem = db.prepare(`INSERT INTO compras_items (compra_id, codigo_barras, nombre, cantidad, costo_unitario, total_linea, costo_anterior)
                                VALUES (?,?,?,?,?,?,?)`)
    const updStock = db.prepare('UPDATE productos SET stock = ?, actualizado_en = ? WHERE codigo_barras = ?')
    const updCosto = db.prepare('UPDATE productos SET costo = ?, actualizado_en = ? WHERE codigo_barras = ?')
    const updPrecio = db.prepare('UPDATE productos SET precio = ?, actualizado_en = ? WHERE codigo_barras = ?')
    const mov = db.prepare(`INSERT INTO stock_movimientos (codigo_barras, tipo, cantidad, stock_resultante, nota, fecha)
                            VALUES (?,?,?,?,?,?)`)
    for (const f of filas) {
      insItem.run(compraId, f.p.codigo_barras, f.p.nombre, f.cantidad, f.costo, f.totalLinea, f.costoAnterior)
      if (f.vinculo) guardarVinculoTx(db, proveedorId, f.vinculo, f.p.codigo_barras)
      if (!aplicar) continue
      if (Number(f.p.controla_stock) !== 0) {
        const actual = Number(obtenerProducto(db, f.p.codigo_barras).stock)
        const nuevo = Number((actual + f.cantidad).toFixed(3))
        updStock.run(nuevo, isoLocal(), f.p.codigo_barras)
        mov.run(f.p.codigo_barras, 'compra', f.cantidad, nuevo, `Compra N° ${compraId}`, isoLocal())
      }
      if (f.costo > 0) updCosto.run(f.costo, isoLocal(), f.p.codigo_barras)
      if (f.precioNuevo !== null && f.precioNuevo > 0) updPrecio.run(f.precioNuevo, isoLocal(), f.p.codigo_barras)
    }
    return obtenerCompra(db, compraId)
  })
}

// Descuenta del stock lo que una compra habia sumado (al editarla o eliminarla).
// Si mientras tanto se vendio, el stock no baja de cero.
function revertirStockCompra (db, compra, motivo) {
  const items = db.prepare('SELECT * FROM compras_items WHERE compra_id = ?').all(compra.id)
  const mov = db.prepare(`INSERT INTO stock_movimientos (codigo_barras, tipo, cantidad, stock_resultante, nota, fecha)
                          VALUES (?,?,?,?,?,?)`)
  for (const it of items) {
    const p = obtenerProducto(db, it.codigo_barras)
    if (!p || Number(p.controla_stock) === 0) continue
    const nuevo = Math.max(0, Number((Number(p.stock) - Number(it.cantidad)).toFixed(3)))
    const delta = Number((nuevo - Number(p.stock)).toFixed(3))
    if (delta === 0) continue
    db.prepare('UPDATE productos SET stock = ?, actualizado_en = ? WHERE codigo_barras = ?').run(nuevo, isoLocal(), p.codigo_barras)
    mov.run(p.codigo_barras, 'ajuste', delta, nuevo, `${motivo} N° ${compra.id}`, isoLocal())
  }
}

// Codigo para productos sin codigo de barras: INT00001, INT00002...
function generarCodigoInterno (db) {
  const filas = db.prepare(`SELECT codigo_barras FROM productos WHERE codigo_barras LIKE 'INT%'`).all()
  let max = 0
  for (const f of filas) {
    const n = Number(String(f.codigo_barras).slice(3))
    if (Number.isInteger(n) && n > max) max = n
  }
  return `INT${String(max + 1).padStart(5, '0')}`
}

// ---- vinculos proveedor-producto (lo que la factura llama X es nuestro producto Y) ----

function normalizarDescripcion (s) {
  return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 120)
}

function claveVinculo (codigoProveedor, descripcion) {
  const cod = normalizarDescripcion(codigoProveedor).replace(/ /g, '')
  if (cod) return `c:${cod}`
  const desc = normalizarDescripcion(descripcion)
  return desc ? `d:${desc}` : ''
}

function guardarVinculoTx (db, proveedorId, vinculo, codigoBarras) {
  const clave = String(vinculo.clave || '').trim()
  if (!clave) return
  const factor = Number(vinculo.unidades_por_bulto)
  db.prepare(`INSERT INTO proveedor_productos (proveedor_id, clave, descripcion, codigo_barras, unidades_por_bulto, actualizado_en)
              VALUES (?,?,?,?,?,?)
              ON CONFLICT(proveedor_id, clave) DO UPDATE SET descripcion = excluded.descripcion,
                codigo_barras = excluded.codigo_barras, unidades_por_bulto = excluded.unidades_por_bulto,
                actualizado_en = excluded.actualizado_en`)
    .run(proveedorId, clave, String(vinculo.descripcion || '').slice(0, 200), codigoBarras,
      factor >= 1 && Number.isFinite(factor) ? factor : 1, isoLocal())
}

// Precio de venta sugerido: al peso mas cercano y despues hacia arriba
// ($10 si supera $1000, si no $1)
function redondearPrecio (cents) {
  const paso = cents >= 100000 ? 1000 : 100
  const pesos = Math.round(Number(cents) / 100) * 100
  return Math.max(paso, Math.ceil(pesos / paso) * paso)
}

// Relacion precio/costo para sugerir precio: la del producto, la promedio de
// su categoria, o el margen por defecto de Configuracion.
function factorMargen (db, producto, categoria) {
  if (producto && Number(producto.costo) > 0 && Number(producto.precio) > 0) {
    return Number(producto.precio) / Number(producto.costo)
  }
  const cat = String(categoria || (producto && producto.categoria) || '').trim()
  if (cat) {
    const r = db.prepare(`SELECT AVG(CAST(precio AS REAL) / costo) AS f FROM productos
                          WHERE categoria = ? AND costo > 0 AND precio > 0 AND activo = 1`).get(cat)
    if (r && Number(r.f) > 1) return Number(r.f)
  }
  const m = Number(obtenerSettings(db).margen_default)
  return 1 + (Number.isFinite(m) && m >= 0 ? m : 40) / 100
}

// Cruza los renglones leidos de la factura con el catalogo:
//  vinculado  = ya se habia confirmado para este proveedor
//  sugerido   = la IA o el codigo de barras impreso lo asocian a un producto (verificar)
//  nuevo      = no existe en el sistema: se precargan nombre, marca, categoria y precio
function prepararLectura (db, proveedorId, lectura) {
  const vinc = db.prepare('SELECT * FROM proveedor_productos WHERE proveedor_id = ? AND clave = ?')
  const filas = []
  for (const r of (lectura && lectura.renglones) || []) {
    const clave = claveVinculo(r.codigo_proveedor, r.descripcion)
    let estado = 'nuevo'
    let producto = null
    let factor = Number(r.unidades_por_bulto) >= 1 ? Number(r.unidades_por_bulto) : 1
    const v = clave && proveedorId ? vinc.get(Number(proveedorId), clave) : null
    if (v) {
      producto = obtenerProducto(db, v.codigo_barras) || null
      if (producto) { estado = 'vinculado'; factor = Number(v.unidades_por_bulto) || 1 }
    }
    if (!producto && r.codigo_barras) {
      producto = obtenerProducto(db, r.codigo_barras) || null
      if (producto) estado = 'sugerido'
    }
    if (!producto && r.coincide_con) {
      producto = obtenerProducto(db, r.coincide_con) || null
      if (producto) estado = 'sugerido'
    }
    const categoria = producto ? producto.categoria : String(r.categoria_sugerida || '').trim()
    const margen = factorMargen(db, producto, categoria)
    const costoUnit = Math.round(Number(r.costo_bulto || 0) / factor)
    filas.push({
      estado,
      clave,
      descripcion: String(r.descripcion || ''),
      codigo_proveedor: String(r.codigo_proveedor || ''),
      cantidad_factura: Number(r.cantidad) || 0,
      costo_bulto: Number(r.costo_bulto) || 0,
      unidades_por_bulto: factor,
      costo_unitario: costoUnit,
      margen,
      precio_sugerido: costoUnit > 0 ? redondearPrecio(costoUnit * margen) : 0,
      producto,
      nuevo: producto ? null : {
        codigo_barras: String(r.codigo_barras || '').trim(),
        nombre: String(r.nombre_sugerido || r.descripcion || '').trim(),
        marca: String(r.marca_sugerida || '').trim(),
        categoria
      }
    })
  }
  return filas
}

// Datos que se mandan a la IA para que asocie renglones con productos existentes
function catalogoParaLectura (db) {
  const productos = db.prepare(`SELECT codigo_barras, nombre, marca FROM productos WHERE activo = 1 ORDER BY actualizado_en DESC LIMIT 3000`).all()
  const categorias = db.prepare(`SELECT DISTINCT categoria FROM productos WHERE categoria <> '' ORDER BY categoria COLLATE NOCASE`).all().map(r => r.categoria)
  return { productos, categorias }
}

// ---- estadisticas de compras en dinero ----
function estadisticasCompras (db, { desde, hasta, proveedor_id } = {}) {
  const conds = []
  const params = []
  if (desde) { conds.push(`c.fecha >= date(?)`); params.push(desde) }
  if (hasta) { conds.push(`c.fecha < date(?, '+1 day')`); params.push(hasta) }
  if (proveedor_id !== undefined && proveedor_id !== null && proveedor_id !== '') {
    conds.push(`c.proveedor_id = ?`); params.push(Number(proveedor_id))
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''

  const tot = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(c.total), 0) AS t FROM compras c ${where}`).get(...params)
  const porProveedor = db.prepare(
    `SELECT COALESCE(p.nombre, '(sin proveedor)') AS nombre, COUNT(*) AS compras, COALESCE(SUM(c.total), 0) AS total
     FROM compras c LEFT JOIN proveedores p ON p.id = c.proveedor_id ${where}
     GROUP BY c.proveedor_id ORDER BY total DESC`).all(...params)
  const porMes = db.prepare(
    `SELECT substr(c.fecha, 1, 7) AS mes, COUNT(*) AS compras, COALESCE(SUM(c.total), 0) AS total
     FROM compras c ${where} GROUP BY mes ORDER BY mes DESC LIMIT 12`).all(...params).reverse()
  // ultimos aumentos de costo por producto (comparando con el costo que tenia antes de la compra)
  const aumentos = db.prepare(
    `SELECT i.codigo_barras, i.nombre, i.costo_anterior AS antes, i.costo_unitario AS ahora, c.fecha
     FROM compras_items i JOIN compras c ON c.id = i.compra_id
     ${where ? where + ' AND' : 'WHERE'} i.costo_anterior > 0 AND i.costo_unitario > i.costo_anterior
     ORDER BY c.fecha DESC, i.id DESC`).all(...params)
  const vistos = new Set()
  const subas = []
  for (const a of aumentos) {
    if (vistos.has(a.codigo_barras)) continue
    vistos.add(a.codigo_barras)
    subas.push({ ...a, pct: Math.round(((a.ahora - a.antes) / a.antes) * 1000) / 10 })
  }
  subas.sort((a, b) => b.pct - a.pct)

  return {
    compras: Number(tot.n),
    total: Number(tot.t),
    promedio: Number(tot.n) ? Math.round(Number(tot.t) / Number(tot.n)) : 0,
    porProveedor: porProveedor.map(r => ({ nombre: r.nombre, compras: Number(r.compras), total: Number(r.total) })),
    porMes: porMes.map(r => ({ mes: r.mes, compras: Number(r.compras), total: Number(r.total) })),
    aumentos: subas.slice(0, 10)
  }
}

function eliminarCompra (db, id) {
  const compra = db.prepare('SELECT * FROM compras WHERE id = ?').get(Number(id))
  if (!compra) throw new Error('Compra no encontrada')
  const rutas = db.prepare('SELECT archivo FROM compras_archivos WHERE compra_id = ?').all(compra.id).map(a => a.archivo)
  if (compra.factura_archivo) rutas.push(compra.factura_archivo) // columna vieja (antes de v10)
  transaccion(db, () => {
    if (Number(compra.stock_aplicado) === 1) revertirStockCompra(db, compra, 'Compra eliminada')
    db.prepare('DELETE FROM compras_archivos WHERE compra_id = ?').run(compra.id)
    db.prepare('DELETE FROM compras_items WHERE compra_id = ?').run(compra.id)
    db.prepare('DELETE FROM compras WHERE id = ?').run(compra.id)
  })
  const fs = require('fs')
  for (const r of new Set(rutas)) {
    try { if (r && fs.existsSync(r)) fs.unlinkSync(r) } catch (_) {}
  }
  return { ok: true }
}

// ---------------- Settings ----------------

function obtenerSettings (db) {
  const filas = db.prepare('SELECT clave, valor FROM settings').all()
  const res = { ...SETTING_DEFAULTS }
  for (const f of filas) res[f.clave] = f.valor
  return res
}

function guardarSettings (db, datos) {
  const stmt = db.prepare(`INSERT INTO settings (clave, valor) VALUES (?,?)
                           ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor`)
  let n = 0
  for (const [clave, valor] of Object.entries(datos)) {
    if (!(clave in SETTING_DEFAULTS)) continue
    stmt.run(clave, String(valor ?? ''))
    n++
  }
  return obtenerSettings(db)
}

// ---------------- Reportes ----------------

const DIAS_SEMANA = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo']

function parseDia (s) {
  const [y, m, d] = String(s).slice(0, 10).split('-').map(Number)
  return new Date(y, m - 1, d)
}

function aFecha (d) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function diffDias (desde, hasta) {
  return Math.round((parseDia(hasta) - parseDia(desde)) / 86400000)
}

function restarDias (fechaStr, n) {
  const d = parseDia(fechaStr)
  d.setDate(d.getDate() - n)
  return aFecha(d)
}

// dias del periodo ya transcurridos (si incluye hoy, cuenta hasta hoy)
function contarDiasTranscurridos (desde, hasta) {
  const hoy = isoLocal().slice(0, 10)
  const limite = hasta > hoy ? hoy : hasta
  return Math.max(1, diffDias(desde, limite) + 1)
}

function indiceDiaSemana (fechaStr) {
  return (parseDia(fechaStr).getDay() + 6) % 7 // lunes = 0
}

function totalesPeriodo (db, desde, hasta) {
  const row = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS t
                          FROM ventas WHERE estado='completada'
                          AND fecha_hora >= date(?) AND fecha_hora < date(?, '+1 day')`)
    .get(desde, hasta)
  return { ventas: Number(row.n), facturado: Number(row.t) }
}

function agruparEn (mapa, clave, filasBase) {
  if (!mapa.has(clave)) mapa.set(clave, { ...filasBase, nombre: clave })
  return mapa.get(clave)
}

function generarReporte (db, { desde, hasta } = {}) {
  if (!desde || !hasta) throw new Error('Falta el rango de fechas del reporte')
  const settings = obtenerSettings(db)
  const ventas = listarVentas(db, { desde, hasta, estado: 'completada' })

  const infoProd = new Map()
  for (const p of db.prepare('SELECT codigo_barras, marca, categoria FROM productos').all()) {
    infoProd.set(p.codigo_barras, p)
  }

  let facturado = 0
  let descuentos = 0
  let unidades = 0
  let utilidad = 0
  const porDia = new Map()
  const prods = new Map()
  const marcas = new Map()
  const cats = new Map()
  const metodos = new Map()

  for (const v of ventas) {
    facturado += v.total
    descuentos += v.descuento

    const met = agruparEn(metodos, v.metodo_pago || '(sin dato)', { ventas: 0, facturado: 0 })
    met.ventas++
    met.facturado += v.total

    const dia = String(v.fecha_hora).slice(0, 10)
    if (!porDia.has(dia)) porDia.set(dia, { fecha: dia, facturado: 0, unidades: 0, ventas: 0 })
    const pd = porDia.get(dia)
    pd.ventas++
    pd.facturado += v.total

    for (const it of v.items) {
      const u = it.cantidad
      const ut = Math.round(it.total_linea - it.costo_unitario * u)
      unidades += u
      utilidad += ut
      pd.unidades += u

      const info = infoProd.get(it.codigo_barras) || {}
      if (!prods.has(it.codigo_barras)) {
        prods.set(it.codigo_barras, {
          codigo: it.codigo_barras, nombre: it.nombre,
          marca: info.marca || '', categoria: info.categoria || '',
          unidades: 0, facturado: 0, utilidad: 0
        })
      }
      const pr = prods.get(it.codigo_barras)
      pr.unidades += u
      pr.facturado += it.total_linea
      pr.utilidad += ut

      const mk = agruparEn(marcas, info.marca || '(sin marca)', { unidades: 0, facturado: 0, utilidad: 0 })
      mk.unidades += u; mk.facturado += it.total_linea; mk.utilidad += ut

      const ck = agruparEn(cats, info.categoria || '(sin categoría)', { unidades: 0, facturado: 0, utilidad: 0 })
      ck.unidades += u; ck.facturado += it.total_linea; ck.utilidad += ut
    }
  }

  const semana = DIAS_SEMANA.map((nombre, dia) => ({ dia, nombre, facturado: 0, unidades: 0 }))
  for (const pd of porDia.values()) {
    const idx = indiceDiaSemana(pd.fecha)
    semana[idx].facturado += pd.facturado
    semana[idx].unidades += pd.unidades
  }

  const largo = diffDias(desde, hasta) + 1
  const prevHasta = restarDias(desde, 1)
  const prevDesde = restarDias(prevHasta, largo - 1)
  const anterior = totalesPeriodo(db, prevDesde, prevHasta)

  const porFacturado = (mapa) => [...mapa.values()].sort((a, b) => b.facturado - a.facturado)

  return {
    periodo: { desde, hasta },
    moneda: settings.simbolo_moneda || '$',
    resumen: {
      ventas: ventas.length,
      facturado,
      descuentos,
      unidades: Math.round(unidades * 1000) / 1000,
      utilidad,
      ticketPromedio: ventas.length ? Math.round(facturado / ventas.length) : 0,
      promedioDiario: Math.round(facturado / contarDiasTranscurridos(desde, hasta)),
      variacionPct: anterior.facturado > 0
        ? Math.round(((facturado - anterior.facturado) / anterior.facturado) * 1000) / 10
        : null
    },
    porDia: [...porDia.values()].sort((a, b) => a.fecha.localeCompare(b.fecha)),
    porDiaSemana: semana,
    topProductos: porFacturado(prods).slice(0, 10),
    topUnidades: [...prods.values()].sort((a, b) => b.unidades - a.unidades).slice(0, 10),
    porMarca: porFacturado(marcas),
    porCategoria: porFacturado(cats),
    porMetodoPago: porFacturado(metodos),
    anterior
  }
}

// ---------------- Helpers ----------------

function centsValido (v, campo, defecto = 0) {
  if (v === undefined || v === null || v === '') return defecto
  const n = Math.round(Number(v))
  if (!Number.isFinite(n) || n < 0) throw new Error(`Valor invalido para ${campo}`)
  return n
}

function numValido (v, campo, defecto = 0) {
  if (v === undefined || v === null || v === '') return defecto
  const n = Number(v)
  if (!Number.isFinite(n)) throw new Error(`Valor invalido para ${campo}`)
  return n
}

function fmtStock (n) {
  return String(Math.round(n * 1000) / 1000)
}

function fmtMoneda (cents) {
  return `$ ${(Number(cents) / 100).toFixed(2)}`
}

module.exports = {
  transaccion,
  registrarBusquedaFallida, listarBusquedasFallidas, eliminarBusquedaFallida,
  listarProductos, obtenerProducto, guardarProducto, eliminarProducto, renombrarCategoria,
  crearVenta, obtenerVenta, listarVentas, anularVenta, totalesDelDia,
  ajustarStock, movimientosStock,
  listarDeudores, obtenerDeudor, guardarDeudor, eliminarDeudor, registrarPagoDeudor, ajustarDeudaDeudor,
  listarProveedores, obtenerProveedor, guardarProveedor, eliminarProveedor,
  listarCompras, obtenerCompra, guardarCompra, eliminarCompra,
  prepararLectura, catalogoParaLectura, estadisticasCompras, claveVinculo, redondearPrecio, generarCodigoInterno,
  obtenerSettings, guardarSettings,
  generarReporte
}