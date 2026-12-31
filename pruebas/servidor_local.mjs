import { createServer } from 'node:http';
import { armar } from './entorno.mjs';
const x = armar(), PUERTO = Number(process.env.PUERTO || 8790);
globalThis.__x = x;
createServer(async (req, res) => {
  const partes = []; for await (const c of req) partes.push(c);
  const cuerpo = partes.length ? Buffer.concat(partes) : undefined;
  const r = await x.worker.fetch(new Request('http://localhost:' + PUERTO + req.url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : cuerpo }), x.env, x.ctx);
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}).listen(PUERTO, () => console.log('Delivery Ways local en http://localhost:' + PUERTO));
export default x;
