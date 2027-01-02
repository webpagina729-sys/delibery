import { enviarPush, endpointValido } from './webpush.js';

const te = new TextEncoder();
const DIA = 86400000;
const VENCE_CODIGO = 7 * DIA;
const VENCE_SESION = 30 * DIA;
const MAX_INTENTOS = 5, BLOQUEO = 15 * 60000;
const VEHICULOS = ['moto', 'bicicleta', 'auto', 'a pie'];

class Falla extends Error { constructor(s, m, extra) { super(m); this.s = s; this.extra = extra; } }
const falla = (s, m, extra) => { throw new Falla(s, m, extra); };
const limpio = (t, max = 200) => String(t == null ? '' : t).replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const clave = t => limpio(t, 80).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
const id = () => { const b = crypto.getRandomValues(new Uint8Array(12)); return [...b].map(x => x.toString(36).padStart(2, '0')).join('').slice(0, 20); };
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const sha256 = async t => hex(await crypto.subtle.digest('SHA-256', te.encode(t)));
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const deB64u = s => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); s += '='.repeat((4 - (s.length % 4)) % 4); return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
function iguales(a, b) { a = String(a); b = String(b); let d = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0); return d === 0; }

export function normalizarTel(t) {
  let d = String(t || '').replace(/\D/g, '');
  if (d.startsWith('549')) d = d.slice(3); else if (d.startsWith('54')) d = d.slice(2);
  if (d.startsWith('0')) d = d.slice(1);
  return /^\d{10}$/.test(d) ? '549' + d : '';
}

const CABECERAS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' };
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: CABECERAS });

async function hashClave(c, sal) {
  const k = await crypto.subtle.importKey('raw', te.encode(c), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: te.encode(sal), iterations: 100000 }, k, 256));
}

async function firmar(env, datos) {
  if (!env.SESION_CLAVE) falla(500, 'Falta configurar SESION_CLAVE');
  const k = await crypto.subtle.importKey('raw', te.encode(env.SESION_CLAVE), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const cuerpo = b64u(te.encode(JSON.stringify(datos)));
  return `${cuerpo}.${b64u(await crypto.subtle.sign('HMAC', k, te.encode(cuerpo)))}`;
}
async function leerSesion(env, token) {
  const [cuerpo, firma] = String(token || '').split('.');
  if (!cuerpo || !firma || !env.SESION_CLAVE) return null;
  const k = await crypto.subtle.importKey('raw', te.encode(env.SESION_CLAVE), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  let ok = false; try { ok = await crypto.subtle.verify('HMAC', k, deB64u(firma), te.encode(cuerpo)); } catch (_) {}
  if (!ok) return null;
  try { const d = JSON.parse(new TextDecoder().decode(deB64u(cuerpo))); return d.e > Date.now() ? d : null; } catch (_) { return null; }
}

const una = (env, sql, ...a) => env.DB.prepare(sql).bind(...a.map(v => (v === undefined ? null : v))).first();
const todas = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a.map(v => (v === undefined ? null : v))).all()).results || [];
const correr = (env, sql, ...a) => env.DB.prepare(sql).bind(...a.map(v => (v === undefined ? null : v))).run();

async function revisarBloqueo(env, k) {
  const r = await una(env, 'SELECT n, hasta FROM intentos WHERE clave = ?', k);
  if (r && r.n >= MAX_INTENTOS && r.hasta > Date.now()) falla(429, `Demasiados intentos. Probá de nuevo en ${Math.ceil((r.hasta - Date.now()) / 60000)} minutos.`);
}
async function sumarIntento(env, k) {
  const r = await una(env, 'SELECT n, hasta FROM intentos WHERE clave = ?', k), ahora = Date.now();
  const n = r && r.hasta > ahora ? r.n + 1 : 1;
  await correr(env, 'INSERT INTO intentos (clave, n, hasta) VALUES (?, ?, ?) ON CONFLICT(clave) DO UPDATE SET n = excluded.n, hasta = excluded.hasta', k, n, ahora + BLOQUEO);
}
const borrarIntentos = (env, k) => correr(env, 'DELETE FROM intentos WHERE clave = ?', k);

