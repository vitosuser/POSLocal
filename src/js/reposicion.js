'use strict'

let compraEditando = null
let compraDetalle = null
let compraAplicadaPrevia = false
// renglones de la compra en edicion (manuales o leidos de la factura)
let coFilas = []
let coUid = 0
// factura leida con IA (todas las hojas leidas para esta compra):
// { tokens, archivo_nombre, hojas, cabecera, renglones, filas }
let coLectura = null

function initReposicion () {
  const btnFiltrar = $('#btn-filtrar-compras')
  if (btnFiltrar) btnFiltrar.addEventListener('click', buscarCompras)
  const btnNueva = $('#btn-nueva-compra')
  if (btnNueva) btnNueva.addEventListener('click', () => abrirModalCompra())
  const btnGuardar = $('#btn-guardar-compra')
  if (btnGuardar) btnGuardar.addEventListener('click', guardarCompraForm)
  const btnEditar = $('#btn-editar-compra')
  if (btnEditar) btnEditar.addEventListener('click', () => {
    if (!compraDetalle) return
    const c = compraDetalle
    modalCerrar('modal-detalle-compra')
    abrirModalCompra(c)
  })
  const btnEliminar = $('#btn-eliminar-compra')
  if (btnEliminar) btnEliminar.addEventListener('click', eliminarCompraActual)
  const btnVer = $('#btn-ver-factura')
  if (btnVer) btnVer.addEventListener('click', verFacturaActual)
  const btnAdjuntar = $('#btn-adjuntar-factura')
  if (btnAdjuntar) btnAdjuntar.addEventListener('click', adjuntarFacturaActual)
  const btnLeer = $('#btn-leer-factura')
  if (btnLeer) btnLeer.addEventListener('click', () => leerFacturaIa(false))
  const btnHojas = $('#btn-agregar-hojas')
  if (btnHojas) btnHojas.addEventListener('click', () => leerFacturaIa(true))
  const selProv = $('#co-proveedor')
  if (selProv) selProv.addEventListener('change', recruzarConProveedor)
  const totalFac = $('#co-factura-total')
  if (totalFac) totalFac.addEventListener('input', pintarControlTotal)

  const buscador = $('#co-buscador')
  if (buscador) {
    buscador.addEventListener('input', () => {
      const valor = buscador.value.trim()
      if (!valor) { $('#co-sugerencias').classList.add('oculto'); return }
      mostrarCoSugerencias(buscarProductos(App.productosCache, valor, { limite: 8 }))
    })
    buscador.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return
      e.preventDefault()
      const valor = buscador.value.trim()
      if (!valor) return
      const res = buscarProductos(App.productosCache, valor, { limite: 8 })
      if (res.length) { agregarCoItem(res[0]); buscador.value = ''; $('#co-sugerencias').classList.add('oculto') }
      else toast('No se encontró ningún producto con ese criterio', 'error')
    })
  }

  cargarProveedoresSelect()
  buscarCompras()
}

async function cargarProveedoresSelect () {
  await cargarProveedores()
  const lista = App.proveedoresCache || []
  const filtro = $('#repo-proveedor')
  if (filtro) {
    const actual = filtro.value
    filtro.innerHTML = '<option value="">Todos los proveedores</option>' +
      lista.map(p => `<option value="${p.id}">${esc(p.nombre)}</option>`).join('')
    if (actual) filtro.value = actual
  }
  const sel = $('#co-proveedor')
  if (sel) {
    const actual = sel.value
    sel.innerHTML = lista.length
      ? lista.map(p => `<option value="${p.id}">${esc(p.nombre)}</option>`).join('')
      : '<option value="">(sin proveedores, creá uno en Proveedores)</option>'
    if (actual && lista.some(p => String(p.id) === actual)) sel.value = actual
  }
}

function filtroCompras () {
  const filtro = {
    proveedor_id: ($('#repo-proveedor') || {}).value || undefined,
    desde: ($('#repo-desde') || {}).value || undefined,
    hasta: ($('#repo-hasta') || {}).value || undefined,
    soloSinFactura: !!($('#repo-sin-factura') || {}).checked
  }
  if (!filtro.proveedor_id) delete filtro.proveedor_id
  if (!filtro.desde) delete filtro.desde
  if (!filtro.hasta) delete filtro.hasta
  return filtro
}

async function buscarCompras () {
  const filtro = filtroCompras()
  const r = await window.api.compras.listar(filtro)
  if (!r.ok) { toast(r.error, 'error'); return }
  renderCompras(r.datos || [])
  cargarEstadisticasCompras(filtro)
}

