/**
 * Sinapsis Preu - TIENDA: catálogo y pedidos (2026-11-28)
 * ============================================
 * La landing sinapsispreu.com (proyecto landing_sinapsispreu) lee el catálogo y registra pedidos aquí.
 *
 * HOJAS (en el CORE_SPREADSHEET_ID; se crean solas la primera vez):
 *  catalogo  id | nombre | descripcion | precio | categoria | etiqueta | activo | orden
 *            → se edita a mano en el Sheets: cambiar un precio o poner activo=NO se refleja en la web
 *              (cache de 10 min; o ejecutar tiendaLimpiarCache()).
 *  pedidos   pedido | fecha | estado | nombre | celular | dni | email | universidad | detalle | items_json
 *            | total | pago | nota | origen | actualizado_por | actualizado
 *            → estados: pendiente → pagado → entregado  (o anulado). Se gestionan desde el panel admin.
 *
 * SEGURIDAD
 *  - El precio y el total los calcula el SERVIDOR con la hoja `catalogo`: el navegador solo manda id + cantidad.
 *  - Todo texto del cliente pasa por safeCell_ (evita inyección de fórmulas).
 *  - Límite anti-spam: 5 pedidos por celular cada hora y 60 por hora en total (CacheService).
 *  - Mismo token de la API (main.gs) que ya usa simulacros.sinapsispreu.com.
 */

const TIENDA_CATALOGO_HEADERS_ = ['id', 'nombre', 'descripcion', 'precio', 'categoria', 'etiqueta', 'activo', 'orden'];
const TIENDA_PEDIDOS_HEADERS_ = ['pedido', 'fecha', 'estado', 'nombre', 'celular', 'dni', 'email', 'universidad', 'detalle',
  'items_json', 'total', 'pago', 'nota', 'origen', 'actualizado_por', 'actualizado'];
const TIENDA_ESTADOS_ = ['pendiente', 'pagado', 'entregado', 'anulado'];
const TIENDA_PAGOS_ = ['yape', 'plin', 'transferencia', 'efectivo'];
const TIENDA_CACHE_KEY_ = 'tienda_catalogo_v1';

/** Catálogo inicial (precios de los flyers). Solo se usa para crear la hoja la primera vez. */
const TIENDA_CATALOGO_INICIAL_ = [
  ['libro-tipo-unap', 'Libro Tipo UNAP', 'Preguntas de admisión de los 18 cursos ordenadas por tema. Ediciones Ciencias, Matemáticas y Letras. Incluye Quizizz de todas las preguntas.', 29.9, 'libros', 'Incluye Quizizz', 'SI', 1],
  ['pack-cepreuna', 'Pack CEPREUNA', 'Solucionarios, Quizizz, simulacros y clases grabadas del ciclo, de la semana 1 a la 16.', 50, 'cepre', 'Semanas 1–16', 'SI', 2],
  ['simulacro-unap', 'Simulacro UNAP físico / virtual', 'Examen simulacro calificado según el prospecto de admisión, para Ingenierías, Biomédicas y Sociales.', 10, 'simulacros', '', 'SI', 3],
  ['cuadernillos-3-areas', 'Cuadernillos resueltos · 3 áreas', 'Ingenierías, Biomédicas y Sociales, con solución paso a paso.', 30, 'libros', '', 'SI', 4],
  ['quizizz-cepreuna-area', 'Quizizz CEPREUNA por área', 'Preguntas reales fijas que reducen tu banco de estudio. Elige Ingenierías, Biomédicas o Sociales.', 20, 'cepre', '', 'SI', 5],
  ['examenes-general', 'Exámenes pasados · General', 'Archivo de exámenes anteriores del examen General de la UNA.', 10, 'examenes', '', 'SI', 6],
  ['examenes-cepreuna', 'Exámenes pasados · CEPREUNA', 'Archivo de exámenes anteriores de CEPREUNA.', 10, 'examenes', '', 'SI', 7],
];

// ---------------------------------------------------------------- hojas
function tiendaSs_() {
  if (!CORE_SPREADSHEET_ID) throw new Error('CORE_SPREADSHEET_ID no configurado. Ejecuta setupCore() primero.');
  return SpreadsheetApp.openById(CORE_SPREADSHEET_ID);
}

