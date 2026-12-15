'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { JSDOM } = require('jsdom')

const DEFAULT_SETTINGS = {
  nombre_negocio: 'Mi Tienda', direccion: '', telefono: '', pie_ticket: 'Gracias',
  simbolo_moneda: '$', metodo_pago_default: 'Efectivo',
  lect_tipo: 'teclado',
  imp_papel: 'desactivada', imp_tipo_conexion: 'red', imp_ip: '', imp_puerto_red: '9100',
  imp_serie_puerto: '', imp_serie_baudrate: '9600', imp_ancho: '58',
  backup_activado: '0', backup_carpeta: '', backup_frecuencia: 'cierre', backup_hora: '20:00',
  backup_ultimo: '', backup_ultimo_archivo: ''
}

const PRODUCTOS = [
  { codigo_barras: '7790001', nombre: 'Croquetas Perro 3kg', categoria: 'Alimentos', marca: 'Royal Canin', precio: 15000, costo: 10000, stock: 10, stock_minimo: 3, activo: 1 },
  { codigo_barras: '7790002', nombre: 'Detergente 1L', categoria: 'Limpieza', precio: 2400, costo: 1500, stock: 0, stock_minimo: 5, activo: 1 },
  { codigo_barras: '2000001', nombre: 'Alimento a granel', categoria: 'Granel', precio: 180000, costo: 120000, stock: 25, stock_minimo: 2, activo: 1, por_peso: 1, controla_stock: 0 }
]

// lo que devuelve compras.leerFactura: un renglon sin cambios, uno con aumento y uno nuevo
const LECTURA = {
  token: 'tok-1',
  archivo_nombre: 'factura.jpg',
  cabecera: { proveedor: 'Distribuidora Sur SA', numero: '0003-00001234', fecha: '2026-12-01', tipo: 'B', total: 93000, precios_incluyen_iva: true, observaciones: '', modelo: 'claude-haiku-5-5' },
  renglones: [],
  filas: [
    { estado: 'vinculado', clave: 'c:d1', descripcion: 'DETERG 1L', cantidad_factura: 2, costo_bulto: 1500, unidades_por_bulto: 1, costo_unitario: 1500, margen: 1.6, precio_sugerido: 2400, producto: PRODUCTOS[1], nuevo: null },
    { estado: 'sugerido', clave: 'c:c3', descripcion: 'CROQ PERRO 3K', cantidad_factura: 1, costo_bulto: 66000, unidades_por_bulto: 6, costo_unitario: 11000, margen: 1.5, precio_sugerido: 16500, producto: PRODUCTOS[0], nuevo: null },
    { estado: 'nuevo', clave: 'c:z9', descripcion: 'GALL OREO 118G', cantidad_factura: 12, costo_bulto: 2000, unidades_por_bulto: 1, costo_unitario: 2000, margen: 1.4, precio_sugerido: 2800, producto: null, nuevo: { codigo_barras: '', nombre: 'Galletitas Oreo 118 g', marca: 'Oreo', categoria: 'Golosinas' } }
  ]
}

const DIAS_SEMANA = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo']

function armarReporte () {
  return {
    periodo: { desde: '2026-08-17', hasta: '2026-08-23' },
    moneda: '$',
    resumen: { ventas: 2, facturado: 17400, descuentos: 0, unidades: 3, utilidad: 4900, ticketPromedio: 8700, promedioDiario: 2486, variacionPct: 12.5 },
    porDia: [
      { fecha: '2026-08-17', facturado: 15000, unidades: 1, ventas: 1 },
      { fecha: '2026-08-18', facturado: 2400, unidades: 2, ventas: 1 }
    ],
    porDiaSemana: DIAS_SEMANA.map((nombre, dia) => ({
      dia, nombre,
      facturado: dia === 0 ? 15000 : dia === 1 ? 2400 : 0,
      unidades: dia === 0 ? 1 : dia === 1 ? 2 : 0
    })),
    topProductos: [
      { codigo: '7790001', nombre: 'Croquetas Perro 3kg', marca: 'Royal Canin', categoria: 'Alimentos', unidades: 1, facturado: 15000, utilidad: 5000 },
      { codigo: '7790002', nombre: 'Detergente 1L', marca: '', categoria: 'Limpieza', unidades: 2, facturado: 2400, utilidad: -100 }
    ],
    topUnidades: [
      { codigo: '7790002', nombre: 'Detergente 1L', marca: '', unidades: 2, facturado: 2400 },
      { codigo: '7790001', nombre: 'Croquetas Perro 3kg', marca: 'Royal Canin', unidades: 1, facturado: 15000 }
    ],
    porMarca: [
      { nombre: 'Royal Canin', unidades: 1, facturado: 15000 },
      { nombre: '(sin marca)', unidades: 2, facturado: 2400 }
    ],
    porCategoria: [
      { nombre: 'Alimentos', unidades: 1, facturado: 15000 },
      { nombre: 'Limpieza', unidades: 2, facturado: 2400 }
    ],
    porMetodoPago: [
      { nombre: 'Efectivo', ventas: 1, facturado: 15000 },
      { nombre: 'Tarjeta', ventas: 1, facturado: 2400 }
    ],
    anterior: { ventas: 1, facturado: 15466 }
  }
}

function crearApi () {
  const contadores = { listarProductos: 0, generarReporte: 0, exportarPdf: 0, ultimoGuardar: null }
  return {
    __contadores: contadores,
    settings: {
      getAll: async () => ({ ok: true, datos: { ...DEFAULT_SETTINGS } }),
      setMany: async (d) => ({ ok: true, datos: { ...DEFAULT_SETTINGS, ...d } })
    },
    productos: {
      listar: async () => { contadores.listarProductos++; return { ok: true, datos: PRODUCTOS.map(p => ({ ...p })) } },
      obtener: async (codigo) => ({ ok: true, datos: PRODUCTOS.find(p => p.codigo_barras === codigo) || null }),
      guardar: async (p) => { contadores.ultimoGuardar = p; return { ok: true, datos: p } },
      eliminar: async () => ({ ok: true, datos: { ok: true } })
    },
    ventas: {
      crear: async (d) => { contadores.ultimaVenta = d; return { ok: true, datos: { ventaId: 42, cambio: 0, monto_fiado: 0, total: d.total } } },
      listar: async () => ({ ok: true, datos: [] }),
      detalle: async () => ({ ok: true, datos: null }),
      anular: async () => ({ ok: true, datos: { ok: true } }),
      totales: async () => ({ ok: true, datos: { cantidad: 0, total: 0, porMetodo: {} } })
    },
    deudores: {
      listar: async () => ({ ok: true, datos: [] }),
      obtener: async () => ({ ok: true, datos: null }),
      guardar: async (f) => ({ ok: true, datos: f }),
      eliminar: async () => ({ ok: true, datos: { ok: true } }),
      pago: async () => ({ ok: true, datos: {} }),
      ajustar: async (d) => ({ ok: true, datos: { dni: d.dni, deuda: d.monto } })
    },
    proveedores: {
      listar: async () => ({ ok: true, datos: [] }),
      obtener: async () => ({ ok: true, datos: null }),
      guardar: async (p) => ({ ok: true, datos: { id: 1, ...p } }),
      eliminar: async () => ({ ok: true, datos: { ok: true } })
    },
    compras: {
      listar: async () => ({ ok: true, datos: [] }),
      obtener: async () => ({ ok: true, datos: null }),
      guardar: async (c) => ({ ok: true, datos: { id: 1, ...c } }),
      eliminar: async () => ({ ok: true, datos: { ok: true } }),
      adjuntarFactura: async () => ({ ok: true, datos: { cancelado: true } }),
      verFactura: async () => ({ ok: true, datos: { ok: true } }),
      estadisticas: async () => ({
        ok: true,
        datos: {
          compras: 2, total: 50000, promedio: 25000,
          porProveedor: [{ nombre: 'Distribuidora Sur', compras: 2, total: 50000 }],
          porMes: [{ mes: '2026-11', compras: 2, total: 50000 }],
          aumentos: [{ codigo_barras: '7790001', nombre: 'Croquetas Perro 3kg', antes: 10000, ahora: 11000, pct: 10, fecha: '2026-11-05 12:00:00' }]
        }
      }),
      leerFactura: async () => { contadores.leerFactura = (contadores.leerFactura || 0) + 1; return { ok: true, datos: LECTURA } },
      recruzar: async () => ({ ok: true, datos: LECTURA.filas })
    },
    ia: {
      estado: async () => ({ ok: true, datos: { configurada: true, modelo: 'claude-haiku-5-5', modelos: {} } }),
      guardarClave: async () => ({ ok: true, datos: { configurada: true } }),
      borrarClave: async () => ({ ok: true, datos: { configurada: false } }),
      probar: async () => ({ ok: true, datos: { ok: true, modelo: 'Claude Haiku 5.5' } })
    },
    dialog: {
      openFolder: async () => ({ ok: true, datos: { path: '/tmp/elegida' } }),
      verificarCarpeta: async (ruta) => ({ ok: true, datos: { ruta: '/tmp/elegida', creada: false } })
    },
    busquedas: {
      registrar: async (t) => { (contadores.busquedas = contadores.busquedas || []).push(t); return { ok: true, datos: true } },
      listar: async () => ({ ok: true, datos: [{ texto: 'gaseosa', veces: 3, primera: '', ultima: '' }] }),
      eliminar: async () => ({ ok: true, datos: true })
    },
    stock: {
      ajustar: async () => ({ ok: true, datos: { stock: 5 } }),
      movimientos: async () => ({ ok: true, datos: [] })
    },
    reportes: {
      generar: async () => { contadores.generarReporte++; return { ok: true, datos: armarReporte() } },
      exportarPdf: async () => { contadores.exportarPdf++; return { ok: true, datos: { ok: true, archivo: '/tmp/reporte.pdf' } } }
    },
    backup: {
      ahora: async () => ({ ok: true, datos: { ok: true, archivo: '/nube/x.db' } }),
      estado: async () => ({ ok: true, datos: { activado: false, carpeta: '', frecuencia: 'cierre', hora: '20:00', ultimo: '', ultimoArchivo: '' } })
    },
    impresora: {
      estado: async () => ({ ok: true, datos: { papel: 'desactivada', descripcion: 'desactivada' } }),
      probar: async () => ({ ok: true, datos: { ok: true } }),
      imprimirVenta: async () => ({ ok: true, datos: { ok: true, omitido: true } })
    },
    app: {
      info: async () => ({ ok: true, datos: { version: '0.1.0', nombre: 'VitPos', userData: '/tmp/x', dbPath: '/tmp/x/vitpos.db', plataforma: 'linux' } })
    }
  }
}

