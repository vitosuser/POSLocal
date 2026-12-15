'use strict'

const $ = (sel, el) => (el || document).querySelector(sel)
const $$ = (sel, el) => Array.from((el || document).querySelectorAll(sel))

const App = {
  settings: {},
  productosCache: [],
  productosPorCodigo: new Map(),
  deudoresCache: [],
  proveedoresCache: [],
  atajos: {},
  seccionActual: 'venta'
}

function hoyLocal () {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function aCentavos (v) {
  const n = Number(v)
  if (!Number.isFinite(n) || n < 0) return 0
  return Math.round(n * 100)
}

function fmtMoneda (centavos) {
  const n = (Number(centavos) || 0) / 100
  const texto = n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${App.settings.simbolo_moneda || '$'} ${texto}`
}

function fmtStock (n) {
  if (Number.isInteger(n)) return String(n)
  return String(Math.round(n * 1000) / 1000)
}

// false si el producto no lleva control de stock (sueltos, servicios)
function controlaStock (p) {
  return !(p && (p.controla_stock === 0 || p.controla_stock === false))
}

// cantidad con unidad: "2,5 kg" para productos por peso, "3" para el resto
function fmtCantidad (producto, n) {
  const v = Math.round((Number(n) || 0) * 1000) / 1000
  if (producto && producto.por_peso) {
    return `${v.toLocaleString('es-AR', { maximumFractionDigits: 3 })} kg`
  }
  return fmtStock(v)
}

function esc (s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

// ---------- busqueda de texto ----------
// Normaliza mayusculas, acentos y signos: "Piñón Ácido" -> "pinon acido".
function normalizarBusqueda (texto) {
  return String(texto == null ? '' : texto)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

// Distancia de edicion simple, para tolerar errores de tipeo.
function distanciaEdicion (a, b) {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let anterior = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const actual = [i]
    for (let j = 1; j <= b.length; j++) {
      actual[j] = Math.min(
        anterior[j] + 1,
        actual[j - 1] + 1,
        anterior[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      )
    }
    anterior = actual
  }
  return anterior[b.length]
}

function puntajeToken (token, campo, palabras) {
  if (!campo) return 0
  if (campo === token) return 60
  const partes = palabras || campo.split(' ')
  if (partes.includes(token)) return 55
  if (campo.startsWith(token)) return 50
  if (partes.some(p => p.startsWith(token))) return 44
  if (campo.includes(token)) return 34
  if (token.length >= 3) {
    const max = token.length >= 8 ? 2 : 1
    for (const palabra of partes) {
      if (Math.abs(palabra.length - token.length) > max) continue
      if (distanciaEdicion(token, palabra) <= max) return 20
    }
  }
  return 0
}

// Forma "de oido": "vaca" y "baca", "jabon" y "jabón", "queso" y "keso" quedan
// iguales. Se aplica sobre texto ya normalizado (sin acentos, minusculas).
function fonetica (texto) {
  return String(texto || '')
    .replace(/c([ei])/g, 's$1')
    .replace(/qu/g, 'k')
    .replace(/gu([ei])/g, 'g$1')
    .replace(/g([ei])/g, 'j$1')
    .replace(/[cq]/g, 'k')
    .replace(/[zx]/g, 's')
    .replace(/[vw]/g, 'b')
    .replace(/ll/g, 'y')
    .replace(/h/g, '')
    .replace(/([a-z])\1+/g, '$1')
}

// Raiz fonetica de una palabra, sin plural: "galletitas" y "galletita" coinciden.
function raizFonetica (palabra) {
  const f = fonetica(palabra)
  if (f.length > 4 && f.endsWith('es')) return f.slice(0, -2)
  if (f.length > 3 && f.endsWith('s')) return f.slice(0, -1)
  return f
}

function puntajeFonetico (raizToken, raices) {
  if (!raizToken || !raices.length) return 0
  if (raices.includes(raizToken)) return 30
  if (raizToken.length >= 3 && raices.some(r => r.startsWith(raizToken))) return 26
  return 0
}

// Cache del texto normalizado: los productos se reemplazan al recargar la base,
// asi que la identidad del objeto alcanza como clave.
const indiceProductosCache = new WeakMap()
function indiceBusquedaProducto (p) {
  let indice = indiceProductosCache.get(p)
  if (indice) return indice
  const codigo = normalizarBusqueda(p.codigo_barras)
  const nombre = normalizarBusqueda(p.nombre)
  const marca = normalizarBusqueda(p.marca)
  const categoria = normalizarBusqueda(p.categoria)
  const raices = (texto) => texto ? texto.split(' ').map(raizFonetica).filter(Boolean) : []
  indice = {
    nombreRaices: raices(nombre),
    marcaRaices: raices(marca),
    categoriaRaices: raices(categoria),
    codigoCompacto: codigo.replace(/\s+/g, ''),
    nombre,
    nombreCompacto: nombre.replace(/\s+/g, ''),
    nombrePalabras: nombre ? nombre.split(' ') : [],
    marca,
    marcaCompacta: marca.replace(/\s+/g, ''),
    marcaPalabras: marca ? marca.split(' ') : [],
    categoria,
    categoriaCompacta: categoria.replace(/\s+/g, ''),
    categoriaPalabras: categoria ? categoria.split(' ') : []
  }
  indiceProductosCache.set(p, indice)
  return indice
}

// Busca productos por codigo, nombre, marca y categoria. Ignora acentos y
// mayusculas, acepta varias palabras en cualquier orden y tolera typos leves.
// Devuelve los resultados ordenados por relevancia.
function buscarProductos (lista, consulta, opciones = {}) {
  const items = Array.isArray(lista) ? lista : []
  const soloActivos = opciones.soloActivos === true
  const limite = Number(opciones.limite) > 0 ? Number(opciones.limite) : 0
  const q = normalizarBusqueda(consulta)
  const visibles = soloActivos ? items.filter(p => p && p.activo) : items.filter(Boolean)
  if (!q) return limite ? visibles.slice(0, limite) : visibles.slice()

  const tokens = q.split(' ').filter(Boolean)
  const qCompacta = q.replace(/\s+/g, '')
  const resultados = []

  for (const p of visibles) {
    const indice = indiceBusquedaProducto(p)
    const { codigoCompacto, nombre, marca, categoria } = indice

    let total = 0
    if (qCompacta && codigoCompacto === qCompacta) total += 300
    else if (qCompacta && codigoCompacto.startsWith(qCompacta)) total += 180
    else if (qCompacta && codigoCompacto.includes(qCompacta)) total += 110

    let coincide = true
    for (const token of tokens) {
      const tokenCodigo = token.replace(/\s+/g, '')
      let mejor = 0
      if (tokenCodigo && codigoCompacto.includes(tokenCodigo)) mejor = 70
      if (tokenCodigo.length >= 2) {
        if (indice.nombreCompacto.includes(tokenCodigo)) mejor = Math.max(mejor, 36)
        if (indice.marcaCompacta.includes(tokenCodigo)) mejor = Math.max(mejor, 34)
        if (indice.categoriaCompacta.includes(tokenCodigo)) mejor = Math.max(mejor, 32)
      }
      const puntajeNombre = puntajeToken(token, nombre, indice.nombrePalabras)
      if (puntajeNombre) mejor = Math.max(mejor, puntajeNombre + 10)
      mejor = Math.max(mejor, puntajeToken(token, marca, indice.marcaPalabras))
      mejor = Math.max(mejor, puntajeToken(token, categoria, indice.categoriaPalabras))
      if (mejor < 30 && token.length >= 3) {
        // ultimo recurso: ortografia "de oido" y plurales
        const raiz = raizFonetica(token)
        mejor = Math.max(mejor,
          puntajeFonetico(raiz, indice.nombreRaices),
          puntajeFonetico(raiz, indice.marcaRaices),
          puntajeFonetico(raiz, indice.categoriaRaices))
      }
      if (!mejor) { coincide = false; break }
      total += mejor
    }
    if (!coincide) continue

    if (nombre.includes(q)) total += 30
    if (marca.includes(q)) total += 20
    if (categoria.includes(q)) total += 20
    resultados.push({ producto: p, puntaje: total })
  }

  resultados.sort((a, b) =>
    b.puntaje - a.puntaje ||
    String(a.producto.nombre).localeCompare(String(b.producto.nombre), 'es', { sensitivity: 'base' }))

  const ordenados = resultados.map(r => r.producto)
  return limite ? ordenados.slice(0, limite) : ordenados
}

// "¿Quisiste decir...?": cuando la busqueda normal no encuentra nada, devuelve los
// productos con alguna palabra parecida (distancia de edicion sobre la forma fonetica).
function sugerirProductos (lista, consulta, limite = 3) {
  const tokens = normalizarBusqueda(consulta).split(' ').filter(t => t.length >= 3).map(fonetica)
  if (!tokens.length) return []
  const res = []
  for (const p of (Array.isArray(lista) ? lista : [])) {
    if (!p || !p.activo) continue
    const i = indiceBusquedaProducto(p)
    const palabras = [...i.nombrePalabras, ...i.marcaPalabras, ...i.categoriaPalabras].map(fonetica)
    let aciertos = 0
    let distancia = 0
    for (const t of tokens) {
      const max = Math.max(1, Math.floor(t.length / 3))
      let mejor = Infinity
      for (const w of palabras) {
        if (Math.abs(w.length - t.length) > max) continue
        const d = distanciaEdicion(t, w)
        if (d < mejor) mejor = d
      }
      if (mejor <= max) { aciertos++; distancia += mejor }
    }
    if (aciertos) res.push({ p, aciertos, distancia })
  }
  res.sort((a, b) => b.aciertos - a.aciertos || a.distancia - b.distancia ||
    String(a.p.nombre).localeCompare(String(b.p.nombre), 'es', { sensitivity: 'base' }))
  return res.slice(0, limite).map(r => r.p)
}

// Filtro simple para listas que no son de productos (proveedores, deudores).
function coincideTexto (consulta, ...campos) {
  const q = normalizarBusqueda(consulta)
  if (!q) return true
  const texto = normalizarBusqueda(campos.join(' '))
  return q.split(' ').every(token => texto.includes(token))
}

let toastTimer = null
function toast (msg, tipo = '') {
  const t = $('#toast')
  if (!t) return
  t.textContent = msg
  t.className = `toast ${tipo}`
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { t.classList.add('oculto') }, 3200)
}

function hayModalAbierto () {
  return $$('.modal-overlay').some(m => !m.classList.contains('oculto'))
}

function esCampoEditable (el) {
  if (!el) return false
  if (el.isContentEditable) return true
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)
}

function refocusVenta () {
  if (App.seccionActual !== 'venta' || hayModalAbierto()) return
  // no robar foco si el usuario ya está en un campo editable (visible)
  const activo = document.activeElement
  if (esCampoEditable(activo) && activo.offsetParent !== null) return
  setTimeout(() => {
    const b = $('#buscador-venta')
    if (b) b.focus()
  }, 30)
}

// Refresca los datos de la seccion entrante con lo que hay hoy en la base
async function refrescarSeccion (nombre) {
  try {
    if (nombre === 'venta') {
      await cargarProductos()
      if (typeof revincularCarrito === 'function') revincularCarrito()
      renderCarrito()
      actualizarVentasDelDia()
    } else if (nombre === 'productos') {
      await cargarProductos()
      renderProductos()
    } else if (nombre === 'stock') {
      await cargarProductos()
      renderStock()
    } else if (nombre === 'historial') {
      buscarHistorial()
    } else if (nombre === 'deudores') {
      if (typeof cargarDeudores === 'function') await cargarDeudores()
      if (typeof renderDeudores === 'function') renderDeudores()
    } else if (nombre === 'proveedores') {
      if (typeof cargarProveedores === 'function') await cargarProveedores()
      if (typeof renderProveedores === 'function') renderProveedores()
    } else if (nombre === 'reposicion') {
      if (typeof cargarProveedores === 'function') await cargarProveedores()
      if (typeof buscarCompras === 'function') await buscarCompras()
    } else if (nombre === 'reportes') {
      if (typeof renderReportes === 'function') renderReportes()
    } else if (nombre === 'configuracion') {
      cargarConfigForm()
      cargarEstadoBackup()
      cargarInfoSistema()
      if (typeof renderAtajos === 'function') renderAtajos()
    }
  } catch (_) { /* nunca romper la navegacion */ }
}

function mostrarSeccion (nombre) {
  App.seccionActual = nombre
  $$('.seccion').forEach(s => s.classList.toggle('activa', s.id === `seccion-${nombre}`))
  $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.seccion === nombre))
  refrescarSeccion(nombre)
  setTimeout(() => {
    if (nombre === 'venta') $('#buscador-venta').focus()
  }, 40)
}

function modalAbrir (id) { $(`#${id}`).classList.remove('oculto') }
function modalCerrar (id) {
  $(`#${id}`).classList.add('oculto')
  refocusVenta()
}

// ---------- confirmacion propia ----------
// Reemplaza a window.confirm: el dialogo nativo de Electron en Windows deja la
// ventana sin foco de teclado (hay que minimizar/maximizar para volver a escribir).
let confirmarResolver = null

function confirmar (mensaje, opciones = {}) {
  if (confirmarResolver) resolverConfirmar(false)
  $('#confirmar-titulo').textContent = opciones.titulo || 'Confirmar'
  $('#confirmar-msg').textContent = mensaje
  const si = $('#btn-confirmar-si')
  si.textContent = opciones.aceptar || 'Aceptar'
  si.className = 'btn ' + (opciones.peligro ? 'btn-danger' : 'btn-primary')
  $('#btn-confirmar-no').textContent = opciones.cancelar || 'Cancelar'
  return new Promise(resolve => {
    confirmarResolver = resolve
    modalAbrir('modal-confirmar')
    setTimeout(() => si.focus(), 20)
  })
}

function resolverConfirmar (valor) {
  const r = confirmarResolver
  confirmarResolver = null
  const m = $('#modal-confirmar')
  if (m) m.classList.add('oculto')
  if (r) r(valor)
  refocusVenta()
}

function confirmarAbierto () {
  const m = $('#modal-confirmar')
  return !!(m && !m.classList.contains('oculto'))
}

// cierra un overlay; el de confirmacion se resuelve como "cancelar"
function cerrarOverlay (m) {
  if (m.id === 'modal-confirmar') { resolverConfirmar(false); return }
  m.classList.add('oculto')
  refocusVenta()
}

function reloj () {
  const el = $('#clock')
  if (!el) return
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  el.textContent = `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

async function cargarConfig () {
  const r = await window.api.settings.getAll()
  if (r.ok) App.settings = r.datos
  construirAtajos()
  aplicarTemaGuardado()
  return App.settings
}

// ---------- tema claro / oscuro ----------

function aplicarTemaGuardado () {
  if (typeof aplicarTema !== 'function') return
  if (App.settings && App.settings.tema) aplicarTema(App.settings.tema)
}

function construirAtajos () {
  if (typeof mapaAtajos !== 'function') return
  App.atajos = mapaAtajos(App.settings)
  actualizarTitulosAtajos()
}

function actualizarTitulosAtajos () {
  const botones = {
    'abrir-cobro': '#btn-cobrar',
    'limpiar-venta': '#btn-limpiar',
    'confirmar-cobro': '#btn-confirmar-cobro',
    'nuevo-producto': '#btn-nuevo-producto'
  }
  for (const [id, sel] of Object.entries(botones)) {
    const el = $(sel)
    if (!el) continue
    const combo = (App.atajos || {})[id]
    if (el.dataset.baseHtml === undefined) el.dataset.baseHtml = el.innerHTML
    el.innerHTML = el.dataset.baseHtml + (combo ? ` <span class="atajo-tag">(${esc(combo)})</span>` : '')
  }
  const titulos = {
    'abrir-cobro': '#btn-cobrar',
    'limpiar-venta': '#btn-limpiar',
    'foco-buscador': '#buscador-venta'
  }
  const nombres = { 'abrir-cobro': 'Cobrar', 'limpiar-venta': 'Limpiar venta', 'foco-buscador': 'Buscar producto' }
  for (const [id, sel] of Object.entries(titulos)) {
    const el = $(sel)
    if (!el) continue
    const combo = (App.atajos || {})[id]
    el.title = combo ? `${nombres[id]} (${combo})` : nombres[id]
  }
}

function ejecutarAtajo (id) {
  if (id === 'confirmar-cobro') {
    const modal = $('#modal-cobro')
    if (!modal || modal.classList.contains('oculto')) return
    const btn = $('#btn-confirmar-cobro')
    if (btn && !btn.disabled) btn.click()
    return
  }
  if (id === 'nuevo-producto') {
    if (hayModalAbierto()) return
    if (typeof abrirModalProducto === 'function') abrirModalProducto()
    return
  }
  // el resto solo tiene sentido en la seccion venta y sin modales
  if (App.seccionActual !== 'venta' || hayModalAbierto()) return
  if (id === 'foco-buscador') {
    const b = $('#buscador-venta')
    if (b) b.focus()
  } else if (id === 'abrir-cobro') {
    const btn = $('#btn-cobrar')
    if (btn && !btn.disabled) btn.click()
  } else if (id === 'limpiar-venta') {
    const btn = $('#btn-limpiar')
    if (btn) btn.click()
  }
}

function manejarAtajos (e) {
  if (typeof normalizarCombinacion !== 'function') return
  const combo = normalizarCombinacion(e)
  if (!combo) return
  const mapa = App.atajos || {}
  for (const [id, c] of Object.entries(mapa)) {
    if (c && c === combo) {
      e.preventDefault()
      ejecutarAtajo(id)
      return
    }
  }
}

async function cargarProductos () {
  const r = await window.api.productos.listar()
  if (r.ok) {
    App.productosCache = r.datos
    App.productosPorCodigo = new Map(r.datos.map(p => [p.codigo_barras, p]))
  }
  return App.productosCache
}

async function cargarDeudores () {
  if (typeof window !== 'undefined' && window.api && window.api.deudores) {
    const r = await window.api.deudores.listar()
    if (r.ok) App.deudoresCache = r.datos
    return App.deudoresCache
  }
  return App.deudoresCache
}

async function cargarProveedores () {
  if (typeof window !== 'undefined' && window.api && window.api.proveedores) {
    const r = await window.api.proveedores.listar()
    if (r.ok) App.proveedoresCache = r.datos
    return App.proveedoresCache
  }
  return App.proveedoresCache
}

function initCommon () {
  $$('.nav-item').forEach(b => b.addEventListener('click', () => mostrarSeccion(b.dataset.seccion)))
  $$('[data-cerrar]').forEach(b => b.addEventListener('click', () => modalCerrar(b.dataset.cerrar)))
  // Click fuera del popup: solo cierra los informativos y solo si el click
  // empezo Y termino en el fondo (arrastrar desde adentro no cierra nada).
  // Los formularios (producto, cobro, etc.) llevan .modal-fijo: solo se cierran con Cancelar.
  $$('.modal-overlay').forEach(m => {
    let apretoEnFondo = false
    m.addEventListener('mousedown', (e) => { apretoEnFondo = e.target === m })
    m.addEventListener('click', (e) => {
      if (e.target === m && apretoEnFondo && !m.classList.contains('modal-fijo')) cerrarOverlay(m)
      apretoEnFondo = false
    })
  })
  // el foco no sale del popup abierto: Tab y Shift+Tab dan la vuelta
  window.addEventListener('keydown', atraparTab)
  $('#btn-confirmar-si').addEventListener('click', () => resolverConfirmar(true))
  $('#btn-confirmar-no').addEventListener('click', () => resolverConfirmar(false))
  // lo que se tipea fuera de un campo va derecho al buscador de venta
  window.addEventListener('keydown', capturaTeclasGlobales)
  window.addEventListener('keydown', manejarAtajos)
  reloj()
  setInterval(reloj, 1000)
}

function atraparTab (e) {
  if (e.key !== 'Tab') return
  const abiertos = $$('.modal-overlay').filter(m => !m.classList.contains('oculto'))
  if (!abiertos.length) return
  const modal = abiertos[abiertos.length - 1]
  const foco = $$('input, select, textarea, button, summary, [tabindex]', modal)
    .filter(el => !el.disabled && el.tabIndex >= 0 && el.offsetParent !== null && el.type !== 'hidden')
  if (!foco.length) return
  const primero = foco[0]
  const ultimo = foco[foco.length - 1]
  const actual = document.activeElement
  if (!modal.contains(actual)) { e.preventDefault(); primero.focus(); return }
  if (e.shiftKey && actual === primero) { e.preventDefault(); ultimo.focus() }
  else if (!e.shiftKey && actual === ultimo) { e.preventDefault(); primero.focus() }
}

function capturaTeclasGlobales (e) {
  if (App.seccionActual !== 'venta') return
  if (hayModalAbierto()) return
  const t = e.target
  // no intervenir si ya se esta escribiendo en algun campo editable
  if (esCampoEditable(t)) return
  // no robar Enter/Espacio a los botones
  if ((e.key === 'Enter' || e.key === ' ') && t && t.tagName === 'BUTTON') return
  const buscador = $('#buscador-venta')
  if (!buscador) return
  if (e.key === 'Backspace') { e.preventDefault(); buscador.focus(); return }
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    buscador.focus()
  }
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    // una confirmacion se cancela sola, sin cerrar el modal que hay debajo
    if (confirmarAbierto()) { resolverConfirmar(false); return }
    $$('.modal-overlay').forEach(m => { if (!m.classList.contains('oculto')) cerrarOverlay(m) })
    if (typeof ocultarSugerencias === 'function') ocultarSugerencias()
  }
  if (e.ctrlKey && e.key.toLowerCase() === 'f') {
    e.preventDefault()
    const destino = {
      venta: '#buscador-venta',
      productos: '#buscar-productos',
      stock: '#buscar-stock',
      deudores: '#buscar-deudores'
    }[App.seccionActual] || '#buscar-productos'
    const el = $(destino)
    if (el) el.focus()
  }
})