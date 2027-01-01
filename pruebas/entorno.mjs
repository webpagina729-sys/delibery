import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import worker from '../src/worker.js';

const RAIZ = new URL('..', import.meta.url).pathname;
const limpiar = a => a.map(v => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v));

class D1 {
  constructor() {
    this.db = new DatabaseSync(':memory:');
    this.db.exec(readFileSync(join(RAIZ, 'migraciones/0001_inicial.sql'), 'utf8'));
  }
  prepare(sql) {
    const db = this.db; let args = [];
    const st = {
      bind(...a) { args = limpiar(a); return st; },
      async first() { const r = db.prepare(sql).get(...args); return r ? { ...r } : null; },
      async all() { return { results: db.prepare(sql).all(...args).map(r => ({ ...r })) }; },
      async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: r.changes } }; },
    };
    return st;
  }
}
class R2 {
  constructor() { this.m = new Map(); }
  async put(k, v, o) { this.m.set(k, { body: Buffer.from(v), httpMetadata: (o && o.httpMetadata) || {} }); }
  async get(k) { const o = this.m.get(k); return o ? { body: o.body, httpMetadata: o.httpMetadata } : null; }
  async delete(k) { this.m.delete(k); }
}
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const ASSETS = { async fetch(req) {
  let p = new URL(req.url).pathname;
  if (p.endsWith('.html')) return new Response(null, { status: 307, headers: { Location: p.replace(/(index)?\.html$/, '') || '/' } });
  if (p === '/') p = '/index.html'; else if (!extname(p)) p += '.html';
  const f = join(RAIZ, 'publico', p);
  if (!f.startsWith(join(RAIZ, 'publico')) || !existsSync(f)) return new Response('No encontrado', { status: 404 });
  return new Response(readFileSync(f), { headers: { 'Content-Type': TIPOS[extname(f)] || 'application/octet-stream' } });
} };

export function armar(extra = {}) {
  const llamadasWayshop = [], pushes = [];
  const env = {
    DB: new D1(), FOTOS: new R2(), ASSETS,
    SESION_CLAVE: 'clave-de-sesion-de-prueba-0123456789', CLAVE_DELIVERY: 'clave-compartida-de-prueba',
    URL_DELIVERY: 'https://enviosadomicilio.revendeways.shop', URL_WAYSHOP: 'https://wayshop.revendeways.shop',
    WAYSHOP: { async fetch(u, o) { llamadasWayshop.push({ url: u, cuerpo: JSON.parse(o.body), clave: o.headers['X-Clave-Delivery'] }); return new Response('{}'); } },
    ENVIAR_PUSH: async (u, o) => { pushes.push({ u, o }); return new Response('', { status: 201 }); },
    ...extra,
  };
  const tareas = [], ctx = { waitUntil: p => tareas.push(p) };
  async function api(metodo, ruta, { token, body, interno, cabeceras = {} } = {}) {
    const h = { ...cabeceras };
    if (body !== undefined && !(body instanceof Uint8Array)) h['Content-Type'] = 'application/json';
    if (token) h.Authorization = 'Bearer ' + token;
    if (interno) h['X-Clave-Delivery'] = interno === true ? env.CLAVE_DELIVERY : interno;
    const r = await worker.fetch(new Request('https://enviosadomicilio.revendeways.shop' + ruta, { method: metodo, headers: h, body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body) }), env, ctx);
    await Promise.all(tareas.splice(0));
    const t = await r.text(); let d = {}; try { d = JSON.parse(t); } catch (_) { d = { texto: t }; }
    return { s: r.status, ...d, _r: r };
  }
  return { env, api, llamadasWayshop, pushes, worker, ctx };
}
