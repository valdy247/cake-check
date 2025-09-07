const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, '..', 'frontend');
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000; // 5 minutos
const RATE_LIMIT_MAX = 200; // 200 req por IP/5min
const RATE_LIMIT_LOGIN_WINDOW_MS = 60 * 1000; // 1 minuto
const RATE_LIMIT_LOGIN_MAX = 10; // 10 req login/signup por IP/min
const buckets = new Map();

function ensureDataFiles() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const files = ['users.json', 'sessions.json', 'products.json', 'recipes.json', 'materials.json', 'prices.json', 'posts.json'];
  for (const f of files) {
    const fp = path.join(DATA_DIR, f);
    if (!fs.existsSync(fp)) fs.writeFileSync(fp, '[]', 'utf8');
  }
}

ensureDataFiles();

function seedMaterialsIfEmpty() {
  const fp = path.join(DATA_DIR, 'materials.json');
  try {
    const current = JSON.parse(fs.readFileSync(fp, 'utf8') || '[]');
    if (Array.isArray(current) && current.length > 0) return;
  } catch (_) {}
  const seed = [
    {slug:"harina-trigo", nombre:"Harina de trigo", categoria:"Secos", unidad_canonica:"g"},
    {slug:"harina-integral", nombre:"Harina integral", categoria:"Secos", unidad_canonica:"g"},
    {slug:"harina-almendra", nombre:"Harina de almendra", categoria:"Secos", unidad_canonica:"g"},
    {slug:"azucar-blanca", nombre:"Azúcar blanca", categoria:"Secos", unidad_canonica:"g"},
    {slug:"azucar-morena", nombre:"Azúcar morena", categoria:"Secos", unidad_canonica:"g"},
    {slug:"azucar-glass", nombre:"Azúcar glass", categoria:"Secos", unidad_canonica:"g"},
    {slug:"cacao-polvo", nombre:"Cacao en polvo", categoria:"Secos", unidad_canonica:"g"},
    {slug:"chocolate-cobertura", nombre:"Chocolate de cobertura", categoria:"Chocolates", unidad_canonica:"g"},
    {slug:"mantequilla", nombre:"Mantequilla", categoria:"Grasas", unidad_canonica:"g"},
    {slug:"margarina", nombre:"Margarina", categoria:"Grasas", unidad_canonica:"g"},
    {slug:"aceite-vegetal", nombre:"Aceite vegetal", categoria:"Líquidos", unidad_canonica:"ml"},
    {slug:"leche-entera", nombre:"Leche entera", categoria:"Lácteos", unidad_canonica:"ml"},
    {slug:"leche-condensada", nombre:"Leche condensada", categoria:"Lácteos", unidad_canonica:"g"},
    {slug:"queso-crema", nombre:"Queso crema", categoria:"Lácteos", unidad_canonica:"g"},
    {slug:"crema-batir", nombre:"Crema para batir", categoria:"Lácteos", unidad_canonica:"ml"},
    {slug:"crema-leche", nombre:"Crema de leche", categoria:"Lácteos", unidad_canonica:"ml"},
    {slug:"yogurt-natural", nombre:"Yogurt natural", categoria:"Lácteos", unidad_canonica:"g"},
    {slug:"huevos", nombre:"Huevos", categoria:"Frescos", unidad_canonica:"unidad"},
    {slug:"polvo-hornear", nombre:"Polvo de hornear", categoria:"Leudantes", unidad_canonica:"g"},
    {slug:"bicarbonato", nombre:"Bicarbonato de sodio", categoria:"Leudantes", unidad_canonica:"g"},
    {slug:"levadura-seca", nombre:"Levadura seca", categoria:"Leudantes", unidad_canonica:"g"},
    {slug:"sal-fina", nombre:"Sal fina", categoria:"Secos", unidad_canonica:"g"},
    {slug:"vainilla", nombre:"Vainilla/extracto", categoria:"Aromas", unidad_canonica:"ml"},
    {slug:"agua", nombre:"Agua", categoria:"Líquidos", unidad_canonica:"ml"},
    {slug:"gelatina-sin-sabor", nombre:"Gelatina sin sabor", categoria:"Gelificantes", unidad_canonica:"g"},
    {slug:"glucosa-liquida", nombre:"Glucosa líquida", categoria:"Líquidos", unidad_canonica:"ml"},
    {slug:"miel", nombre:"Miel", categoria:"Líquidos", unidad_canonica:"ml"},
    {slug:"jarabe-maiz", nombre:"Jarabe de maíz", categoria:"Líquidos", unidad_canonica:"ml"},
    {slug:"maicena", nombre:"Fécula de maíz", categoria:"Secos", unidad_canonica:"g"},
    {slug:"fruta-fresca-mixta", nombre:"Frutas frescas (mixtas)", categoria:"Frescos", unidad_canonica:"g"},
    {slug:"nueces-mixtas", nombre:"Frutos secos (mixtos)", categoria:"Secos", unidad_canonica:"g"},
    {slug:"fondant", nombre:"Fondant", categoria:"Decoración", unidad_canonica:"g"},
    {slug:"sprinkles", nombre:"Sprinkles/Grageas", categoria:"Decoración", unidad_canonica:"g"}
  ];
  fs.writeFileSync(fp, JSON.stringify(seed, null, 2), 'utf8');
}