function renderCompras (compras) {
  const body = $('#compras-body')
  const vacio = $('#compras-vacio')
  if (!body) return
  body.innerHTML = ''

  let total = 0
  for (const c of compras) total += c.total
  const res = $('#compras-resumen')
  if (res) {
    const sinFac = compras.filter(c => !c.factura_archivo).length
    res.innerHTML = `
      <div class="hist-rcard"><span>Compras</span><strong>${compras.length}</strong></div>
      <div class="hist-rcard"><span>Total gastado</span><strong>${fmtMoneda(total)}</strong></div>
      <div class="hist-rcard"><span>Promedio por compra</span><strong>${fmtMoneda(compras.length ? Math.round(total / compras.length) : 0)}</strong></div>
      <div class="hist-rcard"><span>Sin factura</span><strong>${sinFac}</strong></div>`
  }

  for (const c of compras) {
    const tr = document.createElement('tr')
    const hojas = (c.archivos || []).length
    const fac = c.factura_archivo
      ? `<span class="estado-chip completada">✓ ${esc(c.factura_numero || c.factura_nombre || 'Factura')}${hojas > 1 ? ` · ${hojas} hojas` : ''}</span>`
      : '<span class="badge ambar">Sin factura</span>'
    const stock = Number(c.stock_aplicado) === 1 ? ' <span class="badge" title="Sumó stock y actualizó costos">Stock ✓</span>' : ''
    tr.innerHTML = `
      <td class="mono">${c.id}</td>
      <td>${esc(String(c.fecha).slice(0, 10))}</td>
      <td>${esc(c.proveedor_nombre || '—')}</td>
      <td class="num">${(c.items || []).length}</td>
      <td class="num"><strong>${fmtMoneda(c.total)}</strong></td>
      <td>${fac}${stock}</td>
      <td class="acciones">
        <button type="button" class="btn btn-small" data-accion="ver">Ver</button>
        <button type="button" class="btn btn-small" data-accion="editar">Editar</button>
        <button type="button" class="btn btn-small btn-danger" data-accion="eliminar" title="Eliminar compra">✕</button>
      </td>`
    tr.querySelector('[data-accion="ver"]').addEventListener('click', () => verCompra(c.id))
    tr.querySelector('[data-accion="editar"]').addEventListener('click', () => editarCompra(c.id))
    tr.querySelector('[data-accion="eliminar"]').addEventListener('click', () => eliminarCompra(c))
    body.appendChild(tr)
  }

  if (vacio) vacio.classList.toggle('oculto', compras.length > 0)
}

// ---------------- estadisticas ----------------

const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

async function cargarEstadisticasCompras (filtro) {
  if (!window.api.compras.estadisticas) return
  const r = await window.api.compras.estadisticas(filtro)
  if (!r.ok) return
  renderEstadisticasCompras(r.datos)
}

function renderEstadisticasCompras (e) {
  const mes = $('#compras-por-mes')
  if (mes) {
    const max = Math.max(1, ...e.porMes.map(m => m.total))
    mes.innerHTML = e.porMes.length
      ? `<div class="rep-chart">${e.porMes.map(m => {
          const [y, mm] = m.mes.split('-')
          return `<div class="rep-col" title="${esc(m.mes)}: ${fmtMoneda(m.total)} (${m.compras} compras)">
            <div class="rep-barra" style="height:${Math.max(2, Math.round((m.total / max) * 100))}%"></div>
            <span>${MESES_CORTOS[Number(mm) - 1] || mm} ${String(y).slice(2)}</span></div>`
        }).join('')}</div>`
      : '<div class="vacio">Sin compras.</div>'
  }
  const prov = $('#compras-por-proveedor')
  if (prov) {
    const max = Math.max(1, ...e.porProveedor.map(p => p.total))
    prov.innerHTML = e.porProveedor.length
      ? e.porProveedor.slice(0, 8).map(p => `
        <div class="rep-fila" title="${p.compras} compras">
          <div class="rep-etq co-etq">${esc(p.nombre)}</div>
          <div class="rep-track"><div class="rep-rell" style="width:${Math.round((p.total / max) * 100)}%"></div></div>
          <div class="rep-val">${fmtMoneda(p.total)}</div>
        </div>`).join('')
      : '<div class="vacio">Sin compras.</div>'
  }
  const aum = $('#compras-aumentos')
  if (aum) {
    aum.innerHTML = e.aumentos.length
      ? `<table class="tabla tabla-compacta"><tbody>${e.aumentos.map(a => `<tr>
          <td>${esc(a.nombre)}<br><span class="muted">${esc(String(a.fecha).slice(0, 10))}</span></td>
          <td class="num">${fmtMoneda(a.antes)} → <strong>${fmtMoneda(a.ahora)}</strong></td>
          <td class="num"><span class="badge rojo">▲ ${a.pct}%</span></td></tr>`).join('')}</tbody></table>`
      : '<div class="vacio">Sin aumentos registrados.</div>'
  }
}

// ---------------- renglones de la compra ----------------

// igual que redondearPrecio del servidor: al peso y despues hacia arriba ($10 / $1)
function redondearPrecioVenta (cents) {
  const paso = cents >= 100000 ? 1000 : 100
  const pesos = Math.round(Number(cents) / 100) * 100
  return Math.max(paso, Math.ceil(pesos / paso) * paso)
}

// diferencia aceptable entre la suma de renglones y el total de la factura:
// redondeos de centavos ($1 por renglon) o 0,2% del total, lo que sea mayor
function difiereDeFactura (suma, totalFactura, renglones) {
  return Math.abs(suma - totalFactura) > Math.max(100 * Math.max(1, renglones), Math.round(totalFactura * 0.002))
}

function aPesos (cents) {
  return String(Math.round(Number(cents) || 0) / 100)
}

function margenDe (p) {
  if (p && Number(p.costo) > 0 && Number(p.precio) > 0) return Number(p.precio) / Number(p.costo)
  const m = Number((App.settings || {}).margen_default)
  return 1 + (Number.isFinite(m) && m >= 0 ? m : 40) / 100
}

function filaManual (p) {
  return {
    uid: ++coUid,
    estado: 'manual',
    producto: p,
    clave: '',
    descripcion: '',
    cantidad: 1,
    costo: aPesos(p.costo),
    precio: aPesos(p.precio),
    precioEditado: false,
    margen: margenDe(p),
    nuevo: null
  }
}

