'use strict'

// Generador de tickets ESC/POS. Normaliza acentos a ASCII para
// compatibilidad con la mayoria de impresoras termicas.

const ESC = '\x1b'
const GS = '\x1d'

function cmd (bytes) { return Buffer.from(bytes) }
function txt (s) { return Buffer.from(normalizar(String(s)), 'ascii') }
function linea (s, nl = true) { return Buffer.concat([txt(s), nl ? Buffer.from([0x0a]) : Buffer.alloc(0)]) }

function normalizar (s) {
  return String(s)
    .replace(/[ñ]/g, 'n')
    .replace(/[Ñ]/g, 'N')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[º°ª]/g, ' ')
    .replace(/[^\x20-\x7E]/g, '?')
}

function anchoEnCaracteres (anchoMm) {
  return anchoMm === 80 ? 48 : 32
}

function chars (n, c) {
  const out = []
  for (let i = 0; i < n; i++) out.push(c === undefined ? '' : c)
  return out.join('')
}

function padDerecha (s, w) { return chars(Math.max(0, w - s.length), ' ') + s }
function padCentrado (s, w) { const l = Math.max(0, Math.floor((w - s.length) / 2)); return chars(l, ' ') + s }
function moneda (cents, simbolo) { return `${simbolo} ${(cents / 100).toFixed(2)}` }

function initImpresora () { return cmd([0x1b, 0x40]) }

function centradoOn () { return cmd([0x1b, 0x61, 0x01]) }
function izquierdaOn () { return cmd([0x1b, 0x61, 0x00]) }

function negritaOn () { return cmd([0x1b, 0x45, 0x01]) }
function negritaOff () { return cmd([0x1b, 0x45, 0x00]) }

function dobleAltoOn () { return cmd([0x1b, 0x21, 0x10]) }
function normalSize () { return cmd([0x1b, 0x21, 0x00]) }

function feed (n = 1) { return cmd([0x1b, 0x64, n]) }
function cortar () { return cmd([0x1d, 0x56, 0x01]) }

function separador (w, c = '=') { return linea(chars(w, c)) }
function enBlanco (n = 1) { return cmd(new Array(n * 3).fill(0x00)) }

function lineaItem (nombre, cantidad, pu, total, w) {
  const nombreCorto = String(nombre).length > w ? String(nombre).slice(0, w) : String(nombre)
  const out = [linea(nombreCorto)]
  const unaUnidad = cantidad === 1 || cantidad === 1.0
  let der = unaUnidad ? moneda(total, '') : `${cantidad} x ${moneda(pu, '')} = ${moneda(total, '')}`
  der = der.trim()
  out.push(linea(padDerecha(der, w)))
  return Buffer.concat(out)
}

// ------- Datos fiscales (ARCA) -------

function nroComprobante (ptoVta, numero) {
  return `${String(ptoVta).padStart(5, '0')}-${String(numero).padStart(8, '0')}`
}

function fechaYmd (ymd) {
  const f = String(ymd || '')
  return f.length === 8 ? `${f.slice(6, 8)}/${f.slice(4, 6)}/${f.slice(0, 4)}` : f
}

function fechaIso (iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''))
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso || '')
}

const NOMBRE_CBTE = { 11: 'FACTURA C', 13: 'NOTA DE CREDITO C' }

// Lineas del encabezado fiscal (comunes a ESC/POS y HTML).
function encabezadoFiscal (s, f) {
  const lineas = []
  if (s.arca_razon_social) lineas.push(s.arca_razon_social)
  if (s.arca_cuit) lineas.push(`CUIT: ${s.arca_cuit}`)
  if (s.arca_domicilio) lineas.push(s.arca_domicilio)
  if (s.arca_iibb) lineas.push(`IIBB: ${s.arca_iibb}`)
  if (s.arca_inicio_act) lineas.push(`Inicio actividades: ${fechaIso(s.arca_inicio_act)}`)
  lineas.push('Responsable Monotributo')
  return lineas
}

function pieFiscal (f) {
  if (f.estado === 'autorizado') {
    return [`CAE: ${f.cae}`, `Vto. CAE: ${fechaYmd(f.caeVto)}`]
  }
  return ['COMPROBANTE PENDIENTE DE', 'AUTORIZACION EN ARCA', 'No valido como factura']
}

// QR nativo ESC/POS (GS ( k, modelo 2).
function qrEscPos (texto, tamModulo) {
  const data = Buffer.from(String(texto), 'ascii')
  const len = data.length + 3
  return Buffer.concat([
    cmd([0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00]),
    cmd([0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, tamModulo]),
    cmd([0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31]),
    cmd([0x1d, 0x28, 0x6b, len & 0xff, (len >> 8) & 0xff, 0x31, 0x50, 0x30]),
    data,
    cmd([0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30])
  ])
}

