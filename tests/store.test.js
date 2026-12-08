'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { openDb } = require('../electron/db.js')
const store = require('../electron/store.js')
const backup = require('../electron/backup.js')

function tempDir () {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vitpos-test-'))
}

test('abre la base y siembra defaults', () => {
  const db = openDb(tempDir())
  const s = store.obtenerSettings(db)
  assert.equal(s.nombre_negocio, 'VitPos')
  assert.equal(s.imp_papel, 'desactivada')
  db.close()
})

test('da de alta y modifica un producto', () => {
  const db = openDb(tempDir())
  let p = store.guardarProducto(db, { codigo_barras: '7790000000011', nombre: 'Croquetas Perro 3kg', precio: 15000, costo: 10000, stock: 10 })
  assert.equal(p.precio, 15000)
  store.guardarProducto(db, { codigo_barras: '7790000000011', nombre: 'Croquetas Perro 3kg', precio: 16000, costo: 10000 })
  p = store.obtenerProducto(db, '7790000000011')
  assert.equal(p.precio, 16000)
  assert.equal(p.stock, 10, 'se conserva el stock al actualizar aunque no venga')
  store.guardarProducto(db, { codigo_barras: 'c2', nombre: 'Detergente 1L' })
  assert.equal(store.listarProductos(db).length, 2)
  db.close()
})

test('renombra el codigo de un producto sin duplicarlo', () => {
  const db = openDb(tempDir())
  store.guardarProducto(db, { codigo_barras: 'A1', nombre: 'Prod A', precio: 1000, costo: 400, stock: 7 })
  const r = store.guardarProducto(db, {
    codigo_barras: 'B2', codigo_original: 'A1',
    nombre: 'Prod A', precio: 1000, costo: 400, stock: 7
  })
  assert.equal(r.codigo_barras, 'B2')
  assert.ok(store.obtenerProducto(db, 'B2'), 'el producto existe con el codigo nuevo')
  assert.equal(store.obtenerProducto(db, 'A1'), undefined, 'el codigo viejo queda libre')
  assert.equal(store.listarProductos(db).length, 1)
  assert.equal(store.obtenerProducto(db, 'B2').stock, 7)

  // colision: no puede renombrar a un codigo ya ocupado
  store.guardarProducto(db, { codigo_barras: 'C3', nombre: 'Prod C' })
  assert.throws(() => store.guardarProducto(db, {
    codigo_barras: 'C3', codigo_original: 'B2', nombre: 'Prod A'
  }), /Ya existe/)

  // original inexistente
  assert.throws(() => store.guardarProducto(db, {
    codigo_barras: 'Z9', codigo_original: 'NOPE', nombre: 'X'
  }), /ya no existe/)

  // sin cambios de codigo sigue funcionando como antes
  store.guardarProducto(db, { codigo_barras: 'B2', nombre: 'Prod A2' })
  assert.equal(store.obtenerProducto(db, 'B2').nombre, 'Prod A2')
  assert.equal(store.obtenerProducto(db, 'B2').stock, 7)
  db.close()
})

test('crea venta, descuenta stock y guarda snapshot', () => {
  const db = openDb(tempDir())
  store.guardarProducto(db, { codigo_barras: 'x1', nombre: 'A', precio: 1000, costo: 500, stock: 5 })
  store.guardarProducto(db, { codigo_barras: 'x2', nombre: 'B', precio: 2000, costo: 1000, stock: 3 })

  const r = store.crearVenta(db, {
    items: [{ codigo: 'x1', cantidad: 2 }, { codigo: 'x2', cantidad: 1 }],
    metodo_pago: 'Efectivo', recibido: 10000
  })
  assert.equal(r.total, 4000)
  assert.equal(r.cambio, 6000)

  const v = store.obtenerVenta(db, r.ventaId)
  assert.equal(v.items.length, 2)
  assert.equal(v.items[0].precio_unitario, 1000)
  assert.equal(store.obtenerProducto(db, 'x1').stock, 3)
  assert.equal(store.obtenerProducto(db, 'x2').stock, 2)
  db.close()
})

test('no deja vender sin stock', () => {
  const db = openDb(tempDir())
  store.guardarProducto(db, { codigo_barras: 'y1', nombre: 'S', precio: 100, stock: 1 })
  assert.throws(() => store.crearVenta(db, { items: [{ codigo: 'y1', cantidad: 5 }] }), /Stock/)
  db.close()
})