function filaDeLectura (f) {
  const factor = Number(f.unidades_por_bulto) || 1
  const fila = {
    uid: ++coUid,
    estado: f.estado,
    producto: f.producto,
    clave: f.clave,
    descripcion: f.descripcion,
    cantidad_factura: Number(f.cantidad_factura) || 0,
    costo_bulto: Number(f.costo_bulto) || 0,
    factor,
    cantidad: Number(((Number(f.cantidad_factura) || 0) * factor).toFixed(3)),
    costo: aPesos(f.costo_unitario),
    precio: '0',
    precioEditado: false,
    margen: Number(f.margen) || margenDe(f.producto),
    nuevo: f.nuevo ? { ...f.nuevo, codigo_barras: f.nuevo.codigo_barras || '' } : null
  }
  fila.precio = aPesos(precioSugerido(fila))
  return fila
}

// precio que se propone: si el costo no cambio, el precio actual; si cambio o es nuevo, costo x margen
function precioSugerido (fila) {
  const costo = aCentavos(fila.costo)
  const p = fila.producto
  if (p && Number(p.precio) > 0 && Math.abs(costo - Number(p.costo)) <= Math.max(1, Number(p.costo) * 0.005)) {
    return Number(p.precio)
  }
  if (!(costo > 0)) return p ? Number(p.precio) || 0 : 0
  return redondearPrecioVenta(costo * fila.margen)
}

function cambioCosto (fila) {
  const p = fila.producto
  if (!p || !(Number(p.costo) > 0)) return null
  const costo = aCentavos(fila.costo)
  if (Math.abs(costo - Number(p.costo)) <= Math.max(1, Number(p.costo) * 0.005)) return null
  return Math.round(((costo - Number(p.costo)) / Number(p.costo)) * 1000) / 10
}

function agregarCoItem (p) {
  const actual = coFilas.find(f => f.producto && f.producto.codigo_barras === p.codigo_barras && !f.clave)
  if (actual) { actual.cantidad = Number((actual.cantidad + 1).toFixed(3)); renderCoItems(); return }
  coFilas.push(filaManual(p))
  renderCoItems()
}

function mostrarCoSugerencias (lista) {
  const caja = $('#co-sugerencias')
  caja.innerHTML = ''
  if (!lista.length) { caja.classList.add('oculto'); return }
  for (const p of lista) {
    const d = document.createElement('div')
    d.className = 'sug-item'
    d.innerHTML = `<span class="sug-codigo">${esc(p.codigo_barras)}</span>
      <span class="sug-nombre">${esc(p.nombre)}</span>
      <span class="sug-precio">${fmtMoneda(p.costo)}</span>`
    d.addEventListener('click', () => {
      agregarCoItem(p)
      $('#co-buscador').value = ''
      caja.classList.add('oculto')
    })
    caja.appendChild(d)
  }
  caja.classList.remove('oculto')
}

function chipsFila (fila) {
  if (fila.estado === 'nuevo') return '<span class="co-chip nuevo">Nuevo</span>'
  const chips = []
  const pct = cambioCosto(fila)
  if (fila.estado === 'sugerido') chips.push('<span class="co-chip sugerido" title="La IA lo asoció a este producto: verificá que sea el mismo">Verificar</span>')
  if (pct !== null) chips.push(`<span class="co-chip cambio">Costo ${pct > 0 ? '▲' : '▼'} ${Math.abs(pct)}%</span>`)
  if (!chips.length) chips.push('<span class="co-chip ok">OK</span>')
  return chips.join('')
}

function claseFila (fila) {
  if (fila.estado === 'nuevo') return 'fila-nuevo'
  if (fila.estado === 'sugerido') return 'fila-sugerido'
  if (cambioCosto(fila) !== null) return 'fila-cambio'
  return 'fila-ok'
}

function celdaProducto (fila) {
  const desc = fila.descripcion ? `<div class="muted co-desc">Factura: ${esc(fila.descripcion)}</div>` : ''
  const buscar = fila.buscando
    ? `<div class="co-vincular">
         <input type="text" data-campo="buscar" placeholder="Buscá el producto que ya tenés..." autocomplete="off" spellcheck="false">
         <div class="co-vincular-res"></div>
       </div>`
    : ''
  if (fila.nuevo) {
    const n = fila.nuevo
    return `
      <div class="co-nuevo">
        <input type="text" data-campo="nombre" value="${esc(n.nombre)}" placeholder="Nombre del producto" class="co-nuevo-nombre">
        <input type="text" data-campo="codigo" value="${esc(n.codigo_barras)}" placeholder="Código de barras: escaneálo (si no tiene, dejalo vacío)" class="mono">
        <input type="text" data-campo="marca" value="${esc(n.marca)}" placeholder="Marca">
        <input type="text" data-campo="categoria" value="${esc(n.categoria)}" placeholder="Categoría" list="co-categorias">
      </div>
      <div class="co-aviso-codigo"></div>
      ${desc}
      <button type="button" class="btn btn-small btn-flat" data-accion="vincular">Es un producto que ya tengo</button>
      ${buscar}`
  }
  const p = fila.producto
  return `
    <strong>${esc(p.nombre)}</strong> <span class="mono muted">${esc(p.codigo_barras)}</span>
    ${desc}
    ${fila.clave ? `<button type="button" class="btn btn-small btn-flat" data-accion="vincular">Cambiar producto</button>
      <button type="button" class="btn btn-small btn-flat" data-accion="es-nuevo">No es este: es nuevo</button>` : ''}
    ${buscar}`
}