seedMaterialsIfEmpty();

function readJSON(file) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8') || '[]');
  } catch (e) {
    return [];
  }
}

function writeJSON(file, data) {
  fs.writeFileSync(path.join(DATA_DIR, file), JSON.stringify(data, null, 2), 'utf8');
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1e6) {
        req.connection.destroy();
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      try {
        if (req.headers['content-type'] && req.headers['content-type'].includes('application/json')) {
          resolve(JSON.parse(data || '{}'));
        } else if (req.headers['content-type'] && req.headers['content-type'].includes('application/x-www-form-urlencoded')) {
          const params = new URLSearchParams(data);
          const obj = {};
          for (const [k, v] of params.entries()) obj[k] = v;
          resolve(obj);
        } else {
          resolve({ raw: data });
        }
      } catch (e) {
        reject(e);
      }
    });
  });
}

function send(res, status, data, headers = {}) {
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  const baseHeaders = {
    'Content-Type': typeof data === 'string' ? 'text/plain' : 'application/json',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'",
  };
  res.writeHead(status, { ...baseHeaders, ...headers });
  res.end(body);
}

function normalizeText(s) {
  try {
    return (s || '')
      .toString()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  } catch (_) {
    return (s || '').toString().toLowerCase();
  }
}

function serveStatic(req, res) {
  let filePath = req.url.split('?')[0];
  if (filePath === '/' || filePath === '') filePath = '/index.html';
  const safePath = path.normalize(filePath).replace(/^\/+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR)) return send(res, 403, 'Forbidden');
  fs.readFile(fullPath, (err, content) => {
    if (err) return send(res, 404, 'Not found');
    const ext = path.extname(fullPath).toLowerCase();
    const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.png': 'image/png', '.svg': 'image/svg+xml' };
    const cacheHeaders = ext === '.html'
      ? { 'Cache-Control': 'no-cache' }
      : { 'Cache-Control': 'public, max-age=31536000, immutable' };
    res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', ...cacheHeaders });
    res.end(content);
  });
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, hashed) {
  const [salt, origHash] = hashed.split(':');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(origHash, 'hex'));
}

function genToken() {
  return crypto.randomBytes(24).toString('hex');
}

function getAuthUser(req) {
  const auth = req.headers['authorization'];
  if (!auth || !auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7);
  const sessions = readJSON('sessions.json');
  // Expirar sesiones > 7 días (TTL configurable más adelante)
  const TTL = 7 * 24 * 3600 * 1000;
  const now = Date.now();
  const fresh = sessions.filter(s => (s.createdAt || 0) + TTL > now);
  if (fresh.length !== sessions.length) writeJSON('sessions.json', fresh);
  const session = fresh.find((s) => s.token === token);
  if (!session) return null;
  const users = readJSON('users.json');
  const user = users.find((u) => u.id === session.userId);
  return user || null;
}

