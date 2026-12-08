'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const forge = require('node-forge')

const { openDb } = require('../electron/db.js')
const store = require('../electron/store.js')
const config = require('../electron/arca/config.js')
const wsaa = require('../electron/arca/wsaa.js')
const wsfe = require('../electron/arca/wsfe.js')
const { urlQr } = require('../electron/arca/qr.js')
const csr = require('../electron/arca/csr.js')
const arca = require('../electron/arca/facturador.js')
const ticket = require('../electron/printer/ticket.js')

const CUIT = '20111111112'

function tempDir () {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vitpos-arca-'))
}

// Certificado autofirmado de prueba (1024 bits para que el test sea rapido).
let credenciales = null
function certificadoPrueba () {
  if (credenciales) return credenciales
  const keys = forge.pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 })
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 86400000)
  cert.validity.notAfter = new Date(Date.now() + 86400000)
  const attrs = [{ shortName: 'CN', value: 'vitpos-test' }, { name: 'serialNumber', type: '2.5.4.5', value: `CUIT ${CUIT}` }]
  cert.setSubject(attrs)
  cert.setIssuer(attrs)
  cert.sign(keys.privateKey, forge.md.sha256.create())
  credenciales = { certPem: forge.pki.certificateToPem(cert), keyPem: forge.pki.privateKeyToPem(keys.privateKey) }
  return credenciales
}

function xmlResp (cuerpo) {
  return `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${cuerpo}</soap:Body></soap:Envelope>`
}

function tagIn (xml, nombre) {
  const m = new RegExp(`<ar:${nombre}>([\\s\\S]*?)</ar:${nombre}>`).exec(xml)
  return m ? m[1] : ''
}

