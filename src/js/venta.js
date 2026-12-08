'use strict'

const METODOS = ['Efectivo', 'Débito', 'Crédito', 'Transferencia', 'QR']

const Venta = {
  carrito: new Map(), // SIEMPRE el carrito de la pestana activa
  metodoSeleccionado: 'Efectivo',
  pestanas: [], // { id, nombre, carrito: Map, metodo }
  activa: 0,
  proximoId: 1
}

const OJO_ABIERTO = '<svg viewBox="0 0 24 24"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>'
const OJO_CERRADO = '<svg viewBox="0 0 24 24"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><path d="M1 1l22 22"/></svg>'

// espera el "burst" del escaner antes de decidir si es un codigo completo
let sugerenciasLista = []
let sugerenciaIdx = 0
let busquedaTimer = null
let cantidadPendiente = null // "3*codigo": cantidad que se aplica al proximo producto elegido
let recibidoManual = false   // el cajero toco "Recibido": no pisarlo al cambiar descuento
let pesoCtx = null           // { producto, modo: 'g' | 'monto' } mientras el modal de peso esta abierto
let ultimoAgregado = null    // codigo del ultimo item agregado (se resalta en el carrito)

// "3*7790001" o "1,5*queso" -> { cantidad: 3, texto: '7790001' }
function parseEntrada (valor) {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*\*\s*(.+)$/.exec(String(valor || ''))
  if (!m) return { cantidad: null, texto: String(valor || '').trim() }
  const cantidad = Number(m[1].replace(',', '.'))
  return { cantidad: cantidad > 0 ? cantidad : null, texto: m[2].trim() }
}

// total de una linea del carrito. Los productos por peso se redondean al peso
// entero o respetan el monto que ingreso el cajero (item.monto, en centavos).
function totalLinea (item) {
  if (item.producto.por_peso) {
    if (item.monto != null) return item.monto
    return Math.round((item.cantidad * item.producto.precio) / 100) * 100
  }
  return Math.round(item.cantidad * item.producto.precio)
}

function paso (producto) { return producto && producto.por_peso ? 0.5 : 1 }

function initVenta () {
  const input = $('#buscador-venta')
  const btnNuevo = $('#btn-agregar-lista')

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); moverSugerencia(1); return }
    if (e.key === 'ArrowUp') { e.preventDefault(); moverSugerencia(-1); return }
    if (e.key === 'Escape') { clearTimeout(busquedaTimer); ocultarSugerencias(); return }
    if (e.key === 'Enter') {
      e.preventDefault()
      clearTimeout(busquedaTimer)
      const activa = sugerenciaActiva()
      if (!$('#sugerencias').classList.contains('oculto') && activa) {
        const cant = cantidadPendiente
        limpiarBuscador()
        agregar(activa, cant)
      } else if (!input.value.trim()) {
        // Enter con el buscador vacio y venta en curso: ir directo a cobrar
        if (Venta.carrito.size) abrirCobro()
      } else {
        manejarEntrada(input.value.trim())
      }
    }
  })

  input.addEventListener('input', () => {
    const valor = input.value.trim()
    clearTimeout(busquedaTimer)
    if (!valor) { cantidadPendiente = null; ocultarSugerencias(); return }
    busquedaTimer = setTimeout(() => {
      const { cantidad, texto } = parseEntrada(input.value)
      cantidadPendiente = cantidad
      if (!texto) { ocultarSugerencias(); return }
      buscarEnCache(texto).then(l => l.length ? mostrarSugerencias(l) : ocultarSugerencias())
    }, 50)
  })

  btnNuevo.addEventListener('click', () => abrirModalProducto())

  // métodos de pago: selector principal
  const msel = $('#metodos-pago')
  msel.innerHTML = ''
  METODOS.forEach(m => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'metodo-btn'
    b.textContent = m
    b.addEventListener('click', () => {
      Venta.metodoSeleccionado = m
      const tab = pestanaActiva()
      if (tab) tab.metodo = m
      $$('#metodos-pago .metodo-btn').forEach(x => x.classList.remove('seleccionado'))
      b.classList.add('seleccionado')
      renderPestanas()
    })
    msel.appendChild(b)
  })
  Venta.metodoSeleccionado = METODOS.includes(App.settings.metodo_pago_default)
    ? App.settings.metodo_pago_default
    : METODOS[0]
  $$('#metodos-pago .metodo-btn').find(b => b.textContent === Venta.metodoSeleccionado)?.classList.add('seleccionado')

  $('#btn-limpiar').addEventListener('click', async () => {
    if (Venta.carrito.size && !await confirmar('¿Vaciar toda la venta?', { aceptar: 'Vaciar', peligro: true })) return
    limpiarCarrito()
    input.focus()
  })
  $('#btn-cobrar').addEventListener('click', abrirCobro)

  // modal de cobro
  $('#c-metodo-pago').innerHTML = METODOS.map(m => `<option>${m}</option>`).join('')
  $('#c-metodo-pago').value = Venta.metodoSeleccionado
  $('#c-metodos').innerHTML = ''
  METODOS.forEach(m => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'metodo-btn'
    b.textContent = m
    b.dataset.metodo = m
    b.addEventListener('click', () => elegirMetodoCobro(m))
    $('#c-metodos').appendChild(b)
  })
  $('#c-recibido').addEventListener('input', () => { recibidoManual = true; recalcularCambio() })
  const alCambiarDescuento = () => { sincronizarRecibido(); recalcularCambio() }
  $('#c-descuento').addEventListener('input', alCambiarDescuento)
  const tipoDesc = $('#c-descuento-tipo')
  if (tipoDesc) tipoDesc.addEventListener('change', alCambiarDescuento)
  // Enter dentro de los montos confirma el cobro
  for (const sel of ['#c-recibido', '#c-descuento']) {
    $(sel).addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return
      e.preventDefault()
      const btn = $('#btn-confirmar-cobro')
      if (btn && !btn.disabled) btn.click()
    })
  }
  initPeso()
  $('#btn-confirmar-cobro').addEventListener('click', confirmarCobro)
  const chkFiado = $('#c-es-fiado')
  if (chkFiado) chkFiado.addEventListener('change', () => {
    $('#fiado-campos').classList.toggle('oculto', !chkFiado.checked)
    if (chkFiado.checked) {
      // fiado: por defecto no se entrega nada (se puede cargar una entrega parcial)
      cargarDeudoresCobro()
      recibidoManual = true
      $('#c-recibido').value = '0'
    } else {
      recibidoManual = false
      sincronizarRecibido()
    }
    recalcularCambio()
    vistaCobro()
    enfocarCobro()
  })
  const btnNuevoDeudor = $('#btn-deudor-nuevo')
  if (btnNuevoDeudor) btnNuevoDeudor.addEventListener('click', () => {
    $('#fiado-nuevo').classList.toggle('oculto')
  })
  const btnOjo = $('#btn-ojo-totales')
  if (btnOjo) btnOjo.addEventListener('click', alternarOjoTotales)

  aplicarOjoTotales()
  if (!Venta.pestanas.length) nuevaPestana()
  else activarPestana(Venta.activa)
  actualizarVentasDelDia()
}

