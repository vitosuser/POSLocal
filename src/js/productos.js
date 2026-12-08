'use strict'

let productosFiltro = ''
let productosCategoria = ''
let categoriasFirma = ''
let productoEditando = null // codigo_barras original mientras se edita

function initProductos () {
  $('#btn-nuevo-producto').addEventListener('click', () => abrirModalProducto())
  $('#btn-guardar-producto').addEventListener('click', guardarProductoForm)
  $('#btn-categorias').addEventListener('click', abrirCategorias)
  $('#btn-busquedas').addEventListener('click', abrirBusquedas)
  // un producto suelto normalmente no lleva stock (se puede volver a marcar)
  $('#p-por-peso').addEventListener('change', (e) => {
    if (e.target.checked) $('#p-controla-stock').checked = false
  })
  let buscarTimer = null
  $('#buscar-productos').addEventListener('input', (e) => {
    clearTimeout(buscarTimer)
    buscarTimer = setTimeout(() => {
      productosFiltro = e.target.value.trim()
      renderProductos()
    }, 25)
  })
  const filtroCategoria = $('#filtro-categoria-productos')
  if (filtroCategoria) {
    filtroCategoria.addEventListener('change', (e) => {
      productosCategoria = e.target.value
      renderProductos()
    })
  }
  $('#p-codigo').addEventListener('keydown', (e) => {
    // Enter en codigo salta a nombre (scan rápido de producto nuevo)
    if (e.key === 'Enter') { e.preventDefault(); $('#p-nombre').focus() }
  })
  poblarCategoriasProductos()
  renderProductos()
}

function poblarCategoriasProductos () {
  const select = $('#filtro-categoria-productos')
  if (!select) return
  const categorias = [...new Set(App.productosCache.map(p => p.categoria).filter(Boolean))]
    .sort((a, b) => String(a).localeCompare(String(b), 'es', { sensitivity: 'base' }))
  const firma = categorias.join('|')
  if (firma !== categoriasFirma) {
    categoriasFirma = firma
    select.innerHTML = '<option value="">Todas las categorías</option>' +
      categorias.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')
  }
  if (productosCategoria && !categorias.includes(productosCategoria)) {
    productosCategoria = ''
  }
  select.value = productosCategoria
}

function abrirModalProducto (codigoPrecargado = '') {
  const categorias = [...new Set(App.productosCache.map(p => p.categoria).filter(Boolean))].sort()
  $('#lista-categorias').innerHTML = categorias.map(c => `<option value="${esc(c)}">`).join('')
  const marcas = [...new Set(App.productosCache.map(p => p.marca).filter(Boolean))].sort()
  $('#lista-marcas').innerHTML = marcas.map(c => `<option value="${esc(c)}">`).join('')

  const modal = $('#modal-producto')
  productoEditando = null
  if (codigoPrecargado) {
    $('#p-codigo').value = codigoPrecargado
    $('#modal-producto-titulo').textContent = 'Nuevo producto'
    // si ya existe, editar
    const p = App.productosCache.find(x => x.codigo_barras === codigoPrecargado)
    if (p) return editarProducto(p)
    $('#p-nombre').value = ''
  } else {
    $('#p-codigo').value = ''
    $('#modal-producto-titulo').textContent = 'Nuevo producto'
  }
  $('#p-nombre').value = ''
  $('#p-categoria').value = ''
  $('#p-marca').value = ''
  $('#p-stock').value = ''
  delete $('#p-stock').dataset.original
  $('#p-stock-minimo').value = ''
  $('#p-precio').value = ''
  $('#p-costo').value = ''
  $('#p-activo').value = '1'
  $('#p-por-peso').checked = false
  $('#p-controla-stock').checked = true
  modal.classList.remove('oculto')
  setTimeout(() => $('#p-codigo').focus(), 30)
}