const turnosTexto = d => (d.siempre ? 'Siempre disponible' : [d.manana && 'Mañana', d.tarde && 'Tarde', d.noche && 'Noche'].filter(Boolean).join(' · ') || 'Sin horario');
const horarioTexto = d => (d.desde && d.hasta ? `de ${d.desde.replace(/^0/, '')} a ${d.hasta.replace(/^0/, '')}` : '');
async function resumen(env, d) {
  const c = await una(env, 'SELECT COUNT(*) AS n, COALESCE(AVG(estrellas), 0) AS prom FROM calificaciones WHERE delivery_id = ?', d.id);
  const neg = await una(env, "SELECT COUNT(*) AS n FROM vinculos WHERE delivery_id = ? AND estado = 'activo'", d.id);
  const est = await una(env, `SELECT SUM(CASE WHEN p.estado IN ('nuevo', 'en_camino') AND p.preparando_en < ? THEN 1 ELSE 0 END) AS pend, SUM(CASE WHEN p.estado = 'no_llego' THEN 1 ELSE 0 END) AS nol
    FROM pedidos p JOIN vinculos v ON v.id = p.vinculo_id WHERE v.delivery_id = ?`, Date.now() - DIA, d.id);
  return {
    id: d.id, nombre: d.nombre, foto: d.foto, ciudad: d.ciudad, provincia: d.provincia, vehiculo: d.vehiculo, bio: d.bio,
    turnos: { manana: !!d.manana, tarde: !!d.tarde, noche: !!d.noche, siempre: !!d.siempre }, desde: d.desde, hasta: d.hasta,
    turnosTexto: turnosTexto(d), horarioTexto: horarioTexto(d), disponible: !!d.disponible,
    entregas: d.entregas, tiempoMin: d.entregas ? Math.max(1, Math.round(d.tiempo_total / d.entregas)) : 0,
    estrellas: Math.round(num(c && c.prom) * 10) / 10, calificaciones: num(c && c.n), negocios: num(neg && neg.n),
    alta: d.creado, pendientes: num(est && est.pend), noLlegaron: num(est && est.nol),
  };
}

async function avisar(env, ctx, deliveryId, tipo, texto, enlace = '') {
  await correr(env, 'INSERT INTO avisos (id, delivery_id, tipo, texto, enlace, leido, creado) VALUES (?, ?, ?, ?, ?, 0, ?)', id(), deliveryId, tipo, texto, enlace, Date.now());
  const subs = await todas(env, 'SELECT endpoint, p256dh, auth FROM push WHERE delivery_id = ?', deliveryId);
  const tarea = Promise.all(subs.map(async s => {
    const r = await enviarPush(env, s, { titulo: 'Delivery Ways', texto, enlace: enlace || '/' }, env.ENVIAR_PUSH || fetch);
    if (r === 'vencida') await correr(env, 'DELETE FROM push WHERE endpoint = ?', s.endpoint);
  }));
  if (ctx && ctx.waitUntil) ctx.waitUntil(tarea); else await tarea;
}

async function avisarWayshop(env, ctx, p, estado, delivery) {
  if (!env.WAYSHOP || !env.CLAVE_DELIVERY) return;
  const t = env.WAYSHOP.fetch('https://wayshop/api/interno/delivery/estado', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Clave-Delivery': env.CLAVE_DELIVERY },
    body: JSON.stringify({ origen: p.origen, externo: p.externo, negocioId: p.negocio_id, estado, deliveryId: delivery.id, deliveryNombre: delivery.nombre, en: Date.now() }) }).catch(() => null);
  if (ctx && ctx.waitUntil) ctx.waitUntil(t); else await t;
}

const pedidoPublico = p => ({ id: p.id, origen: p.origen, externo: p.externo, estado: p.estado, cliente: JSON.parse(p.cliente || '{}'), items: JSON.parse(p.items || '[]'), total: p.total, precioViaje: p.precio_viaje,
  negocio: { id: p.negocio_id, nombre: p.negocio_nombre || '', telefono: p.negocio_telefono || '', direccion: p.negocio_direccion || '' },
  creado: p.creado, preparandoEn: p.preparando_en, enCaminoEn: p.en_camino_en, entregadoEn: p.entregado_en });