// ---------- pestanas de venta (clientes en espera) ----------

function pestanaActiva () {
  return Venta.pestanas[Venta.activa] || null
}

function cobroAbierto () {
  const m = typeof $ === 'function' && $('#modal-cobro')
  return !!(m && !m.classList.contains('oculto'))
}

function syncMetodoButtons () {
  $$('#metodos-pago .metodo-btn').forEach(x =>
    x.classList.toggle('seleccionado', x.textContent === Venta.metodoSeleccionado))
  $$('#c-metodos .metodo-btn').forEach(x =>
    x.classList.toggle('seleccionado', x.dataset.metodo === Venta.metodoSeleccionado))
  const sel = $('#c-metodo-pago')
  if (sel) sel.value = Venta.metodoSeleccionado
}

function nuevaPestana () {
  if (cobroAbierto()) { toast('Terminá o cancelá el cobro antes de abrir otra venta', 'error'); return }
  const id = Venta.proximoId++
  Venta.pestanas.push({ id, nombre: `Venta ${id}`, carrito: new Map(), metodo: Venta.metodoSeleccionado })
  activarPestana(Venta.pestanas.length - 1)
}

function activarPestana (i) {
  if (i < 0 || i >= Venta.pestanas.length) return
  if (i !== Venta.activa && cobroAbierto()) { toast('Terminá o cancelá el cobro antes de cambiar de venta', 'error'); return }
  Venta.activa = i
  const tab = Venta.pestanas[i]
  Venta.carrito = tab.carrito
  Venta.metodoSeleccionado = tab.metodo
  syncMetodoButtons()
  renderCarrito()
  const input = $('#buscador-venta')
  if (input) input.focus()
}

async function cerrarPestana (i) {
  const tab = Venta.pestanas[i]
  if (!tab) return
  if (cobroAbierto()) { toast('Terminá o cancelá el cobro antes de cerrar ventas', 'error'); return }
  if (tab.carrito.size && !await confirmar(`¿Cerrar "${tab.nombre}" con productos sin cobrar?`, { aceptar: 'Cerrar venta', peligro: true })) return
  // mientras se confirmaba pudo cambiar el orden: volver a ubicar la pestana
  i = Venta.pestanas.indexOf(tab)
  if (i < 0) return
  Venta.pestanas.splice(i, 1)
  if (!Venta.pestanas.length) {
    nuevaPestana()
    return
  }
  activarPestana(Math.min(i, Venta.pestanas.length - 1))
}