function editarProducto (p) {
  productoEditando = p.codigo_barras
  $('#modal-producto-titulo').textContent = `Editar: ${p.nombre}`
  $('#p-codigo').value = p.codigo_barras
  $('#p-nombre').value = p.nombre
  $('#p-categoria').value = p.categoria || ''
  $('#p-marca').value = p.marca || ''
  $('#p-stock').value = p.stock
  $('#p-stock').dataset.original = String(p.stock)
  $('#p-stock-minimo').value = p.stock_minimo
  $('#p-precio').value = p.precio / 100
  $('#p-costo').value = p.costo / 100
  $('#p-activo').value = p.activo ? '1' : '0'
  $('#p-por-peso').checked = !!p.por_peso
  $('#p-controla-stock').checked = controlaStock(p)
  $('#modal-producto').classList.remove('oculto')
  setTimeout(() => $('#p-nombre').select(), 30)
}

async function guardarProductoForm () {
  const stockInput = $('#p-stock')
  const stockCambiado = !productoEditando || stockInput.value !== stockInput.dataset.original
  const datos = {
    codigo_barras: $('#p-codigo').value.trim(),
    nombre: $('#p-nombre').value.trim(),
    categoria: $('#p-categoria').value.trim(),
    marca: $('#p-marca').value.trim(),
    stock: stockCambiado ? stockInput.value : undefined,
    stock_minimo: $('#p-stock-minimo').value,
    precio: aCentavos($('#p-precio').value),
    costo: aCentavos($('#p-costo').value),
    activo: $('#p-activo').value === '1',
    por_peso: $('#p-por-peso').checked,
    controla_stock: $('#p-controla-stock').checked
  }
  if (productoEditando) datos.codigo_original = productoEditando
  if (!datos.codigo_barras) return toast('El código de barras es obligatorio', 'error')
  if (!datos.nombre) return toast('El nombre es obligatorio', 'error')

  const r = await window.api.productos.guardar(datos)
  if (!r.ok) { toast(r.error, 'error'); return }
  const codigoViejo = productoEditando
  productoEditando = null
  // si se renombro un producto que esta en alguna pestana, actualizar su clave
  if (codigoViejo && codigoViejo !== datos.codigo_barras && typeof Venta !== 'undefined') {
    const tabs = Venta.pestanas && Venta.pestanas.length ? Venta.pestanas : [{ carrito: Venta.carrito }]
    let toco = false
    for (const tab of tabs) {
      if (!tab.carrito.has(codigoViejo)) continue
      const item = tab.carrito.get(codigoViejo)
      tab.carrito.delete(codigoViejo)
      item.producto = r.datos
      tab.carrito.set(datos.codigo_barras, item)
      toco = true
    }
    if (toco && typeof renderCarrito === 'function') renderCarrito()
  }
  modalCerrar('modal-producto')
  toast('Producto guardado ✓')
  await cargarProductos()
  renderProductos()
  $('#buscador-venta').focus()
}

// ---------- edicion de categorias ----------

function categoriasConConteo () {
  const mapa = new Map()
  for (const p of App.productosCache) {
    if (!p.categoria) continue
    mapa.set(p.categoria, (mapa.get(p.categoria) || 0) + 1)
  }
  return [...mapa.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'es', { sensitivity: 'base' }))
}

function abrirCategorias () {
  renderCategorias()
  modalAbrir('modal-categorias')
}

function renderCategorias () {
  const cont = $('#categorias-lista')
  const lista = categoriasConConteo()
  cont.innerHTML = lista.length ? '' : '<div class="vacio">Todavía no hay categorías: se crean al cargar productos.</div>'
  for (const [nombre, n] of lista) {
    const fila = document.createElement('div')
    fila.className = 'categoria-fila'
    fila.innerHTML = `<input type="text" value="${esc(nombre)}" maxlength="60" autocomplete="off">
      <span class="muted">${n} prod.</span>
      <button type="button" class="btn btn-small btn-primary">Guardar</button>`
    const input = fila.querySelector('input')
    const guardar = async () => {
      const nuevo = input.value.trim()
      if (nuevo === nombre) return toast('Sin cambios')
      if (!nuevo && !await confirmar(`¿Dejar sin categoría a los ${n} productos de "${nombre}"?`, { aceptar: 'Quitar categoría', peligro: true })) return
      const r = await window.api.productos.renombrarCategoria(nombre, nuevo)
      if (!r.ok) { toast(r.error, 'error'); return }
      toast(`Categoría actualizada (${r.datos.actualizados} productos) ✓`)
      await cargarProductos()
      renderProductos()
      renderCategorias()
    }
    fila.querySelector('button').addEventListener('click', guardar)
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); guardar() } })
    cont.appendChild(fila)
  }
}