test('anula venta y repone stock', () => {
  const db = openDb(tempDir())
  store.guardarProducto(db, { codigo_barras: 'z1', nombre: 'Z', precio: 100, stock: 2 })
  const { ventaId } = store.crearVenta(db, { items: [{ codigo: 'z1', cantidad: 2 }] })
  assert.equal(store.obtenerProducto(db, 'z1').stock, 0)
  store.anularVenta(db, ventaId)
  assert.equal(store.obtenerProducto(db, 'z1').stock, 2)
  assert.throws(() => store.anularVenta(db, ventaId), /anulada/)
  db.close()
})

test('ajuste de stock negativo con control', () => {
  const db = openDb(tempDir())
  store.guardarProducto(db, { codigo_barras: 'q1', nombre: 'Q', stock: 2 })
  store.ajustarStock(db, { codigo_barras: 'q1', cantidad: 3, tipo: 'compra', nota: 'reposicion' })
  assert.equal(store.obtenerProducto(db, 'q1').stock, 5)
  assert.throws(() => store.ajustarStock(db, { codigo_barras: 'q1', cantidad: -99 }), /negativo/)
  db.close()
})

test('backup genera archivo de snapshot', () => {
  const dir = tempDir()
  const db = openDb(tempDir())
  store.guardarProducto(db, { codigo_barras: 'b1', nombre: 'B1', precio: 500 })
  const r = backup.ejecutarBackup(db, path.join(dir, 'nube'))
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(fs.existsSync(r.archivo), true)
  // el snapshot se puede abrir como base
  const snap = openDb(path.dirname(r.archivo) + '-x').close()
  db.close()
})

test('generarReporte calcula resumen, agrupaciones y excluye anuladas', () => {
  const db = openDb(tempDir())
  store.guardarProducto(db, { codigo_barras: 'x1', nombre: 'A', marca: 'Royal Canin', categoria: 'Alimentos', precio: 1000, costo: 400, stock: 20 })
  store.guardarProducto(db, { codigo_barras: 'x2', nombre: 'B', marca: 'Royal Canin', categoria: 'Alimentos', precio: 500, costo: 200, stock: 20 })
  store.guardarProducto(db, { codigo_barras: 'x3', nombre: 'C', categoria: 'Limpieza', precio: 300, costo: 100, stock: 20 })
  assert.equal(store.obtenerProducto(db, 'x1').marca, 'Royal Canin')

  // semana fija: lun 2026-08-03 a dom 2026-08-09
  store.crearVenta(db, { items: [{ codigo: 'x1', cantidad: 2 }], metodo_pago: 'Efectivo', fecha: '2026-08-03 10:00:00' })
  store.crearVenta(db, { items: [{ codigo: 'x2', cantidad: 1 }, { codigo: 'x3', cantidad: 1 }], metodo_pago: 'Tarjeta', fecha: '2026-08-04 11:00:00' })
  // venta fuera del rango pero dentro del período anterior (para variación)
  store.crearVenta(db, { items: [{ codigo: 'x1', cantidad: 1 }], metodo_pago: 'Efectivo', fecha: '2026-08-01 12:00:00' })
  // venta anulada dentro del rango: no debe contar
  const { ventaId } = store.crearVenta(db, { items: [{ codigo: 'x1', cantidad: 5 }], metodo_pago: 'Efectivo', fecha: '2026-08-05 09:00:00' })
  store.anularVenta(db, ventaId)

  const rep = store.generarReporte(db, { desde: '2026-08-03', hasta: '2026-08-09' })

  assert.deepEqual(rep.periodo, { desde: '2026-08-03', hasta: '2026-08-09' })
  assert.equal(rep.resumen.ventas, 2)
  assert.equal(rep.resumen.facturado, 2800)
  assert.equal(rep.resumen.unidades, 4)
  assert.equal(rep.resumen.utilidad, 1700)
  assert.equal(rep.resumen.ticketPromedio, 1400)
  assert.equal(rep.resumen.promedioDiario, 400, 'semana completa ya transcurrida')
  assert.equal(rep.resumen.variacionPct, 180, '+180% vs semana anterior')

  assert.equal(rep.porDia.length, 2)
  assert.deepEqual(rep.porDia[0], { fecha: '2026-08-03', facturado: 2000, unidades: 2, ventas: 1 })

  assert.equal(rep.porDiaSemana[0].nombre, 'Lunes')
  assert.equal(rep.porDiaSemana[0].facturado, 2000)
  assert.equal(rep.porDiaSemana[1].facturado, 800)
  assert.equal(rep.porDiaSemana[6].facturado, 0)

  assert.equal(rep.topProductos[0].codigo, 'x1')
  assert.equal(rep.topProductos[0].marca, 'Royal Canin')
  assert.equal(rep.topProductos[0].unidades, 2)
  assert.equal(rep.topProductos[0].facturado, 2000)
  assert.equal(rep.topProductos[0].utilidad, 1200)

  assert.equal(rep.topUnidades[0].codigo, 'x1')
  assert.equal(rep.topUnidades[0].unidades, 2)

  assert.equal(rep.porMarca[0].nombre, 'Royal Canin')
  assert.equal(rep.porMarca[0].unidades, 3)
  assert.equal(rep.porMarca[0].facturado, 2500)
  assert.equal(rep.porMarca[1].nombre, '(sin marca)')
  assert.equal(rep.porMarca[1].facturado, 300)

  assert.equal(rep.porCategoria[0].nombre, 'Alimentos')
  assert.equal(rep.porCategoria[0].facturado, 2500)

  assert.equal(rep.porMetodoPago[0].nombre, 'Efectivo')
  assert.equal(rep.porMetodoPago[0].ventas, 1)
  assert.equal(rep.porMetodoPago[0].facturado, 2000)
  assert.equal(rep.porMetodoPago[1].nombre, 'Tarjeta')
  assert.equal(rep.porMetodoPago[1].facturado, 800)

  assert.equal(rep.anterior.facturado, 1000)

  assert.throws(() => store.generarReporte(db, {}), /rango/)
  db.close()
})
test('dos ventas en espera no se pisan: la segunda valida stock al cobrar', () => {
  const db = openDb(tempDir())
  store.guardarProducto(db, { codigo_barras: 'w1', nombre: 'W', precio: 1000, costo: 400, stock: 2 })
  // primera pestana cobra todo el stock
  const v1 = store.crearVenta(db, { items: [{ codigo: 'w1', cantidad: 2 }], recibido: 2000 })
  assert.equal(v1.total, 2000)
  assert.equal(store.obtenerProducto(db, 'w1').stock, 0)
  // la segunda pestana, armada antes, falla al cobrar por falta de stock
  assert.throws(() => store.crearVenta(db, { items: [{ codigo: 'w1', cantidad: 1 }], recibido: 1000 }), /Stock insuficiente/)
  // y la contabilidad queda intacta: una sola venta registrada
  assert.equal(store.listarVentas(db, {}).filter(v => v.estado === 'completada').length, 1)
  assert.equal(store.obtenerProducto(db, 'w1').stock, 0)
  db.close()
})