function totalPestana (tab) {
  let t = 0, n = 0
  tab.carrito.forEach(item => { t += totalLinea(item); n += item.producto.por_peso ? 1 : item.cantidad })
  return { total: t, cantidad: n }
}

function renderPestanas () {
  const cont = $('#venta-tabs')
  if (!cont) return
  cont.innerHTML = ''
  Venta.pestanas.forEach((tab, i) => {
    const { total, cantidad } = totalPestana(tab)
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'tab-btn' + (i === Venta.activa ? ' activa' : '')
    b.innerHTML = `<span>${esc(tab.nombre)} · ${cantidad} art.</span>` +
      `<span class="tab-total">${fmtMoneda(total)}</span>`
    const x = document.createElement('button')
    x.type = 'button'
    x.className = 'tab-cerrar'
    x.title = `Cerrar ${tab.nombre}`
    x.textContent = '✕'
    x.addEventListener('click', (e) => { e.stopPropagation(); cerrarPestana(i) })
    b.appendChild(x)
    b.addEventListener('click', () => activarPestana(i))
    cont.appendChild(b)
  })
  const nueva = document.createElement('button')
  nueva.type = 'button'
  nueva.className = 'tab-btn tab-nueva'
  nueva.textContent = '+ Nueva venta'
  nueva.addEventListener('click', () => nuevaPestana())
  cont.appendChild(nueva)
}

// ---------- entrada (escanear / escribir) ----------

function limpiarBuscador () {
  const input = $('#buscador-venta')
  input.value = ''
  cantidadPendiente = null
  ocultarSugerencias()
  input.focus()
}

async function manejarEntrada (valorCrudo) {
  ocultarSugerencias()
  if (!valorCrudo) return
  const { cantidad, texto: valor } = parseEntrada(valorCrudo)
  if (!valor) return

  if (valor.length <= 24 && /^\d+$/.test(valor)) {
    const ok = await agregarPorCodigo(valor, cantidad)
    if (ok) { limpiarBuscador(); return }
    // código desconocido → ofrecer crearlo
    const crear = await confirmar(`El código ${valor} no existe. ¿Crear el producto ahora?`, { aceptar: 'Crear producto' })
    if (crear) {
      limpiarBuscador()
      abrirModalProducto(valor)
    } else {
      $('#buscador-venta').focus()
    }
    return
  }

  const res = await buscarEnCache(valor)
  if (res.length === 0) {
    toast('No se encontró ningún producto con ese nombre', 'error')
    return
  }
  if (res.length === 1) {
    limpiarBuscador()
    agregar(res[0], cantidad)
    return
  }
  cantidadPendiente = cantidad
  mostrarSugerencias(res)
}

async function agregarPorCodigo (codigo, cantidad) {
  let p = App.productosPorCodigo && App.productosPorCodigo.get(codigo)
  if (!p) {
    const r = await window.api.productos.obtener(codigo)
    if (!r.ok || !r.datos) return false
    p = r.datos
  }
  if (!p.activo) { toast(`"${p.nombre}" está desactivado`, 'error'); return true }
  agregar(p, cantidad)
  return true
}

// cantidad: null = 1 unidad (o pedir los kilos si es un producto por peso)
function agregar (producto, cantidad) {
  const cant = Number(cantidad) > 0 ? Number(cantidad) : null
  const codigo = producto.codigo_barras
  if (producto.por_peso && cant === null) { abrirPeso(producto); return }
  if (!producto.por_peso && cant !== null && !Number.isInteger(cant)) {
    toast(`"${producto.nombre}" se vende por unidad: usá un número entero`, 'error')
    return
  }
  const n = cant === null ? 1 : Number(cant.toFixed(3))
  ultimoAgregado = codigo
  if (Venta.carrito.has(codigo)) { incrementar(codigo, n); return }
  if (controlaStock(producto) && producto.stock > 0 && n > producto.stock) {
    toast(`Stock insuficiente (disponible: ${fmtCantidad(producto, producto.stock)})`, 'error')
    return
  }
  Venta.carrito.set(codigo, { producto, cantidad: n })
  fooToast(producto)
  renderCarrito()
}

function fooToast (producto) {
  if (!controlaStock(producto)) return
  const s = producto.stock
  if (s <= 0) toast(`Sin stock: ${producto.nombre}`, 'error')
  else if (s <= producto.stock_minimo) toast(`Stock bajo: ${producto.nombre}`, '')
}

function incrementar (codigo, delta) {
  const item = Venta.carrito.get(codigo)
  if (!item) return
  const nueva = Number((item.cantidad + delta).toFixed(3))
  if (nueva <= 0) { Venta.carrito.delete(codigo) }
  else if (controlaStock(item.producto) && nueva > item.producto.stock) { toast(`Stock insuficiente (disponible: ${fmtCantidad(item.producto, item.producto.stock)})`, 'error') }
  else { item.cantidad = nueva; delete item.monto }
  renderCarrito()
}