const rutas = [];
const ruta = (metodo, patron, fn) => rutas.push({ metodo, re: new RegExp('^' + patron.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

async function cuerpo(req, max = 20000) {
  const t = await req.text(); if (t.length > max) falla(413, 'Datos demasiado grandes');
  try { return t ? JSON.parse(t) : {}; } catch (_) { falla(400, 'Datos inválidos'); }
}
async function sesion(req, env) {
  const s = await leerSesion(env, (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, ''));
  if (!s) falla(401, 'Iniciá sesión');
  const d = await una(env, 'SELECT * FROM deliverys WHERE id = ?', s.i);
  if (!d || d.sesion_v !== s.v) falla(401, 'Iniciá sesión');
  return d;
}
async function sesionNueva(env, d) { return firmar(env, { i: d.id, v: d.sesion_v, e: Date.now() + VENCE_SESION }); }

ruta('POST', '/api/registro', async ({ req, env }) => {
  const b = await cuerpo(req), tel = normalizarTel(b.telefono);
  if (!tel) falla(400, 'Escribí tu celular: código de área sin 0 y número sin 15 (10 números).', { campo: 'telefono' });
  const c = String(b.clave || '');
  if (c.length < 8) falla(400, 'La contraseña tiene que tener al menos 8 caracteres.', { campo: 'clave' });
  const nombre = limpio(b.nombre, 60), ciudad = limpio(b.ciudad, 60);
  if (nombre.length < 2) falla(400, 'Escribí tu nombre.', { campo: 'nombre' });
  if (ciudad.length < 2) falla(400, 'Escribí tu ciudad.', { campo: 'ciudad' });
  await revisarBloqueo(env, 'registro:' + tel);
  if (await una(env, 'SELECT id FROM deliverys WHERE telefono = ?', tel)) { await sumarIntento(env, 'registro:' + tel); falla(409, 'Ese celular ya tiene una cuenta. Entrá con tu contraseña.'); }
  const sal = id(), d = { id: id(), telefono: tel, sesion_v: 1 };
  await correr(env, 'INSERT INTO deliverys (id, telefono, clave_hash, clave_sal, sesion_v, nombre, ciudad, ciudad_clave, provincia, creado) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)',
    d.id, tel, await hashClave(c, sal), sal, nombre, ciudad, clave(ciudad), limpio(b.provincia, 60), Date.now());
  return { token: await sesionNueva(env, d) };
});
ruta('POST', '/api/entrar', async ({ req, env }) => {
  const b = await cuerpo(req), tel = normalizarTel(b.telefono);
  if (!tel) falla(400, 'Escribí tu celular: código de área sin 0 y número sin 15.', { campo: 'telefono' });
  await revisarBloqueo(env, 'entrar:' + tel);
  const d = await una(env, 'SELECT * FROM deliverys WHERE telefono = ?', tel);
  const ok = d && iguales(await hashClave(String(b.clave || ''), d.clave_sal), d.clave_hash);
  if (!ok) { await sumarIntento(env, 'entrar:' + tel); falla(401, 'El celular o la contraseña no son correctos.'); }
  await borrarIntentos(env, 'entrar:' + tel);
  return { token: await sesionNueva(env, d) };
});
ruta('POST', '/api/clave', async ({ req, env }) => {
  const d = await sesion(req, env), b = await cuerpo(req);
  if (!iguales(await hashClave(String(b.actual || ''), d.clave_sal), d.clave_hash)) falla(400, 'La contraseña actual no es correcta.');
  if (String(b.nueva || '').length < 8) falla(400, 'La nueva contraseña tiene que tener al menos 8 caracteres.');
  const sal = id();
  await correr(env, 'UPDATE deliverys SET clave_hash = ?, clave_sal = ?, sesion_v = sesion_v + 1 WHERE id = ?', await hashClave(String(b.nueva), sal), sal, d.id);
  return { token: await sesionNueva(env, { ...d, sesion_v: d.sesion_v + 1 }) };
});
ruta('GET', '/api/yo', async ({ req, env }) => {
  const d = await sesion(req, env);
  const av = await una(env, 'SELECT COUNT(*) AS n FROM avisos WHERE delivery_id = ? AND leido = 0', d.id);
  return { perfil: { ...(await resumen(env, d)), telefono: d.telefono }, avisosSinLeer: num(av && av.n), vapid: env.VAPID_PUBLIC_KEY || '' };
});
ruta('PATCH', '/api/yo', async ({ req, env }) => {
  const d = await sesion(req, env), b = await cuerpo(req), c = {};
  if (b.nombre !== undefined) { c.nombre = limpio(b.nombre, 60); if (c.nombre.length < 2) falla(400, 'Escribí tu nombre.'); }
  if (b.ciudad !== undefined) { c.ciudad = limpio(b.ciudad, 60); if (c.ciudad.length < 2) falla(400, 'Escribí tu ciudad.'); c.ciudad_clave = clave(c.ciudad); }
  if (b.provincia !== undefined) c.provincia = limpio(b.provincia, 60);
  if (b.bio !== undefined) c.bio = limpio(b.bio, 300);
  if (b.vehiculo !== undefined) c.vehiculo = VEHICULOS.includes(b.vehiculo) ? b.vehiculo : 'moto';
  if (b.foto !== undefined) { const f = String(b.foto || ''); c.foto = f === '' || f.startsWith(`/fotos/d/${d.id}/`) ? f : d.foto; }
  const fotoVieja = c.foto !== undefined && c.foto !== d.foto && String(d.foto || '').startsWith(`/fotos/d/${d.id}/`) ? d.foto : '';
  if (b.turnos) for (const k of ['manana', 'tarde', 'noche', 'siempre']) c[k] = b.turnos[k] ? 1 : 0;
  const hora = h => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(h || '')) ? h : '');
  if (b.desde !== undefined) c.desde = hora(b.desde);
  if (b.hasta !== undefined) c.hasta = hora(b.hasta);
  if (b.disponible !== undefined) c.disponible = b.disponible ? 1 : 0;
  const ks = Object.keys(c);
  if (ks.length) await correr(env, `UPDATE deliverys SET ${ks.map(k => `${k} = ?`).join(', ')} WHERE id = ?`, ...ks.map(k => c[k]), d.id);
  if (fotoVieja) await env.FOTOS.delete(fotoVieja.slice(7)).catch(() => null);
  return { perfil: await resumen(env, await una(env, 'SELECT * FROM deliverys WHERE id = ?', d.id)) };
});
ruta('POST', '/api/foto', async ({ req, env }) => {
  const d = await sesion(req, env), tipo = (req.headers.get('Content-Type') || '').split(';')[0];
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(tipo)) falla(400, 'La foto tiene que ser JPG, PNG o WEBP.');
  const datos = await req.arrayBuffer();
  if (!datos.byteLength || datos.byteLength > 2.5 * 1024 * 1024) falla(400, 'La foto es muy pesada (máximo 2,5 MB).');
  const k = `d/${d.id}/${id()}.${tipo.split('/')[1].replace('jpeg', 'jpg')}`;
  await env.FOTOS.put(k, datos, { httpMetadata: { contentType: tipo } });
  return { foto: '/fotos/' + k };
});