async function cargarApp () {
  const index = path.join(__dirname, '..', 'src', 'index.html')
  const errors = []
  const api = crearApi()
  const dom = new JSDOM(fs.readFileSync(index, 'utf8'), {
    runScripts: 'dangerously',
    resources: 'usable',
    url: pathToFileURL(index).href,
    beforeParse (window) {
      window.api = api
      window.addEventListener('error', e => { errors.push(e.error || e.message) })
      window.confirm = () => { throw new Error('no se debe usar confirm() nativo') }
    }
  })
  await new Promise(res => {
    dom.window.document.addEventListener('DOMContentLoaded', () => setTimeout(res, 150))
  })
  return { dom, errors, document: dom.window.document, kw: dom.window, api }
}

function tocarEnter (document, kw, input) {
  input.dispatchEvent(new kw.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
}

test('la app carga sin errores y renderiza los datos', async () => {
  const { dom, document, errors } = await cargarApp()
  try {
    assert.deepEqual(errors, [], `errores de runtime: ${errors.map(e => e && e.message).join('; ')}`)
    assert.equal(document.querySelectorAll('#metodos-pago .metodo-btn').length, 5)
    assert.equal(document.querySelector('#brand-negocio').textContent, 'Mi Tienda')
    assert.equal(document.querySelectorAll('#productos-body tr').length, 3)
    assert.equal(document.querySelectorAll('#stock-body tr').length, 3)
    assert.equal(document.querySelector('#ventas-hoy-total').textContent, '$ 0,00')
    assert.equal(document.querySelector('[name="nombre_negocio"]').value, 'Mi Tienda')
    assert.equal(document.querySelector('[name="imp_papel"]').value, 'desactivada')
  } finally { dom.window.close() }
})

test('agregar producto al carrito desde el buscador', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '7790001'
    tocarEnter(document, kw, input)
    await new Promise(r => setTimeout(r, 150))
    const filas = document.querySelectorAll('#carrito-body tr')
    assert.ok(filas.length >= 1, `carrito sin filas: ${filas.length}`)
    assert.match(document.querySelector('#total-carrito').textContent, /150,00/)
    assert.equal(document.querySelector('#btn-cobrar').disabled, false)
  } finally { dom.window.close() }
})

test('agregar varias unidades suma total', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '7790001'
    tocarEnter(document, kw, input)
    await new Promise(r => setTimeout(r, 80))
    const mas = document.querySelector('#carrito-body tr [data-accion="mas"]')
    assert.ok(mas, 'botón + no presente')
    mas.dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 20))
    assert.match(document.querySelector('#total-carrito').textContent, /300,00/)
  } finally { dom.window.close() }
})

test('escribir un codigo completo solo muestra sugerencias, sin auto-agregar', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '7790001'
    input.dispatchEvent(new kw.Event('input', { bubbles: true }))
    await new Promise(r => setTimeout(r, 80))
    // no se agrega automaticamente: el carrito queda vacio
    assert.equal(document.querySelectorAll('#carrito-body tr').length, 0)
    assert.equal(input.value, '7790001', 'el input conserva el texto')
    // si aparecen sugerencias parciales
    const caja = document.querySelector('#sugerencias')
    assert.equal(caja.classList.contains('oculto'), false, 'deben aparecer sugerencias')
  } finally { dom.window.close() }
})

test('sugerencias por nombre navegables con teclado', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = 'Detergente'
    input.dispatchEvent(new kw.Event('input', { bubbles: true }))
    await new Promise(r => setTimeout(r, 300))
    const caja = document.querySelector('#sugerencias')
    assert.equal(caja.classList.contains('oculto'), false, 'no aparecieron sugerencias')
    assert.ok(caja.querySelector('.sug-item.colocada'), 'primera sugerencia resaltada')
    input.dispatchEvent(new kw.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    input.dispatchEvent(new kw.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await new Promise(r => setTimeout(r, 50))
    assert.match(document.querySelector('#total-carrito').textContent, /24,00/)
    assert.equal(input.value, '')
    assert.equal(caja.classList.contains('oculto'), true)
  } finally { dom.window.close() }
})

test('el escaner con Enter agrega el producto al carrito', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '7790001'
    tocarEnter(document, kw, input)
    await new Promise(r => setTimeout(r, 80))
    assert.equal(document.querySelectorAll('#carrito-body tr').length, 1)
    assert.match(document.querySelector('#total-carrito').textContent, /150,00/)
    assert.equal(input.value, '', 'el buscador queda limpio tras agregar')
  } finally { dom.window.close() }
})

test('tipear en otros inputs no roba el foco al buscador de venta', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    document.querySelector('.nav-item[data-seccion="productos"]').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 80))
    const buscadorProductos = document.querySelector('#buscar-productos')
    assert.ok(buscadorProductos, 'input de productos presente')
    // el usuario ya esta escribiendo en el input de productos
    buscadorProductos.focus()
    const ev = new kw.KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true })
    buscadorProductos.dispatchEvent(ev)
    assert.equal(document.activeElement, buscadorProductos, 'el foco no se mueve al escribir en otro input')
    // el buscador de venta no recibe el texto ni roba el foco
    const buscadorVenta = document.querySelector('#buscador-venta')
    assert.equal(buscadorVenta.value, '', 'el buscador de venta queda intacto')
    assert.notEqual(document.activeElement, buscadorVenta)
  } finally { dom.window.close() }
})

test('navegar por el menu refresca los datos de la base', async () => {
  const { dom, document, kw, api } = await cargarApp()
  try {
    assert.equal(api.__contadores.listarProductos, 1, 'carga inicial')
    document.querySelector('.nav-item[data-seccion="productos"]').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 80))
    assert.equal(api.__contadores.listarProductos, 2, 'refresco al entrar a productos')
    assert.equal(document.querySelectorAll('#productos-body tr').length, 3)
  } finally { dom.window.close() }
})

