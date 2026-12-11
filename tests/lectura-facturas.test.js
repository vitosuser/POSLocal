'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { openDb } = require('../electron/db.js')
const store = require('../electron/store.js')
const lector = require('../electron/lector-facturas.js')

function base () {
  const db = openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'vitpos-lectura-')))
  const prov = store.guardarProveedor(db, { nombre: 'Distribuidora Sur' })
  store.guardarProducto(db, { codigo_barras: '7790001', nombre: 'Croquetas Perro 3kg', categoria: 'Alimentos', precio: 15000, costo: 10000, stock: 10 })
  store.guardarProducto(db, { codigo_barras: '7790002', nombre: 'Lavandina 1L', categoria: 'Limpieza', precio: 1200, costo: 800, stock: 4 })
  return { db, prov }
}

// ---------------- guardar compra aplicando stock ----------------

test('compra con aplicar_stock suma stock, actualiza costo/precio y registra el costo anterior', () => {
  const { db, prov } = base()
  const c = store.guardarCompra(db, {
    proveedor_id: prov.id,
    aplicar_stock: true,
    factura_numero: '0003-00001234',
    factura_total: 66000,
    items: [
      { codigo: '7790001', cantidad: 5, costo_unitario: 11000, precio_nuevo: 16500 },
      { codigo: '7790002', cantidad: 12, costo_unitario: 800 }
    ]
  })
  assert.equal(c.stock_aplicado, 1)
  assert.equal(c.factura_numero, '0003-00001234')
  assert.equal(c.factura_total, 66000)
  const p1 = store.obtenerProducto(db, '7790001')
  assert.equal(p1.stock, 15)
  assert.equal(p1.costo, 11000)
  assert.equal(p1.precio, 16500)
  const p2 = store.obtenerProducto(db, '7790002')
  assert.equal(p2.stock, 16)
  assert.equal(p2.precio, 1200, 'sin precio_nuevo el precio no cambia')
  assert.equal(c.items.find(i => i.codigo_barras === '7790001').costo_anterior, 10000)
  const mov = store.movimientosStock(db, '7790001', 5)[0]
  assert.equal(mov.tipo, 'compra')
  assert.equal(mov.cantidad, 5)
  assert.match(mov.nota, new RegExp(`Compra N° ${c.id}`))
  db.close()
})

test('compra crea productos nuevos (con o sin codigo) y recuerda el vinculo con el proveedor', () => {
  const { db, prov } = base()
  const c = store.guardarCompra(db, {
    proveedor_id: prov.id,
    aplicar_stock: true,
    items: [
      {
        codigo: '7791234567890', cantidad: 6, costo_unitario: 2000,
        nuevo: { nombre: 'Galletitas Oreo 118 g', marca: 'Oreo', categoria: 'Golosinas', precio: 2900 },
        vinculo: { clave: 'c:ab123', descripcion: 'GALL OREO 118G', unidades_por_bulto: 6 }
      },
      { codigo: '', cantidad: 2, costo_unitario: 500, nuevo: { nombre: 'Bolsa suelta', precio: 800 } },
      { codigo: '', cantidad: 1, costo_unitario: 500, nuevo: { nombre: 'Otra suelta', precio: 800 } }
    ]
  })
  const oreo = store.obtenerProducto(db, '7791234567890')
  assert.equal(oreo.nombre, 'Galletitas Oreo 118 g')
  assert.equal(oreo.stock, 6)
  assert.equal(oreo.costo, 2000)
  assert.equal(oreo.precio, 2900)
  assert.equal(oreo.marca, 'Oreo')
  assert.ok(store.obtenerProducto(db, 'INT00001'), 'sin codigo se genera uno interno')
  assert.ok(store.obtenerProducto(db, 'INT00002'))
  assert.equal(store.generarCodigoInterno(db), 'INT00003')
  assert.equal(c.items.length, 3)

  // la proxima factura del mismo proveedor ya reconoce el renglon
  const filas = store.prepararLectura(db, prov.id, {
    renglones: [lector.calcularRenglon({ codigo_proveedor: 'AB-123', descripcion: 'GALL OREO 118G', cantidad: 2, precio_unitario: 132, unidades_por_bulto: 1 }, true)]
  })
  assert.equal(filas[0].estado, 'vinculado')
  assert.equal(filas[0].producto.codigo_barras, '7791234567890')
  assert.equal(filas[0].unidades_por_bulto, 6, 'usa las unidades por bulto confirmadas, no las de la IA')
  assert.equal(filas[0].costo_unitario, 2200)
  // otro proveedor no comparte el vinculo
  const prov2 = store.guardarProveedor(db, { nombre: 'Otro' })
  const otras = store.prepararLectura(db, prov2.id, { renglones: [{ codigo_proveedor: 'AB-123', descripcion: 'X', cantidad: 1, costo_bulto: 100 }] })
  assert.equal(otras[0].estado, 'nuevo')
  db.close()
})