ruta('POST', '/api/vincular', async ({ req, env, ctx }) => {
  const d = await sesion(req, env), b = await cuerpo(req), codigo = String(b.codigo || '').replace(/\D/g, '');
  const k = 'vincular:' + d.id;
  await revisarBloqueo(env, k);
  const cand = codigo.length === 4 ? await todas(env, "SELECT * FROM vinculos WHERE telefono = ? AND estado = 'pendiente' AND codigo_vence > ?", d.telefono, Date.now()) : [];
  let v = null;
  for (const x of cand) if (iguales(await sha256(codigo + ':' + x.id), x.codigo_hash)) v = x;
  if (!v) {
    await sumarIntento(env, k);
    let anulado = false;
    for (const x of cand) {
      const kc = 'codigo:' + x.id, r = await una(env, 'SELECT n FROM intentos WHERE clave = ?', kc), n = (r ? r.n : 0) + 1;
      await correr(env, 'INSERT INTO intentos (clave, n, hasta) VALUES (?, ?, ?) ON CONFLICT(clave) DO UPDATE SET n = excluded.n', kc, n, x.codigo_vence);
      if (n >= MAX_INTENTOS) {
        anulado = true;
        await correr(env, "UPDATE vinculos SET estado = 'terminado' WHERE id = ? AND estado = 'pendiente'", x.id);
        if (env.WAYSHOP && env.CLAVE_DELIVERY) {
          const t = env.WAYSHOP.fetch('https://wayshop/api/interno/delivery/vinculo', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Clave-Delivery': env.CLAVE_DELIVERY },
            body: JSON.stringify({ negocioId: x.negocio_id, vinculoId: x.id, estado: 'anulado' }) }).catch(() => null);
          if (ctx && ctx.waitUntil) ctx.waitUntil(t); else await t;
        }
      }
    }
    if (anulado) falla(400, 'El código se anuló por demasiados intentos. Pedile al negocio que te mande uno nuevo.', { codigoAnulado: true });
    falla(400, 'El código no es correcto.', { codigoIncorrecto: true });
  }
  if (v.negocio_ciudad_clave !== d.ciudad_clave) falla(400, `Este negocio es de ${v.negocio_ciudad}. Solo podés hacer envíos en tu ciudad.`);
  await borrarIntentos(env, k);
  const ahora = Date.now();
  await correr(env, "UPDATE vinculos SET estado = 'terminado' WHERE negocio_id = ? AND estado = 'activo' AND id <> ?", v.negocio_id, v.id);
  await correr(env, "UPDATE vinculos SET estado = 'activo', delivery_id = ?, activado = ? WHERE id = ?", d.id, ahora, v.id);
  const espera = await una(env, "SELECT COUNT(*) AS n FROM pedidos WHERE vinculo_id = ? AND estado = 'nuevo'", v.id);
  if (env.WAYSHOP && env.CLAVE_DELIVERY) {
    const t = env.WAYSHOP.fetch('https://wayshop/api/interno/delivery/vinculo', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Clave-Delivery': env.CLAVE_DELIVERY },
      body: JSON.stringify({ negocioId: v.negocio_id, vinculoId: v.id, deliveryId: d.id, deliveryNombre: d.nombre, estado: 'activo' }) }).catch(() => null);
    if (ctx && ctx.waitUntil) ctx.waitUntil(t); else await t;
  }
  return { negocio: { id: v.negocio_id, nombre: v.negocio_nombre, ciudad: v.negocio_ciudad, precioViaje: v.precio_viaje }, pedidosEnEspera: num(espera && espera.n) };
});
ruta('GET', '/api/negocios', async ({ req, env }) => {
  const d = await sesion(req, env);
  const act = await todas(env, "SELECT * FROM vinculos WHERE delivery_id = ? AND estado = 'activo' ORDER BY activado DESC", d.id);
  const pro = await todas(env, "SELECT * FROM vinculos WHERE telefono = ? AND estado = 'pendiente' AND codigo_vence > ? ORDER BY creado DESC", d.telefono, Date.now());
  const map = x => ({ id: x.id, negocioId: x.negocio_id, nombre: x.negocio_nombre, ciudad: x.negocio_ciudad, provincia: x.negocio_provincia, precioViaje: x.precio_viaje, telefono: x.negocio_telefono, desde: x.activado || x.creado });
  return { activos: act.map(map), propuestas: pro.map(map) };
});
ruta('POST', '/api/negocios/:id/salir', async ({ req, env, p, ctx }) => {
  const d = await sesion(req, env);
  const v = await una(env, "SELECT * FROM vinculos WHERE id = ? AND delivery_id = ? AND estado = 'activo'", p.id, d.id);
  if (!v) falla(404, 'No encontramos ese negocio.');
  await correr(env, "UPDATE vinculos SET estado = 'terminado' WHERE id = ?", v.id);
  if (env.WAYSHOP && env.CLAVE_DELIVERY) {
    const t = env.WAYSHOP.fetch('https://wayshop/api/interno/delivery/vinculo', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Clave-Delivery': env.CLAVE_DELIVERY },
      body: JSON.stringify({ negocioId: v.negocio_id, vinculoId: v.id, deliveryId: d.id, estado: 'terminado' }) }).catch(() => null);
    if (ctx && ctx.waitUntil) ctx.waitUntil(t); else await t;
  }
  return { ok: true };
});