function renderCoItems () {
  const body = $('#co-items-body')
  if (!body) return
  body.innerHTML = ''
  for (const fila of coFilas) {
    const tr = document.createElement('tr')
    tr.className = claseFila(fila)
    const costoCents = aCentavos(fila.costo)
    const linea = Math.round(costoCents * fila.cantidad)
    const p = fila.producto
    const precioCents = aCentavos(fila.precio)
    const precioAntes = p && Number(p.precio) !== precioCents
      ? `<div class="muted co-antes">antes ${fmtMoneda(p.precio)}</div>` : ''
    const costoAntes = p && cambioCosto(fila) !== null
      ? `<div class="muted co-antes">antes ${fmtMoneda(p.costo)}</div>` : ''
    const bulto = fila.clave
      ? `<div class="co-bulto" title="Unidades que trae cada bulto/caja de la factura">
           <span class="muted">${fmtStock(fila.cantidad_factura)} × </span>
           <input type="number" min="1" step="1" data-campo="factor" value="${fila.factor}"> <span class="muted">u.</span></div>`
      : ''
    tr.innerHTML = `
      <td class="co-estado">${chipsFila(fila)}</td>
      <td class="co-producto">${celdaProducto(fila)}</td>
      <td class="num"><input type="number" min="0.001" step="0.001" data-campo="cantidad" value="${fila.cantidad}" style="width:80px">${bulto}</td>
      <td class="num"><input type="number" min="0" step="0.01" data-campo="costo" value="${esc(fila.costo)}" style="width:100px">${costoAntes}</td>
      <td class="num"><input type="number" min="0" step="0.01" data-campo="precio" value="${esc(fila.precio)}" style="width:100px">${precioAntes}</td>
      <td class="num"><strong>${fmtMoneda(linea)}</strong></td>
      <td><button type="button" class="btn btn-flat btn-x" data-accion="quitar" title="Quitar renglón">✕</button></td>`
    conectarFila(tr, fila)
    body.appendChild(tr)
  }
  const total = coFilas.reduce((s, f) => s + Math.round(aCentavos(f.costo) * f.cantidad), 0)
  const t = $('#co-total')
  if (t) t.textContent = fmtMoneda(total)
  pintarControlTotal()
}

function conectarFila (tr, fila) {
  const campo = (n) => tr.querySelector(`[data-campo="${n}"]`)
  const accion = (n) => tr.querySelector(`[data-accion="${n}"]`)

  campo('cantidad').addEventListener('change', (e) => {
    const v = Number(e.target.value)
    if (!(v > 0)) { quitarFila(fila); return }
    fila.cantidad = v
    renderCoItems()
  })
  campo('costo').addEventListener('change', (e) => {
    const v = Number(e.target.value)
    if (!Number.isFinite(v) || v < 0) { e.target.value = fila.costo; return }
    fila.costo = e.target.value
    if (!fila.precioEditado) fila.precio = aPesos(precioSugerido(fila))
    renderCoItems()
  })
  campo('precio').addEventListener('change', (e) => {
    const v = Number(e.target.value)
    if (!Number.isFinite(v) || v < 0) { e.target.value = fila.precio; return }
    fila.precio = e.target.value
    fila.precioEditado = true
    renderCoItems()
  })
  const factor = campo('factor')
  if (factor) {
    factor.addEventListener('change', (e) => {
      const v = Math.round(Number(e.target.value))
      if (!(v >= 1)) { e.target.value = fila.factor; return }
      fila.factor = v
      fila.cantidad = Number((fila.cantidad_factura * v).toFixed(3))
      fila.costo = aPesos(Math.round(fila.costo_bulto / v))
      if (!fila.precioEditado) fila.precio = aPesos(precioSugerido(fila))
      renderCoItems()
    })
  }
  if (fila.nuevo) {
    for (const n of ['nombre', 'marca', 'categoria']) {
      campo(n).addEventListener('input', (e) => { fila.nuevo[n] = e.target.value })
    }
    const cod = campo('codigo')
    cod.addEventListener('input', (e) => { fila.nuevo.codigo_barras = e.target.value.trim(); avisoCodigo(tr, fila) })
    // la lectora "escribe" el codigo y manda Enter: no debe disparar nada mas
    cod.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); campo('marca').focus() } })
    avisoCodigo(tr, fila)
  }
  accion('quitar').addEventListener('click', () => quitarFila(fila))
  const vinc = accion('vincular')
  if (vinc) vinc.addEventListener('click', () => { fila.buscando = !fila.buscando; renderCoItems() })
  const esNuevo = accion('es-nuevo')
  if (esNuevo) {
    esNuevo.addEventListener('click', () => {
      fila.nuevo = { codigo_barras: '', nombre: fila.descripcion, marca: '', categoria: fila.producto ? fila.producto.categoria : '' }
      fila.producto = null
      fila.estado = 'nuevo'
      fila.margen = margenDe(null)
      if (!fila.precioEditado) fila.precio = aPesos(precioSugerido(fila))
      renderCoItems()
    })
  }
  const buscar = campo('buscar')
  if (buscar) {
    const res = tr.querySelector('.co-vincular-res')
    buscar.addEventListener('input', () => {
      const lista = buscar.value.trim() ? buscarProductos(App.productosCache, buscar.value.trim(), { limite: 6 }) : []
      res.innerHTML = ''
      for (const p of lista) {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'sug-item'
        b.innerHTML = `<span class="sug-codigo">${esc(p.codigo_barras)}</span><span class="sug-nombre">${esc(p.nombre)}</span>`
        b.addEventListener('click', () => vincularFila(fila, p))
        res.appendChild(b)
      }
    })
    setTimeout(() => buscar.focus(), 0)
  }
}

