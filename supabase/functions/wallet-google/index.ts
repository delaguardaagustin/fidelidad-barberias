// Función de Supabase: «Guardar en Google Wallet» para la tarjeta de fidelidad.
//
// Acciones (POST con JSON):
//   { accion: 'guardar', token }            → la llama la tarjeta del cliente (sin cuenta). Devuelve { url }.
//   { accion: 'actualizar', cliente_id }    → la llama el panel después de marcar, canjear o deshacer.
//   { accion: 'actualizar_barberia' }       → la llama el panel cuando el dueño guarda los ajustes.
//
// Quién puede qué:
//   · 'guardar' solo necesita el enlace secreto de la tarjeta (el mismo del QR).
//   · 'actualizar' y 'actualizar_barberia' usan la sesión del barbero: la base (RLS) solo le deja leer
//     clientes de su propia barbería, así que no puede tocar tarjetas ajenas.
//
// Secretos (Supabase > Edge Functions > Secrets; nunca en el repositorio):
//   GOOGLE_WALLET_CUENTA   JSON completo de la cuenta de servicio de Google Cloud
//   GOOGLE_WALLET_EMISOR   Issuer ID de la consola de Google Pay y Wallet (solo números)
//   TARJETA_URL            dirección pública de la tarjeta, por ejemplo https://fidelidad.sentry-code.cl/
//   LOGO_POR_DEFECTO       (opcional) logo https para barberías sin logo público
// SUPABASE_URL, SUPABASE_ANON_KEY y SUPABASE_SERVICE_ROLE_KEY los pone Supabase solo.
//
// Se publica con:  supabase functions deploy wallet-google --no-verify-jwt
// (--no-verify-jwt porque la tarjeta del cliente no tiene sesión; la función revisa la sesión ella misma).

import { createClient } from 'npm:@supabase/supabase-js@2.49.4';
import { enlaceGuardar, actualizarCliente, actualizarBarberia } from './nucleo.js';

const TARJETA_URL = Deno.env.get('TARJETA_URL') ?? '';
const ORIGEN = TARJETA_URL ? new URL(TARJETA_URL).origin : '*';
const CORS = {
  'access-control-allow-origin': ORIGEN,
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
  vary: 'origin'
};
const responder = (cuerpo: unknown, estado = 200) =>
  new Response(JSON.stringify(cuerpo), { status: estado, headers: { ...CORS, 'content-type': 'application/json' } });

function entorno() {
  const cuenta = Deno.env.get('GOOGLE_WALLET_CUENTA'), emisor = Deno.env.get('GOOGLE_WALLET_EMISOR');
  if (!cuenta || !emisor || !TARJETA_URL) throw new Error('Falta configurar Google Wallet en los secretos de la función.');
  return {
    cuenta, emisor, urlTarjeta: TARJETA_URL, origenes: [ORIGEN],
    logoPorDefecto: Deno.env.get('LOGO_POR_DEFECTO') ?? new URL('iconos/icono-512.png', TARJETA_URL).href
  };
}

const URL_SB = Deno.env.get('SUPABASE_URL')!;
const admin = () => createClient(URL_SB, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const comoUsuario = (auth: string) =>
  createClient(URL_SB, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });

const COLS_CLIENTE = 'id, barberia_id, numero, nombre, token, sellos';

/* Lee barbería y ajustes con el mismo cliente con que se leyó la tarjeta (admin o la sesión del barbero). */
async function barberiaYAjustes(sb: ReturnType<typeof createClient>, barberiaId: string) {
  const [b, a] = await Promise.all([
    sb.from('barberias').select('id, nombre, activa').eq('id', barberiaId).single(),
    sb.from('ajustes').select('color, sellos_meta, premio, logo').eq('barberia_id', barberiaId).single()
  ]);
  if (b.error || a.error || !b.data?.activa) return null;
  return { barberia: b.data, ajustes: a.data };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return responder({ error: 'Método no permitido.' }, 405);
  let pedido: Record<string, unknown>;
  try { pedido = await req.json(); } catch { return responder({ error: 'Pedido inválido.' }, 400); }

  try {
    const env = entorno();

    if (pedido.accion === 'guardar') {
      const token = String(pedido.token ?? '');
      if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return responder({ error: 'No encontramos tu tarjeta.' }, 404);
      const sb = admin();
      const { data: cliente } = await sb.from('clientes').select(COLS_CLIENTE).eq('token', token).maybeSingle();
      if (!cliente) return responder({ error: 'No encontramos tu tarjeta.' }, 404);
      const ba = await barberiaYAjustes(sb, cliente.barberia_id);
      if (!ba) return responder({ error: 'No encontramos tu tarjeta.' }, 404);
      return responder({ url: await enlaceGuardar({ ...ba, cliente }, env) });
    }

    // Desde aquí, solo personal de la barbería con sesión iniciada.
    const auth = req.headers.get('authorization') ?? '';
    const sb = comoUsuario(auth);
    const { data: usuario } = await sb.auth.getUser();
    if (!usuario?.user) return responder({ error: 'Inicia sesión en el panel.' }, 401);

    if (pedido.accion === 'actualizar') {
      const { data: cliente } = await sb.from('clientes').select(COLS_CLIENTE).eq('id', String(pedido.cliente_id ?? '')).maybeSingle();
      if (!cliente) return responder({ error: 'Cliente no encontrado.' }, 404);   // o es de otra barbería: RLS no lo deja ver
      const ba = await barberiaYAjustes(sb, cliente.barberia_id);
      if (!ba) return responder({ error: 'Cliente no encontrado.' }, 404);
      return responder({ resultado: await actualizarCliente({ ...ba, cliente }, env) });
    }

    if (pedido.accion === 'actualizar_barberia') {
      const { data: p } = await sb.from('personal').select('barberia_id, rol').eq('usuario_id', usuario.user.id).limit(1).maybeSingle();
      if (!p || p.rol !== 'dueno') return responder({ error: 'Solo el dueño puede cambiar la tarjeta.' }, 403);
      const ba = await barberiaYAjustes(sb, p.barberia_id);
      if (!ba) return responder({ error: 'Barbería no encontrada.' }, 404);
      return responder({ resultado: await actualizarBarberia(ba, env) });
    }

    return responder({ error: 'Acción desconocida.' }, 400);
  } catch (e) {
    console.error('wallet-google:', e);
    return responder({ error: 'No se pudo preparar la tarjeta para Google Wallet. Inténtalo más tarde.' }, 500);
  }
});