test('el carrito sobrevive la navegacion entre secciones', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '7790001'
    tocarEnter(document, kw, input)
    await new Promise(r => setTimeout(r, 80))
    document.querySelector('.nav-item[data-seccion="stock"]').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 60))
    document.querySelector('.nav-item[data-seccion="venta"]').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 100))
    assert.equal(document.querySelectorAll('#carrito-body tr').length, 1, 'carrito vaciado al navegar')
    assert.match(document.querySelector('#total-carrito').textContent, /150,00/)
  } finally { dom.window.close() }
})

test('la tabla de productos muestra la marca', async () => {
  const { dom, document } = await cargarApp()
  try {
    const primeraFila = document.querySelector('#productos-body tr')
    assert.match(primeraFila.textContent, /Royal Canin/)
  } finally { dom.window.close() }
})

test('las sugerencias muestran el codigo a la izquierda del nombre', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = 'Detergente'
    input.dispatchEvent(new kw.Event('input', { bubbles: true }))
    await new Promise(r => setTimeout(r, 300))
    const item = document.querySelector('#sugerencias .sug-item')
    assert.ok(item, 'no aparecieron sugerencias')
    const codigo = item.querySelector('.sug-codigo')
    assert.ok(codigo, 'falta el codigo en la sugerencia')
    assert.equal(codigo.textContent.trim(), '7790002')
    // el codigo debe aparecer antes que el nombre en el orden del DOM
    assert.ok(codigo.nextElementSibling.classList.contains('sug-nombre'))
  } finally { dom.window.close() }
})

test('editar y cambiar el codigo envia codigo_original', async () => {
  const { dom, document, kw, api } = await cargarApp()
  try {
    document.querySelector('#productos-body tr [data-accion="editar"]')
      .dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 50))
    assert.equal(document.querySelector('#p-codigo').value, '7790001', 'el modal carga con el codigo actual')

    const inputCodigo = document.querySelector('#p-codigo')
    inputCodigo.value = '9999'
    document.querySelector('#btn-guardar-producto').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 100))

    const guardado = api.__contadores.ultimoGuardar
    assert.ok(guardado, 'no se llamo a guardar')
    assert.equal(guardado.codigo_barras, '9999')
    assert.equal(guardado.codigo_original, '7790001', 'debe indicar el codigo original para renombrar')
  } finally { dom.window.close() }
})

test('la seccion reportes renderiza el reporte semanal', async () => {
  const { dom, document, kw, api } = await cargarApp()
  try {
    assert.equal(api.__contadores.generarReporte, 1, 'reporte inicial al cargar')
    document.querySelector('.nav-item[data-seccion="reportes"]').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 100))
    assert.equal(api.__contadores.generarReporte, 2, 'refresco al entrar a reportes')

    // tarjetas resumen
    const resumen = document.querySelector('#rep-resumen').textContent
    assert.match(resumen, /174,00/, 'facturado')
    assert.match(resumen, /87,00/, 'ticket promedio')
    assert.match(resumen, /49,00/, 'utilidad')
    assert.match(resumen, /12\.5% vs anterior/)

    // grafico con 7 columnas (semana)
    assert.equal(document.querySelectorAll('#rep-chart .rep-col').length, 7)

    // dias de la semana
    const dias = document.querySelector('#rep-dias').textContent
    assert.match(dias, /Lunes/)
    assert.match(dias, /150,00/)

    // tablas
    assert.match(document.querySelector('#rep-topfac-body').textContent, /Croquetas Perro 3kg/)
    assert.match(document.querySelector('#rep-topuni-body').textContent, /Detergente 1L/)
    assert.match(document.querySelector('#rep-marcas-body').textContent, /Royal Canin/)
    assert.match(document.querySelector('#rep-categorias-body').textContent, /Limpieza/)
    assert.match(document.querySelector('#rep-metodos-body').textContent, /Efectivo/)

    // etiqueta del periodo semanal lun-dom
    assert.match(document.querySelector('#rep-label').textContent, /^Semana del/)
    assert.equal(document.querySelector('#rep-next').disabled, true, 'no se puede avanzar mas alla del periodo actual')
  } finally { dom.window.close() }
})

test('cambiar a mensual y exportar pdf llaman a la api', async () => {
  const { dom, document, kw, api } = await cargarApp()
  try {
    const tipo = document.querySelector('#rep-tipo')
    tipo.value = 'mes'
    tipo.dispatchEvent(new kw.Event('change', { bubbles: true }))
    await new Promise(r => setTimeout(r, 80))
    assert.equal(api.__contadores.generarReporte, 2)
    assert.doesNotMatch(document.querySelector('#rep-label').textContent, /^Semana del/)

    document.querySelector('#rep-pdf').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 80))
    assert.equal(api.__contadores.exportarPdf, 1)
  } finally { dom.window.close() }
})

test('el cobro permite descuento en monto o porcentaje', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '7790001'
    tocarEnter(document, kw, input)
    await new Promise(r => setTimeout(r, 80))
    document.querySelector('#btn-cobrar').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 80))
    const tipo = document.querySelector('#c-descuento-tipo')
    assert.ok(tipo, 'falta el combo de tipo de descuento')
    assert.equal(tipo.value, 'monto')
    // 10% de 15000 = 1500 de descuento -> neto 13500, recibido exacto 15000 -> cambio 1500
    document.querySelector('#c-descuento').value = '10'
    tipo.value = 'porcentaje'
    tipo.dispatchEvent(new kw.Event('change', { bubbles: true }))
    document.querySelector('#c-recibido').value = '150'
    document.querySelector('#c-recibido').dispatchEvent(new kw.Event('input', { bubbles: true }))
    await new Promise(r => setTimeout(r, 50))
    assert.match(document.querySelector('#c-cambio').textContent, /15,00/)
    assert.match(document.querySelector('#modal-total').textContent, /135,00/, 'el total grande refleja el descuento')
  } finally { dom.window.close() }
})

test('el buscador de venta encuentra por marca', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = 'royal'
    input.dispatchEvent(new kw.Event('input', { bubbles: true }))
    await new Promise(r => setTimeout(r, 150))
    const caja = document.querySelector('#sugerencias')
    assert.equal(caja.classList.contains('oculto'), false, 'sin sugerencias por marca')
    assert.match(caja.textContent, /Royal Canin/)
    assert.match(caja.textContent, /Croquetas Perro 3kg/)
  } finally { dom.window.close() }
})

test('la seccion deudores existe y renderiza', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const nav = document.querySelector('.nav-item[data-seccion="deudores"]')
    assert.ok(nav, 'falta el item Deudores en el lateral')
    nav.dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 100))
    assert.equal(document.querySelector('.seccion.activa').id, 'seccion-deudores')
    assert.ok(document.querySelector('#btn-nuevo-deudor'), 'falta boton nuevo deudor')
    assert.ok(document.querySelector('#deudores-body'), 'falta tabla de deudores')
    assert.ok(document.querySelector('#modal-deudor'), 'falta modal de deudor')
    assert.ok(document.querySelector('#modal-pago-deudor'), 'falta modal de pago')
  } finally { dom.window.close() }
})

test('la seccion proveedores existe y renderiza', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const nav = document.querySelector('.nav-item[data-seccion="proveedores"]')
    assert.ok(nav, 'falta el item Proveedores en el lateral')
    nav.dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 100))
    assert.equal(document.querySelector('.seccion.activa').id, 'seccion-proveedores')
    assert.ok(document.querySelector('#btn-nuevo-proveedor'), 'falta boton nuevo proveedor')
    assert.ok(document.querySelector('#proveedores-body'), 'falta tabla de proveedores')
    assert.ok(document.querySelector('#modal-proveedor'), 'falta modal de proveedor')
  } finally { dom.window.close() }
})

test('la seccion reposicion existe y renderiza', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const nav = document.querySelector('.nav-item[data-seccion="reposicion"]')
    assert.ok(nav, 'falta el item Reposición en el lateral')
    nav.dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 100))
    assert.equal(document.querySelector('.seccion.activa').id, 'seccion-reposicion')
    assert.ok(document.querySelector('#btn-nueva-compra'), 'falta boton nueva compra')
    assert.ok(document.querySelector('#compras-body'), 'falta tabla de compras')
    assert.ok(document.querySelector('#modal-compra'), 'falta modal de compra')
    assert.ok(document.querySelector('#modal-detalle-compra'), 'falta modal de detalle')
    assert.ok(document.querySelector('#btn-ver-factura'), 'falta boton ver factura')
  } finally { dom.window.close() }
})