test('producto nuevo con codigo existente se rechaza sin dejar nada a medias', () => {
  const { db, prov } = base()
  assert.throws(() => store.guardarCompra(db, {
    proveedor_id: prov.id,
    aplicar_stock: true,
    items: [
      { codigo: '7790002', cantidad: 1, costo_unitario: 900 },
      { codigo: '7790001', cantidad: 1, costo_unitario: 100, nuevo: { nombre: 'Duplicado', precio: 200 } }
    ]
  }), /Ya existe un producto con el código 7790001/)
  assert.equal(store.obtenerProducto(db, '7790002').stock, 4, 'la transaccion se revirtio')
  assert.equal(store.listarCompras(db).length, 0)
  db.close()
})

test('editar y eliminar una compra aplicada revierte el stock', () => {
  const { db, prov } = base()
  const c = store.guardarCompra(db, {
    proveedor_id: prov.id, aplicar_stock: true,
    items: [{ codigo: '7790001', cantidad: 5, costo_unitario: 11000 }]
  })
  assert.equal(store.obtenerProducto(db, '7790001').stock, 15)
  // editar: de 5 a 3 unidades
  const e = store.guardarCompra(db, {
    id: c.id, proveedor_id: prov.id, aplicar_stock: true,
    items: [{ codigo: '7790001', cantidad: 3, costo_unitario: 11000 }]
  })
  assert.equal(store.obtenerProducto(db, '7790001').stock, 13)
  assert.equal(e.items[0].costo_anterior, 10000, 'el costo anterior sigue siendo el de antes de la compra')
  // eliminar: descuenta lo sumado
  store.eliminarCompra(db, c.id)
  assert.equal(store.obtenerProducto(db, '7790001').stock, 10)
  db.close()
})

test('revertir no deja stock negativo si ya se vendio', () => {
  const { db, prov } = base()
  const c = store.guardarCompra(db, {
    proveedor_id: prov.id, aplicar_stock: true,
    items: [{ codigo: '7790002', cantidad: 2, costo_unitario: 800 }]
  })
  store.crearVenta(db, { items: [{ codigo: '7790002', cantidad: 5 }] }) // stock 6 -> 1
  store.eliminarCompra(db, c.id)
  assert.equal(store.obtenerProducto(db, '7790002').stock, 0)
  db.close()
})

// ---------------- cruce de renglones ----------------

