'use strict'
// WSAA: autenticacion. Firma un TRA (ticket de requerimiento de acceso) en
// CMS/PKCS#7 con el certificado del contribuyente y obtiene token + sign,
// validos por ~12 h. El TA se cachea en la tabla arca_ta.

const fs = require('fs')
const forge = require('node-forge')
const { urls } = require('./config.js')
const { postSoap, tag, decodificar } = require('./soap.js')

const MARGEN_MS = 10 * 60 * 1000 // renovar 10 min antes de que venza

function isoConOffset (d) {
  const p = (n) => String(n).padStart(2, '0')
  const off = -d.getTimezoneOffset()
  const sig = off >= 0 ? '+' : '-'
  const abs = Math.abs(off)
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
    `${sig}${p(Math.floor(abs / 60))}:${p(abs % 60)}`
}

function crearTra (servicio, ahora = new Date()) {
  const desde = new Date(ahora.getTime() - 10 * 60 * 1000)
  const hasta = new Date(ahora.getTime() + 10 * 60 * 1000)
  return '<?xml version="1.0" encoding="UTF-8"?>' +
    '<loginTicketRequest version="1.0"><header>' +
    `<uniqueId>${Math.floor(ahora.getTime() / 1000)}</uniqueId>` +
    `<generationTime>${isoConOffset(desde)}</generationTime>` +
    `<expirationTime>${isoConOffset(hasta)}</expirationTime>` +
    `</header><service>${servicio}</service></loginTicketRequest>`
}

// Devuelve el CMS firmado (DER) en base64, con el contenido incluido.
function firmarTra (tra, certPem, keyPem) {
  const cert = forge.pki.certificateFromPem(certPem)
  const key = forge.pki.privateKeyFromPem(keyPem)
  const p7 = forge.pkcs7.createSignedData()
  p7.content = forge.util.createBuffer(tra, 'utf8')
  p7.addCertificate(cert)
  p7.addSigner({
    key,
    certificate: cert,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime, value: new Date() }
    ]
  })
  p7.sign()
  const der = forge.asn1.toDer(p7.toAsn1()).getBytes()
  return forge.util.encode64(der)
}

function sobreLoginCms (cmsB64) {
  return '<?xml version="1.0" encoding="UTF-8"?>' +
    '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" ' +
    'xmlns:wsaa="http://wsaa.view.sua.dvadac.desein.afip.gov">' +
    '<soapenv:Header/><soapenv:Body><wsaa:loginCms>' +
    `<wsaa:in0>${cmsB64}</wsaa:in0>` +
    '</wsaa:loginCms></soapenv:Body></soapenv:Envelope>'
}

function leerTaCache (db, servicio, cfg, ahora = Date.now()) {
  const fila = db.prepare('SELECT * FROM arca_ta WHERE servicio = ? AND ambiente = ? AND cuit = ?')
    .get(servicio, cfg.ambiente, cfg.cuit)
  if (!fila) return null
  if (new Date(fila.vence).getTime() - MARGEN_MS <= ahora) return null
  return { token: fila.token, sign: fila.sign, vence: fila.vence }
}

function guardarTaCache (db, servicio, cfg, ta) {
  db.prepare(`INSERT INTO arca_ta (servicio, ambiente, cuit, token, sign, vence) VALUES (?,?,?,?,?,?)
              ON CONFLICT(servicio, ambiente, cuit) DO UPDATE SET token = excluded.token, sign = excluded.sign, vence = excluded.vence`)
    .run(servicio, cfg.ambiente, cfg.cuit, ta.token, ta.sign, ta.vence)
}

function leerArchivo (ruta, que) {
  try {
    return fs.readFileSync(ruta, 'utf8')
  } catch (e) {
    throw new Error(`No se pudo leer ${que} en "${ruta}": ${e.message}`)
  }
}

async function obtenerTa (db, cfg, { servicio = 'wsfe', fetchImpl } = {}) {
  const enCache = leerTaCache(db, servicio, cfg)
  if (enCache) return enCache
  const certPem = leerArchivo(cfg.certPath, 'el certificado')
  const keyPem = leerArchivo(cfg.keyPath, 'la clave privada')
  let cms
  try {
    cms = firmarTra(crearTra(servicio), certPem, keyPem)
  } catch (e) {
    throw new Error('No se pudo firmar el pedido a ARCA. Revisá que el certificado y la clave correspondan: ' + e.message)
  }
  let respuesta
  try {
    respuesta = await postSoap(urls(cfg.ambiente).wsaa, '""', sobreLoginCms(cms), { fetchImpl })
  } catch (e) {
    if (e.fault && /alreadyAuthenticated|ya posee un TA/i.test(e.fault)) {
      throw new Error('ARCA indica que ya hay un ticket de acceso vigente, pero no está guardado en esta PC. Esperá unos minutos (hasta 12 h como máximo) y reintentá.')
    }
    throw e
  }
  const ticketXml = decodificar(tag(respuesta, 'loginCmsReturn'))
  const ta = {
    token: tag(ticketXml, 'token'),
    sign: tag(ticketXml, 'sign'),
    vence: tag(ticketXml, 'expirationTime')
  }
  if (!ta.token || !ta.sign) throw new Error('Respuesta inválida de WSAA (sin token/sign)')
  guardarTaCache(db, servicio, cfg, ta)
  return ta
}

module.exports = { obtenerTa, crearTra, firmarTra, sobreLoginCms, leerTaCache, guardarTaCache, isoConOffset }