test('reposicion muestra estadisticas de compras', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    document.querySelector('.nav-item[data-seccion="reposicion"]').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 100))
    assert.match(document.querySelector('#compras-por-proveedor').textContent, /Distribuidora Sur/)
    assert.equal(document.querySelectorAll('#compras-por-mes .rep-col').length, 1)
    assert.match(document.querySelector('#compras-aumentos').textContent, /▲ 10%/)
  } finally { dom.window.close() }
})

test('leer factura con IA arma la revision por colores y guarda stock, precios y productos nuevos', async () => {
  const { dom, document, kw, api, errors } = await cargarApp()
  try {
    kw.eval('App').settings.ia_api_key_configurada = '1'
    api.proveedores.listar = async () => ({ ok: true, datos: [{ id: 7, nombre: 'Distribuidora Sur' }] })
    await kw.abrirModalCompra()
    document.querySelector('#btn-leer-factura').click()
    await new Promise(r => setTimeout(r, 80))

    const filas = [...document.querySelectorAll('#co-items-body tr')]
    assert.equal(filas.length, 3)
    assert.deepEqual(filas.map(f => f.className), ['fila-ok', 'fila-sugerido', 'fila-nuevo'])
    assert.match(filas[1].textContent, /Costo ▲ 10%/, 'marca el aumento de costo')
    assert.equal(filas[1].querySelector('[data-campo="cantidad"]').value, '6', '1 bulto x 6 unidades')
    assert.equal(filas[1].querySelector('[data-campo="precio"]').value, '165', 'sugiere precio manteniendo el margen')
    assert.equal(filas[2].querySelector('[data-campo="nombre"]').value, 'Galletitas Oreo 118 g')
    assert.equal(document.querySelector('#co-factura-numero').value, '0003-00001234')
    assert.equal(document.querySelector('#co-fecha').value, '2026-12-01')
    assert.match(document.querySelector('#co-control-total').textContent, /Coincide/)

    // cambiar las unidades por bulto recalcula cantidad y costo
    const factor = filas[1].querySelector('[data-campo="factor"]')
    factor.value = '3'
    factor.dispatchEvent(new kw.Event('change'))
    const fila2 = document.querySelectorAll('#co-items-body tr')[1]
    assert.equal(fila2.querySelector('[data-campo="cantidad"]').value, '3')
    assert.equal(fila2.querySelector('[data-campo="costo"]').value, '220')
    factor.value = '6'
    fila2.querySelector('[data-campo="factor"]').value = '6'
    fila2.querySelector('[data-campo="factor"]').dispatchEvent(new kw.Event('change'))

    // el SKU del producto nuevo lo pone el usuario
    const sku = document.querySelectorAll('#co-items-body tr')[2].querySelector('[data-campo="codigo"]')
    sku.value = '7791234567890'
    sku.dispatchEvent(new kw.Event('input'))

    let enviado = null
    api.compras.guardar = async (c) => { enviado = JSON.parse(JSON.stringify(c)); return { ok: true, datos: { id: 9 } } }
    document.querySelector('#btn-guardar-compra').click()
    await new Promise(r => setTimeout(r, 50))
    assert.ok(enviado, 'se guardo la compra')
    assert.equal(enviado.aplicar_stock, true)
    assert.deepEqual(enviado.factura_tokens, ['tok-1'])
    assert.equal(enviado.factura_total, 93000)
    assert.equal(enviado.proveedor_id, 7)
    const [det, croq, oreo] = enviado.items
    assert.deepEqual(det, { cantidad: 2, costo_unitario: 1500, codigo: '7790002', vinculo: { clave: 'c:d1', descripcion: 'DETERG 1L', unidades_por_bulto: 1 } })
    assert.equal(croq.precio_nuevo, 16500)
    assert.equal(croq.cantidad, 6)
    assert.equal(oreo.codigo, '7791234567890')
    assert.deepEqual(oreo.nuevo, { nombre: 'Galletitas Oreo 118 g', marca: 'Oreo', categoria: 'Golosinas', precio: 2800 })
    assert.deepEqual(errors, [])
  } finally { dom.window.close() }
})

test('agregar hojas suma renglones, tokens y el total de otra factura del pedido', async () => {
  const { dom, document, kw, api, errors } = await cargarApp()
  try {
    kw.eval('App').settings.ia_api_key_configurada = '1'
    api.proveedores.listar = async () => ({ ok: true, datos: [{ id: 7, nombre: 'Distribuidora Sur' }] })
    await kw.abrirModalCompra()
    assert.ok(document.querySelector('#btn-agregar-hojas').classList.contains('oculto'), 'sin lectura no se ofrece agregar')
    document.querySelector('#btn-leer-factura').click()
    await new Promise(r => setTimeout(r, 80))
    assert.ok(!document.querySelector('#btn-agregar-hojas').classList.contains('oculto'))

    const SEGUNDA = {
      token: 'tok-2', archivo_nombre: 'hoja2.jpg', hojas: 2,
      cabecera: { ...LECTURA.cabecera, numero: '0003-00001235', total: 4000 },
      renglones: [{ descripcion: 'LAVANDINA 1L' }],
      filas: [{ estado: 'vinculado', clave: 'c:l1', descripcion: 'LAVANDINA 1L', cantidad_factura: 2, costo_bulto: 2000, unidades_por_bulto: 1, costo_unitario: 2000, margen: 1.2, precio_sugerido: 2400, producto: PRODUCTOS[1], nuevo: null }]
    }
    api.compras.leerFactura = async () => ({ ok: true, datos: SEGUNDA })
    document.querySelector('#btn-agregar-hojas').click()
    await new Promise(r => setTimeout(r, 80))
    assert.equal(document.querySelectorAll('#co-items-body tr').length, 4, 'se suman los renglones de las hojas nuevas')
    assert.equal(document.querySelector('#co-factura-total').value, '970', 'otra factura del pedido: se suman los totales')
    assert.match(document.querySelector('#co-ia-estado').textContent, /3 hojas/)

    let enviado = null
    api.compras.guardar = async (c) => { enviado = JSON.parse(JSON.stringify(c)); return { ok: true, datos: { id: 9 } } }
    // el producto nuevo necesita precio: ya viene sugerido
    document.querySelector('#btn-guardar-compra').click()
    await new Promise(r => setTimeout(r, 50))
    assert.ok(enviado, 'se guardo la compra')
    assert.deepEqual(enviado.factura_tokens, ['tok-1', 'tok-2'])
    assert.equal(enviado.items.length, 4)

    // leer de nuevo (no agregar) reemplaza todo lo leido
    await kw.abrirModalCompra()
    api.compras.leerFactura = async () => ({ ok: true, datos: LECTURA })
    document.querySelector('#btn-leer-factura').click()
    await new Promise(r => setTimeout(r, 80))
    document.querySelector('#btn-leer-factura').click()
    await new Promise(r => setTimeout(r, 80))
    assert.equal(document.querySelectorAll('#co-items-body tr').length, 3)
    assert.deepEqual(errors, [])
  } finally { dom.window.close() }
})