test('prepararLectura: sugerido por la IA o por codigo de barras, nuevo con datos deducidos y precio sugerido', () => {
  const { db, prov } = base()
  const filas = store.prepararLectura(db, prov.id, {
    renglones: [
      { codigo_proveedor: '', descripcion: 'CROQ PERRO 3K', cantidad: 4, costo_bulto: 11000, coincide_con: '7790001', codigo_barras: '', unidades_por_bulto: 1 },
      { codigo_proveedor: 'L1', descripcion: 'LAVANDINA X 12', cantidad: 1, costo_bulto: 12000, coincide_con: '', codigo_barras: '7790002', unidades_por_bulto: 12 },
      { codigo_proveedor: 'Z9', descripcion: 'DETERG MAGISTRAL 500', cantidad: 3, costo_bulto: 1500, coincide_con: 'no-existe', codigo_barras: '', unidades_por_bulto: 1, nombre_sugerido: 'Detergente Magistral 500 ml', marca_sugerida: 'Magistral', categoria_sugerida: 'Limpieza' }
    ]
  })
  assert.equal(filas[0].estado, 'sugerido')
  assert.equal(filas[0].precio_sugerido, 16500, 'mantiene el margen del producto (x1,5)')
  assert.equal(filas[1].estado, 'sugerido')
  assert.equal(filas[1].costo_unitario, 1000, 'divide el bulto por sus unidades')
  assert.equal(filas[2].estado, 'nuevo', 'un codigo inventado por la IA no se acepta')
  assert.deepEqual(filas[2].nuevo, { codigo_barras: '', nombre: 'Detergente Magistral 500 ml', marca: 'Magistral', categoria: 'Limpieza' })
  assert.equal(filas[2].precio_sugerido, 2300, 'usa el margen promedio de la categoria (x1,5) y redondea hacia arriba')
  db.close()
})

test('precio sugerido sin referencia usa el margen de Configuracion', () => {
  const { db, prov } = base()
  store.guardarSettings(db, { margen_default: '50' })
  const [f] = store.prepararLectura(db, prov.id, {
    renglones: [{ descripcion: 'ARTICULO RARO', cantidad: 1, costo_bulto: 123400, categoria_sugerida: 'Varios' }]
  })
  assert.equal(f.precio_sugerido, 186000, '1234 x 1,5 = 1851 -> redondeado a $1860')
  assert.equal(store.redondearPrecio(84940), 84900, 'unos centavos no suben el precio')
  assert.equal(store.redondearPrecio(84910 + 100), 85000)
  assert.equal(store.redondearPrecio(1710001), 1710000, 'un centavo de mas no suma $10')
  assert.equal(store.redondearPrecio(1710100), 1711000)
  assert.equal(store.redondearPrecio(30), 100, 'nunca sugiere $0')
  db.close()
})

test('claveVinculo prefiere el codigo del proveedor y normaliza', () => {
  assert.equal(store.claveVinculo(' AB-123 ', 'lo que sea'), 'c:ab123')
  assert.equal(store.claveVinculo('', 'Gall. OREO  118g'), 'd:gall oreo 118g')
  assert.equal(store.claveVinculo('', ''), '')
})

// ---------------- estadisticas ----------------

test('estadisticas de compras: totales, por proveedor, por mes y aumentos de costo', () => {
  const { db, prov } = base()
  const prov2 = store.guardarProveedor(db, { nombre: 'Limpieza SA' })
  store.guardarCompra(db, { proveedor_id: prov.id, fecha: '2026-10-05', aplicar_stock: true, items: [{ codigo: '7790001', cantidad: 2, costo_unitario: 10000 }] })
  store.guardarCompra(db, { proveedor_id: prov.id, fecha: '2026-11-05', aplicar_stock: true, items: [{ codigo: '7790001', cantidad: 1, costo_unitario: 12000 }] })
  store.guardarCompra(db, { proveedor_id: prov2.id, fecha: '2026-11-20', aplicar_stock: true, items: [{ codigo: '7790002', cantidad: 10, costo_unitario: 880 }] })

  const e = store.estadisticasCompras(db, {})
  assert.equal(e.compras, 3)
  assert.equal(e.total, 20000 + 12000 + 8800)
  assert.equal(e.promedio, Math.round(40800 / 3))
  assert.deepEqual(e.porProveedor.map(p => [p.nombre, p.total]), [['Distribuidora Sur', 32000], ['Limpieza SA', 8800]])
  assert.deepEqual(e.porMes.map(m => [m.mes, m.total]), [['2026-10', 20000], ['2026-11', 20800]])
  assert.deepEqual(e.aumentos.map(a => [a.codigo_barras, a.pct]), [['7790001', 20], ['7790002', 10]])

  const soloNov = store.estadisticasCompras(db, { desde: '2026-11-01', hasta: '2026-11-30', proveedor_id: prov.id })
  assert.equal(soloNov.compras, 1)
  assert.equal(soloNov.total, 12000)
  db.close()
})