function avisoCodigo (tr, fila) {
  const caja = tr.querySelector('.co-aviso-codigo')
  if (!caja) return
  const cod = String(fila.nuevo.codigo_barras || '').trim()
  const existe = cod ? (App.productosCache || []).find(p => p.codigo_barras === cod) : null
  if (!existe) { caja.innerHTML = ''; return }
  caja.innerHTML = `<span class="badge ambar">Ese código ya es "${esc(existe.nombre)}"</span>
    <button type="button" class="btn btn-small">Usar ese producto</button>`
  caja.querySelector('button').addEventListener('click', () => vincularFila(fila, existe))
}

function vincularFila (fila, p) {
  fila.producto = p
  fila.nuevo = null
  fila.estado = fila.clave ? 'vinculado' : 'manual'
  fila.buscando = false
  fila.margen = margenDe(p)
  if (!fila.precioEditado) fila.precio = aPesos(precioSugerido(fila))
  renderCoItems()
}

function quitarFila (fila) {
  coFilas = coFilas.filter(f => f !== fila)
  renderCoItems()
}

function pintarControlTotal () {
  const caja = $('#co-control-total')
  if (!caja) return
  const suma = coFilas.reduce((s, f) => s + Math.round(aCentavos(f.costo) * f.cantidad), 0)
  const totalFac = aCentavos(($('#co-factura-total') || {}).value || 0)
  if (!(totalFac > 0) || !coFilas.length) { caja.innerHTML = ''; return }
  const dif = suma - totalFac
  caja.innerHTML = !difiereDeFactura(suma, totalFac, coFilas.length)
    ? `<span class="estado-chip completada">✓ Coincide con el total de la factura (${fmtMoneda(totalFac)})</span>`
    : `<span class="badge ambar">La suma de los renglones difiere en ${fmtMoneda(Math.abs(dif))} del total de la factura (${fmtMoneda(totalFac)})</span>
       <br>Revisá cantidades y costos. Puede deberse a percepciones, fletes o descuentos generales.`
}

function actualizarDatalistCategorias () {
  const dl = $('#co-categorias')
  if (!dl) return
  const cats = [...new Set((App.productosCache || []).map(p => p.categoria).filter(Boolean))].sort()
  dl.innerHTML = cats.map(c => `<option value="${esc(c)}"></option>`).join('')
}

// ---------------- lectura con IA ----------------

function proveedorParecido (nombreFactura) {
  const n = normalizarBusqueda(nombreFactura || '')
  if (!n) return null
  const palabras = n.split(' ').filter(w => w.length > 2 && !['sa', 'srl', 'sas', 'sociedad', 'anonima', 'distribuidora'].includes(w))
  let mejor = null
  let mejorPuntaje = 0
  for (const p of App.proveedoresCache || []) {
    const np = normalizarBusqueda(p.nombre)
    if (!np) continue
    if (n.includes(np) || np.includes(n)) return p
    const puntaje = palabras.filter(w => np.includes(w)).length
    if (puntaje > mejorPuntaje) { mejor = p; mejorPuntaje = puntaje }
  }
  return mejorPuntaje > 0 ? mejor : null
}

// agregar = true suma las hojas nuevas a lo ya leido; si no, reemplaza la lectura anterior
async function leerFacturaIa (agregar) {
  if ((App.settings || {}).ia_api_key_configurada !== '1') {
    const ir = await confirmar('Todavía no cargaste la clave de API de Claude. ¿Ir a Configuración para cargarla?')
    if (ir) { modalCerrar('modal-compra'); mostrarSeccion('configuracion'); setTimeout(() => { const c = $('#ia-clave'); if (c) c.focus() }, 50) }
    return
  }
  const sumar = !!(agregar && coLectura)
  const btn = $('#btn-leer-factura')
  const btnHojas = $('#btn-agregar-hojas')
  const estado = $('#co-ia-estado')
  btn.disabled = true
  if (btnHojas) btnHojas.disabled = true
  estado.innerHTML = '⏳ Leyendo la factura… puede tardar unos segundos (más si son varias hojas).'
  let r
  try {
    r = await window.api.compras.leerFactura({ proveedor_id: Number(($('#co-proveedor') || {}).value) || null })
  } finally {
    btn.disabled = false
    if (btnHojas) btnHojas.disabled = false
  }
  if (!r.ok) {
    estado.innerHTML = `<span class="badge rojo">No se pudo leer</span> ${esc(r.error)}`
    toast(r.error, 'error')
    return
  }
  if (r.datos.cancelado) { if (!coLectura) estado.textContent = 'Elegí las fotos o el PDF de la factura.'; else pintarEstadoLectura(); return }
  const leida = r.datos
  const cab = leida.cabecera
  const hojasLeidas = Number(leida.hojas) || 1

  if (sumar) {
    // hojas que faltaban: se suman renglones y el total pasa a ser la suma si la factura nueva trae el suyo
    coLectura.tokens.push(leida.token)
    coLectura.hojas += hojasLeidas
    coLectura.archivo_nombre += ', ' + leida.archivo_nombre
    coLectura.renglones = coLectura.renglones.concat(leida.renglones)
    coLectura.filas = coLectura.filas.concat(leida.filas)
    coFilas = coFilas.concat(leida.filas.map(filaDeLectura))
    if (!coLectura.cabecera.proveedor && cab.proveedor) coLectura.cabecera.proveedor = cab.proveedor
    if (cab.observaciones) coLectura.cabecera.observaciones = [coLectura.cabecera.observaciones, cab.observaciones].filter(Boolean).join(' · ')
    if (cab.numero && !$('#co-factura-numero').value) $('#co-factura-numero').value = cab.numero
    if (cab.total > 0) {
      const mismoNumero = cab.numero && cab.numero === coLectura.cabecera.numero
      // misma factura: el total de la ultima hoja es el final; otra factura del pedido: se suma
      const total = mismoNumero ? cab.total : aCentavos($('#co-factura-total').value || 0) + cab.total
      $('#co-factura-total').value = aPesos(total)
    }
  } else {
    coLectura = { ...leida, tokens: [leida.token], hojas: hojasLeidas }
    delete coLectura.token
    if (/^\d{4}-\d{2}-\d{2}$/.test(cab.fecha || '')) $('#co-fecha').value = cab.fecha
    if (cab.numero) $('#co-factura-numero').value = cab.numero
    if (cab.total > 0) $('#co-factura-total').value = aPesos(cab.total)
    // reemplaza lo leido de una factura anterior; conserva lo cargado a mano
    coFilas = coFilas.filter(f => !f.clave).concat(leida.filas.map(filaDeLectura))
  }
  pintarEstadoLectura(sumar ? leida.filas.length : null)

  // proveedor: si la factura es de uno conocido se elige solo; si no, se ofrece crearlo
  const prov = proveedorParecido(coLectura.cabecera.proveedor)
  const sel = $('#co-proveedor')
  if (prov && String(prov.id) !== sel.value) {
    sel.value = String(prov.id)
    await recruzarConProveedor()
  }
  pintarInfoFactura(prov)
  renderCoItems()
}