const SQL_PEDIDOS = `SELECT p.*, v.negocio_nombre, v.negocio_telefono, v.negocio_direccion FROM pedidos p JOIN vinculos v ON v.id = p.vinculo_id
  WHERE v.delivery_id = ? AND (v.estado = 'activo' OR (v.estado = 'terminado' AND p.estado <> 'nuevo'))`;
ruta('GET', '/api/pedidos', async ({ req, env }) => {
  const d = await sesion(req, env);
  const l = await todas(env, `${SQL_PEDIDOS} AND (p.estado <> 'entregado' OR p.entregado_en > ?) ORDER BY p.preparando_en DESC LIMIT 200`, d.id, Date.now() - 30 * DIA);
  return { pedidos: l.map(pedidoPublico) };
});
ruta('POST', '/api/pedidos/:id/estado', async ({ req, env, p, ctx }) => {
  const d = await sesion(req, env), b = await cuerpo(req);
  const x = await una(env, `${SQL_PEDIDOS} AND p.id = ?`, d.id, p.id);
  if (!x) falla(404, 'No encontramos ese pedido.');
  if (x.estado === 'nuevo') falla(400, 'Esperá que el negocio te despache el envío: ahí pasa a «Envío aprobado».');
  const sig = { en_camino: 'entregado' }[x.estado];
  if (b.estado !== sig) falla(400, x.estado === 'entregado' ? 'Este pedido ya fue entregado.' : 'Ese paso no corresponde.');
  const ahora = Date.now();
  if (sig === 'en_camino') await correr(env, "UPDATE pedidos SET estado = 'en_camino', en_camino_en = ? WHERE id = ?", ahora, x.id);
  else {
    await correr(env, "UPDATE pedidos SET estado = 'entregado', entregado_en = ? WHERE id = ?", ahora, x.id);
    const min = Math.round((ahora - x.preparando_en) / 60000), prom = d.entregas ? Math.round(d.tiempo_total / d.entregas) : 30;
    await correr(env, 'UPDATE deliverys SET entregas = entregas + 1, tiempo_total = tiempo_total + ? WHERE id = ?', min > 0 && min <= 360 ? min : prom, d.id);
  }
  await avisarWayshop(env, ctx, x, sig, d);
  return { pedido: pedidoPublico({ ...x, estado: sig, ...(sig === 'en_camino' ? { en_camino_en: ahora } : { entregado_en: ahora }) }) };
});

ruta('GET', '/api/avisos', async ({ req, env }) => {
  const d = await sesion(req, env);
  const l = await todas(env, 'SELECT id, tipo, texto, enlace, leido, creado FROM avisos WHERE delivery_id = ? ORDER BY creado DESC LIMIT 60', d.id);
  return { avisos: l.map(a => ({ ...a, leido: !!a.leido })), sinLeer: l.filter(a => !a.leido).length };
});
ruta('POST', '/api/avisos/leidos', async ({ req, env }) => { const d = await sesion(req, env); await correr(env, 'UPDATE avisos SET leido = 1 WHERE delivery_id = ?', d.id); return { ok: true }; });
ruta('POST', '/api/push', async ({ req, env }) => {
  const d = await sesion(req, env), b = await cuerpo(req), k = b.keys || {};
  if (!endpointValido(b.endpoint) || !k.p256dh || !k.auth) falla(400, 'Suscripción inválida');
  await correr(env, 'INSERT INTO push (endpoint, delivery_id, p256dh, auth, creado) VALUES (?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET delivery_id = excluded.delivery_id, p256dh = excluded.p256dh, auth = excluded.auth',
    String(b.endpoint), d.id, limpio(k.p256dh, 200), limpio(k.auth, 100), Date.now());
  return { ok: true };
});
ruta('DELETE', '/api/push', async ({ req, env }) => { const d = await sesion(req, env), b = await cuerpo(req); await correr(env, 'DELETE FROM push WHERE endpoint = ? AND delivery_id = ?', String(b.endpoint || ''), d.id); return { ok: true }; });