// Unit helpers
function toCanonicalQty(slug, unit, qty) {
  const materials = readJSON('materials.json');
  const m = materials.find((x) => x.slug === slug);
  if (!m) return { qty, unit };
  const canon = m.unidad_canonica; // 'g' | 'ml' | 'unidad'
  const u = (unit || '').toLowerCase();
  if (canon === 'g') {
    if (u === 'kg') return { qty: qty * 1000, unit: 'g' };
    if (u === 'g') return { qty, unit: 'g' };
  }
  if (canon === 'ml') {
    if (u === 'l') return { qty: qty * 1000, unit: 'ml' };
    if (u === 'ml') return { qty, unit: 'ml' };
  }
  if (canon === 'unidad') {
    // eggs etc.
    if (u === 'unidad' || u === 'un' || u === 'ud' || u === 'pcs' || u === 'pz' || u === 'pieza') return { qty, unit: 'unidad' };
  }
  // fallback: assume already canonical
  return { qty, unit: canon };
}

function percentile(arr, p) {
  if (!arr.length) return null;
  const a = [...arr].sort((x, y) => x - y);
  const idx = (a.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return a[lo];
  return a[lo] + (a[hi] - a[lo]) * (idx - lo);
}

function nowMs() { return Date.now(); }

async function handleApi(req, res) {
  const url = new URL(req.url, 'http://localhost');
  // Preflight/OPTIONS support (also harmless for same-origin)
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    });
    return res.end();
  }

  // Health check
  if (req.method === 'GET' && url.pathname === '/api/health') {
    return send(res, 200, { status: 'ok', time: Date.now() });
  }

  // Rate limit por IP (simple en memoria)
  const ip = (req.socket && req.socket.remoteAddress) || 'unknown';
  const now = Date.now();
  const key = `all:${ip}`;
  let b = buckets.get(key) || [];
  b = b.filter(t => now - t < RATE_LIMIT_WINDOW_MS);
  b.push(now);
  buckets.set(key, b);
  if (b.length > RATE_LIMIT_MAX) return send(res, 429, { error: 'demasiadas solicitudes' });

  // Límites más estrictos para login/signup
  if (req.method === 'POST' && (url.pathname === '/api/login' || url.pathname === '/api/signup')) {
    const k2 = `auth:${ip}`;
    let a = buckets.get(k2) || [];
    a = a.filter(t => now - t < RATE_LIMIT_LOGIN_WINDOW_MS);
    a.push(now);
    buckets.set(k2, a);
    if (a.length > RATE_LIMIT_LOGIN_MAX) return send(res, 429, { error: 'intenta de nuevo más tarde' });
  }
  if (req.method === 'POST' && url.pathname === '/api/signup') {
    const body = await parseBody(req);
    const { email, password, name } = body;
    if (!email || !password) return send(res, 400, { error: 'email y password requeridos' });
    const users = readJSON('users.json');
    if (users.some((u) => u.email === email)) return send(res, 409, { error: 'email existente' });
    const user = { id: crypto.randomUUID(), email, name: name || '', password: hashPassword(password), customProducts: [] };
    users.push(user);
    writeJSON('users.json', users);
    return send(res, 201, { message: 'creado' });
  }

  if (req.method === 'POST' && url.pathname === '/api/login') {
    const body = await parseBody(req);
    const { email, password } = body;
    const users = readJSON('users.json');
    const user = users.find((u) => u.email === email);
    if (!user || !verifyPassword(password, user.password)) return send(res, 401, { error: 'credenciales inválidas' });
    const sessions = readJSON('sessions.json');
    const token = genToken();
    sessions.push({ token, userId: user.id, createdAt: Date.now() });
    writeJSON('sessions.json', sessions);
    return send(res, 200, { token, user: { id: user.id, email: user.email, name: user.name } });
  }

  // Logout: invalida la sesión actual
  if (req.method === 'POST' && url.pathname === '/api/logout') {
    const auth = req.headers['authorization'];
    if (!auth || !auth.startsWith('Bearer ')) return send(res, 400, { error: 'token requerido' });
    const token = auth.slice(7);
    const sessions = readJSON('sessions.json');
    const next = sessions.filter(s => s.token !== token);
    writeJSON('sessions.json', next);
    return send(res, 204, '');
  }

  if (req.method === 'GET' && url.pathname === '/api/me') {
    const user = getAuthUser(req);
    if (!user) return send(res, 401, { error: 'no autorizado' });
    return send(res, 200, { id: user.id, email: user.email, name: user.name });
  }

  if (req.method === 'GET' && url.pathname === '/api/products') {
    const q = (new URL(req.url, 'http://x').searchParams.get('q') || '');
    const products = readJSON('products.json');
    const user = getAuthUser(req);
    let list = products;
    if (user && Array.isArray(user.customProducts)) {
      list = products.concat(user.customProducts.map((p) => ({ ...p, userCustom: true })));
    }
    // Append materials as products using market price (median over 60 days)
    const materials = readJSON('materials.json');
    const prices = readJSON('prices.json');
    const cutoff = Date.now() - 60 * 24 * 3600 * 1000;
    function median(vals) {
      if (!vals.length) return null;
      const a = vals.slice().sort((a,b)=>a-b);
      const mid = Math.floor(a.length/2);
      return a.length % 2 ? a[mid] : (a[mid-1] + a[mid]) / 2;
    }
    const matProducts = materials.map(m => {
      const vals = prices.filter(r => r.slug === m.slug && (r.time||0) >= cutoff)
        .map(r => r.unitPriceCanonical).filter(v => isFinite(v) && v >= 0);
      const mp = median(vals); // price per canonical unit
      const unit = m.unidad_canonica === 'g' ? 'kg' : m.unidad_canonica === 'ml' ? 'l' : 'unidad';
      let pricePerUnit = 0;
      if (mp != null) pricePerUnit = (m.unidad_canonica === 'g' || m.unidad_canonica === 'ml') ? mp * 1000 : mp;
      return { id: 'm-' + m.slug, name: m.nombre, unit, pricePerUnit };
    });
    list = list.concat(matProducts);
    const nq = normalizeText(q);
    const filtered = nq ? list.filter((p) => normalizeText(p.name).includes(nq)) : list;
    return send(res, 200, filtered);
  }

  if (req.method === 'POST' && url.pathname === '/api/custom-products') {
    const user = getAuthUser(req);
    if (!user) return send(res, 401, { error: 'no autorizado' });
    const body = await parseBody(req);
    const { name, unit, pricePerUnit } = body;
    if (!name || !unit || typeof pricePerUnit !== 'number') return send(res, 400, { error: 'datos incompletos' });
    const users = readJSON('users.json');
    const idx = users.findIndex((u) => u.id === user.id);
    if (idx === -1) return send(res, 500, { error: 'usuario no encontrado' });
    // Evitar duplicados por nombre (normalizado) y unidad
    users[idx].customProducts = users[idx].customProducts || [];
    const nameNorm = normalizeText(name);
    const duplicate = users[idx].customProducts.some((p) => normalizeText(p.name) === nameNorm && (p.unit || '') === unit);
    if (duplicate) {
      return send(res, 409, { error: 'el producto personalizado ya existe' });
    }
    const product = { id: crypto.randomUUID(), name, unit, pricePerUnit };
    users[idx].customProducts.push(product);
    writeJSON('users.json', users);
    return send(res, 201, product);
  }

  // Update custom product (supports /api/custom-products/:id and /api/custom-products?id=...)
  if (req.method === 'PATCH' && url.pathname.startsWith('/api/custom-products')) {
    const user = getAuthUser(req);
    if (!user) return send(res, 401, { error: 'no autorizado' });
    const segments = url.pathname.split('/').filter(Boolean);
    let id = url.searchParams.get('id');
    if (!id && segments.length >= 3 && segments[0] === 'api' && segments[1] === 'custom-products') {
      id = decodeURIComponent(segments[2]);
    }
    if (!id) return send(res, 400, { error: 'id requerido' });
    const body = await parseBody(req);
    const users = readJSON('users.json');
    const idx = users.findIndex((u) => u.id === user.id);
    if (idx === -1) return send(res, 500, { error: 'usuario no encontrado' });
    const arr = users[idx].customProducts || [];
    const i = arr.findIndex((p) => p.id === id);
    if (i === -1) return send(res, 404, { error: 'no encontrado' });
    const next = { ...arr[i] };
    if (typeof body.name === 'string') next.name = body.name;
    if (typeof body.unit === 'string') next.unit = body.unit;
    if (typeof body.pricePerUnit === 'number') next.pricePerUnit = body.pricePerUnit;
    // Duplicate check (exclude same id)
    const nameNorm = normalizeText(next.name);
    const dup = arr.some((p) => p.id !== id && normalizeText(p.name) === nameNorm && (p.unit || '') === next.unit);
    if (dup) return send(res, 409, { error: 'el producto personalizado ya existe' });
    arr[i] = next;
    users[idx].customProducts = arr;
    writeJSON('users.json', users);
    return send(res, 200, next);
  }

  // Update custom product (query fallback: /api/custom-products?id=...)
  if (req.method === 'PATCH' && url.pathname === '/api/custom-products') {
    const user = getAuthUser(req);
    if (!user) return send(res, 401, { error: 'no autorizado' });
    const id = url.searchParams.get('id');
    if (!id) return send(res, 400, { error: 'id requerido' });
    const body = await parseBody(req);
    const users = readJSON('users.json');
    const idx = users.findIndex((u) => u.id === user.id);
    if (idx === -1) return send(res, 500, { error: 'usuario no encontrado' });
    const arr = users[idx].customProducts || [];
    const i = arr.findIndex((p) => p.id === id);
    if (i === -1) return send(res, 404, { error: 'no encontrado' });
    const next = { ...arr[i] };
    if (typeof body.name === 'string') next.name = body.name;
    if (typeof body.unit === 'string') next.unit = body.unit;
    if (typeof body.pricePerUnit === 'number') next.pricePerUnit = body.pricePerUnit;
    const nameNorm = normalizeText(next.name);
    const dup = arr.some((p) => p.id !== id && normalizeText(p.name) === nameNorm && (p.unit || '') === next.unit);
    if (dup) return send(res, 409, { error: 'el producto personalizado ya existe' });
    arr[i] = next;
    users[idx].customProducts = arr;
    writeJSON('users.json', users);
    return send(res, 200, next);
  }

  // Delete custom product (supports /api/custom-products/:id and /api/custom-products?id=...)
  if (req.method === 'DELETE' && url.pathname.startsWith('/api/custom-products')) {
    const user = getAuthUser(req);
    if (!user) return send(res, 401, { error: 'no autorizado' });
    const segments = url.pathname.split('/').filter(Boolean);
    let id = url.searchParams.get('id');
    if (!id && segments.length >= 3 && segments[0] === 'api' && segments[1] === 'custom-products') {
      id = decodeURIComponent(segments[2]);
    }
    if (!id) return send(res, 400, { error: 'id requerido' });
    const users = readJSON('users.json');
    const idx = users.findIndex((u) => u.id === user.id);
    if (idx === -1) return send(res, 500, { error: 'usuario no encontrado' });
    const before = (users[idx].customProducts || []).length;
    users[idx].customProducts = (users[idx].customProducts || []).filter((p) => p.id !== id);
    const after = users[idx].customProducts.length;
    if (after === before) return send(res, 404, { error: 'no encontrado' });
    writeJSON('users.json', users);
    return send(res, 204, '');
  }

  // Delete custom product (query fallback: /api/custom-products?id=...)
  if (req.method === 'DELETE' && url.pathname === '/api/custom-products') {
    const user = getAuthUser(req);
    if (!user) return send(res, 401, { error: 'no autorizado' });
    const id = url.searchParams.get('id');
    if (!id) return send(res, 400, { error: 'id requerido' });
    const users = readJSON('users.json');
    const idx = users.findIndex((u) => u.id === user.id);
    if (idx === -1) return send(res, 500, { error: 'usuario no encontrado' });
    const before = (users[idx].customProducts || []).length;
    users[idx].customProducts = (users[idx].customProducts || []).filter((p) => p.id !== id);
    const after = users[idx].customProducts.length;
    if (after === before) return send(res, 404, { error: 'no encontrado' });
    writeJSON('users.json', users);
    return send(res, 204, '');
  }

  // Materials: list with market price
  if (req.method === 'GET' && url.pathname === '/api/materials') {
    const materials = readJSON('materials.json');
    const prices = readJSON('prices.json');
    const days = parseInt(url.searchParams.get('days') || '60', 10);
    const pStr = (url.searchParams.get('p') || '0.5');
    const p = Math.max(0, Math.min(1, parseFloat(pStr)));
    const cutoff = nowMs() - days * 24 * 3600 * 1000;
    const out = materials.map((m) => {
      const qs = prices.filter((q) => q.slug === m.slug && (q.time || 0) >= cutoff && typeof q.unitPriceCanonical === 'number');
      const vals = qs.map((q) => q.unitPriceCanonical).filter((v) => isFinite(v) && v >= 0);
      const market = percentile(vals, p);
      return { ...m, marketPrice: market, quotes: vals.length };
    });
    return send(res, 200, out);
  }

  // Import quotes JSON: [{slug, priceTotal, currency, packageUnit, packageSize, provider, time?}]
  if (req.method === 'POST' && url.pathname === '/api/materials/prices') {
    const body = await parseBody(req);
    const arr = Array.isArray(body) ? body : Array.isArray(body.items) ? body.items : [];
    if (!arr.length) return send(res, 400, { error: 'formato inválido' });
    const prices = readJSON('prices.json');
    let added = 0;
    for (const r of arr) {
      const { slug, priceTotal, currency, packageUnit, packageSize, provider } = r;
      if (!slug || typeof priceTotal !== 'number' || !packageUnit || typeof packageSize !== 'number') continue;
      const canon = toCanonicalQty(slug, packageUnit, packageSize);
      if (!canon.qty || canon.qty <= 0) continue;
      const unitPriceCanonical = priceTotal / canon.qty;
      prices.push({ slug, priceTotal, currency: currency || 'USD', packageUnit, packageSize, provider: provider || 'manual', unitPriceCanonical, time: r.time || nowMs() });
      added++;
    }
    writeJSON('prices.json', prices);
    return send(res, 201, { added });
  }

  // Import CSV: header slug,price_total,currency,package_unit,package_size,provider,time
  if (req.method === 'POST' && url.pathname === '/api/materials/prices/import-csv') {
    const body = await parseBody(req);
    const csv = body.csv || (body.raw || '');
    if (!csv || typeof csv !== 'string') return send(res, 400, { error: 'csv requerido' });
    const lines = csv.split(/\r?\n/).filter(Boolean);
    if (!lines.length) return send(res, 400, { error: 'csv vacío' });
    const header = lines[0].split(',').map((h) => h.trim().toLowerCase());
    const idx = (name) => header.indexOf(name);
    const iSlug = idx('slug');
    const iPrice = idx('price_total');
    const iCurr = idx('currency');
    const iUnit = idx('package_unit');
    const iSize = idx('package_size');
    const iProv = idx('provider');
    const iTime = idx('time');
    if (iSlug < 0 || iPrice < 0 || iUnit < 0 || iSize < 0) return send(res, 400, { error: 'encabezados requeridos faltantes' });
    const prices = readJSON('prices.json');
    let added = 0;
    for (let i = 1; i < lines.length; i++) {
      const row = lines[i].split(',');
      const slug = (row[iSlug] || '').trim();
      const priceTotal = parseFloat((row[iPrice] || '').trim());
      const currency = ((row[iCurr] || '').trim()) || 'USD';
      const packageUnit = (row[iUnit] || '').trim();
      const packageSize = parseFloat((row[iSize] || '').trim());
      const provider = (row[iProv] || '').trim() || 'csv';
      const time = row[iTime] ? Date.parse(row[iTime]) || nowMs() : nowMs();
      if (!slug || !isFinite(priceTotal) || !packageUnit || !isFinite(packageSize)) continue;
      const canon = toCanonicalQty(slug, packageUnit, packageSize);
      if (!canon.qty || canon.qty <= 0) continue;
      const unitPriceCanonical = priceTotal / canon.qty;
      prices.push({ slug, priceTotal, currency, packageUnit, packageSize, provider, unitPriceCanonical, time });
      added++;
    }
    writeJSON('prices.json', prices);
    return send(res, 201, { added });
  }

  // Get quotes for a material
  if (req.method === 'GET' && url.pathname.startsWith('/api/materials/') && url.pathname.endsWith('/prices')) {
    const slug = url.pathname.split('/')[3];
    const prices = readJSON('prices.json').filter((q) => q.slug === slug);
    return send(res, 200, prices);
  }

  if (req.method === 'GET' && url.pathname === '/api/recipes') {
    const recipes = readJSON('recipes.json');
    return send(res, 200, recipes.map((r) => ({ id: r.id, name: r.name, time: r.time, difficulty: r.difficulty })));
  }

  if (req.method === 'GET' && url.pathname.startsWith('/api/recipes/')) {
    const id = url.pathname.split('/').pop();
    const recipes = readJSON('recipes.json');
    const recipe = recipes.find((r) => r.id === id);
    if (!recipe) return send(res, 404, { error: 'no encontrada' });
    return send(res, 200, recipe);
  }

  // Community posts
  if (req.method === 'GET' && url.pathname === '/api/posts') {
    const posts = readJSON('posts.json');
    // sort by time desc
    posts.sort((a, b) => (b.time || 0) - (a.time || 0));
    return send(res, 200, posts.map(p => ({
      id: p.id,
      type: p.type,
      text: p.text,
      image: p.image || null,
      time: p.time,
      author: p.author || null,
      likes: Array.isArray(p.likes) ? p.likes.length : 0,
      comments: Array.isArray(p.comments) ? p.comments.length : 0,
    })));
  }

  if (req.method === 'GET' && url.pathname.startsWith('/api/posts/')) {
    const id = decodeURIComponent(url.pathname.split('/').pop());
    const posts = readJSON('posts.json');
    const post = posts.find(p => p.id === id);
    if (!post) return send(res, 404, { error: 'no encontrado' });
    return send(res, 200, post);
  }

  if (req.method === 'POST' && url.pathname === '/api/posts') {
    const user = getAuthUser(req);
    if (!user) return send(res, 401, { error: 'no autorizado' });
    const body = await parseBody(req);
    const type = (body.type || 'tip');
    const text = (body.text || '').toString().trim();
    const image = (body.image || '').toString(); // data URL or empty
    if (!text && !image) return send(res, 400, { error: 'contenido vacio' });
    const posts = readJSON('posts.json');
    const post = {
      id: crypto.randomUUID(),
      userId: user.id,
      author: user.name || user.email,
      type,
      text,
      image: image || null,
      time: Date.now(),
      likes: [],
      comments: [],
    };
    posts.push(post);
    writeJSON('posts.json', posts);
    return send(res, 201, post);
  }

  if (req.method === 'POST' && url.pathname.endsWith('/like') && url.pathname.startsWith('/api/posts/')) {
    const user = getAuthUser(req);
    if (!user) return send(res, 401, { error: 'no autorizado' });
    const id = decodeURIComponent(url.pathname.split('/')[3]);
    const posts = readJSON('posts.json');
    const idx = posts.findIndex(p => p.id === id);
    if (idx === -1) return send(res, 404, { error: 'no encontrado' });
    const likes = Array.isArray(posts[idx].likes) ? posts[idx].likes : (posts[idx].likes = []);
    const i = likes.indexOf(user.id);
    if (i === -1) likes.push(user.id); else likes.splice(i, 1);
    writeJSON('posts.json', posts);
    return send(res, 200, { id, likes: likes.length, liked: i === -1 });
  }

  if (req.method === 'POST' && url.pathname.endsWith('/comment') && url.pathname.startsWith('/api/posts/')) {
    const user = getAuthUser(req);
    if (!user) return send(res, 401, { error: 'no autorizado' });
    const id = decodeURIComponent(url.pathname.split('/')[3]);
    const body = await parseBody(req);
    const text = (body && body.text || '').toString().trim();
    if (!text) return send(res, 400, { error: 'texto requerido' });
    const posts = readJSON('posts.json');
    const idx = posts.findIndex(p => p.id === id);
    if (idx === -1) return send(res, 404, { error: 'no encontrado' });
    if (!Array.isArray(posts[idx].comments)) posts[idx].comments = [];
    const comment = { id: crypto.randomUUID(), userId: user.id, author: user.name || user.email, text, time: Date.now() };
    posts[idx].comments.push(comment);
    writeJSON('posts.json', posts);
    return send(res, 201, comment);
  }

  return send(res, 404, { error: 'ruta no encontrada' });
}

const server = http.createServer(async (req, res) => {
  if (req.url.startsWith('/api/')) {
    try {
      await handleApi(req, res);
    } catch (e) {
      console.error('API error', e);
      send(res, 500, { error: 'error del servidor' });
    }
  } else {
    serveStatic(req, res);
  }
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log('Cake Check server on http://localhost:' + PORT);
});