// ARCA simulado: guarda los comprobantes autorizados y permite inyectar fallas.
function arcaFalso () {
  const estado = {
    logins: 0,
    ultimo: { 11: 0, 13: 0 },
    autorizados: [], // { tipo, numero, importe, fecha, cae, cuerpo }
    pedidos: [],
    cortarDespuesDeAutorizar: 0, // simula timeout: ARCA autoriza pero no llega la respuesta
    rechazarProximo: false
  }
  const fetchImpl = async (url, opts) => {
    const accion = String(opts.headers.SOAPAction)
    const body = String(opts.body)
    const responder = (xml) => ({ ok: true, status: 200, text: async () => xmlResp(xml) })
    if (url.includes('LoginCms')) {
      estado.logins++
      assert.match(body, /<wsaa:in0>[A-Za-z0-9+/=]+<\/wsaa:in0>/)
      const vence = new Date(Date.now() + 12 * 3600 * 1000).toISOString()
      const ticketXml = `<loginTicketResponse><credentials><token>TOK</token><sign>SIG</sign></credentials><header><expirationTime>${vence}</expirationTime></header></loginTicketResponse>`
      const esc = ticketXml.replace(/</g, '&lt;').replace(/>/g, '&gt;')
      return responder(`<loginCmsResponse><loginCmsReturn>${esc}</loginCmsReturn></loginCmsResponse>`)
    }
    if (accion.endsWith('FEDummy')) {
      return responder('<FEDummyResponse><FEDummyResult><AppServer>OK</AppServer><DbServer>OK</DbServer><AuthServer>OK</AuthServer></FEDummyResult></FEDummyResponse>')
    }
    assert.match(body, /<ar:Token>TOK<\/ar:Token><ar:Sign>SIG<\/ar:Sign><ar:Cuit>20111111112<\/ar:Cuit>/)
    if (accion.endsWith('FECompUltimoAutorizado')) {
      const tipo = Number(tagIn(body, 'CbteTipo'))
      return responder(`<FECompUltimoAutorizadoResponse><FECompUltimoAutorizadoResult><PtoVta>2</PtoVta><CbteTipo>${tipo}</CbteTipo><CbteNro>${estado.ultimo[tipo]}</CbteNro></FECompUltimoAutorizadoResult></FECompUltimoAutorizadoResponse>`)
    }
    if (accion.endsWith('FECompConsultar')) {
      const tipo = Number(tagIn(body, 'CbteTipo'))
      const nro = Number(tagIn(body, 'CbteNro'))
      const c = estado.autorizados.find(a => a.tipo === tipo && a.numero === nro)
      if (!c) return responder('<FECompConsultarResponse><FECompConsultarResult><Errors><Err><Code>602</Code><Msg>No existen datos</Msg></Err></Errors></FECompConsultarResult></FECompConsultarResponse>')
      return responder(`<FECompConsultarResponse><FECompConsultarResult><ResultGet><CbteDesde>${c.numero}</CbteDesde><CbteFch>${c.fecha}</CbteFch><ImpTotal>${c.importe}</ImpTotal><Resultado>A</Resultado><CodAutorizacion>${c.cae}</CodAutorizacion><FchVto>20991231</FchVto></ResultGet></FECompConsultarResult></FECompConsultarResponse>`)
    }
    if (accion.endsWith('FECAESolicitar')) {
      estado.pedidos.push(body)
      const tipo = Number(tagIn(body, 'CbteTipo'))
      const nro = Number(tagIn(body, 'CbteDesde'))
      if (estado.rechazarProximo) {
        estado.rechazarProximo = false
        return responder('<FECAESolicitarResponse><FECAESolicitarResult><FeCabResp><Resultado>R</Resultado></FeCabResp><FeDetResp><FECAEDetResponse><Resultado>R</Resultado><Observaciones><Obs><Code>10015</Code><Msg>Dato invalido</Msg></Obs></Observaciones></FECAEDetResponse></FeDetResp></FECAESolicitarResult></FECAESolicitarResponse>')
      }
      assert.equal(nro, estado.ultimo[tipo] + 1, 'la numeracion debe ser correlativa')
      const cae = String(70000000000000 + estado.autorizados.length + 1)
      estado.autorizados.push({ tipo, numero: nro, importe: tagIn(body, 'ImpTotal'), fecha: tagIn(body, 'CbteFch'), cae, cuerpo: body })
      estado.ultimo[tipo] = nro
      if (estado.cortarDespuesDeAutorizar > 0) {
        estado.cortarDespuesDeAutorizar--
        throw new Error('socket hang up')
      }
      return responder(`<FECAESolicitarResponse><FECAESolicitarResult><FeCabResp><Resultado>A</Resultado></FeCabResp><FeDetResp><FECAEDetResponse><Resultado>A</Resultado><CAE>${cae}</CAE><CAEFchVto>20991231</CAEFchVto></FECAEDetResponse></FeDetResp></FECAESolicitarResult></FECAESolicitarResponse>`)
    }
    throw new Error('accion inesperada ' + accion)
  }
  return { estado, fetchImpl }
}

function prepararDb ({ habilitado = true } = {}) {
  const dir = tempDir()
  const db = openDb(dir)
  const { certPem, keyPem } = certificadoPrueba()
  fs.writeFileSync(path.join(dir, 'c.crt'), certPem)
  fs.writeFileSync(path.join(dir, 'c.key'), keyPem)
  store.guardarSettings(db, {
    arca_habilitado: habilitado ? '1' : '0',
    arca_ambiente: 'homo',
    arca_cuit: CUIT,
    arca_pto_vta: '2',
    arca_cert_path: path.join(dir, 'c.crt'),
    arca_key_path: path.join(dir, 'c.key')
  })
  store.guardarProducto(db, { codigo_barras: 'P1', nombre: 'Alimento 3kg', precio: 123450, costo: 1000, stock: 100 })
  return db
}

function vender (db, cantidad = 1) {
  return store.crearVenta(db, { items: [{ codigo: 'P1', cantidad }], metodo_pago: 'Efectivo' }).ventaId
}

// ---------------- unidades ----------------

test('valida el CUIT con digito verificador', () => {
  assert.equal(config.cuitValido(CUIT), true)
  assert.equal(config.cuitValido('20111111113'), false)
  assert.throws(() => config.validarConfig(config.configDesdeSettings({ arca_cuit: '123' })), /CUIT/)
})