// ------- Ticket de venta -------

function ticketVenta (datos) {
  const s = datos.settings
  const w = anchoEnCaracteres(Number(s.imp_ancho) || 58)
  const simbolo = s.simbolo_moneda || '$'
  const pie = s.pie_ticket || ''

  const partes = []

  partes.push(initImpresora())
  partes.push(centradoOn(), dobleAltoOn(), linea(s.nombre_negocio || 'VITPOS'), normalSize(), izquierdaOn())
  if (s.direccion) { partes.push(centradoOn(), linea(s.direccion), izquierdaOn()) }
  if (s.telefono) { partes.push(centradoOn(), linea(`Tel: ${s.telefono}`), izquierdaOn()) }
  const f = datos.fiscal
  if (f) {
    partes.push(separador(w, '-'))
    for (const l of encabezadoFiscal(s, f)) {
      for (let i = 0; i < l.length; i += w) partes.push(linea(l.slice(i, i + w)))
    }
    partes.push(separador(w, '-'))
    partes.push(centradoOn(), negritaOn(), dobleAltoOn(), linea(NOMBRE_CBTE[f.tipo] || 'FACTURA C'), normalSize(), negritaOff())
    partes.push(linea(`Cod. ${String(f.tipo).padStart(3, '0')}`), izquierdaOn())
    if (f.estado === 'autorizado') {
      partes.push(linea(`Nro: ${nroComprobante(f.ptoVta, f.numero)}`))
      partes.push(linea(`Fecha: ${fechaYmd(f.fecha)}`))
    }
    partes.push(linea('A consumidor final'))
  }
  partes.push(separador(w))

  const fecha = datos.fecha.replace('T', ' ')
  partes.push(linea(`Venta N° ${datos.ventaId}`))
  partes.push(linea(`Fecha: ${fecha}`))
  partes.push(linea(`Operador: ${datos.operador || '-'}`))
  partes.push(separador(w))

  for (const it of datos.items) {
    partes.push(lineaItem(it.nombre, it.cantidad, it.precio_unitario, it.total_linea, w))
  }

  partes.push(separador(w))
  partes.push(linea(padDerecha(`Subtotal: ${moneda(datos.subtotal, simbolo)}`, w)))
  if (datos.descuento > 0) {
    partes.push(negritaOn(), linea(padDerecha(`Descuento: -${moneda(datos.descuento, simbolo)}`, w)), negritaOff())
  }
  partes.push(negritaOn(), dobleAltoOn(), linea(padDerecha(`TOTAL: ${moneda(datos.total, simbolo)}`, w)), normalSize(), negritaOff())
  partes.push(linea(padDerecha(`Pagado: ${moneda(datos.recibido, simbolo)}`, w)))
  if (datos.cambio > 0) {
    partes.push(linea(padDerecha(`Cambio: ${moneda(datos.cambio, simbolo)}`, w)))
  }
  partes.push(linea(`Metodo: ${datos.metodo_pago}`))
  if (datos.es_fiado || datos.monto_fiado > 0 || datos.deudor_dni || datos.fiador_dni) {
    partes.push(linea(`Fiado: ${datos.deudor_dni ?? datos.fiador_dni ?? '-'}`))
    if (datos.monto_fiado > 0) partes.push(linea(padDerecha(`A cuenta: ${moneda(datos.monto_fiado, simbolo)}`, w)))
  }
  partes.push(separador(w))
  if (f) {
    partes.push(centradoOn())
    for (const l of pieFiscal(f)) partes.push(linea(l))
    if (f.estado === 'autorizado' && f.qrUrl) {
      partes.push(qrEscPos(f.qrUrl, w === 48 ? 6 : 4), linea(''))
      partes.push(linea('Comprobante autorizado'))
    }
    if (f.ambiente === 'homo') partes.push(linea('*** HOMOLOGACION - SIN VALIDEZ ***'.slice(0, w)))
    partes.push(izquierdaOn(), separador(w))
  }

  if (pie) { partes.push(centradoOn(), linea(pie), izquierdaOn()) }
  partes.push(enBlanco(2))
  partes.push(feed(2))
  partes.push(cortar())

  return Buffer.concat(partes)
}

// ------- Ticket de prueba -------