function pintarEstadoLectura (agregados) {
  const estado = $('#co-ia-estado')
  const btnHojas = $('#btn-agregar-hojas')
  if (btnHojas) btnHojas.classList.toggle('oculto', !coLectura)
  if (!coLectura || !estado) return
  const filas = coLectura.filas
  const nuevos = filas.filter(f => f.estado === 'nuevo').length
  const hojas = coLectura.hojas > 1 ? ` (${coLectura.hojas} hojas)` : ''
  estado.innerHTML = `✓ <strong>${esc(coLectura.archivo_nombre)}</strong>${hojas}: ${filas.length} renglones` +
    (agregados !== null && agregados !== undefined ? ` (se sumaron ${agregados})` : '') +
    (nuevos ? `, ${nuevos} producto${nuevos > 1 ? 's' : ''} nuevo${nuevos > 1 ? 's' : ''}` : '') +
    '. Revisá cada renglón antes de guardar. ¿Faltó una hoja? Tocá “+ Agregar hojas”.'
}

function pintarInfoFactura (prov) {
  const box = $('#co-factura-info')
  if (!box || !coLectura) return
  const cab = coLectura.cabecera
  const partes = [
    `Proveedor en la factura: <strong>${esc(cab.proveedor || '—')}</strong>`,
    cab.tipo ? `Factura ${esc(cab.tipo)}` : '',
    cab.precios_incluyen_iva ? 'precios con IVA' : 'precios sin IVA: se les sumó el IVA al costo'
  ].filter(Boolean)
  box.innerHTML = partes.join(' · ') +
    (!prov && cab.proveedor ? ' <button type="button" class="btn btn-small" id="btn-crear-prov-factura">Crear este proveedor</button>' : '') +
    (cab.observaciones ? `<br><span class="badge ambar">Para revisar</span> ${esc(cab.observaciones)}` : '')
  box.classList.remove('oculto')
  const btn = $('#btn-crear-prov-factura')
  if (btn) btn.addEventListener('click', crearProveedorDeFactura)
}

async function crearProveedorDeFactura () {
  if (!coLectura) return
  const r = await window.api.proveedores.guardar({ nombre: coLectura.cabecera.proveedor })
  if (!r.ok) { toast(r.error, 'error'); return }
  await cargarProveedoresSelect()
  $('#co-proveedor').value = String(r.datos.id)
  pintarInfoFactura(r.datos)
  toast(`Proveedor "${r.datos.nombre}" creado ✓`)
}

// los vinculos son por proveedor: al cambiarlo se vuelven a cruzar los renglones de la factura
async function recruzarConProveedor () {
  if (!coLectura || !window.api.compras.recruzar) return
  const r = await window.api.compras.recruzar({
    proveedor_id: Number($('#co-proveedor').value) || null,
    renglones: coLectura.renglones
  })
  if (!r.ok) return
  coLectura.filas = r.datos
  coFilas = coFilas.filter(f => !f.clave).concat(r.datos.map(filaDeLectura))
  renderCoItems()
}

// ---------------- alta / edicion de la compra ----------------