// ---------- productos sueltos (por peso) ----------
// Se ingresan GRAMOS y se calcula el monto (redondeado al peso), o se ingresa el
// MONTO y se calculan los gramos. La cantidad del carrito se guarda en kg.

function initPeso () {
  $$('#peso-modo [data-modo]').forEach(b => b.addEventListener('click', () => {
    if (!pesoCtx) return
    pesoCtx.modo = b.dataset.modo
    $('#peso-valor').value = ''
    pintarPeso()
    $('#peso-valor').focus()
  }))
  $('#peso-valor').addEventListener('input', recalcularPeso)
  $('#peso-valor').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); aceptarPeso() }
  })
  $('#btn-peso-ok').addEventListener('click', aceptarPeso)
}

function fmtGramos (kg) {
  const g = Math.round(kg * 1000)
  return g >= 1000 ? `${(g / 1000).toLocaleString('es-AR', { maximumFractionDigits: 3 })} kg` : `${g} g`
}

function abrirPeso (producto) {
  pesoCtx = { producto, modo: 'g' }
  $('#peso-titulo').textContent = producto.nombre
  const enCarrito = Venta.carrito.get(producto.codigo_barras)
  $('#peso-info').innerHTML = `<strong>${fmtMoneda(producto.precio)}</strong> por kg` +
    (controlaStock(producto) ? ` · stock: ${fmtCantidad(producto, producto.stock)}` : '') +
    (enCarrito ? ` · ya en la venta: ${fmtGramos(enCarrito.cantidad)}` : '')
  $('#peso-valor').value = ''
  pintarPeso()
  modalAbrir('modal-peso')
  setTimeout(() => $('#peso-valor').focus(), 30)
}

function pintarPeso () {
  const { modo } = pesoCtx
  const porGramos = modo === 'g'
  $$('#peso-modo [data-modo]').forEach(b => b.classList.toggle('seleccionado', b.dataset.modo === modo))
  $('#peso-etq').textContent = porGramos ? 'Gramos' : `Monto (${App.settings.simbolo_moneda || '$'})`
  $('#peso-valor').step = porGramos ? '1' : '0.01'
  $('#peso-res-etq').textContent = porGramos ? 'Total' : 'Peso'
  const rapidos = porGramos ? [100, 250, 500, 1000, 2000] : [500, 1000, 2000, 5000, 10000]
  $('#peso-rapidos').innerHTML = ''
  rapidos.forEach(v => {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = porGramos ? (v >= 1000 ? `${v / 1000} kg` : `${v} g`) : fmtMoneda(v * 100).replace(',00', '')
    b.addEventListener('click', () => { $('#peso-valor').value = String(v); recalcularPeso(); $('#peso-valor').focus() })
    $('#peso-rapidos').appendChild(b)
  })
  recalcularPeso()
}

// { kg, monto } segun lo escrito (centavos); ceros si no hay dato valido
function pesoDelModal () {
  const v = Number($('#peso-valor').value)
  const nada = { kg: 0, monto: 0 }
  if (!pesoCtx || !(v > 0)) return nada
  const precio = pesoCtx.producto.precio
  if (pesoCtx.modo === 'g') {
    const kg = Math.round(v) / 1000
    return { kg, monto: Math.round((kg * precio) / 100) * 100 }
  }
  if (!(precio > 0)) return nada
  const monto = aCentavos(v)
  return { kg: Math.round((monto / precio) * 1000) / 1000, monto }
}

function recalcularPeso () {
  if (!pesoCtx) return
  const { kg, monto } = pesoDelModal()
  $('#peso-resultado').textContent = pesoCtx.modo === 'g' ? fmtMoneda(monto) : (kg > 0 ? fmtGramos(kg) : '—')
}

function aceptarPeso () {
  if (!pesoCtx) return
  const { kg, monto } = pesoDelModal()
  const { producto } = pesoCtx
  if (!(kg > 0)) { toast('Ingresá los gramos o el monto', 'error'); return }
  const previo = Venta.carrito.get(producto.codigo_barras)
  const total = Number((kg + (previo ? previo.cantidad : 0)).toFixed(3))
  if (controlaStock(producto) && total > producto.stock) {
    toast(`Stock insuficiente (disponible: ${fmtCantidad(producto, producto.stock)})`, 'error')
    return
  }
  modalCerrar('modal-peso')
  pesoCtx = null
  ultimoAgregado = producto.codigo_barras
  if (previo) {
    previo.monto = totalLinea(previo) + monto
    previo.cantidad = total
  } else {
    Venta.carrito.set(producto.codigo_barras, { producto, cantidad: kg, monto })
  }
  fooToast(producto)
  renderCarrito()
}