test('renombrar un producto mantiene sus vinculos con proveedores', () => {
  const { db, prov } = base()
  store.guardarCompra(db, {
    proveedor_id: prov.id,
    items: [{ codigo: '7790002', cantidad: 1, costo_unitario: 800, vinculo: { clave: 'c:l1', descripcion: 'LAV', unidades_por_bulto: 1 } }]
  })
  store.guardarProducto(db, { codigo_original: '7790002', codigo_barras: '7790099', nombre: 'Lavandina 1L' })
  const [f] = store.prepararLectura(db, prov.id, { renglones: [{ codigo_proveedor: 'L1', descripcion: 'LAV', cantidad: 1, costo_bulto: 800 }] })
  assert.equal(f.estado, 'vinculado')
  assert.equal(f.producto.codigo_barras, '7790099')
  db.close()
})

// ---------------- lector (API simulada) ----------------

function respuestaFalsa (datos, extra = {}) {
  return {
    model: 'claude-haiku-5-5',
    stop_reason: 'end_turn',
    usage: { input_tokens: 1000, output_tokens: 500 },
    content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(datos) }],
    ...extra
  }
}

function clienteFalso (respuesta) {
  const llamadas = []
  return {
    llamadas,
    messages: { create: async (pedido) => { llamadas.push(pedido); return respuesta } }
  }
}

const FACTURA = {
  es_factura: true, proveedor: 'Distribuidora Sur SA', numero: '0003-00001234', fecha: '2026-12-01', tipo: 'A',
  precios_incluyen_iva: false, total: 1452, observaciones: '',
  renglones: [{
    codigo_proveedor: 'AB123', descripcion: 'GALL OREO 118G X6', cantidad: 2, precio_unitario: 600, bonificacion_pct: 0,
    iva_pct: 21, importe: 1200, codigo_barras: '', coincide_con: '', unidades_por_bulto: 6,
    nombre_sugerido: 'Galletitas Oreo 118 g', marca_sugerida: 'Oreo', categoria_sugerida: 'Golosinas'
  }]
}

test('leerFactura arma el pedido con la imagen, el catalogo y el esquema, y calcula costos con IVA', async () => {
  const client = clienteFalso(respuestaFalsa(FACTURA))
  const r = await lector.leerFactura({
    client,
    modelo: 'claude-haiku-5-5',
    archivo: { mime: 'image/jpeg', data: 'QUJD' },
    catalogo: [{ codigo_barras: '7790001', nombre: 'Croquetas', marca: 'Royal' }],
    categorias: ['Alimentos']
  })
  const pedido = client.llamadas[0]
  assert.equal(pedido.model, 'claude-haiku-5-5')
  assert.equal(pedido.output_config.format.type, 'json_schema')
  assert.equal(pedido.messages[0].content[0].type, 'image')
  assert.equal(pedido.messages[0].content[0].source.media_type, 'image/jpeg')
  assert.match(pedido.messages[0].content[1].text, /7790001 \| Croquetas \| Royal/)
  assert.match(pedido.messages[0].content[1].text, /Alimentos/)
  assert.equal(r.total_cents, 145200)
  assert.equal(r.renglones[0].costo_bulto, 72600, '600 + 21% IVA')
  assert.equal(r.uso.input_tokens, 1000)
})

test('leerFactura con PDF usa un bloque document', async () => {
  const client = clienteFalso(respuestaFalsa(FACTURA))
  await lector.leerFactura({ client, archivo: { mime: 'application/pdf', data: 'JVBE' } })
  assert.equal(client.llamadas[0].messages[0].content[0].type, 'document')
  assert.equal(client.llamadas[0].model, lector.MODELO_DEFECTO)
})

