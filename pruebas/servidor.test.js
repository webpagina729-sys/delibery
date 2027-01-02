import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createDecipheriv, hkdfSync, randomBytes, generateKeyPairSync } from 'node:crypto';
import { armar } from './entorno.mjs';
import { cifrar, firmaVapid, b64u, endpointValido } from '../src/webpush.js';

const TEL = '2914123456';
const negocio = (mas = {}) => ({ negocioId: 'neg1', negocioUid: 'uidLucia', negocioNombre: 'Lucía Moda', negocioCiudad: 'Bahía Blanca', negocioProvincia: 'Buenos Aires', negocioTelefono: '2915550000', negocioDireccion: 'Alsina 100', ...mas });
async function registrar(x, tel = TEL, mas = {}) {
  const r = await x.api('POST', '/api/registro', { body: { telefono: tel, clave: 'secreta123', nombre: 'Juan Delivery', ciudad: 'Bahia Blanca', provincia: 'Buenos Aires', ...mas } });
  assert.equal(r.s, 200, r.error); return r.token;
}
async function proponer(x, mas = {}) { const r = await x.api('POST', '/interno/vinculo', { interno: true, body: { ...negocio(), telefono: '+54 9 291 412-3456', precioViaje: 3500, ...mas } }); assert.equal(r.s, 200, r.error); return r; }
const pedido = (mas = {}) => ({ negocioId: 'neg1', origen: 'wayshop', externo: 'ped' + Math.random().toString(36).slice(2, 8), cliente: { nombre: 'Ana', telefono: '2914000000', direccion: 'Mitre 55', ciudad: 'Bahía Blanca' }, items: [{ nombre: 'Remera', cantidad: 2 }], total: 30000, ...mas });

test('Celular argentino: se normaliza a 549 + 10 números; lo demás se rechaza', async () => {
  const { _interno: i } = await import('../src/worker.js');
  for (const t of ['2914123456', '+54 9 291 412-3456', '0291 4123456', '5492914123456', '542914123456']) assert.equal(i.normalizarTel(t), '5492914123456', t);
  for (const t of ['', '123', '29141234567', 'abc']) assert.equal(i.normalizarTel(t), '');
});

test('Registro, entrar, sesión y bloqueo por intentos', async () => {
  const x = armar();
  assert.match((await x.api('POST', '/api/registro', { body: { telefono: '123', clave: 'secreta123', nombre: 'Juan', ciudad: 'Bahía' } })).error, /celular/);
  assert.match((await x.api('POST', '/api/registro', { body: { telefono: TEL, clave: 'corta', nombre: 'Juan', ciudad: 'Bahía' } })).error, /8 caracteres/);
  const t = await registrar(x);
  assert.equal((await x.api('POST', '/api/registro', { body: { telefono: TEL, clave: 'secreta123', nombre: 'Otro', ciudad: 'Bahía' } })).s, 409);
  const yo = await x.api('GET', '/api/yo', { token: t });
  assert.equal(yo.perfil.telefono, '5492914123456'); assert.equal(yo.perfil.nombre, 'Juan Delivery');
  assert.equal((await x.api('GET', '/api/yo', { token: t + 'x' })).s, 401);
  assert.equal((await x.api('GET', '/api/yo')).s, 401);
  assert.equal((await x.api('POST', '/api/entrar', { body: { telefono: TEL, clave: 'secreta123' } })).s, 200);
  for (let i = 0; i < 5; i++) assert.equal((await x.api('POST', '/api/entrar', { body: { telefono: TEL, clave: 'mal' } })).s, 401);
  const b = await x.api('POST', '/api/entrar', { body: { telefono: TEL, clave: 'secreta123' } });
  assert.equal(b.s, 429); assert.match(b.error, /Demasiados intentos/);
  const x2 = armar(); const t2 = await registrar(x2);
  const n = await x2.api('POST', '/api/clave', { token: t2, body: { actual: 'secreta123', nueva: 'nuevaclave1' } });
  assert.equal(n.s, 200); assert.equal((await x2.api('GET', '/api/yo', { token: t2 })).s, 401); assert.equal((await x2.api('GET', '/api/yo', { token: n.token })).s, 200);
});