async function abrirModalCompra (compra) {
  await cargarProveedoresSelect()
  actualizarDatalistCategorias()
  compraEditando = compra ? compra.id : null
  compraAplicadaPrevia = !!(compra && Number(compra.stock_aplicado) === 1)
  coLectura = null
  $('#compra-modal-titulo').textContent = compra ? `Editar compra N° ${compra.id}` : 'Nueva compra'
  coFilas = []
  const info = $('#co-factura-info')
  if (info) { info.classList.add('oculto'); info.innerHTML = '' }
  const btnHojas = $('#btn-agregar-hojas')
  if (btnHojas) btnHojas.classList.add('oculto')
  const hojasPrevias = compra ? (compra.archivos || []).length : 0
  $('#co-ia-estado').textContent = hojasPrevias
    ? `Esta compra ya tiene ${hojasPrevias} hoja${hojasPrevias > 1 ? 's' : ''} de factura guardada${hojasPrevias > 1 ? 's' : ''}. Si leés más hojas, se agregan.`
    : 'Elegí las fotos o el PDF de la factura (si son varias hojas, marcalas todas juntas): los productos se cargan solos y las hojas quedan guardadas con la compra.'
  if (compra) {
    $('#co-proveedor').value = String(compra.proveedor_id)
    $('#co-fecha').value = String(compra.fecha).slice(0, 10)
    $('#co-nota').value = compra.nota || ''
    $('#co-factura-numero').value = compra.factura_numero || ''
    $('#co-factura-total').value = Number(compra.factura_total) > 0 ? aPesos(compra.factura_total) : ''
    // compras viejas (solo registro) se editan sin tocar stock salvo que se marque
    $('#co-aplicar').checked = compraAplicadaPrevia
    for (const it of compra.items || []) {
      const p = App.productosCache.find(x => x.codigo_barras === it.codigo_barras) ||
        { codigo_barras: it.codigo_barras, nombre: it.nombre, costo: it.costo_unitario, precio: 0 }
      const f = filaManual(p)
      f.cantidad = it.cantidad
      f.costo = aPesos(it.costo_unitario)
      coFilas.push(f)
    }
  } else {
    $('#co-fecha').value = hoyLocal()
    $('#co-nota').value = ''
    $('#co-factura-numero').value = ''
    $('#co-factura-total').value = ''
    $('#co-aplicar').checked = true
    const filtroProv = ($('#repo-proveedor') || {}).value
    if (filtroProv) $('#co-proveedor').value = filtroProv
  }
  $('#co-buscador').value = ''
  $('#co-sugerencias').classList.add('oculto')
  renderCoItems()
  modalAbrir('modal-compra')
  setTimeout(() => $('#co-buscador').focus(), 30)
}

function itemsParaGuardar () {
  const items = []
  for (const f of coFilas) {
    const costo = aCentavos(f.costo)
    const precio = aCentavos(f.precio)
    const it = { cantidad: f.cantidad, costo_unitario: costo }
    if (f.nuevo) {
      const nombre = String(f.nuevo.nombre || '').trim()
      if (!nombre) throw new Error('Falta el nombre de un producto nuevo')
      if (!(precio > 0)) throw new Error(`Poné el precio de venta de "${nombre}"`)
      it.codigo = String(f.nuevo.codigo_barras || '').trim()
      it.nuevo = { nombre, marca: String(f.nuevo.marca || '').trim(), categoria: String(f.nuevo.categoria || '').trim(), precio }
    } else {
      it.codigo = f.producto.codigo_barras
      if (precio > 0 && precio !== Number(f.producto.precio)) it.precio_nuevo = precio
    }
    if (f.clave) it.vinculo = { clave: f.clave, descripcion: f.descripcion, unidades_por_bulto: f.factor || 1 }
    items.push(it)
  }
  return items
}

async function guardarCompraForm () {
  if (!coFilas.length) return toast('Agregá al menos un producto', 'error')
  const proveedorId = Number(($('#co-proveedor') || {}).value)
  if (!(proveedorId > 0)) return toast('Seleccioná un proveedor', 'error')
  let items
  try { items = itemsParaGuardar() } catch (e) { return toast(e.message, 'error') }
  const aplicar = !!($('#co-aplicar') || {}).checked
  const datos = {
    proveedor_id: proveedorId,
    fecha: $('#co-fecha').value || undefined,
    nota: $('#co-nota').value.trim(),
    factura_numero: $('#co-factura-numero').value.trim(),
    factura_total: aCentavos($('#co-factura-total').value || 0),
    aplicar_stock: aplicar,
    items
  }
  if (coLectura && coLectura.tokens && coLectura.tokens.length) datos.factura_tokens = coLectura.tokens.slice()
  if (compraEditando !== null) datos.id = compraEditando
  const r = await window.api.compras.guardar(datos)
  if (!r.ok) { toast(r.error, 'error'); return }
  compraEditando = null
  coLectura = null
  modalCerrar('modal-compra')
  const nuevos = items.filter(i => i.nuevo).length
  toast(`Compra N° ${r.datos.id} guardada ✓` +
    (aplicar ? ' · stock y costos actualizados' : '') +
    (nuevos ? ` · ${nuevos} producto${nuevos > 1 ? 's' : ''} nuevo${nuevos > 1 ? 's' : ''}` : ''))
  if (r.datos.aviso_factura) toast(`La compra se guardó, pero la factura no: ${r.datos.aviso_factura}`, 'error')
  if (aplicar || nuevos) await cargarProductos()
  buscarCompras()
}

// ---------------- detalle ----------------