ruta('GET', '/api/publico/:id', async ({ env, p }) => {
  const d = await una(env, 'SELECT * FROM deliverys WHERE id = ?', p.id);
  if (!d) falla(404, 'No encontramos este delivery.');
  const cal = await todas(env, 'SELECT negocio_nombre, estrellas, texto, creado FROM calificaciones WHERE delivery_id = ? ORDER BY creado DESC LIMIT 30', d.id);
  return { perfil: await resumen(env, d), calificaciones: cal.map(c => ({ negocio: c.negocio_nombre, estrellas: c.estrellas, texto: c.texto, creado: c.creado })), wayshop: env.URL_WAYSHOP || 'https://wayshop.revendeways.shop' };
});

const negocioDe = b => ({ negocioId: limpio(b.negocioId, 60), negocioUid: limpio(b.negocioUid, 60), nombre: limpio(b.negocioNombre, 80), ciudad: limpio(b.negocioCiudad, 60), provincia: limpio(b.negocioProvincia, 60),
  telefono: normalizarTel(b.negocioTelefono) || '', direccion: limpio(b.negocioDireccion, 160) });
ruta('POST', '/interno/vinculo', async ({ req, env, ctx }) => {
  const b = await cuerpo(req), n = negocioDe(b);
  if (!n.negocioId || !n.nombre || !n.ciudad) falla(400, 'Faltan los datos del negocio');
  let tel = normalizarTel(b.telefono), elegido = null;
  if (b.deliveryId) { elegido = await una(env, 'SELECT * FROM deliverys WHERE id = ?', limpio(b.deliveryId, 40)); if (!elegido) falla(404, 'Ese delivery ya no está disponible'); tel = elegido.telefono; }
  if (!tel) falla(400, 'Escribí el celular del delivery: código de área sin 0 y número sin 15.', { campo: 'telefono' });
  const precio = Math.round(num(b.precioViaje));
  if (precio < 500 || precio > 100000) falla(400, 'Poné el precio del viaje (entre $500 y $100.000).', { campo: 'precio' });
  await correr(env, "UPDATE vinculos SET estado = 'terminado' WHERE negocio_id = ? AND estado = 'pendiente'", n.negocioId);
  const codigo = String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0'), vid = id(), ahora = Date.now();
  await correr(env, `INSERT INTO vinculos (id, negocio_id, negocio_uid, negocio_nombre, negocio_ciudad, negocio_ciudad_clave, negocio_provincia, negocio_telefono, negocio_direccion, telefono, codigo_hash, codigo_vence, precio_viaje, estado, creado)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', ?)`, vid, n.negocioId, n.negocioUid, n.nombre, n.ciudad, clave(n.ciudad), n.provincia, n.telefono, n.direccion, tel, await sha256(codigo + ':' + vid), ahora + VENCE_CODIGO, precio, ahora);
  const ya = elegido || await una(env, 'SELECT id FROM deliverys WHERE telefono = ?', tel);
  if (ya) await avisar(env, ctx, ya.id, 'propuesta', `${n.nombre} te propone hacer sus envíos a $${precio.toLocaleString('es-AR')} por viaje. Cargá el código que te mandó por WhatsApp.`, '/#/negocios');
  const base = env.URL_DELIVERY || 'https://enviosadomicilio.revendeways.shop';
  return { vinculoId: vid, codigo, telefono: tel, enlace: `${base}/?vincular=1`, vence: ahora + VENCE_CODIGO, yaTieneCuenta: !!ya };
});
ruta('GET', '/interno/negocio/:id', async ({ env, p }) => {
  const v = await una(env, "SELECT * FROM vinculos WHERE negocio_id = ? AND estado IN ('activo', 'pendiente') ORDER BY CASE estado WHEN 'activo' THEN 0 ELSE 1 END, creado DESC LIMIT 1", p.id);
  if (!v) return { vinculo: null };
  const d = v.delivery_id ? await una(env, 'SELECT * FROM deliverys WHERE id = ?', v.delivery_id) : null;
  return { vinculo: { id: v.id, estado: v.estado, telefono: v.telefono, precioViaje: v.precio_viaje, vence: v.codigo_vence, delivery: d ? await resumen(env, d) : null } };
});
ruta('POST', '/interno/desvincular', async ({ req, env, ctx }) => {
  const b = await cuerpo(req), nid = limpio(b.negocioId, 60);
  const l = await todas(env, "SELECT * FROM vinculos WHERE negocio_id = ? AND estado IN ('activo', 'pendiente')", nid);
  await correr(env, "UPDATE vinculos SET estado = 'terminado' WHERE negocio_id = ? AND estado IN ('activo', 'pendiente')", nid);
  for (const v of l) if (v.delivery_id) await avisar(env, ctx, v.delivery_id, 'baja', `${v.negocio_nombre} dejó de trabajar con vos.`, '/#/negocios');
  return { ok: true };
});
ruta('POST', '/interno/buscar', async ({ req, env }) => {
  const b = await cuerpo(req), ck = clave(b.ciudad);
  if (!ck) falla(400, 'Falta la ciudad');
  const pide = ['manana', 'tarde', 'noche', 'siempre'].filter(k => b.horarios && b.horarios.includes(k));
  if (!pide.length) falla(400, 'Elegí los horarios de tu negocio');
  const l = await todas(env, 'SELECT * FROM deliverys WHERE ciudad_clave = ? AND disponible = 1 LIMIT 200', ck);
  const turnos = pide.includes('siempre') ? ['manana', 'tarde', 'noche'] : pide;
  const out = [];
  for (const d of l) {
    const coinciden = d.siempre ? turnos : turnos.filter(k => d[k]);
    if (!coinciden.length) continue;
    out.push({ ...(await resumen(env, d)), coinciden, completo: coinciden.length === turnos.length });
  }
  out.sort((a, b) => Number(b.completo) - Number(a.completo) || b.estrellas - a.estrellas || (a.tiempoMin || 999) - (b.tiempoMin || 999) || b.entregas - a.entregas);
  return { deliverys: out.slice(0, 30) };
});
ruta('POST', '/interno/pedido', async ({ req, env, ctx }) => {
  const b = await cuerpo(req, 40000), nid = limpio(b.negocioId, 60), origen = b.origen === 'rw' ? 'rw' : 'wayshop', ext = limpio(b.externo, 80);
  if (!nid || !ext) falla(400, 'Faltan datos del pedido');
  const v = await una(env, "SELECT * FROM vinculos WHERE negocio_id = ? AND estado IN ('activo', 'pendiente') ORDER BY CASE estado WHEN 'activo' THEN 0 ELSE 1 END, creado DESC LIMIT 1", nid);
  if (!v) falla(409, 'Este negocio no tiene delivery', { sinDelivery: true });
  const c = b.cliente || {};
  if (clave(c.ciudad) !== v.negocio_ciudad_clave) falla(409, 'El cliente es de otra ciudad: este pedido no va al delivery', { otraCiudad: true });
  const ya = await una(env, 'SELECT id, estado FROM pedidos WHERE origen = ? AND externo = ?', origen, ext);
  if (ya) return { id: ya.id, estado: ya.estado, repetido: true };
  const cliente = { nombre: limpio(c.nombre, 80), telefono: normalizarTel(c.telefono) || limpio(c.telefono, 20).replace(/\D/g, ''), direccion: limpio(c.direccion, 160), referencia: limpio(c.referencia, 160), ciudad: limpio(c.ciudad, 60) };
  if (!cliente.direccion) falla(400, 'Falta la dirección del cliente');
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, 40).map(it => ({ nombre: limpio(it.nombre, 100), cantidad: Math.max(1, Math.min(99, Math.round(num(it.cantidad) || 1))) }));
  const pid = id(), ahora = Date.now();
  await correr(env, 'INSERT INTO pedidos (id, vinculo_id, negocio_id, origen, externo, estado, cliente, items, total, precio_viaje, creado, preparando_en) VALUES (?, ?, ?, ?, ?, \'nuevo\', ?, ?, ?, ?, ?, ?)',
    pid, v.id, nid, origen, ext, JSON.stringify(cliente), JSON.stringify(items), Math.round(num(b.total)), v.precio_viaje, ahora, Math.round(num(b.preparandoEn)) || ahora);
  if (v.estado === 'activo' && v.delivery_id) await avisar(env, ctx, v.delivery_id, 'pedido', `Nuevo envío de ${v.negocio_nombre}: ${cliente.direccion}.`, '/#/pedidos');
  return { id: pid, estado: 'nuevo', enEspera: v.estado !== 'activo' };
});
ruta('GET', '/interno/delivery/:id', async ({ env, p }) => {
  const d = await una(env, 'SELECT * FROM deliverys WHERE id = ?', limpio(p.id, 40));
  if (!d) falla(404, 'Ese delivery ya no está disponible');
  const cal = await todas(env, 'SELECT negocio_nombre, estrellas, texto, creado FROM calificaciones WHERE delivery_id = ? ORDER BY creado DESC LIMIT 20', d.id);
  return { delivery: { ...(await resumen(env, d)), telefono: d.telefono }, calificaciones: cal.map(c => ({ negocio: c.negocio_nombre, estrellas: c.estrellas, texto: c.texto, creado: c.creado })) };
});
ruta('POST', '/interno/enviado', async ({ req, env, ctx }) => {
  const b = await cuerpo(req), origen = b.origen === 'rw' ? 'rw' : 'wayshop', ext = limpio(b.externo, 80);
  const x = await una(env, 'SELECT p.*, v.delivery_id, v.negocio_nombre FROM pedidos p JOIN vinculos v ON v.id = p.vinculo_id WHERE p.origen = ? AND p.externo = ?', origen, ext);
  if (!x) falla(404, 'Este pedido no está en Delivery Ways', { sinPedido: true });
  if (x.estado !== 'nuevo') return { estado: x.estado };
  await correr(env, "UPDATE pedidos SET estado = 'en_camino', en_camino_en = ? WHERE id = ?", Date.now(), x.id);
  const c = JSON.parse(x.cliente || '{}');
  if (x.delivery_id) await avisar(env, ctx, x.delivery_id, 'aprobado', `¡Envío aprobado! ${x.negocio_nombre} te despachó el pedido para ${c.direccion || 'el cliente'}. Cuando lo entregues, tocá «Pedido entregado».`, '/#/pedidos');
  return { estado: 'en_camino' };
});
ruta('POST', '/interno/no-llego', async ({ req, env }) => {
  const b = await cuerpo(req), origen = b.origen === 'rw' ? 'rw' : 'wayshop', ext = limpio(b.externo, 80);
  const x = await una(env, 'SELECT id FROM pedidos WHERE origen = ? AND externo = ?', origen, ext);
  if (!x) return { ok: true };
  await correr(env, "UPDATE pedidos SET estado = 'no_llego' WHERE id = ?", x.id);
  return { ok: true };
});
ruta('POST', '/interno/estados', async ({ req, env }) => {
  const b = await cuerpo(req), l = (Array.isArray(b.externos) ? b.externos : []).slice(0, 100).map(x => limpio(x, 80));
  const origen = b.origen === 'rw' ? 'rw' : 'wayshop';
  if (!l.length) return { estados: {} };
  const r = await todas(env, `SELECT externo, origen, estado, en_camino_en, entregado_en FROM pedidos WHERE origen = ? AND externo IN (${l.map(() => '?').join(',')})`, origen, ...l);
  return { estados: Object.fromEntries(r.map(x => [x.externo, { estado: x.estado, origen: x.origen, enCaminoEn: x.en_camino_en, entregadoEn: x.entregado_en }])) };
});
ruta('POST', '/interno/calificar', async ({ req, env, ctx }) => {
  const b = await cuerpo(req), did = limpio(b.deliveryId, 40), nid = limpio(b.negocioId, 60), e = Math.round(num(b.estrellas));
  if (e < 1 || e > 5) falla(400, 'Elegí de 1 a 5 estrellas');
  const hizo = await una(env, "SELECT COUNT(*) AS n FROM pedidos p JOIN vinculos v ON v.id = p.vinculo_id WHERE v.delivery_id = ? AND p.negocio_id = ? AND p.estado = 'entregado'", did, nid);
  if (!num(hizo && hizo.n)) falla(403, 'Podés calificar a un delivery después de su primera entrega');
  const texto = limpio(b.texto, 300), nombre = limpio(b.negocioNombre, 80) || 'Un negocio';
  await correr(env, 'INSERT INTO calificaciones (id, delivery_id, negocio_id, negocio_nombre, estrellas, texto, creado) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(delivery_id, negocio_id) DO UPDATE SET estrellas = excluded.estrellas, texto = excluded.texto, negocio_nombre = excluded.negocio_nombre, creado = excluded.creado',
    id(), did, nid, nombre, e, texto, Date.now());
  await avisar(env, ctx, did, 'calificacion', `${nombre} te calificó con ${e} ${e === 1 ? 'estrella' : 'estrellas'}.`, '/#/perfil');
  return { ok: true };
});