test('firma el TRA en CMS con el contenido incluido', () => {
  const { certPem, keyPem } = certificadoPrueba()
  const tra = wsaa.crearTra('wsfe', new Date('2026-12-08T12:00:00'))
  assert.match(tra, /<service>wsfe<\/service>/)
  assert.match(tra, /<generationTime>2026-12-08T11:50:00[+-]\d{2}:\d{2}<\/generationTime>/)
  const b64 = wsaa.firmarTra(tra, certPem, keyPem)
  const der = forge.util.decode64(b64)
  const p7 = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(der))
  assert.ok(der.includes('<loginTicketRequest version="1.0">'), 'el TRA va dentro del CMS (no detached)')
  assert.equal(p7.certificates.length, 1)
  assert.equal(p7.rawCapture.signerInfos.length, 1)
})

test('arma FECAESolicitar de Factura C a consumidor final', () => {
  const cfg = { cuit: CUIT, ptoVta: 2, ambiente: 'homo' }
  const xml = wsfe.cuerpoSolicitar(cfg, { token: 'T', sign: 'S' }, { tipo: 11, numero: 7, fecha: '20261208', importe: 123450 })
  assert.match(xml, /<ar:CbteTipo>11<\/ar:CbteTipo>/)
  assert.match(xml, /<ar:DocTipo>99<\/ar:DocTipo><ar:DocNro>0<\/ar:DocNro>/)
  assert.match(xml, /<ar:ImpTotal>1234\.50<\/ar:ImpTotal>/)
  assert.match(xml, /<ar:ImpNeto>1234\.50<\/ar:ImpNeto>/)
  assert.match(xml, /<ar:ImpIVA>0\.00<\/ar:ImpIVA>/)
  assert.match(xml, /<ar:CondicionIVAReceptorId>5<\/ar:CondicionIVAReceptorId>/)
  assert.doesNotMatch(xml, /<ar:Iva>/)
  assert.doesNotMatch(xml, /CbtesAsoc/)
})

test('genera la URL del QR segun RG 4291', () => {
  const url = urlQr({ fecha: '20261208', cuit: CUIT, ptoVta: 2, tipo: 11, numero: 15, importe: 123450, cae: '76123456789012' })
  assert.ok(url.startsWith('https://www.afip.gob.ar/fe/qr/?p='))
  const json = JSON.parse(Buffer.from(url.split('?p=')[1], 'base64').toString('utf8'))
  assert.deepEqual(json, {
    ver: 1, fecha: '2026-12-08', cuit: 20111111112, ptoVta: 2, tipoCmp: 11, nroCmp: 15,
    importe: 1234.5, moneda: 'PES', ctz: 1, tipoDocRec: 99, nroDocRec: 0, tipoCodAut: 'E', codAut: 76123456789012
  })
})

test('genera clave privada y CSR con el CUIT en el subject', () => {
  const dir = tempDir()
  const par = csr.generarClaveYCsr({ cuit: CUIT, nombre: 'vitpos', organizacion: 'Mi Almacén' })
  const req = forge.pki.certificationRequestFromPem(par.csrPem)
  assert.equal(req.verify(), true)
  assert.equal(req.subject.getField({ type: '2.5.4.5' }).value, `CUIT ${CUIT}`)
  const rutas = csr.guardarClaveYCsr(dir, 'homo', CUIT, par)
  assert.ok(fs.existsSync(rutas.keyPath) && fs.existsSync(rutas.csrPath))
  assert.throws(() => csr.generarClaveYCsr({ cuit: '1' }), /CUIT/)
})

// ---------------- emision ----------------

test('no encola nada si la facturacion esta apagada', () => {
  const db = prepararDb({ habilitado: false })
  assert.equal(arca.encolarFactura(db, vender(db)), null)
  db.close()
})

