'use strict'

const METODOS = ['Efectivo', 'Débito', 'Crédito', 'Transferencia', 'QR', 'Mercado Pago']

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
        agregar(activa)
        limpiarBuscador()
      } else {
        manejarEntrada(input.value.trim())
      }
    }
  })

  input.addEventListener('input', () => {
    const valor = input.value.trim()
    clearTimeout(busquedaTimer)
    if (!valor) { ocultarSugerencias(); return }
    busquedaTimer = setTimeout(() => {
      const q = input.value.trim()
      if (!q) { ocultarSugerencias(); return }
      buscarEnCache(q).then(l => l.length ? mostrarSugerencias(l) : ocultarSugerencias())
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
    : (App.settings.metodo_pago_default || METODOS[0])
  $$('#metodos-pago .metodo-btn').find(b => b.textContent === Venta.metodoSeleccionado)?.classList.add('seleccionado')

  $('#btn-limpiar').addEventListener('click', () => {
    if (Venta.carrito.size && !confirm('¿Vaciar toda la venta?')) return
    limpiarCarrito()
    input.focus()
  })
  $('#btn-cobrar').addEventListener('click', abrirCobro)

  // modal de cobro
  $('#c-metodo-pago').innerHTML = METODOS.map(m => `<option>${m}</option>`).join('')
  $('#c-metodo-pago').value = Venta.metodoSeleccionado
  $('#c-recibido').addEventListener('input', recalcularCambio)
  $('#c-descuento').addEventListener('input', recalcularCambio)
  const tipoDesc = $('#c-descuento-tipo')
  if (tipoDesc) tipoDesc.addEventListener('change', recalcularCambio)
  $('#btn-confirmar-cobro').addEventListener('click', confirmarCobro)
  const chkFiado = $('#c-es-fiado')
  if (chkFiado) chkFiado.addEventListener('change', () => {
    $('#fiado-campos').classList.toggle('oculto', !chkFiado.checked)
    if (chkFiado.checked) cargarDeudoresCobro()
    recalcularCambio()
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

function cerrarPestana (i) {
  const tab = Venta.pestanas[i]
  if (!tab) return
  if (cobroAbierto()) { toast('Terminá o cancelá el cobro antes de cerrar ventas', 'error'); return }
  if (tab.carrito.size && !confirm(`¿Cerrar "${tab.nombre}" con productos sin cobrar?`)) return
  Venta.pestanas.splice(i, 1)
  if (!Venta.pestanas.length) {
    nuevaPestana()
    return
  }
  activarPestana(Math.min(i, Venta.pestanas.length - 1))
}

function totalLinea (item) {
  return Math.round(item.cantidad * item.producto.precio)
}

function totalPestana (tab) {
  let t = 0, n = 0
  tab.carrito.forEach(item => { t += totalLinea(item); n += item.cantidad })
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
  ocultarSugerencias()
  input.focus()
}

async function manejarEntrada (valor) {
  ocultarSugerencias()
  if (!valor) return
  const input = $('#buscador-venta')

  if (valor.length <= 24 && /^\d+$/.test(valor)) {
    const ok = await agregarPorCodigo(valor)
    if (ok) { limpiarBuscador(); return }
    // código desconocido → ofrecer crearlo
    const crear = confirm(`El código ${valor} no existe. ¿Crear el producto ahora?`)
    if (crear) {
      abrirModalProducto(valor)
      limpiarBuscador()
    }
    return
  }

  const res = await buscarEnCache(valor)
  if (res.length === 0) {
    toast('No se encontró ningún producto con ese nombre', 'error')
    return
  }
  if (res.length === 1) {
    agregar(res[0])
    limpiarBuscador()
    return
  }
  mostrarSugerencias(res)
}

async function agregarPorCodigo (codigo) {
  const enCarrito = Venta.carrito.get(codigo)
  if (enCarrito) { incrementar(codigo, 1); return true }
  let p = App.productosPorCodigo && App.productosPorCodigo.get(codigo)
  if (!p) {
    const r = await window.api.productos.obtener(codigo)
    if (!r.ok || !r.datos) return false
    p = r.datos
  }
  if (!p.activo) { toast(`"${p.nombre}" está desactivado`, 'error'); return true }
  agregar(p)
  return true
}

function agregar (producto) {
  const actual = Venta.carrito.get(producto.codigo_barras)
  if (actual) {
    incrementar(producto.codigo_barras, 1)
    return
  }
  Venta.carrito.set(producto.codigo_barras, { producto, cantidad: 1 })
  fooToast(producto)
  renderCarrito()
}

function fooToast (producto) {
  const s = producto.stock
  if (s <= 0) toast(`Sin stock: ${producto.nombre}`, 'error')
  else if (s <= producto.stock_minimo) toast(`Stock bajo: ${producto.nombre}`, '')
}

function incrementar (codigo, delta) {
  const item = Venta.carrito.get(codigo)
  if (!item) return
  const nueva = item.cantidad + delta
  if (nueva <= 0) { Venta.carrito.delete(codigo) }
  else if (nueva > item.producto.stock) { toast(`Stock insuficiente (disponible: ${fmtStock(item.producto.stock)})`, 'error') }
  else item.cantidad = nueva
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
    const st = p.stock <= 0 ? 'sin stock' : `stock: ${fmtStock(p.stock)}`
    d.innerHTML = `<span class="sug-codigo">${esc(p.codigo_barras)}</span>
      <span class="sug-nombre">${esc(p.nombre)}${p.marca ? ` <em>(${esc(p.marca)})</em>` : ''}</span>
      <span class="sug-precio">${fmtMoneda(p.precio)}</span>
      <span class="sug-stock">${st}</span>`
    d.addEventListener('click', () => { agregar(p); limpiarBuscador() })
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
    cantidad += item.cantidad

    const tr = document.createElement('tr')
    const f = fmtMoneda
    tr.innerHTML = `
      <td><strong>${esc(item.producto.nombre)}</strong>
        <span class="codigo-chip">${esc(item.producto.codigo_barras)}</span></td>
      <td class="num">${f(item.producto.precio)}</td>
      <td class="num"><div class="cantidad-control">
        <button type="button" data-accion="menos">−</button>
        <input type="number" min="0.001" step="0.001" value="${item.cantidad}" data-codigo="${esc(codigo)}">
        <button type="button" data-accion="mas">+</button>
      </div></td>
      <td class="num"><strong>${f(linea)}</strong></td>
      <td><button type="button" class="btn btn-flat btn-x" data-accion="quitar">✕</button></td>`
    tr.querySelector('[data-accion="quitar"]').addEventListener('click', () => {
      Venta.carrito.delete(codigo)
      renderCarrito()
    })
    tr.querySelector('[data-accion="mas"]').addEventListener('click', () => incrementar(codigo, 1))
    tr.querySelector('[data-accion="menos"]').addEventListener('click', () => incrementar(codigo, -1))
    tr.querySelector('input').addEventListener('change', (e) => {
      const v = Number(e.target.value)
      if (!(v > 0)) { Venta.carrito.delete(codigo) }
      else if (v > item.producto.stock) { toast(`Stock insuficiente (disponible: ${fmtStock(item.producto.stock)})`, 'error'); e.target.value = item.cantidad }
      else item.cantidad = v
      renderCarrito()
    })
    body.appendChild(tr)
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
  $('#c-metodo-pago').value = Venta.metodoSeleccionado
  $('#c-descuento').value = ''
  const tipoDesc = $('#c-descuento-tipo')
  if (tipoDesc) tipoDesc.value = 'monto'
  $('#c-recibido').value = String(total / 100)
  const chk = $('#c-es-fiado')
  if (chk) { chk.checked = false; $('#fiado-campos').classList.add('oculto') }
  const fn = $('#fiado-nuevo')
  if (fn) { fn.classList.add('oculto'); $('#c-deudor-dni').value = ''; $('#c-deudor-nombre').value = ''; $('#c-deudor-nota').value = '' }
  recalcularCambio()
  pintarRapidos(total)
  modalAbrir('modal-cobro')
  $('#c-descuento').focus()
}

function pintarRapidos (base) {
  $('#cobro-rapido').innerHTML = ''
  const rapidos = calcRapidos(base)
  rapidos.forEach(v => {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = v === base ? 'Exacto' : fmtMoneda(v)
    b.addEventListener('click', () => {
      $('#c-recibido').value = String(v / 100)
      recalcularCambio()
    })
    $('#cobro-rapido').appendChild(b)
  })
}

function calcRapidos (total) {
  const set = new Set([total])
  const ceil100 = Math.ceil(total / 100) * 100
  const ceil500 = Math.ceil(total / 500) * 500
  const ceil1000 = Math.ceil(total / 1000) * 1000
  ;[ceil100, ceil500, ceil1000, ceil1000 + 1000].forEach(v => set.add(v))
  return Array.from(set).slice(0, 5)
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
  $('#c-cambio').textContent = fmtMoneda(cambio < 0 ? 0 : cambio)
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
    Venta.carrito.forEach((item, codigo) => items.push({ codigo, cantidad: item.cantidad }))
    const descuento = calcDescuento()
    const recibido = aCentavos($('#c-recibido').value)
    const chk = $('#c-es-fiado')
    const esFiado = !!(chk && chk.checked)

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
        }
      }).catch(() => {})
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