test('la lista de compras permite editar y eliminar cada compra', async () => {
  const { dom, document, kw, api, errors } = await cargarApp()
  try {
    const COMPRA = {
      id: 12, fecha: '2026-12-01 12:00:00', proveedor_id: 7, proveedor_nombre: 'Distribuidora Sur', total: 3000, nota: '',
      factura_numero: '0003-1', factura_total: 3000, stock_aplicado: 1, factura_archivo: '/f/a.jpg', factura_nombre: 'a.jpg',
      archivos: [{ id: 1, nombre: 'a.jpg', archivo: '/f/a.jpg' }, { id: 2, nombre: 'b.jpg', archivo: '/f/b.jpg' }],
      items: [{ codigo_barras: '7790002', nombre: 'Detergente 1L', cantidad: 2, costo_unitario: 1500, total_linea: 3000, costo_anterior: 1500 }]
    }
    let listas = 0
    api.compras.listar = async () => { listas++; return { ok: true, datos: [COMPRA] } }
    api.compras.obtener = async () => ({ ok: true, datos: COMPRA })
    api.proveedores.listar = async () => ({ ok: true, datos: [{ id: 7, nombre: 'Distribuidora Sur' }] })
    document.querySelector('.nav-item[data-seccion="reposicion"]').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 100))
    const fila = document.querySelector('#compras-body tr')
    assert.match(fila.textContent, /2 hojas/)

    // editar abre el formulario con los datos de la compra
    fila.querySelector('[data-accion="editar"]').click()
    await new Promise(r => setTimeout(r, 60))
    assert.ok(!document.querySelector('#modal-compra').classList.contains('oculto'))
    assert.equal(document.querySelector('#compra-modal-titulo').textContent, 'Editar compra N° 12')
    assert.equal(document.querySelectorAll('#co-items-body tr').length, 1)
    assert.match(document.querySelector('#co-ia-estado').textContent, /ya tiene 2 hojas/)
    let enviado = null
    api.compras.guardar = async (c) => { enviado = JSON.parse(JSON.stringify(c)); return { ok: true, datos: { id: 12 } } }
    document.querySelector('#btn-guardar-compra').click()
    await new Promise(r => setTimeout(r, 50))
    assert.equal(enviado.id, 12, 'guarda sobre la misma compra')

    // eliminar pide confirmacion y avisa que descuenta stock
    let eliminada = null
    api.compras.eliminar = async (id) => { eliminada = id; return { ok: true, datos: { ok: true } } }
    const antes = listas
    document.querySelector('#compras-body tr [data-accion="eliminar"]').click()
    await new Promise(r => setTimeout(r, 30))
    assert.match(document.querySelector('#confirmar-msg').textContent, /stock que sumó se va a descontar/)
    assert.match(document.querySelector('#confirmar-msg').textContent, /2 hojas/)
    document.querySelector('#btn-confirmar-si').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 50))
    assert.equal(eliminada, 12)
    assert.ok(listas > antes, 'refresca la lista')

    // el detalle lista cada hoja con su boton
    let vista = null
    api.compras.verArchivo = async (id) => { vista = id; return { ok: true, datos: { ok: true } } }
    await kw.verCompra(12)
    const hojas = document.querySelectorAll('#dc-factura .dc-hojas li')
    assert.equal(hojas.length, 2)
    hojas[1].querySelector('[data-accion="ver-hoja"]').click()
    await new Promise(r => setTimeout(r, 20))
    assert.equal(vista, 2)
    assert.deepEqual(errors, [])
  } finally { dom.window.close() }
})

test('leer factura sin clave de API ofrece ir a configuracion', async () => {
  const { dom, document, kw, api } = await cargarApp()
  try {
    kw.eval('App').settings.ia_api_key_configurada = '0'
    await kw.abrirModalCompra()
    document.querySelector('#btn-leer-factura').click()
    await new Promise(r => setTimeout(r, 30))
    assert.ok(!document.querySelector('#modal-confirmar').classList.contains('oculto'), 'pregunta antes de seguir')
    assert.equal(api.__contadores.leerFactura || 0, 0, 'no llama a la API sin clave')
  } finally { dom.window.close() }
})

test('configuracion: guardar la clave de API no la deja escrita en pantalla', async () => {
  const { dom, document, api } = await cargarApp()
  try {
    let recibida = null
    api.ia.guardarClave = async (c) => { recibida = c; return { ok: true, datos: { configurada: true } } }
    const campo = document.querySelector('#ia-clave')
    campo.value = 'sk-ant-prueba'
    document.querySelector('#btn-ia-guardar-clave').click()
    await new Promise(r => setTimeout(r, 30))
    assert.equal(recibida, 'sk-ant-prueba')
    assert.equal(campo.value, '')
    assert.match(document.querySelector('#ia-estado').textContent, /Clave de API cargada/)
  } finally { dom.window.close() }
})

test('configuracion muestra la ruta del sqlite', async () => {
  const { dom, document } = await cargarApp()
  try {
    const campo = document.querySelector('#db-ruta')
    assert.ok(campo, 'falta el campo de ruta de la DB')
    assert.equal(campo.value, '/tmp/x/vitpos.db')
    assert.ok(document.querySelector('#btn-copiar-db-ruta'), 'falta boton copiar')
  } finally { dom.window.close() }
})

test('configuracion expone la carpeta de facturas', async () => {
  const { dom, document } = await cargarApp()
  try {
    assert.ok(document.querySelector('[name="facturas_carpeta"]'), 'falta input de carpeta de facturas')
    assert.ok(document.querySelector('#btn-buscar-facturas'), 'falta boton buscar facturas')
  } finally { dom.window.close() }
})

test('buscar carpeta completa el campo con la ruta elegida', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const campo = document.querySelector('[name="backup_carpeta"]')
    assert.equal(campo.value, '', 'parte vacio')
    document.querySelector('#btn-buscar-carpeta').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 80))
    assert.equal(campo.value, '/tmp/elegida', 'la ruta elegida debe copiarse al textbox')

    const fac = document.querySelector('[name="facturas_carpeta"]')
    document.querySelector('#btn-buscar-facturas').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 80))
    assert.equal(fac.value, '/tmp/elegida')
  } finally { dom.window.close() }
})

test('verificar carpeta normaliza y muestra estado', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    document.querySelector('[name="backup_carpeta"]').value = '/tmp/alguna'
    document.querySelector('#btn-verificar-backup').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 80))
    assert.equal(document.querySelector('[name="backup_carpeta"]').value, '/tmp/elegida')
    assert.match(document.querySelector('#backup-carpeta-estado').textContent, /Carpeta válida/)

    document.querySelector('[name="facturas_carpeta"]').value = '/tmp/otra'
    document.querySelector('#btn-verificar-facturas').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 80))
    assert.match(document.querySelector('#facturas-carpeta-estado').textContent, /Carpeta válida/)
  } finally { dom.window.close() }
})

test('el modal de deudor permite sumar deuda sin venta', async () => {
  const { dom, document } = await cargarApp()
  try {
    assert.ok(document.querySelector('#btn-sumar-deuda'), 'falta boton sumar a deuda')
  } finally { dom.window.close() }
})

test('el resumen del dia arranca cerrado y el ojo lo despliega', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const btn = document.querySelector('#btn-ojo-totales')
    const panel = document.querySelector('#resumen-dia')
    assert.ok(btn, 'falta el boton ojo')
    assert.ok(panel, 'falta el panel de resumen')
    assert.equal(panel.classList.contains('oculto'), true, 'arranca cerrado')
    assert.equal(btn.getAttribute('aria-expanded'), 'false')
    assert.match(btn.innerHTML, /M1 1l22 22/, 'ojo cerrado')

    btn.dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 80))
    assert.equal(panel.classList.contains('oculto'), false, 'se despliega')
    assert.equal(btn.getAttribute('aria-expanded'), 'true')
    assert.equal(document.querySelector('#ventas-hoy-total').textContent, '$ 0,00')
    assert.equal(document.querySelector('#ventas-hoy-cant').textContent, '0')
    assert.match(btn.innerHTML, /circle cx="12" cy="12" r="3"/, 'ojo abierto')

    btn.dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 80))
    assert.equal(panel.classList.contains('oculto'), true, 'se vuelve a cerrar')
  } finally { dom.window.close() }
})

test('la busqueda de productos ignora mayusculas y acentos', async () => {
  const { dom } = await cargarApp()
  try {
    assert.equal(dom.window.normalizarBusqueda('  Piñón ÁCIDO  '), 'pinon acido')
    const lista = [
      { codigo_barras: '1', nombre: 'Piñón Ácido', marca: 'Línea Ñandú', categoria: 'Limpieza', activo: 1 }
    ]
    assert.equal(dom.window.buscarProductos(lista, 'PINON acido').length, 1)
    assert.equal(dom.window.buscarProductos(lista, 'nandu').length, 1)
    assert.equal(dom.window.buscarProductos(lista, 'limpieza').length, 1)
  } finally { dom.window.close() }
})

test('la busqueda de productos tolera un error de tipeo', async () => {
  const { dom } = await cargarApp()
  try {
    const lista = [
      { codigo_barras: '1', nombre: 'Detergente 1L', marca: '', categoria: 'Limpieza', activo: 1 },
      { codigo_barras: '2', nombre: 'Croquetas Perro 3kg', marca: 'Royal Canin', categoria: 'Alimentos', activo: 1 }
    ]
    const res = dom.window.buscarProductos(lista, 'detergnete')
    assert.equal(res.length, 1)
    assert.equal(res[0].nombre, 'Detergente 1L')
  } finally { dom.window.close() }
})