async function eliminarProducto (p) {
  if (!await confirmar(`¿Eliminar "${p.nombre}"? Los historiales de ventas se conservan.`, { peligro: true })) return
  const r = await window.api.productos.eliminar(p.codigo_barras)
  if (!r.ok) { toast(r.error, 'error'); return }
  toast('Producto eliminado')
  await cargarProductos()
  renderProductos()
}

function renderProductos () {
  const body = $('#productos-body')
  const vacio = $('#productos-vacio')
  body.innerHTML = ''
  poblarCategoriasProductos()
  const categoria = normalizarBusqueda(productosCategoria)
  const lista = buscarProductos(App.productosCache, productosFiltro)
    .filter(p => !categoria || normalizarBusqueda(p.categoria) === categoria)

  for (const p of lista) {
    const tr = document.createElement('tr')
    const lleva = controlaStock(p)
    const stockBajo = lleva && p.activo && p.stock <= p.stock_minimo && p.stock > 0
    const sinStock = lleva && p.activo && p.stock <= 0
    const chip = !p.activo
      ? '<span class="estado-chip anulada">Inactivo</span>'
      : sinStock
        ? '<span class="badge rojo">Sin stock</span>'
        : stockBajo
          ? '<span class="badge ambar">Bajo</span>'
          : '<span class="estado-chip completada">Activo</span>'
    tr.innerHTML = `
      <td class="mono">${esc(p.codigo_barras)}</td>
      <td><strong>${esc(p.nombre)}</strong>${p.por_peso ? ' <span class="badge peso-badge">por kg</span>' : ''}</td>
      <td>${esc(p.marca || '—')}</td>
      <td>${esc(p.categoria || '—')}</td>
      <td class="num">${fmtMoneda(p.precio)}${p.por_peso ? '<small>/kg</small>' : ''}</td>
      <td class="num">${fmtMoneda(p.costo)}</td>
      <td class="num">${lleva ? fmtCantidad(p, p.stock) : '<span class="muted">—</span>'}</td>
      <td class="num">${lleva ? fmtCantidad(p, p.stock_minimo) : '<span class="muted">—</span>'}</td>
      <td>${chip}</td>
      <td class="acciones">
        <button type="button" class="btn btn-small" data-accion="editar">Editar</button>
        <button type="button" class="btn btn-small btn-danger-ghost" data-accion="borrar">✕</button>
      </td>`
    tr.querySelector('[data-accion="editar"]').addEventListener('click', () => editarProducto(p))
    tr.querySelector('[data-accion="borrar"]').addEventListener('click', () => eliminarProducto(p))
    body.appendChild(tr)
  }

  vacio.classList.toggle('oculto', lista.length > 0)
}
// ---------- busquedas sin resultado ----------

async function abrirBusquedas () {
  modalAbrir('modal-busquedas')
  await renderBusquedas()
}

async function renderBusquedas () {
  const cont = $('#busquedas-lista')
  const r = await window.api.busquedas.listar()
  const lista = r.ok ? r.datos : []
  cont.innerHTML = lista.length ? '' : '<div class="vacio">Todavía no hay búsquedas sin resultado.</div>'
  for (const b of lista) {
    const fila = document.createElement('div')
    fila.className = 'busqueda-fila'
    fila.innerHTML = `<span class="texto">${esc(b.texto)}</span>
      <span class="muted">${b.veces} ${b.veces === 1 ? 'vez' : 'veces'}</span>
      <button type="button" class="btn btn-small btn-primary" data-acc="cargar">Cargar producto</button>
      <button type="button" class="btn btn-small" data-acc="descartar">Descartar</button>`
    fila.querySelector('[data-acc="cargar"]').addEventListener('click', () => {
      modalCerrar('modal-busquedas')
      abrirModalProducto()
      $('#p-nombre').value = b.texto
    })
    fila.querySelector('[data-acc="descartar"]').addEventListener('click', async () => {
      await window.api.busquedas.eliminar(b.texto)
      renderBusquedas()
    })
    cont.appendChild(fila)
  }
}