test('emite Facturas C correlativas y reutiliza el ticket de acceso', async () => {
  const db = prepararDb()
  const falso = arcaFalso()
  const f = new arca.Facturador(db, { fetchImpl: falso.fetchImpl })
  const v1 = vender(db)
  const v2 = vender(db, 2)
  const c1 = await f.procesar(arca.encolarFactura(db, v1).id)
  const c2 = await f.procesar(arca.encolarFactura(db, v2).id)
  assert.equal(c1.estado, 'autorizado')
  assert.equal(c1.numero, 1)
  assert.equal(c2.numero, 2)
  assert.equal(c2.importe, 246900)
  assert.match(c1.cae, /^\d{14}$/)
  assert.equal(falso.estado.logins, 1, 'el TA se cachea')
  assert.equal(arca.resumen(db).autorizado, 2)
  // el listado del historial trae el estado fiscal
  const lista = store.listarVentas(db, { sinItems: true })
  assert.ok(lista.every(v => v.factura_estado === 'autorizado'))
  db.close()
})

test('timeout despues de autorizar: el reintento recupera el CAE sin duplicar', async () => {
  const db = prepararDb()
  const falso = arcaFalso()
  falso.estado.cortarDespuesDeAutorizar = 1
  const f = new arca.Facturador(db, { fetchImpl: falso.fetchImpl })
  const id = arca.encolarFactura(db, vender(db)).id
  let c = await f.procesar(id)
  assert.equal(c.estado, 'pendiente')
  assert.equal(c.numero, 1, 'el numero queda reservado')
  assert.match(c.ultimo_error, /No se pudo conectar/)
  c = await f.procesar(id)
  assert.equal(c.estado, 'autorizado')
  assert.equal(c.cae, falso.estado.autorizados[0].cae)
  assert.equal(falso.estado.autorizados.length, 1, 'no se emitio una segunda factura')
  db.close()
})

test('un rechazo libera el numero y se puede reintentar', async () => {
  const db = prepararDb()
  const falso = arcaFalso()
  falso.estado.rechazarProximo = true
  const f = new arca.Facturador(db, { fetchImpl: falso.fetchImpl })
  const id = arca.encolarFactura(db, vender(db)).id
  let c = await f.procesar(id)
  assert.equal(c.estado, 'rechazado')
  assert.equal(c.numero, null)
  assert.match(c.ultimo_error, /10015/)
  arca.reintentar(db, id)
  c = await f.procesar(id)
  assert.equal(c.estado, 'autorizado')
  assert.equal(c.numero, 1)
  db.close()
})

test('anular una venta facturada emite Nota de Credito C asociada', async () => {
  const db = prepararDb()
  const falso = arcaFalso()
  const f = new arca.Facturador(db, { fetchImpl: falso.fetchImpl })
  const venta = vender(db)
  const fac = await f.procesar(arca.encolarFactura(db, venta).id)
  store.anularVenta(db, venta)
  const nc = await f.procesar(arca.encolarNotaCredito(db, venta).id)
  assert.equal(nc.estado, 'autorizado')
  assert.equal(nc.tipo, 13)
  assert.equal(nc.numero, 1)
  assert.equal(nc.comprobante_asoc_id, fac.id)
  const cuerpo = falso.estado.autorizados[1].cuerpo
  assert.match(cuerpo, /<ar:CbtesAsoc><ar:CbteAsoc><ar:Tipo>11<\/ar:Tipo><ar:PtoVta>2<\/ar:PtoVta><ar:Nro>1<\/ar:Nro>/)
  db.close()
})

test('anular antes de enviar la factura la descarta sin Nota de Credito', async () => {
  const db = prepararDb()
  const venta = vender(db)
  const fac = arca.encolarFactura(db, venta)
  store.anularVenta(db, venta)
  assert.equal(arca.encolarNotaCredito(db, venta), null)
  assert.equal(arca.obtenerComprobante(db, fac.id).estado, 'anulado')
  db.close()
})