async function verCompra (id) {
  const r = await window.api.compras.obtener(id)
  if (!r.ok) return toast(r.error, 'error')
  if (!r.datos) return toast('Compra no encontrada', 'error')
  const c = r.datos
  compraDetalle = c
  $('#dc-titulo').textContent = `Compra N° ${c.id}`
  const difFactura = Number(c.factura_total) > 0 && difiereDeFactura(c.total, Number(c.factura_total), c.items.length)
    ? ` <span class="badge ambar">difiere del total de la factura (${fmtMoneda(c.factura_total)})</span>` : ''
  $('#dc-info').innerHTML = `
    <strong>${esc(String(c.fecha).slice(0, 10))}</strong> · Proveedor: <strong>${esc(c.proveedor_nombre || '—')}</strong>
    ${c.factura_numero ? ` · Factura N° <strong>${esc(c.factura_numero)}</strong>` : ''}<br>
    Ítems: ${c.items.length} · <strong>Total: ${fmtMoneda(c.total)}</strong>${difFactura}
    <br>${Number(c.stock_aplicado) === 1 ? '<span class="estado-chip completada">✓ Sumó stock y actualizó costos</span>' : 'Solo registro: no modificó stock ni costos'}
    ${c.nota ? `<br>Nota: ${esc(c.nota)}` : ''}`
  $('#dc-body').innerHTML = c.items.map(it => {
    const antes = Number(it.costo_anterior)
    const pct = antes > 0 ? Math.round(((it.costo_unitario - antes) / antes) * 1000) / 10 : null
    const variacion = pct === null || pct === 0
      ? '<span class="muted">—</span>'
      : `<span class="badge ${pct > 0 ? 'rojo' : ''}" title="Antes ${fmtMoneda(antes)}">${pct > 0 ? '▲' : '▼'} ${Math.abs(pct)}%</span>`
    return `<tr>
    <td>${esc(it.nombre)} <span class="mono muted">${esc(it.codigo_barras)}</span></td>
    <td class="num">${fmtStock(it.cantidad)}</td>
    <td class="num">${fmtMoneda(it.costo_unitario)}</td>
    <td class="num">${variacion}</td>
    <td class="num"><strong>${fmtMoneda(it.total_linea)}</strong></td>
  </tr>`
  }).join('')
  pintarFacturaDetalle(c)
  modalAbrir('modal-detalle-compra')
}

function pintarFacturaDetalle (c) {
  const box = $('#dc-factura')
  const btnVer = $('#btn-ver-factura')
  const hojas = c.archivos || []
  if (hojas.length) {
    box.innerHTML = `Factura: <strong>${hojas.length} hoja${hojas.length > 1 ? 's' : ''}</strong>
      <ul class="dc-hojas">${hojas.map((a, i) => `<li data-id="${a.id}">
        <span class="nombre" title="${esc(a.archivo)}">${i + 1}. ${esc(a.nombre || 'hoja')}</span>
        <button type="button" class="btn btn-small" data-accion="ver-hoja">Ver</button>
        <button type="button" class="btn btn-small btn-flat" data-accion="quitar-hoja" title="Quitar esta hoja">Quitar</button>
      </li>`).join('')}</ul>`
    box.querySelectorAll('li').forEach(li => {
      const id = Number(li.dataset.id)
      li.querySelector('[data-accion="ver-hoja"]').addEventListener('click', () => verHoja(id))
      li.querySelector('[data-accion="quitar-hoja"]').addEventListener('click', () => quitarHoja(id))
    })
    if (btnVer) btnVer.classList.toggle('oculto', hojas.length > 1)
    if (btnVer) btnVer.disabled = false
  } else {
    box.innerHTML = '<span class="badge ambar">Sin factura</span> Todavía no se adjuntó la factura de esta compra.'
    if (btnVer) { btnVer.disabled = true; btnVer.classList.remove('oculto') }
  }
}

async function verHoja (archivoId) {
  const r = await window.api.compras.verArchivo(archivoId)
  if (!r.ok) toast(r.error, 'error')
}

async function quitarHoja (archivoId) {
  if (!compraDetalle) return
  if (!await confirmar('¿Quitar esta hoja de la factura? Se borra la copia guardada (la compra y su stock no cambian).', { peligro: true })) return
  const r = await window.api.compras.quitarArchivo(archivoId)
  if (!r.ok) { toast(r.error, 'error'); return }
  compraDetalle = r.datos
  pintarFacturaDetalle(compraDetalle)
  toast('Hoja quitada')
  buscarCompras()
}

async function adjuntarFacturaActual () {
  if (!compraDetalle) return
  const r = await window.api.compras.adjuntarFactura(compraDetalle.id)
  if (!r.ok) { toast(r.error, 'error'); return }
  if (r.datos && r.datos.cancelado) return
  compraDetalle = { ...compraDetalle, ...r.datos }
  pintarFacturaDetalle(compraDetalle)
  toast('Hojas de factura agregadas ✓')
  buscarCompras()
}

async function verFacturaActual () {
  if (!compraDetalle) return
  const r = await window.api.compras.verFactura(compraDetalle.id)
  if (!r.ok) { toast(r.error, 'error'); return }
}

async function editarCompra (id) {
  const r = await window.api.compras.obtener(id)
  if (!r.ok) return toast(r.error, 'error')
  if (!r.datos) return toast('Compra no encontrada', 'error')
  abrirModalCompra(r.datos)
}

async function eliminarCompra (c) {
  const aplicada = Number(c.stock_aplicado) === 1
  const hojas = (c.archivos || []).length
  const msg = `¿Eliminar la compra N° ${c.id}${c.proveedor_nombre ? ` de ${c.proveedor_nombre}` : ''} por ${fmtMoneda(c.total)}?` +
    (hojas ? ` Se borra${hojas > 1 ? 'n' : ''} también su${hojas > 1 ? 's' : ''} ${hojas > 1 ? hojas + ' hojas' : 'hoja'} de factura.` : '') +
    (aplicada ? ' El stock que sumó se va a descontar.' : '')
  if (!await confirmar(msg, { peligro: true })) return false
  const r = await window.api.compras.eliminar(c.id)
  if (!r.ok) { toast(r.error, 'error'); return false }
  toast(`Compra N° ${c.id} eliminada`)
  if (aplicada) await cargarProductos()
  buscarCompras()
  return true
}

async function eliminarCompraActual () {
  if (!compraDetalle) return
  if (await eliminarCompra(compraDetalle)) modalCerrar('modal-detalle-compra')
}