function tiendaHoja_(nombre, headers, filasIniciales) {
  const ss = tiendaSs_();
  let sh = ss.getSheetByName(nombre);
  if (!sh) {
    sh = ss.insertSheet(nombre);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
    if (filasIniciales && filasIniciales.length) {
      sh.getRange(2, 1, filasIniciales.length, headers.length).setValues(filasIniciales);
    }
  }
  return sh;
}

function tiendaLeer_(sh) {
  const v = sh.getDataRange().getValues();
  const h = v.shift().map(function (x) { return String(x).trim().toLowerCase(); });
  return v.map(function (fila, i) {
    const o = { _fila: i + 2 };
    h.forEach(function (k, j) { o[k] = fila[j]; });
    return o;
  });
}

// ---------------------------------------------------------------- catálogo
function tiendaCatalogo_() {
  const cache = CacheService.getScriptCache();
  const enCache = cache.get(TIENDA_CACHE_KEY_);
  if (enCache) return JSON.parse(enCache);
  const sh = tiendaHoja_('catalogo', TIENDA_CATALOGO_HEADERS_, TIENDA_CATALOGO_INICIAL_);
  const productos = tiendaLeer_(sh)
    .filter(function (p) { return String(p.id || '').trim() && String(p.activo || 'SI').trim().toUpperCase() !== 'NO'; })
    .map(function (p) {
      return {
        id: String(p.id).trim(),
        nombre: String(p.nombre || '').trim(),
        descripcion: String(p.descripcion || '').trim(),
        precio: Math.round(Number(p.precio) * 100) / 100,
        categoria: String(p.categoria || 'otros').trim().toLowerCase(),
        etiqueta: String(p.etiqueta || '').trim(),
        orden: Number(p.orden) || 99,
      };
    })
    .filter(function (p) { return p.nombre && p.precio > 0; })
    .sort(function (a, b) { return a.orden - b.orden; });
  cache.put(TIENDA_CACHE_KEY_, JSON.stringify(productos), 600);
  return productos;
}

/** Ejecutar desde el editor tras cambiar precios en la hoja `catalogo`, para verlos al instante. */
function tiendaLimpiarCache() { CacheService.getScriptCache().remove(TIENDA_CACHE_KEY_); }

function handleGetCatalogo_() {
  return { productos: tiendaCatalogo_(), moneda: 'PEN' };
}

// ---------------------------------------------------------------- pedidos
function tiendaLimite_(clave, max) {
  const cache = CacheService.getScriptCache();
  const n = Number(cache.get(clave) || 0);
  if (n >= max) return false;
  cache.put(clave, String(n + 1), 3600);
  return true;
}

function tiendaLimpiarCelular_(c) {
  let d = String(c || '').replace(/\D/g, '');
  if (d.length === 11 && d.indexOf('51') === 0) d = d.substring(2);
  return d;
}