test('productos busca por marca y filtra por categoria', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    document.querySelector('.nav-item[data-seccion="productos"]').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 80))

    const input = document.querySelector('#buscar-productos')
    input.value = 'ROYAL'
    input.dispatchEvent(new kw.Event('input', { bubbles: true }))
    await new Promise(r => setTimeout(r, 40))
    let filas = document.querySelectorAll('#productos-body tr')
    assert.equal(filas.length, 1, 'debe encontrar por marca')
    assert.match(filas[0].textContent, /Croquetas Perro 3kg/)

    input.value = ''
    input.dispatchEvent(new kw.Event('input', { bubbles: true }))
    const select = document.querySelector('#filtro-categoria-productos')
    assert.ok(select, 'falta el filtro por categoria')
    assert.match(select.textContent, /Alimentos/)
    assert.match(select.textContent, /Limpieza/)
    select.value = 'Limpieza'
    select.dispatchEvent(new kw.Event('change', { bubbles: true }))
    await new Promise(r => setTimeout(r, 40))
    filas = document.querySelectorAll('#productos-body tr')
    assert.equal(filas.length, 1, 'debe filtrar por categoria')
    assert.match(filas[0].textContent, /Detergente 1L/)
  } finally { dom.window.close() }
})

test('F1 abre el cobro y Ctrl+L limpia la venta', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '7790001'
    tocarEnter(document, kw, input)
    await new Promise(r => setTimeout(r, 100))
    assert.equal(document.querySelectorAll('#carrito-body tr').length, 1)

    input.dispatchEvent(new kw.KeyboardEvent('keydown', { key: 'F1', bubbles: true, cancelable: true }))
    await new Promise(r => setTimeout(r, 80))
    assert.equal(document.querySelector('#modal-cobro').classList.contains('oculto'), false, 'F1 abre el cobro')
    document.querySelector('#modal-cobro').classList.add('oculto')

    input.dispatchEvent(new kw.KeyboardEvent('keydown', { key: 'l', ctrlKey: true, bubbles: true, cancelable: true }))
    await new Promise(r => setTimeout(r, 80))
    document.querySelector('#btn-confirmar-si').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 60))
    assert.equal(document.querySelectorAll('#carrito-body tr').length, 0, 'Ctrl+L limpia')
  } finally { dom.window.close() }
})

test('F3 lleva el foco al buscador', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    document.body.focus()
    document.dispatchEvent(new kw.KeyboardEvent('keydown', { key: 'F3', bubbles: true, cancelable: true }))
    await new Promise(r => setTimeout(r, 50))
    assert.equal(document.activeElement, document.querySelector('#buscador-venta'))
  } finally { dom.window.close() }
})

test('configuracion lista y reasigna atajos', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const filas = document.querySelectorAll('#atajos-lista .atajo-fila')
    assert.equal(filas.length, 5, 'una fila por accion')
    assert.match(filas[1].textContent, /F1/, 'abrir-cobro con F1')
    filas[1].querySelector('[data-accion="cambiar"]').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 30))
    assert.match(document.querySelector('#atajos-aviso').textContent, /combinación/)
    kw.dispatchEvent(new kw.KeyboardEvent('keydown', { key: 'F4', bubbles: true, cancelable: true }))
    await new Promise(r => setTimeout(r, 80))
    const filas2 = document.querySelectorAll('#atajos-lista .atajo-fila')
    assert.match(filas2[1].textContent, /F4/, 'se guardo el nuevo combo')
  } finally { dom.window.close() }
})

test('los atajos se ven entre parentesis en los botones', async () => {
  const { dom, document } = await cargarApp()
  try {
    assert.match(document.querySelector('#btn-cobrar').textContent, /\(F1\)/)
    assert.match(document.querySelector('#btn-limpiar').textContent, /\(Ctrl\+L\)/)
  } finally { dom.window.close() }
})

test('pestanas de venta independientes entre si', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '7790001'
    tocarEnter(document, kw, input)
    await new Promise(r => setTimeout(r, 100))
    assert.match(document.querySelector('#total-carrito').textContent, /150,00/)

    // nueva pestana vacia, la anterior queda intacta
    document.querySelector('.tab-nueva').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 50))
    assert.equal(document.querySelectorAll('#carrito-body tr').length, 0, 'la nueva pestana parte vacia')
    assert.equal(document.querySelectorAll('#venta-tabs .tab-btn').length, 3, '2 ventas + boton nueva')
    input.value = '7790002'
    tocarEnter(document, kw, input)
    await new Promise(r => setTimeout(r, 100))
    assert.match(document.querySelector('#total-carrito').textContent, /24,00/)

    // volver a la primera: conserva su total
    document.querySelectorAll('#venta-tabs .tab-btn')[0].dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 50))
    assert.match(document.querySelector('#total-carrito').textContent, /150,00/, 'la pestana conserva su venta')
  } finally { dom.window.close() }
})

test('confirmar cobra solo la pestana activa', async () => {
  const { dom, document, kw, api } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '7790001'
    tocarEnter(document, kw, input)
    await new Promise(r => setTimeout(r, 100))
    document.querySelector('.tab-nueva').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 50))
    input.value = '7790002'
    tocarEnter(document, kw, input)
    await new Promise(r => setTimeout(r, 100))

    document.querySelector('#btn-cobrar').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 80))
    document.querySelector('#btn-confirmar-cobro').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 150))
    const payload = api.__contadores.ultimaVenta
    assert.ok(payload, 'se llamo a crear la venta')
    assert.equal(JSON.stringify(payload.items), JSON.stringify([{ codigo: '7790002', cantidad: 1 }]), 'solo los items de la pestana activa')
    // la otra pestana sigue intacta
    document.querySelectorAll('#venta-tabs .tab-btn')[0].dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 50))
    assert.match(document.querySelector('#total-carrito').textContent, /150,00/)
  } finally { dom.window.close() }
})

test('con el cobro abierto no se puede cambiar de pestana', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '7790001'
    tocarEnter(document, kw, input)
    await new Promise(r => setTimeout(r, 100))
    document.querySelector('#btn-cobrar').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 80))
    assert.equal(document.querySelector('#modal-cobro').classList.contains('oculto'), false)
    // con el cobro abierto, intentar abrir otra pestana se bloquea
    document.querySelector('.tab-nueva').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 50))
    assert.match(document.querySelector('#toast').textContent, /cobro/)
    assert.equal(document.querySelectorAll('#venta-tabs .tab-btn').length, 2, 'no se creo otra pestana (1 venta + boton nueva)')
    assert.equal(document.querySelector('#modal-cobro').classList.contains('oculto'), false, 'el cobro sigue abierto')
  } finally { dom.window.close() }
})

test('cerrar pestana conserva las demas y nunca queda sin pestanas', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '7790001'
    tocarEnter(document, kw, input)
    await new Promise(r => setTimeout(r, 100))
    document.querySelector('.tab-nueva').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 50))
    // cerrar la pestana activa (vacia): queda la primera con su item
    document.querySelector('.tab-btn.activa .tab-cerrar').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 50))
    assert.equal(document.querySelectorAll('#venta-tabs .tab-btn').length, 2, '1 venta + boton nueva')
    assert.match(document.querySelector('#total-carrito').textContent, /150,00/)
    // cerrar la ultima con items: pide confirmacion propia y se crea una vacia
    document.querySelector('.tab-btn.activa .tab-cerrar').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 50))
    assert.equal(document.querySelector('#modal-confirmar').classList.contains('oculto'), false, 'aparece la confirmacion')
    document.querySelector('#btn-confirmar-si').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 50))
    assert.equal(document.querySelectorAll('#venta-tabs .tab-btn').length, 2, '1 pestana vacia + boton nueva')
    assert.equal(document.querySelectorAll('#carrito-body tr').length, 0)
  } finally { dom.window.close() }
})