test('Perfil: horarios, vehículo, disponibilidad y foto propia', async () => {
  const x = armar(), t = await registrar(x);
  const r = await x.api('PATCH', '/api/yo', { token: t, body: { vehiculo: 'bicicleta', turnos: { manana: true, tarde: true }, desde: '09:00', hasta: '18:30', bio: 'Rápido y prolijo', foto: 'https://otro.sitio/x.jpg' } });
  assert.equal(r.perfil.vehiculo, 'bicicleta'); assert.equal(r.perfil.turnosTexto, 'Mañana · Tarde'); assert.equal(r.perfil.horarioTexto, 'de 9:00 a 18:30'); assert.equal(r.perfil.foto, '');
  const f = await x.api('POST', '/api/foto', { token: t, body: new Uint8Array([255, 216, 255, 1, 2, 3]), cabeceras: { 'Content-Type': 'image/jpeg' } });
  assert.equal(f.s, 200); assert.match(f.foto, /^\/fotos\/d\//);
  assert.equal((await x.api('PATCH', '/api/yo', { token: t, body: { foto: f.foto } })).perfil.foto, f.foto);
  const img = await x.api('GET', f.foto); assert.equal(img.s, 200);
  assert.equal((await x.api('POST', '/api/foto', { token: t, body: new Uint8Array([1]), cabeceras: { 'Content-Type': 'text/html' } })).s, 400);
});

test('/interno exige la clave compartida', async () => {
  const x = armar();
  assert.equal((await x.api('POST', '/interno/vinculo', { body: negocio() })).s, 401);
  assert.equal((await x.api('POST', '/interno/vinculo', { interno: 'otra', body: negocio() })).s, 401);
  assert.equal((await x.api('POST', '/interno/vinculo', { interno: true, body: { ...negocio(), telefono: TEL, precioViaje: 3500 } })).s, 200);
});

test('Vínculo: código de 4 cifras + celular exacto; si no coinciden, "El código no es correcto"', async () => {
  const x = armar(), p = await proponer(x);
  assert.match(p.codigo, /^\d{4}$/); assert.equal(p.yaTieneCuenta, false); assert.match(p.enlace, /enviosadomicilio\.revendeways\.shop/);
  const otro = await registrar(x, '2914999999');
  const r1 = await x.api('POST', '/api/vincular', { token: otro, body: { codigo: p.codigo } });
  assert.equal(r1.s, 400); assert.equal(r1.error, 'El código no es correcto.'); assert.equal(r1.codigoIncorrecto, true);
  const t = await registrar(x);
  const mal = String((Number(p.codigo) + 1) % 10000).padStart(4, '0');
  assert.equal((await x.api('POST', '/api/vincular', { token: t, body: { codigo: mal } })).error, 'El código no es correcto.');
  const ok = await x.api('POST', '/api/vincular', { token: t, body: { codigo: p.codigo } });
  assert.equal(ok.s, 200, ok.error); assert.equal(ok.negocio.nombre, 'Lucía Moda'); assert.equal(ok.negocio.precioViaje, 3500);
  assert.equal(x.llamadasWayshop.at(-1).cuerpo.estado, 'activo'); assert.equal(x.llamadasWayshop.at(-1).clave, x.env.CLAVE_DELIVERY);
  assert.equal((await x.api('GET', '/api/negocios', { token: t })).activos.length, 1);
  assert.equal((await x.api('POST', '/api/vincular', { token: t, body: { codigo: p.codigo } })).s, 400);
  const x2 = armar(); await proponer(x2); const t2 = await registrar(x2);
  for (let i = 0; i < 5; i++) await x2.api('POST', '/api/vincular', { token: t2, body: { codigo: '0000' } });
  assert.equal((await x2.api('POST', '/api/vincular', { token: t2, body: { codigo: '0000' } })).s, 429);
});

test('Vínculo: con 5 códigos equivocados el código se anula (aunque después se acierte) y se avisa a Wayshop', async () => {
  const x = armar(), p = await proponer(x), t = await registrar(x);
  const mal = String((Number(p.codigo) + 1) % 10000).padStart(4, '0');
  let ult;
  for (let i = 0; i < 5; i++) ult = await x.api('POST', '/api/vincular', { token: t, body: { codigo: mal } });
  assert.equal(ult.codigoAnulado, true); assert.match(ult.error, /se anuló/);
  assert.equal(x.llamadasWayshop.at(-1).cuerpo.estado, 'anulado');
  await x.env.DB.prepare('DELETE FROM intentos WHERE clave LIKE ?').bind('vincular:%').run();
  const ok = await x.api('POST', '/api/vincular', { token: t, body: { codigo: p.codigo } });
  assert.equal(ok.s, 400); assert.equal(ok.codigoIncorrecto, true);
  assert.equal((await x.api('GET', '/api/negocios', { token: t })).propuestas.length, 0);
  const p2 = await proponer(x), ok2 = await x.api('POST', '/api/vincular', { token: t, body: { codigo: p2.codigo } });
  assert.equal(ok2.s, 200, ok2.error);
});

test('Fotos: la anterior se borra al cambiarla y una dirección mal escrita da 404', async () => {
  const x = armar(), t = await registrar(x);
  const subir = async () => (await x.api('POST', '/api/foto', { token: t, body: new Uint8Array([255, 216, 255, 9]), cabeceras: { 'Content-Type': 'image/jpeg' } })).foto;
  const f1 = await subir(); await x.api('PATCH', '/api/yo', { token: t, body: { foto: f1 } });
  const f2 = await subir(); await x.api('PATCH', '/api/yo', { token: t, body: { foto: f2 } });
  assert.equal((await x.api('GET', f1)).s, 404); assert.equal((await x.api('GET', f2)).s, 200);
  await x.api('PATCH', '/api/yo', { token: t, body: { bio: 'hola' } }); assert.equal((await x.api('GET', f2)).s, 200);
  assert.equal((await x.api('GET', '/fotos/%E0%A4%A')).s, 404);
});

test('Estados de pedidos: se separan por origen (Wayshop / Revende Ways)', async () => {
  const x = armar(); await proponer(x);
  await x.api('POST', '/interno/pedido', { interno: true, body: pedido({ externo: 'igual1', origen: 'rw' }) });
  const w = await x.api('POST', '/interno/estados', { interno: true, body: { externos: ['igual1'] } });
  assert.deepEqual(w.estados, {});
  const r = await x.api('POST', '/interno/estados', { interno: true, body: { origen: 'rw', externos: ['igual1'] } });
  assert.equal(r.estados.igual1.estado, 'nuevo'); assert.equal(r.estados.igual1.origen, 'rw');
});

test('Vínculo: el delivery tiene que ser de la misma ciudad que el negocio; la propuesta le avisa si ya tiene cuenta', async () => {
  const x = armar(), t = await registrar(x, TEL, { ciudad: 'Punta Alta' });
  const p = await proponer(x);
  assert.equal(p.yaTieneCuenta, true);
  const av = await x.api('GET', '/api/avisos', { token: t });
  assert.match(av.avisos[0].texto, /Lucía Moda te propone.*3\.500/);
  assert.match((await x.api('POST', '/api/vincular', { token: t, body: { codigo: p.codigo } })).error, /Bahía Blanca/);
  assert.equal((await x.api('POST', '/interno/vinculo', { interno: true, body: { ...negocio(), telefono: TEL, precioViaje: 100 } })).s, 400);
});

test('Pedidos: misma ciudad, en espera hasta vincular, Nuevo → Envío aprobado (lo marca el negocio) → Entregado y aviso a Wayshop', async () => {
  const x = armar();
  assert.equal((await x.api('POST', '/interno/pedido', { interno: true, body: pedido() })).s, 409);
  const p = await proponer(x);
  const otra = await x.api('POST', '/interno/pedido', { interno: true, body: pedido({ cliente: { nombre: 'B', direccion: 'X 1', ciudad: 'Tandil' } }) });
  assert.equal(otra.s, 409); assert.equal(otra.otraCiudad, true);
  const e = await x.api('POST', '/interno/pedido', { interno: true, body: pedido({ externo: 'w_1', preparandoEn: Date.now() - 25 * 60000 }) });
  assert.equal(e.enEspera, true);
  assert.equal((await x.api('POST', '/interno/pedido', { interno: true, body: pedido({ externo: 'w_1' }) })).repetido, true);
  const t = await registrar(x);
  assert.equal((await x.api('GET', '/api/pedidos', { token: t })).pedidos.length, 0);
  assert.equal((await x.api('POST', '/api/vincular', { token: t, body: { codigo: p.codigo } })).pedidosEnEspera, 1);
  let l = (await x.api('GET', '/api/pedidos', { token: t })).pedidos;
  assert.equal(l.length, 1); assert.equal(l[0].precioViaje, 3500); assert.equal(l[0].cliente.direccion, 'Mitre 55'); assert.equal(l[0].negocio.nombre, 'Lucía Moda');
  assert.equal((await x.api('POST', `/api/pedidos/${l[0].id}/estado`, { token: t, body: { estado: 'entregado' } })).s, 400);
  assert.equal((await x.api('POST', `/api/pedidos/${l[0].id}/estado`, { token: t, body: { estado: 'en_camino' } })).s, 400);
  assert.equal((await x.api('POST', '/interno/enviado', { interno: true, body: { origen: 'wayshop', externo: 'w_1' } })).estado, 'en_camino');
  assert.match((await x.api('GET', '/api/avisos', { token: t })).avisos[0].texto, /Envío aprobado/);
  assert.equal((await x.api('POST', '/interno/enviado', { interno: true, body: { origen: 'wayshop', externo: 'nada' } })).s, 404);
  assert.equal((await x.api('POST', `/api/pedidos/${l[0].id}/estado`, { token: t, body: { estado: 'entregado' } })).pedido.estado, 'entregado');
  assert.equal(x.llamadasWayshop.at(-1).cuerpo.estado, 'entregado');
  const yo = (await x.api('GET', '/api/yo', { token: t })).perfil;
  assert.equal(yo.entregas, 1); assert.ok(yo.tiempoMin >= 24 && yo.tiempoMin <= 26, String(yo.tiempoMin));
  await x.api('POST', '/interno/pedido', { interno: true, body: pedido({ externo: 'w_2' }) });
  assert.match((await x.api('GET', '/api/avisos', { token: t })).avisos[0].texto, /Nuevo envío de Lucía Moda/);
  const t2 = await registrar(x, '2914777777');
  assert.equal((await x.api('GET', '/api/pedidos', { token: t2 })).pedidos.length, 0);
  assert.equal((await x.api('POST', `/api/pedidos/${l[0].id}/estado`, { token: t2, body: { estado: 'entregado' } })).s, 404);
  const est = await x.api('POST', '/interno/estados', { interno: true, body: { externos: ['w_1', 'w_2'] } });
  assert.equal(est.estados.w_1.estado, 'entregado'); assert.equal(est.estados.w_2.estado, 'nuevo');
  const yoId = (await x.api('GET', '/api/yo', { token: t })).perfil.id;
  await x.api('POST', '/interno/pedido', { interno: true, body: pedido({ externo: 'w_3', preparandoEn: Date.now() - 30 * 3600e3 }) });
  await x.api('POST', '/interno/no-llego', { interno: true, body: { origen: 'wayshop', externo: 'w_2' } });
  const f = await x.api('GET', '/interno/delivery/' + yoId, { interno: true });
  assert.equal(f.delivery.entregas, 1); assert.equal(f.delivery.pendientes, 1); assert.equal(f.delivery.noLlegaron, 1);
  assert.equal(f.delivery.telefono, '5492914123456'); assert.ok(f.delivery.alta > 0);
  assert.equal((await x.api('GET', '/interno/delivery/' + yoId)).s, 401);
});

test('Buscar Delivery: misma ciudad, disponibles y horarios que coinciden (los completos primero)', async () => {
  const x = armar();
  const a = await registrar(x, '2914000001', { nombre: 'Ana Moto' }); await x.api('PATCH', '/api/yo', { token: a, body: { turnos: { manana: true }, desde: '08:00', hasta: '13:00' } });
  const b = await registrar(x, '2914000002', { nombre: 'Beto Siempre' }); await x.api('PATCH', '/api/yo', { token: b, body: { turnos: { siempre: true } } });
  const c = await registrar(x, '2914000003', { nombre: 'Caro Noche' }); await x.api('PATCH', '/api/yo', { token: c, body: { turnos: { noche: true } } });
  const d = await registrar(x, '2914000004', { nombre: 'Dani Pausado' }); await x.api('PATCH', '/api/yo', { token: d, body: { turnos: { siempre: true }, disponible: false } });
  await registrar(x, '2914000005', { nombre: 'Eli Otra', ciudad: 'Tandil' });
  const r = await x.api('POST', '/interno/buscar', { interno: true, body: { ciudad: 'Bahía Blanca', horarios: ['manana', 'tarde'] } });
  assert.deepEqual(r.deliverys.map(z => z.nombre), ['Beto Siempre', 'Ana Moto']);
  assert.equal(r.deliverys[1].horarioTexto, 'de 8:00 a 13:00'); assert.deepEqual(r.deliverys[1].coinciden, ['manana']);
  assert.equal(r.deliverys[0].telefono, undefined);
  const s = await x.api('POST', '/interno/buscar', { interno: true, body: { ciudad: 'Bahía Blanca', horarios: ['siempre'] } });
  assert.equal(s.deliverys[0].nombre, 'Beto Siempre'); assert.equal(s.deliverys[0].completo, true);
  const el = await x.api('POST', '/interno/vinculo', { interno: true, body: { ...negocio(), deliveryId: r.deliverys[1].id, precioViaje: 4000 } });
  assert.equal(el.telefono, '5492914000001'); assert.equal(el.yaTieneCuenta, true);
});

test('Calificar: solo después de una entrega; perfil público sin celular y con tiempo estimado', async () => {
  const x = armar(), p = await proponer(x), t = await registrar(x);
  await x.api('POST', '/api/vincular', { token: t, body: { codigo: p.codigo } });
  const yo = (await x.api('GET', '/api/yo', { token: t })).perfil;
  assert.equal((await x.api('POST', '/interno/calificar', { interno: true, body: { deliveryId: yo.id, negocioId: 'neg1', estrellas: 5 } })).s, 403);
  await x.api('POST', '/interno/pedido', { interno: true, body: pedido({ externo: 'w_9', preparandoEn: Date.now() - 30 * 60000 }) });
  const id = (await x.api('GET', '/api/pedidos', { token: t })).pedidos[0].id;
  await x.api('POST', '/interno/enviado', { interno: true, body: { origen: 'wayshop', externo: 'w_9' } });
  await x.api('POST', `/api/pedidos/${id}/estado`, { token: t, body: { estado: 'entregado' } });
  assert.equal((await x.api('POST', '/interno/calificar', { interno: true, body: { deliveryId: yo.id, negocioId: 'neg1', negocioNombre: 'Lucía Moda', estrellas: 5, texto: 'Rapidísimo' } })).s, 200);
  const pub = await x.api('GET', '/api/publico/' + yo.id);
  assert.equal(pub.perfil.estrellas, 5); assert.equal(pub.perfil.calificaciones, 1); assert.equal(pub.perfil.tiempoMin, 30);
  assert.equal(pub.calificaciones[0].texto, 'Rapidísimo'); assert.equal(pub.perfil.telefono, undefined);
  assert.ok(!JSON.stringify(pub).includes('2914123456'));
  await x.api('POST', '/interno/desvincular', { interno: true, body: { negocioId: 'neg1' } });
  assert.match((await x.api('GET', '/api/avisos', { token: t })).avisos[0].texto, /dejó de trabajar con vos/);
  assert.equal((await x.api('GET', '/api/negocios', { token: t })).activos.length, 0);
});

test('Notificaciones al celular: cifrado estándar (el navegador lo puede descifrar) y firma VAPID', async () => {
  const ua = createECDH('prime256v1'); ua.generateKeys();
  const auth = randomBytes(16), texto = JSON.stringify({ titulo: 'Delivery Ways', texto: 'Nuevo envío' });
  const cuerpo = Buffer.from(await cifrar(texto, b64u.enc(ua.getPublicKey()), b64u.enc(auth)));
  const sal = cuerpo.subarray(0, 16), idlen = cuerpo[20], asPub = cuerpo.subarray(21, 21 + idlen), cif = cuerpo.subarray(21 + idlen);
  const compartido = ua.computeSecret(asPub);
  const ikm = Buffer.from(hkdfSync('sha256', compartido, auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPub]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, sal, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, sal, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(cif.subarray(cif.length - 16));
  const plano = Buffer.concat([d.update(cif.subarray(0, cif.length - 16)), d.final()]);
  assert.equal(plano.subarray(0, plano.length - 1).toString(), texto); assert.equal(plano.at(-1), 2);
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubRaw = publicKey.export({ format: 'jwk' }), priv = privateKey.export({ format: 'jwk' });
  const pub65 = Buffer.concat([Buffer.from([4]), Buffer.from(pubRaw.x, 'base64url'), Buffer.from(pubRaw.y, 'base64url')]);
  const h = await firmaVapid('https://fcm.googleapis.com/fcm/send/abc', b64u.enc(pub65), priv.d);
  assert.match(h, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
  assert.equal(JSON.parse(Buffer.from(h.split('t=')[1].split('.')[1], 'base64url')).aud, 'https://fcm.googleapis.com');
  assert.equal(endpointValido('https://fcm.googleapis.com/fcm/send/x'), true); assert.equal(endpointValido('https://evil.com/x'), false); assert.equal(endpointValido('http://fcm.googleapis.com/x'), false);
  const { publicKey: pk2, privateKey: sk2 } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const j2 = pk2.export({ format: 'jwk' });
  const x = armar({ VAPID_PUBLIC_KEY: b64u.enc(Buffer.concat([Buffer.from([4]), Buffer.from(j2.x, 'base64url'), Buffer.from(j2.y, 'base64url')])), VAPID_PRIVATE_KEY: sk2.export({ format: 'jwk' }).d });
  const pr = await proponer(x), t = await registrar(x);
  assert.equal((await x.api('POST', '/api/push', { token: t, body: { endpoint: 'https://evil.com/x', keys: { p256dh: 'a', auth: 'b' } } })).s, 400);
  assert.equal((await x.api('POST', '/api/push', { token: t, body: { endpoint: 'https://fcm.googleapis.com/fcm/send/xyz', keys: { p256dh: b64u.enc(ua.getPublicKey()), auth: b64u.enc(auth) } } })).s, 200);
  await x.api('POST', '/api/vincular', { token: t, body: { codigo: pr.codigo } });
  await x.api('POST', '/interno/pedido', { interno: true, body: pedido() });
  assert.equal(x.pushes.length, 1); assert.equal(x.pushes[0].u, 'https://fcm.googleapis.com/fcm/send/xyz'); assert.equal(x.pushes[0].o.headers['Content-Encoding'], 'aes128gcm');
});

test('Panel y página de visitante: index.html para / y /d/:id, con cabeceras de seguridad', async () => {
  const x = armar();
  const a = await x.api('GET', '/'); assert.equal(a.s, 200); assert.match(a.texto, /Delivery Ways/); assert.equal(a._r.headers.get('x-frame-options'), 'DENY');
  assert.match((await x.api('GET', '/d/abc123')).texto, /Delivery Ways/);
  const i = await x.api('GET', '/index.html'); assert.equal(i.s, 200); assert.match(i.texto, /Delivery Ways/);
  assert.equal((await x.api('GET', '/api/nada')).s, 404);
});