test('sin conexion la venta queda pendiente y la cola la emite despues', async () => {
  const db = prepararDb()
  const falso = arcaFalso()
  let caido = true
  const fetchImpl = async (url, opts) => { if (caido) throw new Error('ENOTFOUND'); return falso.fetchImpl(url, opts) }
  const f = new arca.Facturador(db, { fetchImpl })
  const venta = vender(db)
  arca.encolarFactura(db, venta)
  const c = await f.esperarVenta(venta, 2000)
  assert.equal(c.estado, 'pendiente')
  assert.equal(arca.pendientes(db).length, 1)
  caido = false
  await f.procesarPendientes()
  assert.equal(arca.facturaDeVenta(db, venta).estado, 'autorizado')
  db.close()
})

test('probar conexion devuelve servidores y ultima factura', async () => {
  const db = prepararDb()
  const f = new arca.Facturador(db, { fetchImpl: arcaFalso().fetchImpl })
  const r = await f.probarConexion()
  assert.deepEqual(r.servidores, { app: 'OK', db: 'OK', auth: 'OK' })
  assert.equal(r.ultimaFactura, 0)
  db.close()
})

// ---------------- ticket ----------------

test('el ticket ESC/POS de la Factura C lleva datos fiscales, CAE y QR', () => {
  const settings = {
    imp_ancho: '58', nombre_negocio: 'Mi Almacen', simbolo_moneda: '$',
    arca_cuit: CUIT, arca_razon_social: 'Perez Juan', arca_iibb: 'Exento', arca_inicio_act: '2026-01-15'
  }
  const fiscal = { estado: 'autorizado', tipo: 11, ptoVta: 2, numero: 15, fecha: '20261208', cae: '76123456789012', caeVto: '20261218', ambiente: 'prod', qrUrl: 'https://www.afip.gob.ar/fe/qr/?p=abc' }
  const buf = ticket.ticketVenta({ settings, fiscal, ventaId: 9, fecha: '2026-12-08 10:00:00', items: [{ nombre: 'Alimento', cantidad: 1, precio_unitario: 1000, total_linea: 1000 }], subtotal: 1000, descuento: 0, total: 1000, recibido: 1000, cambio: 0, metodo_pago: 'Efectivo' })
  const s = buf.toString('latin1')
  assert.match(s, /FACTURA C/)
  assert.match(s, /Cod\. 011/)
  assert.match(s, /Nro: 00002-00000015/)
  assert.match(s, /CUIT: 20111111112/)
  assert.match(s, /Responsable Monotributo/)
  assert.match(s, /CAE: 76123456789012/)
  assert.match(s, /Vto\. CAE: 18\/12\/2026/)
  assert.match(s, /Inicio actividades: 15\/01\/2026/)
  assert.ok(buf.includes(Buffer.from([0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30])), 'imprime el QR')
  assert.ok(buf.includes(Buffer.from(fiscal.qrUrl)))
  assert.doesNotMatch(s, /HOMOLOGACION/)
})

test('el ticket pendiente avisa que no es valido como factura', () => {
  const settings = { imp_ancho: '80', arca_cuit: CUIT }
  const fiscal = { estado: 'pendiente', tipo: 11, ambiente: 'homo' }
  const s = ticket.ticketVenta({ settings, fiscal, ventaId: 1, fecha: '2026-12-08 10:00:00', items: [], subtotal: 0, descuento: 0, total: 0, recibido: 0, cambio: 0, metodo_pago: 'Efectivo' }).toString('latin1')
  assert.match(s, /No valido como factura/)
  assert.match(s, /HOMOLOGACION/)
  assert.doesNotMatch(s, /CAE:/)
  const html = ticket.ticketVentaHtml({ settings: { ...settings, imp_ancho: '58' }, fiscal: { ...fiscal, estado: 'autorizado', ptoVta: 2, numero: 3, fecha: '20261208', cae: '1', caeVto: '20261218' }, qrImg: 'data:image/png;base64,AAA', ventaId: 1, fecha: 'x', items: [], subtotal: 0, descuento: 0, total: 0, recibido: 0, cambio: 0, metodo_pago: 'E' })
  assert.match(html, /<img src="data:image\/png;base64,AAA"/)
  assert.match(html, /00002-00000003/)
})