test('leerFactura con varias hojas las manda numeradas en un solo pedido y usa streaming', async () => {
  const llamadas = []
  const client = {
    messages: {
      create: async () => { throw new Error('no deberia usar create si hay stream') },
      stream: (pedido) => { llamadas.push(pedido); return { finalMessage: async () => respuestaFalsa(FACTURA) } }
    }
  }
  const r = await lector.leerFactura({
    client,
    archivos: [{ mime: 'image/jpeg', data: 'H1' }, { mime: 'application/pdf', data: 'H2' }, { mime: 'image/png', data: 'H3' }]
  })
  const content = llamadas[0].messages[0].content
  assert.deepEqual(content.map(b => b.type), ['text', 'image', 'text', 'document', 'text', 'image', 'text'])
  assert.equal(content[0].text, 'Hoja 1 de 3:')
  assert.equal(content[3].source.data, 'H2')
  assert.match(content[6].text, /MISMA compra/)
  assert.ok(llamadas[0].max_tokens >= 32000)
  assert.equal(r.renglones.length, 1)
  // una sola hoja no lleva rotulos
  const uno = lector.armarPedido({ archivos: [{ mime: 'image/png', data: 'x' }] })
  assert.deepEqual(uno.messages[0].content.map(b => b.type), ['image', 'text'])
  assert.doesNotMatch(uno.messages[0].content[1].text, /MISMA compra/)
  const muchas = Array.from({ length: lector.MAX_HOJAS + 1 }, () => ({ mime: 'image/png', data: 'x' }))
  assert.throws(() => lector.armarPedido({ archivos: muchas }), /como máximo/)
})

test('leerFactura rechaza lo que no es factura, las negativas y las respuestas cortadas', async () => {
  const archivo = { mime: 'image/png', data: 'x' }
  await assert.rejects(lector.leerFactura({ client: clienteFalso(respuestaFalsa({ ...FACTURA, es_factura: false })), archivo }), /no parece una factura/)
  await assert.rejects(lector.leerFactura({ client: clienteFalso(respuestaFalsa(FACTURA, { stop_reason: 'refusal' })), archivo }), /no pudo procesar/)
  await assert.rejects(lector.leerFactura({ client: clienteFalso(respuestaFalsa(FACTURA, { stop_reason: 'max_tokens' })), archivo }), /demasiado larga/)
  await assert.rejects(lector.leerFactura({ client: clienteFalso({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'hola' }] }), archivo }), /formato esperado/)
  await assert.rejects(lector.leerFactura({ client: clienteFalso(respuestaFalsa(FACTURA)), archivo: null }), /Falta el archivo/)
})

test('calcularRenglon aplica bonificacion, IVA y usa el importe si falta el precio', () => {
  assert.equal(lector.calcularRenglon({ cantidad: 1, precio_unitario: 1000, bonificacion_pct: 10, iva_pct: 21 }, false).costo_bulto, 108900)
  assert.equal(lector.calcularRenglon({ cantidad: 1, precio_unitario: 1000, bonificacion_pct: 10, iva_pct: 0 }, true).costo_bulto, 90000)
  assert.equal(lector.calcularRenglon({ cantidad: 1, precio_unitario: 1000, iva_pct: 10.5 }, false).costo_bulto, 110500)
  assert.equal(lector.calcularRenglon({ cantidad: 4, precio_unitario: 0, importe: 2000 }, true).costo_bulto, 50000)
  assert.equal(lector.calcularRenglon({ cantidad: 1, precio_unitario: 100, unidades_por_bulto: 0 }, true).unidades_por_bulto, 1)
})

test('mensajeError traduce los errores de la API', () => {
  const Anthropic = require('@anthropic-ai/sdk')
  const auth = new Anthropic.AuthenticationError(401, { error: { message: 'invalid x-api-key' } }, 'invalid x-api-key', new Headers())
  assert.match(lector.mensajeError(auth, Anthropic), /clave de API no es válida/)
  const credito = new Anthropic.BadRequestError(400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } }, undefined, new Headers())
  assert.match(lector.mensajeError(credito, Anthropic), /no tiene saldo/)
  const conexion = new Anthropic.APIConnectionError({ message: 'fetch failed' })
  assert.match(lector.mensajeError(conexion, Anthropic), /internet/)
  assert.equal(lector.mensajeError(new Error('otra cosa'), Anthropic), 'otra cosa')
})