function handleCrearPedido_(ctx) {
  const p = ctx.params;
  const nombre = String(p.nombre || '').trim();
  if (nombre.length < 3 || nombre.length > 80) throw new Error('Escribe tu nombre completo.');
  const celular = tiendaLimpiarCelular_(p.celular);
  if (!/^9\d{8}$/.test(celular)) throw new Error('Celular inválido: deben ser 9 dígitos y empezar con 9.');
  const pago = String(p.pago || 'yape').toLowerCase();
  if (TIENDA_PAGOS_.indexOf(pago) < 0) throw new Error('Método de pago no válido.');

  let items = p.items;
  if (typeof items === 'string') { try { items = JSON.parse(items); } catch (e) { items = null; } }
  if (!Array.isArray(items) || !items.length || items.length > 20) throw new Error('Tu carrito está vacío.');

  const catalogo = {};
  tiendaCatalogo_().forEach(function (x) { catalogo[x.id] = x; });
  const lineas = [];
  let total = 0;
  items.forEach(function (it) {
    const prod = catalogo[String(it && it.id || '')];
    if (!prod) throw new Error('Un producto de tu carrito ya no está disponible. Recarga la página.');
    const cant = Math.max(1, Math.min(20, Math.floor(Number(it.cantidad) || 1)));
    const opcion = it.opcion ? String(it.opcion).substring(0, 40) : '';
    const sub = Math.round(prod.precio * cant * 100) / 100;
    total += sub;
    lineas.push({ id: prod.id, nombre: prod.nombre, opcion: opcion, cantidad: cant, precio: prod.precio, subtotal: sub });
  });
  total = Math.round(total * 100) / 100;

  if (!tiendaLimite_('tienda_cel_' + celular, 5)) throw new Error('Ya registraste varios pedidos. Escríbenos por WhatsApp y te atendemos.');
  if (!tiendaLimite_('tienda_total_hora', 60)) throw new Error('Estamos recibiendo muchos pedidos. Inténtalo en unos minutos o escríbenos por WhatsApp.');

  const detalle = lineas.map(function (l) {
    return l.cantidad + ' × ' + l.nombre + (l.opcion ? ' (' + l.opcion + ')' : '') + ' — S/ ' + l.subtotal.toFixed(2);
  }).join('\n');

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = tiendaHoja_('pedidos', TIENDA_PEDIDOS_HEADERS_);
    const ahora = new Date();
    const id = 'SP-' + Utilities.formatDate(ahora, 'America/Lima', 'yyMMdd') + '-' + String(sh.getLastRow()).padStart(4, '0');
    sh.appendRow([
      id, ahora, 'pendiente', safeCell_(nombre, 80), "'" + celular,
      p.dni ? "'" + String(p.dni).trim() : '', safeCell_(p.email || '', 120), safeCell_(p.universidad || '', 40),
      safeCell_(detalle, 2000), JSON.stringify(lineas), total, pago, safeCell_(p.nota || '', 300),
      safeCell_(p.origen || 'sinapsispreu.com', 60), '', '',
    ]);
    return { pedido: id, total: total, items: lineas, estado: 'pendiente' };
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------- panel admin (google.script.run)
function adminPedidos(filtro) {
  adminAssert_();
  const sh = tiendaHoja_('pedidos', TIENDA_PEDIDOS_HEADERS_);
  const tz = 'America/Lima';
  let filas = tiendaLeer_(sh).map(function (r) {
    return {
      pedido: String(r.pedido), estado: String(r.estado || 'pendiente'), nombre: String(r.nombre || ''),
      celular: String(r.celular || ''), dni: String(r.dni || ''), detalle: String(r.detalle || ''),
      total: Number(r.total) || 0, pago: String(r.pago || ''), nota: String(r.nota || ''),
      fecha: r.fecha instanceof Date ? Utilities.formatDate(r.fecha, tz, 'dd/MM/yyyy HH:mm') : String(r.fecha || ''),
      actualizadoPor: String(r.actualizado_por || ''),
    };
  }).reverse();
  if (filtro && filtro !== 'todos') filas = filas.filter(function (x) { return x.estado === filtro; });
  const resumen = { pendiente: 0, pagado: 0, entregado: 0, anulado: 0, ventas: 0 };
  tiendaLeer_(sh).forEach(function (r) {
    const e = String(r.estado || 'pendiente');
    if (resumen[e] !== undefined) resumen[e]++;
    if (e === 'pagado' || e === 'entregado') resumen.ventas += Number(r.total) || 0;
  });
  resumen.ventas = Math.round(resumen.ventas * 100) / 100;
  return { pedidos: filas.slice(0, 200), resumen: resumen };
}

function adminPedidoEstado(datos) {
  adminAssert_();
  const estado = String(datos && datos.estado || '');
  if (TIENDA_ESTADOS_.indexOf(estado) < 0) throw new Error('Estado no válido');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const sh = tiendaHoja_('pedidos', TIENDA_PEDIDOS_HEADERS_);
    const fila = tiendaLeer_(sh).filter(function (r) { return String(r.pedido) === String(datos.pedido); })[0];
    if (!fila) throw new Error('Pedido no encontrado');
    const col = function (k) { return TIENDA_PEDIDOS_HEADERS_.indexOf(k) + 1; };
    sh.getRange(fila._fila, col('estado')).setValue(estado);
    if (datos.nota !== undefined) sh.getRange(fila._fila, col('nota')).setValue(safeCell_(datos.nota, 300));
    sh.getRange(fila._fila, col('actualizado_por')).setValue(Session.getActiveUser().getEmail() || 'admin');
    sh.getRange(fila._fila, col('actualizado')).setValue(new Date());
  } finally { lock.releaseLock(); }
  return adminPedidos(datos.filtro || 'todos');
}
