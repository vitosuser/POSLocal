'use strict'
// Genera la clave privada y el pedido de certificado (CSR) que se sube a ARCA
// ("Administracion de Certificados Digitales" en produccion o WSASS en homologacion).
// La clave privada nunca sale de esta PC.

const fs = require('fs')
const path = require('path')
const forge = require('node-forge')
const { cuitValido } = require('./config.js')

function generarClaveYCsr ({ cuit, nombre = 'vitpos', organizacion }) {
  const c = String(cuit || '').replace(/\D/g, '')
  if (!cuitValido(c)) throw new Error('Ingresá un CUIT válido antes de generar el certificado')
  const keys = forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 })
  const csr = forge.pki.createCertificationRequest()
  csr.publicKey = keys.publicKey
  const sujeto = [
    { shortName: 'C', value: 'AR' },
    { shortName: 'O', value: limpiar(organizacion || nombre) },
    { shortName: 'CN', value: limpiar(nombre) },
    { name: 'serialNumber', type: '2.5.4.5', value: `CUIT ${c}` }
  ]
  csr.setSubject(sujeto)
  csr.sign(keys.privateKey, forge.md.sha256.create())
  return {
    keyPem: forge.pki.privateKeyToPem(keys.privateKey),
    csrPem: forge.pki.certificationRequestToPem(csr)
  }
}

function limpiar (s) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w .-]/g, '').trim().slice(0, 60) || 'vitpos'
}

// Guarda la clave y el CSR en <dir>/<ambiente>-<cuit>-<fecha>.{key,csr}.
function guardarClaveYCsr (dir, ambiente, cuit, { keyPem, csrPem }) {
  fs.mkdirSync(dir, { recursive: true })
  const sello = new Date().toISOString().slice(0, 10).replace(/-/g, '')
  const base = path.join(dir, `${ambiente}-${String(cuit).replace(/\D/g, '')}-${sello}`)
  let keyPath = `${base}.key`
  let n = 1
  while (fs.existsSync(keyPath)) { keyPath = `${base}-${n}.key`; n++ }
  const csrPath = keyPath.replace(/\.key$/, '.csr')
  fs.writeFileSync(keyPath, keyPem, { mode: 0o600 })
  fs.writeFileSync(csrPath, csrPem)
  return { keyPath, csrPath }
}

module.exports = { generarClaveYCsr, guardarClaveYCsr }