test('totalCarrito redondea por linea igual que el backend con cantidades decimales', async () => {
  const { dom } = await cargarApp()
  try {
    const total = dom.window.eval(`
      Venta.carrito.clear();
      Venta.carrito.set('X', { producto: { codigo_barras: 'X', nombre: 'X', precio: 101, stock: 10 }, cantidad: 0.5 });
      Venta.carrito.set('Y', { producto: { codigo_barras: 'Y', nombre: 'Y', precio: 101, stock: 10 }, cantidad: 0.5 });
      totalCarrito();
    `)
    assert.equal(total, 102, 'cada linea de 0.5 * 101 redondea a 51 -> total 102')
  } finally { dom.window.close() }
})
function click (kw, el) { el.dispatchEvent(new kw.MouseEvent('click', { bubbles: true })) }
const esperar = (ms) => new Promise(r => setTimeout(r, ms))

test('producto suelto: se ingresan gramos, se calcula el monto y se cobra', async () => {
  const { dom, document, kw, api } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '2000001'
    tocarEnter(document, kw, input)
    await esperar(80)
    assert.equal(document.querySelector('#modal-peso').classList.contains('oculto'), false, 'se abre el modal de peso')
    assert.equal(document.querySelectorAll('#carrito-body tr').length, 0, 'todavia no se agrego')
    const valor = document.querySelector('#peso-valor')
    valor.value = '347'
    valor.dispatchEvent(new kw.Event('input', { bubbles: true }))
    // 347 g a $1.800/kg = 624,60 -> se redondea al peso: 625
    assert.match(document.querySelector('#peso-resultado').textContent, /625,00/)
    tocarEnter(document, kw, valor)
    await esperar(40)
    assert.match(document.querySelector('#total-carrito').textContent, /625,00/)
    assert.match(document.querySelector('#carrito-body').textContent, /kg/)
    // Enter con el buscador vacio abre el cobro
    tocarEnter(document, kw, input)
    await esperar(60)
    assert.equal(document.querySelector('#modal-cobro').classList.contains('oculto'), false)
    click(kw, document.querySelector('#btn-confirmar-cobro'))
    await esperar(120)
    assert.equal(JSON.stringify(api.__contadores.ultimaVenta.items), JSON.stringify([{ codigo: '2000001', cantidad: 0.347, monto: 62500 }]))
  } finally { dom.window.close() }
})

test('producto suelto: modo monto calcula los gramos y no controla stock', async () => {
  const { dom, document, kw, api } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '2000001'
    tocarEnter(document, kw, input)
    await esperar(80)
    click(kw, document.querySelector('#peso-modo [data-modo="monto"]'))
    const valor = document.querySelector('#peso-valor')
    valor.value = '900'
    valor.dispatchEvent(new kw.Event('input', { bubbles: true }))
    assert.match(document.querySelector('#peso-resultado').textContent, /500 g/)
    tocarEnter(document, kw, valor)
    await esperar(40)
    assert.match(document.querySelector('#total-carrito').textContent, /900,00/)
    // sin control de stock: 30 kg > stock 25 igual se acepta
    input.value = '2000001'
    tocarEnter(document, kw, input)
    await esperar(80)
    click(kw, document.querySelector('#peso-modo [data-modo="g"]'))
    valor.value = '30000'
    valor.dispatchEvent(new kw.Event('input', { bubbles: true }))
    tocarEnter(document, kw, valor)
    await esperar(40)
    assert.equal(document.querySelector('#modal-peso').classList.contains('oculto'), true)
    assert.match(document.querySelector('#total-carrito').textContent, /54\.900,00/)
  } finally { dom.window.close() }
})

test('atajo cantidad*codigo agrega varias unidades de una vez', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '3*7790001'
    tocarEnter(document, kw, input)
    await esperar(100)
    assert.match(document.querySelector('#total-carrito').textContent, /450,00/)
    input.value = '1,5*2000001'
    tocarEnter(document, kw, input)
    await esperar(100)
    assert.equal(document.querySelector('#modal-peso').classList.contains('oculto'), true, 'con cantidad no pide kilos')
    assert.match(document.querySelector('#total-carrito').textContent, /3\.150,00/)
  } finally { dom.window.close() }
})

test('el cobro enfoca Recibido, ofrece medios de pago y falta/cambio se distinguen', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '7790001'
    tocarEnter(document, kw, input)
    await esperar(80)
    click(kw, document.querySelector('#btn-cobrar'))
    await esperar(80)
    assert.equal(document.querySelectorAll('#c-metodos .metodo-btn').length, 5)
    assert.equal(document.activeElement.id, 'c-recibido', 'el foco queda en Recibido')
    document.querySelector('#c-recibido').value = '100'
    document.querySelector('#c-recibido').dispatchEvent(new kw.Event('input', { bubbles: true }))
    assert.equal(document.querySelector('#c-cambio-etq').textContent, 'Falta')
    click(kw, document.querySelector('#c-metodos [data-metodo="Débito"]'))
    assert.equal(document.querySelector('#c-metodo-pago').value, 'Débito')
    assert.equal(document.querySelector('#c-recibido').value, '150', 'al cambiar de medio vuelve al total exacto')
    // con tarjeta/QR/transferencia el pago es exacto: no hay recibido ni cambio
    assert.equal(document.querySelector('#cambio-box').classList.contains('oculto'), true)
    assert.equal(document.querySelector('#cobro-recibido-bloque').classList.contains('oculto'), true)
    click(kw, document.querySelector('#c-metodos [data-metodo="Efectivo"]'))
    assert.equal(document.querySelector('#cambio-box').classList.contains('oculto'), false)
  } finally { dom.window.close() }
})

test('Escape cancela la confirmacion sin cerrar el modal de abajo', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '7790001'
    tocarEnter(document, kw, input)
    await esperar(80)
    click(kw, document.querySelector('#btn-limpiar'))
    await esperar(40)
    assert.equal(document.querySelector('#modal-confirmar').classList.contains('oculto'), false)
    kw.dispatchEvent(new kw.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await esperar(30)
    assert.equal(document.querySelector('#modal-confirmar').classList.contains('oculto'), true)
    assert.equal(document.querySelectorAll('#carrito-body tr').length, 1, 'la venta sigue intacta')
  } finally { dom.window.close() }
})

test('no existe Mercado Pago como medio de pago', async () => {
  const { dom, document } = await cargarApp()
  try {
    assert.doesNotMatch(document.body.textContent, /Mercado Pago/)
  } finally { dom.window.close() }
})

test('fiado pone el recibido en cero y las sugerencias incluyen billetes de 10.000 y 20.000', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '7790001'
    tocarEnter(document, kw, input)
    await esperar(80)
    click(kw, document.querySelector('#btn-cobrar'))
    await esperar(80)
    const botones = [...document.querySelectorAll('#cobro-rapido button')].map(b => b.textContent)
    assert.ok(botones.some(t => /20\.000/.test(t)), `falta el billete de 20.000: ${botones}`)
    assert.ok(botones.some(t => /Exacto/.test(t)))
    const chk = document.querySelector('#c-es-fiado')
    chk.checked = true
    chk.dispatchEvent(new kw.Event('change', { bubbles: true }))
    await esperar(30)
    assert.equal(document.querySelector('#c-recibido').value, '0')
    assert.equal(document.querySelector('#cambio-box').classList.contains('oculto'), true)
    chk.checked = false
    chk.dispatchEvent(new kw.Event('change', { bubbles: true }))
    assert.equal(document.querySelector('#c-recibido').value, '150')
  } finally { dom.window.close() }
})

test('los popups de producto y cobro no se cierran al hacer click afuera', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const clickFondo = (id) => {
      const m = document.querySelector(id)
      m.dispatchEvent(new kw.MouseEvent('mousedown', { bubbles: true }))
      m.dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    }
    click(kw, document.querySelector('#btn-nuevo-producto'))
    await esperar(40)
    clickFondo('#modal-producto')
    assert.equal(document.querySelector('#modal-producto').classList.contains('oculto'), false, 'sigue abierto')
    click(kw, document.querySelector('[data-cerrar="modal-producto"].btn'))
    assert.equal(document.querySelector('#modal-producto').classList.contains('oculto'), true, 'Cancelar lo cierra')

    const input = document.querySelector('#buscador-venta')
    input.value = '7790001'
    tocarEnter(document, kw, input)
    await esperar(80)
    click(kw, document.querySelector('#btn-cobrar'))
    await esperar(60)
    clickFondo('#modal-cobro')
    assert.equal(document.querySelector('#modal-cobro').classList.contains('oculto'), false, 'el cobro sigue abierto')
  } finally { dom.window.close() }
})

