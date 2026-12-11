'use strict'

const { contextBridge, ipcRenderer } = require('electron')

function invoke (canal, arg) {
  return ipcRenderer.invoke(canal, arg)
}

const api = {
  productos: {
    listar: (filtro) => invoke('productos:list', filtro),
    obtener: (codigo) => invoke('productos:get', codigo),
    guardar: (producto) => invoke('productos:save', producto),
    eliminar: (codigo) => invoke('productos:remove', codigo),
    renombrarCategoria: (desde, hasta) => invoke('productos:renombrarCategoria', { desde, hasta })
  },
  busquedas: {
    registrar: (texto) => invoke('busquedas:registrar', texto),
    listar: () => invoke('busquedas:listar'),
    eliminar: (texto) => invoke('busquedas:eliminar', texto)
  },
  ventas: {
    crear: (datos) => invoke('ventas:create', datos),
    listar: (filtro) => invoke('ventas:list', filtro),
    detalle: (id) => invoke('ventas:detail', id),
    anular: (id) => invoke('ventas:annul', id),
    totales: (filtro) => invoke('ventas:totales', filtro)
  },
  stock: {
    ajustar: (datos) => invoke('stock:adjust', datos),
    movimientos: (datos) => invoke('stock:movimientos', datos)
  },
  deudores: {
    listar: (filtro) => invoke('deudores:list', filtro),
    obtener: (dni) => invoke('deudores:get', dni),
    guardar: (deudor) => invoke('deudores:save', deudor),
    eliminar: (dni) => invoke('deudores:remove', dni),
    pago: (datos) => invoke('deudores:pago', datos),
    ajustar: (datos) => invoke('deudores:ajustar', datos)
  },
  proveedores: {
    listar: () => invoke('proveedores:list'),
    obtener: (id) => invoke('proveedores:get', id),
    guardar: (proveedor) => invoke('proveedores:save', proveedor),
    eliminar: (id) => invoke('proveedores:remove', id)
  },
  compras: {
    listar: (filtro) => invoke('compras:list', filtro),
    obtener: (id) => invoke('compras:get', id),
    guardar: (compra) => invoke('compras:save', compra),
    eliminar: (id) => invoke('compras:remove', id),
    adjuntarFactura: (id) => invoke('compras:adjuntar', id),
    verFactura: (id) => invoke('compras:verFactura', id),
    verArchivo: (archivoId) => invoke('compras:verArchivo', archivoId),
    quitarArchivo: (archivoId) => invoke('compras:quitarArchivo', archivoId),
    leerFactura: (opciones) => invoke('compras:leerFactura', opciones),
    recruzar: (datos) => invoke('compras:recruzar', datos),
    estadisticas: (filtro) => invoke('compras:estadisticas', filtro)
  },
  ia: {
    estado: () => invoke('ia:estado'),
    guardarClave: (clave) => invoke('ia:guardarClave', clave),
    borrarClave: () => invoke('ia:borrarClave'),
    probar: () => invoke('ia:probar')
  },
  settings: {
    getAll: () => invoke('settings:getAll'),
    setMany: (datos) => invoke('settings:setMany', datos)
  },
  backup: {
    ahora: () => invoke('backup:now'),
    estado: () => invoke('backup:estado')
  },
  reportes: {
    generar: (filtro) => invoke('reportes:generar', filtro),
    exportarPdf: (filtro) => invoke('reportes:pdf', filtro)
  },
  impresora: {
    estado: () => invoke('printer:estado'),
    probar: () => invoke('printer:probar'),
    imprimirVenta: (id) => invoke('printer:imprimirVenta', id)
  },
  app: {
    info: () => invoke('app:info')
  },
  dialog: {
    openFolder: (opciones) => invoke('dialog:openFolder', opciones),
    verificarCarpeta: (ruta) => invoke('dialog:verificarCarpeta', ruta)
  }
}

contextBridge.exposeInMainWorld('api', api)