function ticketPrueba (settings) {
  const s = settings
  const w = anchoEnCaracteres(Number(s.imp_ancho) || 58)
  const simbolo = s.simbolo_moneda || '$'
  const partes = []
  partes.push(initImpresora())
  partes.push(centradoOn(), dobleAltoOn(), linea('PRUEBA DE IMPRESION'), normalSize())
  partes.push(centradoOn(), linea(s.nombre_negocio || 'VITPOS'), izquierdaOn())
  partes.push(separador(w))
  partes.push(linea('Si lees este texto,'))
  partes.push(linea('la impresora funciona.'))
  partes.push(separador(w))
  partes.push(linea(padDerecha(`Total de prueba: ${moneda(12345, simbolo)}`, w)))
  partes.push(enBlanco(2))
  partes.push(feed(2))
  partes.push(cortar())
  return Buffer.concat(partes)
}

// ------- Ticket HTML (para impresora del sistema) -------

function ticketVentaHtml (datos) {
  const s = datos.settings
  const f = datos.fiscal
  const simbolo = s.simbolo_moneda || '$'
  const filas = datos.items.map(it => `
    <tr>
      <td>${esc(it.nombre)}</td>
      <td class="num">${it.cantidad}</td>
      <td class="num">${moneda(it.precio_unitario, simbolo)}</td>
      <td class="num">${moneda(it.total_linea, simbolo)}</td>
    </tr>`).join('')
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body { font-family: 'Consolas','Courier New',monospace; width: ${(Number(s.imp_ancho) || 58) * 3.4}px; margin: 0 auto; font-size: 12px; }
    .cent { text-align: center; } h1 { font-size: 16px; margin: 4px 0; }
    table { width: 100%; border-collapse: collapse; } td.num { text-align: right; white-space: nowrap; }
    .doble { font-size: 16px; font-weight: bold; }
    hr { border: 1px dashed #000; }
  </style></head><body>
    <div class="cent"><h1>${esc(s.nombre_negocio || 'VITPOS')}</h1>
    ${s.direccion ? `<div>${esc(s.direccion)}</div>` : ''}
    ${s.telefono ? `<div>Tel: ${esc(s.telefono)}</div>` : ''}</div>
    ${f ? `<hr><div>${encabezadoFiscal(s, f).map(esc).join('<br>')}</div><hr>
      <div class="cent"><div class="doble">${NOMBRE_CBTE[f.tipo] || 'FACTURA C'}</div><div>Cod. ${String(f.tipo).padStart(3, '0')}</div></div>
      ${f.estado === 'autorizado' ? `<div>Nro: ${nroComprobante(f.ptoVta, f.numero)} &nbsp; Fecha: ${fechaYmd(f.fecha)}</div>` : ''}
      <div>A consumidor final</div>` : ''}
    <hr><div>Venta N&deg; ${datos.ventaId} &nbsp; Fecha: ${esc(datos.fecha)}</div>
    <div>Operador: ${esc(datos.operador || '-')}</div>
    <hr>
    <table><thead><tr><th>Producto</th><th class="num">Cant</th><th class="num">P.U.</th><th class="num">Total</th></tr></thead>
    <tbody>${filas}</tbody></table>
    <hr>
    <div>Subtotal: ${moneda(datos.subtotal, simbolo)}</div>
    ${datos.descuento > 0 ? `<div>Descuento: -${moneda(datos.descuento, simbolo)}</div>` : ''}
    <div class="doble">TOTAL: ${moneda(datos.total, simbolo)}</div>
    <div>Pagado: ${moneda(datos.recibido, simbolo)}</div>
    ${datos.cambio > 0 ? `<div>Cambio: ${moneda(datos.cambio, simbolo)}</div>` : ''}
    <div>Metodo: ${esc(datos.metodo_pago)}</div>
    ${datos.monto_fiado > 0 ? `<div>Fiado: ${esc(datos.deudor_dni ?? datos.fiador_dni ?? '-')} · A cuenta: ${moneda(datos.monto_fiado, simbolo)}</div>` : ''}
    ${f ? `<hr><div class="cent">${pieFiscal(f).map(esc).join('<br>')}
      ${f.estado === 'autorizado' && datos.qrImg ? `<br><img src="${datos.qrImg}" width="140" height="140" alt="QR ARCA"><br>Comprobante autorizado` : ''}
      ${f.ambiente === 'homo' ? '<br><b>*** HOMOLOGACION - SIN VALIDEZ ***</b>' : ''}</div>` : ''}
    <div class="cent"><br>${esc(s.pie_ticket || '')}</div>
  </body></html>`
}

function esc (s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

module.exports = {
  ticketVenta, ticketPrueba, ticketVentaHtml,
  qrEscPos, nroComprobante, normalizar, anchoEnCaracteres, moneda
}