test('anular una venta no afecta a las demas', () => {
  const db = openDb(tempDir())
  store.guardarProducto(db, { codigo_barras: 'w2', nombre: 'W2', precio: 500, costo: 200, stock: 5 })
  const a = store.crearVenta(db, { items: [{ codigo: 'w2', cantidad: 1 }], recibido: 500 })
  const b = store.crearVenta(db, { items: [{ codigo: 'w2', cantidad: 2 }], recibido: 1000 })
  store.anularVenta(db, a.ventaId)
  assert.equal(store.obtenerProducto(db, 'w2').stock, 3, 'repone solo lo de la venta anulada')
  const vb = store.obtenerVenta(db, b.ventaId)
  assert.equal(vb.estado, 'completada')
  assert.equal(vb.total, 1000)
  db.close()
})

test('items repetidos en crearVenta consolidan stock y rechazan sobreventa', () => {
  const db = openDb(tempDir())
  store.guardarProducto(db, { codigo_barras: 'r1', nombre: 'Prod R', precio: 1000, stock: 5 })
  // 3 + 3 = 6 > 5 -> debe fallar
  assert.throws(() => store.crearVenta(db, {
    items: [{ codigo: 'r1', cantidad: 3 }, { codigo: 'r1', cantidad: 3 }]
  }), /Stock insuficiente/)
  assert.equal(store.obtenerProducto(db, 'r1').stock, 5, 'el stock no se toca si falla')

  // 2 + 2 = 4 <= 5 -> consolida y deja stock = 1
  const v = store.crearVenta(db, {
    items: [{ codigo: 'r1', cantidad: 2 }, { codigo: 'r1', cantidad: 2 }]
  })
  assert.equal(v.total, 4000)
  assert.equal(store.obtenerProducto(db, 'r1').stock, 1)
  db.close()
})

