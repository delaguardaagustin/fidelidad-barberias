/* Elige de dónde salen los datos, según config.js:
   · MODO 'demo' (lo publicado hoy): todo queda en este navegador, con datos de ejemplo (datos-local.js).
   · MODO 'real': base compartida en Supabase (datos-supabase.js), con cuentas para el personal.
   Con ?demo en la dirección se fuerza la demo aunque config.js diga 'real' (sirve para mostrarla).

   Demo para una barbería en particular (para mandársela a un prospecto), por ejemplo:
     ?barberia=Barbería%20Ulloa&color=c4473a&wa=12345678&logo=logos/ulloa.png
   barberia (nombre, obligatorio) · color (hex sin #) · wa (8 dígitos después del +56 9) · sellos (4 a 15)
   dias (5 a 90) · premio · precio (de un corte, en pesos) · logo (https o ruta dentro del sitio).
   Los datos de esa demo se guardan aparte de la demo general. */
import { CONFIG } from './config.js';

const recortar = (v, max) => String(v || '').trim().replace(/\s+/g, ' ').slice(0, max);
const entero = (v, min, max) => { const n = parseInt(v, 10); return n >= min && n <= max ? n : null; };
function logoSeguro(v) {
  v = String(v || '').trim();
  if (/^https:\/\/[^\s"'<>]+$/i.test(v)) return v;
  if (/^[\w./-]+\.(png|jpe?g|webp|svg)$/i.test(v) && v.indexOf('..') < 0 && v.charAt(0) !== '/') return v;
  return '';
}
/* Lee el perfil de barbería de la dirección. Devuelve null si no hay ?barberia=. */
export function perfilDesdeDireccion(busqueda) {
  const q = new URLSearchParams(busqueda == null ? location.search : busqueda);
  const nombre = recortar(q.get('barberia'), 40);
  if (nombre.length < 2) return null;
  const config = { nombre };
  const color = String(q.get('color') || '').replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(color)) config.color = '#' + color.toLowerCase();
  const wa = String(q.get('wa') || '').replace(/\D+/g, '').slice(-8);
  if (wa.length === 8) config.whatsapp = wa;
  const sellos = entero(q.get('sellos'), 4, 15); if (sellos) config.sellos = sellos;
  const dias = entero(q.get('dias'), 5, 90); if (dias) config.dias = dias;
  const premio = recortar(q.get('premio'), 40); if (premio.length >= 3) config.premio = premio;
  const precio = entero(q.get('precio'), 0, 1000000);
  config.precio = precio == null ? 0 : precio;   // sin precio real no se muestra la estimación en pesos
  config.logo = logoSeguro(q.get('logo'));
  const clave = nombre.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'barberia';
  return { clave, config, firma: JSON.stringify(config) };
}

export async function crearDatos() {
  const forzarDemo = new URLSearchParams(location.search).has('demo');
  if (CONFIG.MODO === 'real' && !forzarDemo) {
    if (!CONFIG.SUPABASE_URL || !CONFIG.SUPABASE_CLAVE_PUBLICA || /TU-PROYECTO|EJEMPLO/i.test(CONFIG.SUPABASE_URL + CONFIG.SUPABASE_CLAVE_PUBLICA)) {
      throw new Error('Falta completar la conexión en config.js (ver config.ejemplo.js).');
    }
    const { crearDatosSupabase } = await import('./datos-supabase.js');
    return crearDatosSupabase(CONFIG);
  }
  const { crearDatosLocal } = await import('./datos-local.js');
  const perfil = perfilDesdeDireccion();
  const datos = crearDatosLocal(perfil);
  datos.perfil = !!perfil;   // demo preparada para una barbería en particular
  return datos;
}