// ---------- sugerencias ----------

function buscarEnCache (texto) {
  return Promise.resolve(buscarProductos(App.productosCache, texto, { soloActivos: true, limite: 8 }))
}

function mostrarSugerencias (lista) {
  const caja = $('#sugerencias')
  caja.innerHTML = ''
  sugerenciasLista = lista
  sugerenciaIdx = 0
  if (!lista.length) { caja.classList.add('oculto'); return }
  lista.forEach((p, i) => {
    const d = document.createElement('div')
    d.className = 'sug-item' + (i === sugerenciaIdx ? ' colocada' : '')
    const st = !controlaStock(p) ? '' : p.stock <= 0 ? 'sin stock' : `stock: ${fmtCantidad(p, p.stock)}`
    d.innerHTML = `<span class="sug-codigo">${esc(p.codigo_barras)}</span>
      <span class="sug-nombre">${esc(p.nombre)}${p.marca ? ` <em>(${esc(p.marca)})</em>` : ''}</span>
      <span class="sug-precio">${fmtMoneda(p.precio)}${p.por_peso ? '/kg' : ''}</span>
      <span class="sug-stock">${st}</span>`
    d.addEventListener('click', () => { const cant = cantidadPendiente; limpiarBuscador(); agregar(p, cant) })
    caja.appendChild(d)
  })
  caja.classList.remove('oculto')
}

function ocultarSugerencias () {
  const caja = $('#sugerencias')
  if (caja) caja.classList.add('oculto')
  sugerenciasLista = []
  sugerenciaIdx = 0
}