async function atender(req, env, ctx) {
  const url = new URL(req.url), path = url.pathname;
  if (path.startsWith('/interno/')) {
    if (!env.CLAVE_DELIVERY || !iguales(req.headers.get('X-Clave-Delivery') || '', env.CLAVE_DELIVERY)) return json({ error: 'No autorizado' }, 401);
  }
  if (path.startsWith('/api/') || path.startsWith('/interno/')) {
    for (const r of rutas) {
      if (r.metodo !== req.method) continue;
      const m = path.match(r.re); if (!m) continue;
      try { return json(await r.fn({ req, env, ctx, url, p: m.groups || {} })); }
      catch (e) { if (e instanceof Falla) return json({ error: e.message, ...(e.extra || {}) }, e.s); console.error(e); return json({ error: 'Algo salió mal. Probá de nuevo.' }, 500); }
    }
    return json({ error: 'No encontrado' }, 404);
  }
  if (path.startsWith('/fotos/')) {
    let nombre = ''; try { nombre = decodeURIComponent(path.slice(7)); } catch (_) { return new Response('No encontrada', { status: 404 }); }
    const o = await env.FOTOS.get(nombre);
    if (!o) return new Response('No encontrada', { status: 404 });
    return new Response(o.body, { headers: { 'Content-Type': (o.httpMetadata && o.httpMetadata.contentType) || 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' } });
  }
  if (path === '/' || path === '/index.html' || /^\/d\/[\w-]+$/.test(path)) {
    const r = await env.ASSETS.fetch(new Request(new URL('/', url), { headers: req.headers }));
    const h = new Headers(r.headers);
    h.set('X-Frame-Options', 'DENY'); h.set('X-Content-Type-Options', 'nosniff'); h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    return new Response(r.body, { status: r.status === 304 ? 304 : 200, headers: h });
  }
  return env.ASSETS.fetch(req);
}

export default { fetch: atender };
export const _interno = { normalizarTel, hashClave, firmar, leerSesion, clave };