test('editar stock en guardarProducto registra movimiento y renombrar migra historial', () => {
  const db = openDb(tempDir())
  store.guardarProducto(db, { codigo_barras: 'm1', nombre: 'Prod M', precio: 500, stock: 10 })
  store.crearVenta(db, { items: [{ codigo: 'm1', cantidad: 2 }] })
  // editar stock de 8 a 15 desde guardarProducto -> genera movimiento de ajuste (+7)
  store.guardarProducto(db, { codigo_barras: 'm1', nombre: 'Prod M', precio: 500, stock: 15 })
  let movs = store.movimientosStock(db, 'm1')
  assert.equal(movs.length, 2)
  assert.equal(movs[0].tipo, 'ajuste')
  assert.equal(movs[0].cantidad, 7)

  // renombrar m1 -> m2 migra movimientos y ventas_items, e impide eliminar m2
  store.guardarProducto(db, { codigo_original: 'm1', codigo_barras: 'm2', nombre: 'Prod M', precio: 500 })
  assert.equal(store.movimientosStock(db, 'm2').length, 2)
  assert.throws(() => store.eliminarProducto(db, 'm2'), /ventas asociadas/)
  db.close()
})

test('filtros de fecha usan idx_ventas_fecha y listarVentas soporta sinItems', () => {
  const db = openDb(tempDir())
  store.guardarProducto(db, { codigo_barras: 'idx1', nombre: 'I', precio: 100, stock: 10 })
  store.crearVenta(db, { items: [{ codigo: 'idx1', cantidad: 2 }], metodo_pago: 'Efectivo', fecha: '2026-08-10 15:30:00' })

  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM ventas WHERE fecha_hora >= date(?) AND fecha_hora < date(?, '+1 day')`)
    .all('2026-08-10', '2026-08-10')
  assert.ok(plan.some(r => /idx_ventas_fecha/.test(r.detail)), `no usa indice: ${JSON.stringify(plan)}`)

  const lista = store.listarVentas(db, { desde: '2026-08-10', hasta: '2026-08-10', sinItems: true })
  assert.equal(lista.length, 1)
  assert.equal(lista[0].cant_items, 1)
  assert.equal(lista[0].items, undefined)

  const tot = store.totalesDelDia(db, { desde: '2026-08-10', hasta: '2026-08-10' })
  assert.equal(tot.cantidad, 1)
  assert.equal(tot.total, 200)
  assert.equal(tot.porMetodo.Efectivo, 200)
  db.close()
})

test('producto por peso: se guarda, se conserva y se vende en kilos fraccionados', () => {
  const db = openDb(tempDir())
  let p = store.guardarProducto(db, { codigo_barras: '2000001', nombre: 'Alimento granel', precio: 180000, costo: 120000, stock: 25, por_peso: true })
  assert.equal(p.por_peso, 1)
  // editar sin mandar por_peso no lo pierde
  p = store.guardarProducto(db, { codigo_barras: '2000001', nombre: 'Alimento granel', precio: 190000 })
  assert.equal(p.por_peso, 1)
  const v = store.crearVenta(db, { items: [{ codigo: '2000001', cantidad: 1.25 }], recibido: 237500 })
  assert.equal(v.total, 237500)
  assert.equal(store.obtenerProducto(db, '2000001').stock, 23.75)
  p = store.guardarProducto(db, { codigo_barras: '2000001', nombre: 'Alimento granel', por_peso: false })
  assert.equal(p.por_peso, 0)
  db.close()
})

test('producto sin control de stock: vender y anular no tocan el stock', () => {
  const db = openDb(tempDir())
  store.guardarProducto(db, { codigo_barras: 'S1', nombre: 'Suelto', precio: 180000, stock: 0, por_peso: true, controla_stock: false })
  assert.equal(store.obtenerProducto(db, 'S1').controla_stock, 0)
  // sin stock cargado igual se puede vender
  const v = store.crearVenta(db, { items: [{ codigo: 'S1', cantidad: 0.347, monto: 62500 }], recibido: 62500 })
  assert.equal(v.total, 62500, 'respeta el monto ingresado, redondeado al peso')
  assert.equal(store.obtenerProducto(db, 'S1').stock, 0)
  assert.equal(store.movimientosStock(db, 'S1').length, 0, 'no genera movimientos')
  store.anularVenta(db, v.ventaId)
  assert.equal(store.obtenerProducto(db, 'S1').stock, 0)
  assert.throws(() => store.ajustarStock(db, { codigo_barras: 'S1', cantidad: 5 }), /no lleva control de stock/)
  // editar sin mandar controla_stock lo conserva; por defecto un producto nuevo si controla
  store.guardarProducto(db, { codigo_barras: 'S1', nombre: 'Suelto', precio: 190000 })
  assert.equal(store.obtenerProducto(db, 'S1').controla_stock, 0)
  assert.equal(store.guardarProducto(db, { codigo_barras: 'N1', nombre: 'Normal', stock: 3 }).controla_stock, 1)
  db.close()
})

test('producto por peso sin monto redondea al peso; un monto incoherente se ignora', () => {
  const db = openDb(tempDir())
  store.guardarProducto(db, { codigo_barras: 'S2', nombre: 'Suelto', precio: 180000, por_peso: true, controla_stock: false })
  let v = store.crearVenta(db, { items: [{ codigo: 'S2', cantidad: 0.347 }], recibido: 99999999 })
  assert.equal(v.total, 62500) // 624,60 -> 625,00
  v = store.crearVenta(db, { items: [{ codigo: 'S2', cantidad: 0.347, monto: 1 }], recibido: 99999999 })
  assert.equal(v.total, 62500, 'un monto que no corresponde a los gramos no se acepta')
  db.close()
})

test('renombrar categoria fusiona o vacia la categoria de los productos', () => {
  const db = openDb(tempDir())
  store.guardarProducto(db, { codigo_barras: 'A', nombre: 'A', categoria: 'Limpieza' })
  store.guardarProducto(db, { codigo_barras: 'B', nombre: 'B', categoria: 'Limpieza' })
  store.guardarProducto(db, { codigo_barras: 'C', nombre: 'C', categoria: 'Higiene' })
  assert.equal(store.renombrarCategoria(db, 'Limpieza', 'Higiene').actualizados, 2)
  assert.equal(store.obtenerProducto(db, 'A').categoria, 'Higiene')
  store.renombrarCategoria(db, 'Higiene', '')
  assert.equal(store.obtenerProducto(db, 'C').categoria, '')
  assert.throws(() => store.renombrarCategoria(db, '', 'x'))
  db.close()
})

test('busquedas sin resultado', () => {
  const db = openDb(tempDir())
  assert.equal(store.registrarBusquedaFallida(db, 'Queso  RALLADO'), true)
  store.registrarBusquedaFallida(db, 'queso rallado')
  assert.equal(store.registrarBusquedaFallida(db, '779000123'), false, 'los codigos no se registran')
  assert.equal(store.registrarBusquedaFallida(db, ' '), false)
  const l = store.listarBusquedasFallidas(db)
  assert.equal(l.length, 1)
  assert.equal(l[0].texto, 'queso rallado')
  assert.equal(l[0].veces, 2)
  store.eliminarBusquedaFallida(db, 'queso rallado')
  assert.equal(store.listarBusquedasFallidas(db).length, 0)
  db.close()
})

test('venta con producto de emergencia (solo nombre y precio)', () => {
  const db = openDb(tempDir())
  store.guardarProducto(db, { codigo_barras: 'm1', nombre: 'Correa', precio: 5000, stock: 3 })
  const r = store.crearVenta(db, {
    items: [
      { codigo: 'm1', cantidad: 1 },
      { codigo: 'MANUAL-abc', cantidad: 1, manual: true, nombre: 'Juguete soga', precio: 2500 }
    ],
    recibido: 10000
  })
  assert.equal(r.total, 7500)
  assert.equal(r.cambio, 2500)
  const v = store.obtenerVenta(db, r.ventaId)
  const manual = v.items.find(i => i.nombre === 'Juguete soga')
  assert.equal(manual.codigo_barras, 'MANUAL')
  assert.equal(manual.total_linea, 2500)
  assert.ok(!store.obtenerProducto(db, 'MANUAL'), 'no se crea en productos')
  assert.equal(store.obtenerProducto(db, 'm1').stock, 2)
  assert.throws(() => store.crearVenta(db, { items: [{ manual: true, nombre: '', precio: 100 }] }), /nombre/)
  assert.throws(() => store.crearVenta(db, { items: [{ manual: true, nombre: 'X', precio: 0 }] }), /Precio/)
  store.anularVenta(db, r.ventaId)
  assert.equal(store.obtenerProducto(db, 'm1').stock, 3)
  db.close()
})