function resaltarSugerencia () {
  $$('#sugerencias .sug-item').forEach((el, i) => {
    el.classList.toggle('colocada', i === sugerenciaIdx)
    if (i === sugerenciaIdx && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' })
  })
}

function moverSugerencia (delta) {
  if (!sugerenciasLista.length) return
  sugerenciaIdx = (sugerenciaIdx + delta + sugerenciasLista.length) % sugerenciasLista.length
  resaltarSugerencia()
}

function sugerenciaActiva () {
  return sugerenciasLista[sugerenciaIdx] || null
}

// ---------- carrito ----------

function renderCarrito () {
  const body = $('#carrito-body')
  const vacio = $('#carrito-vacio')
  body.innerHTML = ''
  let total = 0
  let cantidad = 0

  Venta.carrito.forEach((item, codigo) => {
    const linea = totalLinea(item)
    total += linea
    cantidad += item.producto.por_peso ? 1 : item.cantidad

    const tr = document.createElement('tr')
    if (codigo === ultimoAgregado) tr.className = 'fila-nueva'
    const f = fmtMoneda
    const peso = !!item.producto.por_peso
    tr.innerHTML = `
      <td><strong>${esc(item.producto.nombre)}</strong>
        <span class="codigo-chip">${esc(item.producto.codigo_barras)}</span></td>
      <td class="num">${f(item.producto.precio)}${peso ? '<small>/kg</small>' : ''}</td>
      <td class="num"><div class="cantidad-control">
        <button type="button" data-accion="menos">−</button>
        <input type="number" min="0.001" step="${peso ? '0.001' : '1'}" value="${item.cantidad}" data-codigo="${esc(codigo)}">
        <button type="button" data-accion="mas">+</button>${peso ? '<span class="unidad">kg</span>' : ''}
      </div></td>
      <td class="num"><strong>${f(linea)}</strong></td>
      <td><button type="button" class="btn btn-flat btn-x" data-accion="quitar">✕</button></td>`
    tr.querySelector('[data-accion="quitar"]').addEventListener('click', () => {
      Venta.carrito.delete(codigo)
      renderCarrito()
    })
    tr.querySelector('[data-accion="mas"]').addEventListener('click', () => incrementar(codigo, paso(item.producto)))
    tr.querySelector('[data-accion="menos"]').addEventListener('click', () => incrementar(codigo, -paso(item.producto)))
    tr.querySelector('input').addEventListener('change', (e) => {
      const v = Number(e.target.value)
      if (!(v > 0)) { Venta.carrito.delete(codigo) }
      else if (controlaStock(item.producto) && v > item.producto.stock) { toast(`Stock insuficiente (disponible: ${fmtCantidad(item.producto, item.producto.stock)})`, 'error'); e.target.value = item.cantidad }
      else { item.cantidad = v; delete item.monto }
      renderCarrito()
    })
    body.appendChild(tr)
    if (codigo === ultimoAgregado && tr.scrollIntoView) tr.scrollIntoView({ block: 'nearest' })
  })

  $('#total-carrito').textContent = fmtMoneda(total)
  $('#carrito-conteo').textContent = `${cantidad} artículos`
  vacio.classList.toggle('oculto', Venta.carrito.size > 0)
  $('#btn-cobrar').disabled = Venta.carrito.size === 0
  renderPestanas()
}

function limpiarCarrito () {
  Venta.carrito.clear()
  renderCarrito()
}

// al volver a la seccion venta, actualiza los items de TODAS las pestanas con los
// datos frescos de la base (precio/stock) sin perder cantidades
function revincularCarrito () {
  (Venta.pestanas.length ? Venta.pestanas : [{ carrito: Venta.carrito, nombre: 'Venta' }]).forEach(tab => {
    tab.carrito.forEach((item, codigo) => {
      const fresco = (App.productosPorCodigo && App.productosPorCodigo.get(codigo)) ||
        App.productosCache.find(p => p.codigo_barras === codigo)
      if (!fresco) {
        tab.carrito.delete(codigo)
        toast(`"${item.producto.nombre}" ya no existe y se quitó de "${tab.nombre || 'la venta'}"`, 'error')
      } else {
        item.producto = fresco
      }
    })
  })
}

// ---------- cobro ----------

function totalCarrito () {
  let t = 0
  Venta.carrito.forEach(item => { t += totalLinea(item) })
  return t
}

async function cargarDeudoresCobro () {
  const sel = $('#c-deudor')
  if (!sel) return
  if (!window.api.deudores) { sel.innerHTML = '<option value="">(sin módulo de deudores)</option>'; return }
  const r = await window.api.deudores.listar()
  if (!r.ok) { sel.innerHTML = '<option value="">Error al cargar deudores</option>'; return }
  const lista = r.datos || []
  sel.innerHTML = lista.length
    ? lista.map(f => `<option value="${esc(f.dni)}">${esc(f.nombre)} (${esc(f.dni)}) — debe ${fmtMoneda(f.deuda)}</option>`).join('')
    : '<option value="">(sin deudores, creá uno nuevo)</option>'
  recalcularCambio()
}

function abrirCobro () {
  if (!Venta.carrito.size) return
  const total = totalCarrito()
  $('#modal-total').textContent = fmtMoneda(total)
  syncMetodoButtons()
  $('#c-descuento').value = ''
  const tipoDesc = $('#c-descuento-tipo')
  if (tipoDesc) tipoDesc.value = 'monto'
  const extra = $('#cobro-extra')
  if (extra) extra.open = false
  recibidoManual = false
  $('#c-recibido').value = String(total / 100)
  const chk = $('#c-es-fiado')
  if (chk) { chk.checked = false; $('#fiado-campos').classList.add('oculto') }
  vistaCobro()
  const fn = $('#fiado-nuevo')
  if (fn) { fn.classList.add('oculto'); $('#c-deudor-dni').value = ''; $('#c-deudor-nombre').value = ''; $('#c-deudor-nota').value = '' }
  recalcularCambio()
  pintarRapidos(total)
  modalAbrir('modal-cobro')
  enfocarCobro()
}

function esEfectivo () { return Venta.metodoSeleccionado === 'Efectivo' }
function esFiadoMarcado () { const c = $('#c-es-fiado'); return !!(c && c.checked) }

// Con debito, credito, QR o transferencia el pago es exacto: no hay recibido ni cambio.
// El recibido solo se muestra en efectivo, o como "entrega" cuando se fia.
function vistaCobro () {
  const fiado = esFiadoMarcado()
  const efectivo = esEfectivo()
  $('#cobro-recibido-bloque').classList.toggle('oculto', !(efectivo || fiado))
  $('#cobro-rapido').classList.toggle('oculto', !efectivo || fiado)
  $('#cambio-box').classList.toggle('oculto', !efectivo || fiado)
  $('#c-recibido-etq').textContent = fiado ? 'Entrega (a cuenta)' : 'Recibido'
}

// el cursor queda en "Recibido" con el valor seleccionado (tipear lo reemplaza);
// si no hay monto que cargar, en el boton de confirmar
function enfocarCobro () {
  setTimeout(() => {
    const r = $('#c-recibido')
    const bloque = $('#cobro-recibido-bloque')
    if (r && bloque && !bloque.classList.contains('oculto')) { r.focus(); r.select() }
    else { const b = $('#btn-confirmar-cobro'); if (b) b.focus() }
  }, 30)
}

function elegirMetodoCobro (m) {
  Venta.metodoSeleccionado = m
  const tab = pestanaActiva()
  if (tab) tab.metodo = m
  syncMetodoButtons()
  renderPestanas()
  // al cambiar de medio, lo recibido vuelve al total exacto
  recibidoManual = false
  sincronizarRecibido()
  vistaCobro()
  recalcularCambio()
  enfocarCobro()
}

function sincronizarRecibido () {
  if (recibidoManual || esFiadoMarcado()) return
  const neto = Math.max(0, totalCarrito() - calcDescuento())
  $('#c-recibido').value = String(neto / 100)
}

function pintarRapidos (base) {
  $('#cobro-rapido').innerHTML = ''
  const rapidos = calcRapidos(base)
  rapidos.forEach(v => {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = v === base ? 'Exacto' : fmtMoneda(v)
    b.addEventListener('click', () => {
      recibidoManual = true
      $('#c-recibido').value = String(v / 100)
      recalcularCambio()
      $('#c-recibido').focus()
    })
    $('#cobro-rapido').appendChild(b)
  })
}

// Montos sugeridos para "Recibido" (centavos): el exacto, redondeos y los
// billetes comunes (10.000, 20.000, 50.000...) que alcanzan para pagar.
function calcRapidos (total) {
  const BILLETES = [1000, 2000, 5000, 10000, 20000, 50000].map(v => v * 100)
  const techo = (paso) => Math.ceil(total / paso) * paso
  const set = new Set([total, techo(100000), techo(500000), techo(1000000)])
  BILLETES.filter(b => b >= total).forEach(b => set.add(b))
  // si 10.000 y 20.000 no alcanzan, igual conviene el billete siguiente
  return Array.from(set).filter(v => v >= total && v > 0).sort((a, b) => a - b).slice(0, 6)
}

function calcDescuento () {
  const total = totalCarrito()
  const tipo = ($('#c-descuento-tipo') || {}).value || 'monto'
  const raw = Number($('#c-descuento').value)
  if (!Number.isFinite(raw) || raw <= 0) return 0
  if (tipo === 'porcentaje') {
    const pct = Math.min(100, raw)
    return Math.min(total, Math.round((total * pct) / 100))
  }
  return Math.min(total, aCentavos(raw))
}

function recalcularCambio () {
  const total = totalCarrito()
  const desc = calcDescuento()
  const rec = aCentavos($('#c-recibido').value)
  const neto = Math.max(0, total - desc)
  const cambio = rec - neto
  $('#modal-total').textContent = fmtMoneda(neto)
  $('#c-cambio-etq').textContent = cambio < 0 ? 'Falta' : 'Cambio'
  $('#cambio-box').classList.toggle('falta', cambio < 0)
  $('#c-cambio').textContent = fmtMoneda(Math.abs(cambio))
  pintarRapidos(neto)
  const info = $('#fiado-info')
  if (info) {
    const chk = $('#c-es-fiado')
    if (chk && chk.checked) {
      const falta = Math.max(0, neto - rec)
      info.textContent = falta > 0
        ? `A cuenta del deudor: ${fmtMoneda(falta)}`
        : 'El dinero entregado ya cubre el total (desmarcá el fiado).'
    } else if (cambio < 0) {
      info.textContent = ''
      const box = $('#fiado-box')
      if (box) box.style.outline = ''
    } else if (info) {
      info.textContent = ''
    }
  }
}

async function confirmarCobro () {
  const btn = $('#btn-confirmar-cobro')
  btn.disabled = true
  try {
    const items = []
    Venta.carrito.forEach((item, codigo) => {
      const it = { codigo, cantidad: item.cantidad }
      if (item.producto.por_peso) it.monto = totalLinea(item)
      items.push(it)
    })
    const descuento = calcDescuento()
    const chk = $('#c-es-fiado')
    const esFiado = !!(chk && chk.checked)
    // pago exacto con tarjeta/QR/transferencia
    const recibido = (!esEfectivo() && !esFiado)
      ? Math.max(0, totalCarrito() - descuento)
      : aCentavos($('#c-recibido').value)

    let deudorDni = ''
    if (esFiado) {
      const total = totalCarrito()
      const neto = Math.max(0, total - descuento)
      const falta = Math.max(0, neto - recibido)
      if (falta <= 0) { toast('El fiado no aplica: el dinero entregado ya cubre el total', 'error'); return }
      // alta rápida de deudor si se completaron los campos
      const dniNuevo = ($('#c-deudor-dni').value || '').trim()
      const nomNuevo = ($('#c-deudor-nombre').value || '').trim()
      if (dniNuevo && nomNuevo) {
        if (!window.api.deudores) { toast('Módulo de deudores no disponible', 'error'); return }
        const g = await window.api.deudores.guardar({
          dni: dniNuevo, nombre: nomNuevo, nota: ($('#c-deudor-nota').value || '').trim()
        })
        if (!g.ok) { toast(g.error, 'error'); return }
        await cargarDeudoresCobro()
        $('#c-deudor').value = dniNuevo
        $('#fiado-nuevo').classList.add('oculto')
        $('#c-deudor-dni').value = ''; $('#c-deudor-nombre').value = ''; $('#c-deudor-nota').value = ''
      }
      deudorDni = ($('#c-deudor').value || '').trim()
      if (!deudorDni) { toast('Seleccioná un deudor o creá uno nuevo', 'error'); return }
    }

    const r = await window.api.ventas.crear({
      items,
      metodo_pago: $('#c-metodo-pago').value,
      descuento,
      recibido,
      es_fiado: esFiado,
      deudor_dni: deudorDni
    })
    if (!r.ok) { toast(r.error, 'error'); return }

    modalCerrar('modal-cobro')
    limpiarCarrito()
    actualizarVentasDelDia()
    await cargarProductos()
    revincularCarrito()
    renderPestanas()

    if (r.datos.cambio > 0) {
      $('#cambio-venta-id').textContent = r.datos.ventaId
      $('#cambio-resultado').textContent = fmtMoneda(r.datos.cambio)
      modalAbrir('modal-cambio')
      setTimeout(() => { const c = $('#btn-cambio-continuar'); if (c) c.focus() }, 30)
    } else if (r.datos.monto_fiado > 0) {
      toast(`Venta N° ${r.datos.ventaId} a fiado ✓ (${fmtMoneda(r.datos.monto_fiado)} a cuenta)`)
    } else {
      toast(`Venta N° ${r.datos.ventaId} registrada ✓`)
    }

    // impresión en segundo plano: nunca bloquea al cajero ni el modal de vuelto
    if ((App.settings.imp_papel || 'desactivada') !== 'desactivada') {
      window.api.impresora.imprimirVenta(r.datos.ventaId).then(imp => {
        if (imp && imp.ok && imp.datos && imp.datos.ok === false && imp.datos.error) {
          imp = { ok: false, error: imp.datos.error }
        }
        if (imp && !imp.ok) {
          toast(`Venta guardada, pero no se imprimió: ${imp.error}`, 'error')
        } else if (imp && imp.datos && imp.datos.factura && imp.datos.factura !== 'autorizado') {
          toast(`Venta N° ${r.datos.ventaId}: factura pendiente en ARCA. Se reintenta sola; podés reimprimirla desde el Historial.`, 'error')
        }
      }).catch(() => {})
    }
    if (r.datos.factura === 'error') {
      toast(`Venta guardada, pero no se pudo generar la factura: ${r.datos.facturaError}`, 'error')
    }
  } catch (e) {
    toast((e && e.message) || 'Error al confirmar la venta', 'error')
  } finally {
    btn.disabled = false
  }
}

// ---------- resumen del día ----------

function resumenDiaAbierto () {
  return App.settings.resumen_dia_abierto === '1'
}

function aplicarOjoTotales () {
  const btn = $('#btn-ojo-totales')
  const panel = $('#resumen-dia')
  const abierto = resumenDiaAbierto()
  if (panel) panel.classList.toggle('oculto', !abierto)
  if (btn) {
    btn.innerHTML = abierto ? OJO_ABIERTO : OJO_CERRADO
    btn.title = abierto ? 'Ocultar estadísticas del día' : 'Mostrar estadísticas del día'
    btn.setAttribute('aria-expanded', abierto ? 'true' : 'false')
  }
}

async function alternarOjoTotales () {
  const nuevo = resumenDiaAbierto() ? '0' : '1'
  const r = await window.api.settings.setMany({ resumen_dia_abierto: nuevo })
  if (!r.ok) { toast(r.error, 'error'); return }
  App.settings = r.datos
  aplicarOjoTotales()
  actualizarVentasDelDia()
}

async function actualizarVentasDelDia () {
  const hoy = hoyLocal()
  const r = await window.api.ventas.totales({ desde: hoy, hasta: hoy })
  if (!r.ok) return
  const t = r.datos
  $('#ventas-hoy-cant').textContent = String(t.cantidad)
  $('#ventas-hoy-total').textContent = fmtMoneda(t.total)
  const met = METODOS.includes(Venta.metodoSeleccionado) ? Venta.metodoSeleccionado : null
  if (met) {
    $('#tot-mtd-nombre').textContent = met
    $('#tot-mtd-valor').textContent = fmtMoneda(t.porMetodo[met] || 0)
  } else {
    $('#tot-mtd-nombre').textContent = 'Por pago'
    $('#tot-mtd-valor').textContent = '-'
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  await cargarConfig()
  await cargarProductos()
  if (typeof cargarDeudores === 'function') await cargarDeudores()
  if (typeof cargarProveedores === 'function') await cargarProveedores()
  initCommon()
  initVenta()
  initProductos()
  initStock()
  initHistorial()
  if (typeof initDeudores === 'function') initDeudores()
  if (typeof initProveedores === 'function') initProveedores()
  if (typeof initReposicion === 'function') initReposicion()
  initReportes()
  initConfiguracion()
})