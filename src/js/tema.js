// Tema claro / oscuro / automatico. Se carga en el <head> (antes de pintar)
// para evitar el destello del tema claro al abrir la app en modo oscuro.
// La preferencia vive en settings.tema; localStorage guarda una copia solo
// para poder aplicarla antes de que cargue la base de datos.
(function () {
  var CLAVE = 'vitpos_tema'
  var VALIDOS = ['claro', 'oscuro', 'sistema']

  function leerCache () {
    try { return window.localStorage.getItem(CLAVE) } catch (_) { return null }
  }
  function guardarCache (pref) {
    try { window.localStorage.setItem(CLAVE, pref) } catch (_) {}
  }
  function sistemaOscuro () {
    return typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
  }

  var preferencia = 'claro'

  // pref: 'claro' | 'oscuro' | 'sistema'. Devuelve el tema efectivo ('claro' | 'oscuro').
  window.aplicarTema = function (pref) {
    if (VALIDOS.indexOf(pref) === -1) pref = 'claro'
    preferencia = pref
    guardarCache(pref)
    var efectivo = pref === 'sistema' ? (sistemaOscuro() ? 'oscuro' : 'claro') : pref
    document.documentElement.setAttribute('data-tema', efectivo)
    return efectivo
  }
  // en modo "sistema" acompana los cambios del sistema operativo
  if (typeof window.matchMedia === 'function') {
    var mq = window.matchMedia('(prefers-color-scheme: dark)')
    var alCambiar = function () { if (preferencia === 'sistema') window.aplicarTema('sistema') }
    if (mq.addEventListener) mq.addEventListener('change', alCambiar)
    else if (mq.addListener) mq.addListener(alCambiar)
  }

  window.aplicarTema(leerCache() || 'claro')
})()