test('producto: contabilizar stock viene marcado y se envia desmarcado para sueltos', async () => {
  const { dom, document, kw, api } = await cargarApp()
  try {
    click(kw, document.querySelector('#btn-nuevo-producto'))
    await esperar(40)
    assert.equal(document.querySelector('#p-controla-stock').checked, true, 'por defecto contabiliza')
    document.querySelector('#p-codigo').value = '555'
    document.querySelector('#p-nombre').value = 'Suelto'
    const peso = document.querySelector('#p-por-peso')
    peso.checked = true
    peso.dispatchEvent(new kw.Event('change', { bubbles: true }))
    assert.equal(document.querySelector('#p-controla-stock').checked, false, 'un suelto no lleva stock por defecto')
    click(kw, document.querySelector('#btn-guardar-producto'))
    await esperar(60)
    assert.equal(api.__contadores.ultimoGuardar.controla_stock, false)
    assert.equal(api.__contadores.ultimoGuardar.por_peso, true)
  } finally { dom.window.close() }
})

test('categorias: se listan y se renombran desde productos', async () => {
  const { dom, document, kw, api } = await cargarApp()
  try {
    let llamado = null
    api.productos.renombrarCategoria = async (desde, hasta) => { llamado = [desde, hasta]; return { ok: true, datos: { actualizados: 1 } } }
    click(kw, document.querySelector('#btn-categorias'))
    await esperar(40)
    const filas = document.querySelectorAll('#categorias-lista .categoria-fila')
    assert.equal(filas.length, 3, 'Alimentos, Granel y Limpieza')
    const fila = [...filas].find(f => f.querySelector('input').value === 'Limpieza')
    fila.querySelector('input').value = 'Higiene'
    click(kw, fila.querySelector('button'))
    await esperar(60)
    assert.equal(JSON.stringify(llamado), JSON.stringify(['Limpieza', 'Higiene']))
  } finally { dom.window.close() }
})

test('busqueda: ortografia de oido y plurales', async () => {
  const { dom } = await cargarApp()
  try {
    const w = dom.window
    const lista = [
      { codigo_barras: '1', nombre: 'Vacalola 2L', categoria: 'Bebidas', marca: '', activo: 1 },
      { codigo_barras: '2', nombre: 'Galletitas Oreo', categoria: 'Galletitas', marca: '', activo: 1 },
      { codigo_barras: '3', nombre: 'Jabón en polvo', categoria: 'Limpieza', marca: '', activo: 1 }
    ]
    const nombres = (q) => Array.from(w.buscarProductos(lista, q), p => p.nombre)
    assert.deepEqual(nombres('bacalola'), ['Vacalola 2L'])
    assert.deepEqual(nombres('galletita'), ['Galletitas Oreo'])
    assert.deepEqual(nombres('oreos'), ['Galletitas Oreo'])
    assert.deepEqual(nombres('habon'), ['Jabón en polvo'])
    assert.deepEqual(nombres('zzzz'), [])
    assert.equal(w.sugerirProductos(lista, 'jabonn polbo', 3)[0].nombre, 'Jabón en polvo')
  } finally { dom.window.close() }
})

test('venta: sin resultados muestra ayuda, registra la busqueda y ofrece alternativas', async () => {
  const { dom, document, kw, api } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = 'deterjente'
    input.dispatchEvent(new kw.Event('input', { bubbles: true }))
    await new Promise(r => setTimeout(r, 300))
    // "deterjente" es un typo tolerado: aparece normal, sin panel
    assert.match(document.querySelector('#sugerencias').textContent, /Detergente 1L/)

    input.value = 'queso rallado'
    input.dispatchEvent(new kw.Event('input', { bubbles: true }))
    await new Promise(r => setTimeout(r, 200))
    const caja = document.querySelector('#sugerencias')
    assert.ok(!caja.classList.contains('oculto'))
    assert.match(caja.textContent, /No encontré "queso rallado"/)
    assert.match(caja.textContent, /Ver productos por categoría/)
    await new Promise(r => setTimeout(r, 1400))
    assert.deepEqual(api.__contadores.busquedas, ['queso rallado'])
  } finally { dom.window.close() }
})

test('venta: explorar por categoria muestra precios y agrega al carrito', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    document.querySelector('#btn-explorar').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 60))
    assert.ok(!document.querySelector('#modal-explorar').classList.contains('oculto'))
    const chips = [...document.querySelectorAll('#explorar-categorias .chip')]
    assert.ok(chips.some(c => /Limpieza/.test(c.textContent)))
    chips.find(c => /Limpieza/.test(c.textContent)).dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    const filas = document.querySelectorAll('#explorar-lista .explorar-fila')
    assert.equal(filas.length, 1)
    assert.match(filas[0].textContent, /Detergente 1L/)
    assert.match(filas[0].textContent, /24/)
    filas[0].dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 60))
    assert.ok(document.querySelector('#modal-explorar').classList.contains('oculto'))
    assert.match(document.querySelector('#carrito-body').textContent, /Detergente 1L/)
  } finally { dom.window.close() }
})

test('venta: producto no cargado se crea como suelto y entra al carrito', async () => {
  const { dom, document, kw, api } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = 'queso rallado'
    input.dispatchEvent(new kw.Event('input', { bubbles: true }))
    await new Promise(r => setTimeout(r, 200))
    const btn = [...document.querySelectorAll('#sugerencias button')].find(b => /No está cargado/.test(b.textContent))
    btn.dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    assert.equal(document.querySelector('#suelto-nombre').value, 'queso rallado')
    document.querySelector('#suelto-precio').value = '1500'
    document.querySelector('#btn-suelto-guardar').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 120))
    const g = api.__contadores.ultimoGuardar
    assert.match(g.codigo_barras, /^SC-/)
    assert.equal(g.nombre, 'queso rallado')
    assert.equal(g.precio, 150000)
    assert.equal(g.controla_stock, false)
  } finally { dom.window.close() }
})

test('venta: codigo desconocido abre alta rapida (nombre + precio) y lo agrega a la venta', async () => {
  const { dom, document, kw, api } = await cargarApp()
  try {
    const input = document.querySelector('#buscador-venta')
    input.value = '7799999'
    tocarEnter(document, kw, input)
    await new Promise(r => setTimeout(r, 100))
    assert.equal(document.querySelector('#modal-suelto').classList.contains('oculto'), false)
    assert.match(document.querySelector('#suelto-titulo').textContent, /7799999/)
    document.querySelector('#suelto-nombre').value = 'Fideos Matarazzo'
    document.querySelector('#suelto-precio').value = '1200'
    document.querySelector('#btn-suelto-guardar').dispatchEvent(new kw.MouseEvent('click', { bubbles: true }))
    await new Promise(r => setTimeout(r, 120))
    const g = api.__contadores.ultimoGuardar
    assert.equal(g.codigo_barras, '7799999')
    assert.equal(g.nombre, 'Fideos Matarazzo')
    assert.equal(g.precio, 120000)
    assert.equal(g.categoria, '')
  } finally { dom.window.close() }
})

test('el tema arranca claro y no hay boton de tema fuera de Configuracion', async () => {
  const { dom, document, errors } = await cargarApp()
  try {
    assert.equal(document.documentElement.getAttribute('data-tema'), 'claro')
    assert.equal(document.querySelector('#btn-tema'), null)
    assert.ok(document.querySelector('#seccion-configuracion [name="tema"]'), 'el selector esta en Configuracion')
    assert.deepEqual(errors, [])
  } finally { dom.window.close() }
})

test('el selector de apariencia aplica el tema al instante y acepta "sistema"', async () => {
  const { dom, document, kw } = await cargarApp()
  try {
    const sel = document.querySelector('[name="tema"]')
    sel.value = 'oscuro'
    sel.dispatchEvent(new kw.Event('change', { bubbles: true }))
    assert.equal(document.documentElement.getAttribute('data-tema'), 'oscuro')
    sel.value = 'sistema'
    sel.dispatchEvent(new kw.Event('change', { bubbles: true }))
    // jsdom no tiene matchMedia: sin deteccion cae en claro sin romper
    assert.equal(document.documentElement.getAttribute('data-tema'), 'claro')
    assert.equal(kw.aplicarTema('valor-raro'), 'claro', 'un valor invalido vuelve a claro')
  } finally { dom.window.close() }
})
