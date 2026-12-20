/* Google Wallet para la tarjeta de fidelidad · núcleo sin dependencias.
   Corre igual en Supabase Edge Functions (Deno) y en Node 22 (pruebas): solo usa fetch, WebCrypto, btoa y TextEncoder.

   Qué hace:
   · firmar JWT con la llave de la cuenta de servicio de Google (RS256);
   · pedir un token de acceso a Google para la API de Wallet;
   · armar la «clase» de cada barbería (nombre, color, logo) y el «objeto» de cada cliente (sellos, código QR);
   · crearlos o actualizarlos, y devolver el enlace «Guardar en Google Wallet».

   La llave privada llega desde un secreto de Supabase (GOOGLE_WALLET_CUENTA): nunca está en el repositorio ni en la página. */

const API = 'https://walletobjects.googleapis.com/walletobjects/v1';
const ALCANCE = 'https://www.googleapis.com/auth/wallet_object.issuer';
const URL_TOKEN = 'https://oauth2.googleapis.com/token';

// ---------- base64url y firma ----------
function b64url(bytes) {
  let bin = '';
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < u.length; i++) bin += String.fromCharCode(u[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const b64urlTexto = (s) => b64url(new TextEncoder().encode(s));

async function importarLlave(pem) {
  const cuerpo = String(pem).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(cuerpo);
  const der = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) der[i] = bin.charCodeAt(i);
  return crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
}

export async function firmarJWT(datos, llavePem) {
  const cabeza = b64urlTexto(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const cuerpo = b64urlTexto(JSON.stringify(datos));
  const llave = await importarLlave(llavePem);
  const firma = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', llave, new TextEncoder().encode(cabeza + '.' + cuerpo));
  return cabeza + '.' + cuerpo + '.' + b64url(firma);
}

// ---------- Cuenta de servicio ----------
/* Lee el JSON de la cuenta de servicio (el archivo que entrega Google Cloud). Solo usa client_email y private_key. */
export function leerCuenta(json) {
  let c;
  try { c = typeof json === 'string' ? JSON.parse(json) : json; } catch (e) { throw new Error('GOOGLE_WALLET_CUENTA no es un JSON válido.'); }
  if (!c || !c.client_email || !c.private_key) throw new Error('A GOOGLE_WALLET_CUENTA le falta client_email o private_key.');
  return { correo: c.client_email, llave: c.private_key };
}

let tokenGuardado = null;   // { valor, vence } — se reutiliza mientras dure (una hora)
export async function tokenAcceso(cuenta, opciones = {}) {
  const ahora = Math.floor((opciones.ahora || Date.now()) / 1000);
  if (tokenGuardado && tokenGuardado.correo === cuenta.correo && tokenGuardado.vence - 60 > ahora) return tokenGuardado.valor;
  const afirmacion = await firmarJWT({ iss: cuenta.correo, scope: ALCANCE, aud: URL_TOKEN, iat: ahora, exp: ahora + 3600 }, cuenta.llave);
  const r = await (opciones.fetch || fetch)(URL_TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + afirmacion
  });
  if (!r.ok) throw new Error('Google no entregó el token de acceso (' + r.status + '). Revisa la cuenta de servicio.');
  const d = await r.json();
  tokenGuardado = { correo: cuenta.correo, valor: d.access_token, vence: ahora + (d.expires_in || 3600) };
  return d.access_token;
}
export function olvidarToken() { tokenGuardado = null; }

// ---------- Armar la clase y el objeto ----------
const limpiarId = (s) => String(s).replace(/[^\w.-]/g, '_');
export const idClase = (emisor, barberiaId) => emisor + '.barberia-' + limpiarId(barberiaId);
export const idObjeto = (emisor, clienteId) => emisor + '.cliente-' + limpiarId(clienteId);

/* Mismo código que muestra la tarjeta web (app.js): dos iniciales de la barbería + Nº de 4 cifras. */
export function codigoTarjeta(nombreBarberia, numero) {
  const p = String(nombreBarberia || '').replace(/[^\p{L}\s]/gu, ' ').trim().split(/\s+/).slice(0, 2).map((w) => w.charAt(0)).join('');
  const ini = (p.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase() || 'BC').slice(0, 2);
  return ini + '-' + String(numero).padStart(4, '0');
}

/* El logo para Google tiene que ser una dirección https pública. Uno subido desde Ajustes (data:) no sirve:
   en ese caso va el logo por defecto. */
const logoPublico = (logo, porDefecto) => (/^https:\/\//i.test(String(logo || '')) ? logo : porDefecto);

export function armarClase({ emisor, barberia, ajustes, logoPorDefecto }) {
  return {
    id: idClase(emisor, barberia.id),
    issuerName: barberia.nombre,
    programName: 'Tarjeta de cliente',
    programLogo: {
      sourceUri: { uri: logoPublico(ajustes.logo, logoPorDefecto) },
      contentDescription: { defaultValue: { language: 'es-419', value: 'Logo de ' + barberia.nombre } }
    },
    hexBackgroundColor: ajustes.color || '#c08f55',
    countryCode: 'CL',
    reviewStatus: 'UNDER_REVIEW'
  };
}

export function armarObjeto({ emisor, barberia, ajustes, cliente, urlTarjeta }) {
  const meta = ajustes.sellos_meta, tiene = Math.min(cliente.sellos, meta);
  const falta = Math.max(0, meta - cliente.sellos);
  const premio = String(ajustes.premio || 'Corte gratis');
  const premioMin = premio.charAt(0).toLowerCase() + premio.slice(1);
  const estado = falta === 0 ? 'Tienes tu ' + premioMin + ' listo para canjear.'
    : 'Te ' + (falta === 1 ? 'falta 1 sello' : 'faltan ' + falta + ' sellos') + ' para tu ' + premioMin + '.';
  const codigo = codigoTarjeta(barberia.nombre, cliente.numero);
  const url = urlTarjeta.replace(/#.*$/, '') + '#tarjeta/' + cliente.token;
  return {
    id: idObjeto(emisor, cliente.id),
    classId: idClase(emisor, barberia.id),
    state: 'ACTIVE',
    accountId: codigo,
    accountName: cliente.nombre,
    loyaltyPoints: { label: 'Sellos', balance: { string: tiene + '/' + meta } },
    barcode: { type: 'QR_CODE', value: url, alternateText: codigo },
    textModulesData: [
      { id: 'estado', header: 'Tu tarjeta', body: estado },
      { id: 'regla', header: 'Premio', body: 'Cada ' + meta + ' cortes: ' + premioMin + '.' }
    ],
    linksModuleData: { uris: [{ id: 'tarjeta', uri: url, description: 'Ver mi tarjeta' }] }
  };
}

// ---------- Hablar con la API ----------
/* Actualiza; si todavía no existe (404), lo crea. Así sirve igual la primera vez y las siguientes. */
async function guardarRecurso(tipo, recurso, token, f) {
  const cabeceras = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  const put = await f(API + '/' + tipo + '/' + encodeURIComponent(recurso.id), { method: 'PUT', headers: cabeceras, body: JSON.stringify(recurso) });
  if (put.ok) return 'actualizado';
  if (put.status !== 404) throw new Error('Google rechazó ' + tipo + ' (' + put.status + '): ' + (await put.text()).slice(0, 300));
  const post = await f(API + '/' + tipo, { method: 'POST', headers: cabeceras, body: JSON.stringify(recurso) });
  if (!post.ok) throw new Error('Google no creó ' + tipo + ' (' + post.status + '): ' + (await post.text()).slice(0, 300));
  return 'creado';
}

/* Solo actualiza el objeto de un cliente si ya lo guardó en su Wallet. Si no existe, no hace nada. */
async function actualizarSiExiste(tipo, recurso, token, f) {
  const r = await f(API + '/' + tipo + '/' + encodeURIComponent(recurso.id), {
    method: 'PUT', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(recurso)
  });
  if (r.ok) return 'actualizado';
  if (r.status === 404) return 'sin-pase';
  throw new Error('Google rechazó ' + tipo + ' (' + r.status + '): ' + (await r.text()).slice(0, 300));
}

/* Deja lista la clase y el objeto, y devuelve el enlace para que el cliente la guarde en su Wallet. */
export async function enlaceGuardar(datos, entorno, opciones = {}) {
  const f = opciones.fetch || fetch;
  const cuenta = leerCuenta(entorno.cuenta);
  const token = await tokenAcceso(cuenta, { fetch: f, ahora: opciones.ahora });
  const base = { emisor: entorno.emisor, logoPorDefecto: entorno.logoPorDefecto, urlTarjeta: entorno.urlTarjeta, ...datos };
  await guardarRecurso('loyaltyClass', armarClase(base), token, f);
  const objeto = armarObjeto(base);
  await guardarRecurso('loyaltyObject', objeto, token, f);
  const ahora = Math.floor((opciones.ahora || Date.now()) / 1000);
  const jwt = await firmarJWT({
    iss: cuenta.correo, aud: 'google', typ: 'savetowallet', iat: ahora,
    origins: entorno.origenes || [],
    payload: { loyaltyObjects: [{ id: objeto.id }] }
  }, cuenta.llave);
  return 'https://pay.google.com/gp/v/save/' + jwt;
}

/* Después de marcar una visita, canjear o deshacer: pone los sellos al día en el Wallet del cliente. */
export async function actualizarCliente(datos, entorno, opciones = {}) {
  const f = opciones.fetch || fetch;
  const token = await tokenAcceso(leerCuenta(entorno.cuenta), { fetch: f, ahora: opciones.ahora });
  return actualizarSiExiste('loyaltyObject', armarObjeto({ emisor: entorno.emisor, urlTarjeta: entorno.urlTarjeta, ...datos }), token, f);
}

/* Cuando el dueño cambia nombre, color o logo: actualiza la clase (todas las tarjetas de esa barbería cambian). */
export async function actualizarBarberia(datos, entorno, opciones = {}) {
  const f = opciones.fetch || fetch;
  const token = await tokenAcceso(leerCuenta(entorno.cuenta), { fetch: f, ahora: opciones.ahora });
  return actualizarSiExiste('loyaltyClass', armarClase({ emisor: entorno.emisor, logoPorDefecto: entorno.logoPorDefecto, ...datos }), token, f);
}
