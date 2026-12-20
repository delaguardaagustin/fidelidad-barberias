// Pruebas del núcleo de Google Wallet, sin cuentas reales: llave inventada y Google simulado.
// Correr con:  node --test supabase/functions/wallet-google/nucleo.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import * as W from './nucleo.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const CUENTA = JSON.stringify({ client_email: 'wallet@prueba.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
const ENTORNO = { cuenta: CUENTA, emisor: '3388000000012345678', urlTarjeta: 'https://fidelidad.ejemplo.cl/', origenes: ['https://fidelidad.ejemplo.cl'], logoPorDefecto: 'https://fidelidad.ejemplo.cl/iconos/icono-512.png' };
const DATOS = {
  barberia: { id: 'b-111', nombre: 'Barbería Ulloa' },
  ajustes: { color: '#c4473a', sellos_meta: 8, premio: 'Corte gratis', logo: 'data:image/png;base64,AAAA' },
  cliente: { id: 'c-222', numero: 7, nombre: 'Matías Soto', token: 'A'.repeat(32), sellos: 7 }
};

function verificar(jwt) {
  const [c, p, f] = jwt.split('.');
  const v = createVerify('RSA-SHA256'); v.update(c + '.' + p);
  assert.ok(v.verify(publicKey, Buffer.from(f, 'base64url')), 'la firma RS256 debe verificar con la llave pública');
  return JSON.parse(Buffer.from(p, 'base64url').toString());
}

/* Google simulado: guarda lo creado y responde 404 a lo que no existe. */
function googleFalso() {
  const guardado = new Map(), llamadas = [];
  const f = async (url, op) => {
    llamadas.push(op.method + ' ' + url.replace(/^https:\/\/[^/]+/, ''));
    if (url === 'https://oauth2.googleapis.com/token') {
      const afirmacion = new URLSearchParams(op.body).get('assertion');
      const d = verificar(afirmacion);
      assert.equal(d.scope, 'https://www.googleapis.com/auth/wallet_object.issuer');
      return new Response(JSON.stringify({ access_token: 'tok-123', expires_in: 3600 }), { status: 200 });
    }
    assert.equal(op.headers.authorization, 'Bearer tok-123');
    const m = /\/(loyaltyClass|loyaltyObject)(?:\/(.+))?$/.exec(url);
    const cuerpo = JSON.parse(op.body);
    if (op.method === 'PUT') {
      const id = decodeURIComponent(m[2]);
      if (!guardado.has(id)) return new Response('no existe', { status: 404 });
      guardado.set(id, cuerpo); return new Response('{}', { status: 200 });
    }
    guardado.set(cuerpo.id, cuerpo); return new Response('{}', { status: 200 });
  };
  return { f, guardado, llamadas };
}

test('código igual al de la tarjeta web', () => {
  assert.equal(W.codigoTarjeta('Barbería Ulloa', 7), 'BU-0007');
  assert.equal(W.codigoTarjeta('Ñandú', 12), 'N-0012');
});

test('primera vez: crea clase y objeto y entrega un enlace firmado', async () => {
  W.olvidarToken();
  const g = googleFalso();
  const url = await W.enlaceGuardar(DATOS, ENTORNO, { fetch: g.f });
  assert.match(url, /^https:\/\/pay\.google\.com\/gp\/v\/save\/[\w-]+\.[\w-]+\.[\w-]+$/);
  const d = verificar(url.split('/save/')[1]);
  assert.equal(d.aud, 'google'); assert.equal(d.typ, 'savetowallet');
  assert.deepEqual(d.payload, { loyaltyObjects: [{ id: '3388000000012345678.cliente-c-222' }] });
  assert.deepEqual(d.origins, ['https://fidelidad.ejemplo.cl']);
  const clase = g.guardado.get('3388000000012345678.barberia-b-111');
  assert.equal(clase.issuerName, 'Barbería Ulloa');
  assert.equal(clase.hexBackgroundColor, '#c4473a');
  assert.equal(clase.programLogo.sourceUri.uri, ENTORNO.logoPorDefecto, 'un logo data: no sirve para Google: va el de por defecto');
  const obj = g.guardado.get('3388000000012345678.cliente-c-222');
  assert.equal(obj.loyaltyPoints.balance.string, '7/8');
  assert.equal(obj.barcode.value, 'https://fidelidad.ejemplo.cl/#tarjeta/' + 'A'.repeat(32));
  assert.equal(obj.accountId, 'BU-0007');
  assert.equal(obj.textModulesData[0].body, 'Te falta 1 sello para tu corte gratis.');
  assert.deepEqual(g.llamadas.filter((x) => x !== 'POST /token'), [
    'PUT /walletobjects/v1/loyaltyClass/3388000000012345678.barberia-b-111',
    'POST /walletobjects/v1/loyaltyClass',
    'PUT /walletobjects/v1/loyaltyObject/3388000000012345678.cliente-c-222',
    'POST /walletobjects/v1/loyaltyObject'
  ]);
});

test('marcar visita: actualiza los sellos del pase existente y reutiliza el token', async () => {
  W.olvidarToken();
  const g = googleFalso();
  await W.enlaceGuardar(DATOS, ENTORNO, { fetch: g.f });
  const r = await W.actualizarCliente({ ...DATOS, cliente: { ...DATOS.cliente, sellos: 8 } }, ENTORNO, { fetch: g.f });
  assert.equal(r, 'actualizado');
  const obj = g.guardado.get('3388000000012345678.cliente-c-222');
  assert.equal(obj.loyaltyPoints.balance.string, '8/8');
  assert.equal(obj.textModulesData[0].body, 'Tienes tu corte gratis listo para canjear.');
  assert.equal(g.llamadas.filter((x) => x === 'POST /token').length, 1, 'el token se pide una sola vez');
});

test('cliente que nunca guardó la tarjeta: no se crea nada', async () => {
  W.olvidarToken();
  const g = googleFalso();
  assert.equal(await W.actualizarCliente(DATOS, ENTORNO, { fetch: g.f }), 'sin-pase');
  assert.equal(g.guardado.size, 0);
});

test('logo https de la barbería se usa tal cual', () => {
  const c = W.armarClase({ emisor: '1', barberia: DATOS.barberia, ajustes: { ...DATOS.ajustes, logo: 'https://x.cl/logo.png' }, logoPorDefecto: 'https://d.cl/l.png' });
  assert.equal(c.programLogo.sourceUri.uri, 'https://x.cl/logo.png');
});

test('cuenta de servicio mal pegada: error claro', () => {
  assert.throws(() => W.leerCuenta('{no es json'), /no es un JSON válido/);
  assert.throws(() => W.leerCuenta('{"client_email":"a"}'), /private_key/);
});
