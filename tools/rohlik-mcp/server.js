#!/usr/bin/env node
/*
 * Rohlik-Server für das Ernährungs-Dashboard
 * -------------------------------------------
 * Ein kleiner lokaler MCP-Server (stdio). Keine Abhängigkeiten, kein npm install.
 *
 * Was er kann (und NUR das):
 *   rohlik_search           – Produkte auf rohlik.cz suchen (Preis, Preis pro kg, Packungsgröße)
 *   rohlik_product_details  – Nährwerte pro 100 g + aktueller Preis eines Produkts
 *   rohlik_get_cart         – deinen Warenkorb lesen
 *   rohlik_add_to_cart      – Produkte in deinen Warenkorb legen
 *
 * Was er NICHT kann: bestellen, bezahlen, Adresse/Konto ändern, Artikel löschen.
 *
 * Netzwerk: Er spricht ausschließlich mit https://www.rohlik.cz (fest eingetragen, siehe BASE).
 * Er öffnet keinen Port und nimmt keine Verbindungen von außen an – die Claude-App startet ihn
 * und redet über stdin/stdout mit ihm.
 *
 * Zugangsdaten: aus den Umgebungsvariablen ROHLIK_EMAIL und ROHLIK_PASSWORD
 * (eingetragen in der Claude-Desktop-Konfiguration). Das Passwort wird nie geloggt.
 *
 * Hinweis: Rohlik hat keine offizielle Schnittstelle. Wir nutzen dieselben Adressen wie die
 * Rohlik-Website. Ändert Rohlik etwas, kann ein Werkzeug ausfallen.
 */
'use strict';

const BASE = 'https://www.rohlik.cz';
const VERSION = '1.0.1';
const MIN_GAP_MS = 200;          // höflicher Abstand zwischen Anfragen
const TIMEOUT_MS = 20000;

// ---------------------------------------------------------------- HTTP mit Cookie-Speicher
const cookies = new Map();       // name -> value (nur im Arbeitsspeicher, nie auf Platte)
let lastRequest = 0;
let loggedIn = false;

function log(...args) { process.stderr.write('[rohlik] ' + args.join(' ') + '\n'); }

function storeCookies(res) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const c of list) {
    const pair = c.split(';')[0];
    const i = pair.indexOf('=');
    if (i > 0) cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
}
const cookieHeader = () => [...cookies].map(([k, v]) => k + '=' + v).join('; ');

async function request(path, { method = 'GET', body } = {}) {
  if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('Ungültiger Pfad');
  const wait = lastRequest + MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastRequest = Date.now();
  const headers = {
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'cs-CZ,cs;q=0.9,de;q=0.8,en;q=0.7',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
    'Referer': BASE + '/',
    'Origin': BASE,
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookies.size) headers['Cookie'] = cookieHeader();
  const res = await fetch(BASE + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  storeCookies(res);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* kein JSON */ }
  return { status: res.status, ok: res.ok, json };
}

async function login() {
  const email = process.env.ROHLIK_EMAIL, password = process.env.ROHLIK_PASSWORD;
  if (!email || !password) throw new Error('ROHLIK_EMAIL / ROHLIK_PASSWORD fehlen in der Claude-Desktop-Konfiguration.');
  const r = await request('/services/frontend-service/login', { method: 'POST', body: { email, password, name: '' } });
  const userId = r.json && r.json.data && r.json.data.user && r.json.data.user.id;
  if (!r.ok || !userId) {
    loggedIn = false;
    if (r.status === 401 || r.status === 403) throw new Error('Rohlik-Login abgelehnt: E-Mail oder Passwort falsch.');
    const msg = r.json && r.json.messages && r.json.messages[0] && r.json.messages[0].content;
    throw new Error('Rohlik-Login fehlgeschlagen (HTTP ' + r.status + ')' + (msg ? ': ' + msg : ''));
  }
  loggedIn = true;
  log('Login ok');
}

/** Anfrage im eingeloggten Zustand; bei abgelaufener Sitzung einmal neu einloggen. */
async function authed(path, opts) {
  if (!loggedIn) await login();
  let r = await request(path, opts);
  if (r.status === 401 || r.status === 403) { loggedIn = false; await login(); r = await request(path, opts); }
  return r;
}

// ---------------------------------------------------------------- Werkzeuge
const num = (x) => (typeof x === 'number' && isFinite(x) ? x : null);

async function search({ query, limit }) {
  query = String(query || '').trim().slice(0, 100);
  if (!query) throw new Error('Suchbegriff fehlt.');
  limit = Math.max(1, Math.min(15, Number(limit) || 8));
  const p = new URLSearchParams({ search: query, offset: '0', limit: String(limit + 6), companyId: '1', canCorrect: 'true',
    filterData: JSON.stringify({ filters: [] }) });
  const r = await request('/services/frontend-service/search-metadata?' + p);
  if (!r.ok || !r.json) throw new Error('Suche fehlgeschlagen (HTTP ' + r.status + ').');
  const list = (r.json.data && r.json.data.productList) || [];
  const products = list
    .filter((x) => !(x.badge || []).some((b) => b.slug === 'promoted'))   // Werbung raus
    .slice(0, limit)
    .map((x) => {
      const sale = (x.sales || []).find((s) => s.active !== false && s.price);
      return {
        productId: x.productId,
        name: x.productName,
        brand: x.brand || null,
        amount: x.textualAmount || null,
        unit: x.unit || null,
        price: num(x.price && x.price.full),
        pricePerUnit: num(x.pricePerUnit && x.pricePerUnit.full),
        salePrice: sale ? num(sale.price && sale.price.full) : null,
        inStock: x.inStock !== false,
        category: (x.categories && x.categories[0] && x.categories[0].name) || null,
        country: x.coo || null,
      };
    });
  return { query, corrected: (r.json.data && r.json.data.correctedSearch) || null, products };
}

async function productDetails({ productId }) {
  const id = Number(productId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('productId muss eine positive Zahl sein.');
  const [prices, comp] = await Promise.all([
    request('/api/v1/products/' + id + '/prices'),
    request('/api/v1/products/' + id + '/composition'),
  ]);
  const nv = comp.json && comp.json.nutritionalValues && comp.json.nutritionalValues[0];
  const v = (nv && nv.values) || {};
  const a = (k) => (v[k] && num(v[k].amount));
  return {
    productId: id,
    price: num(prices.json && prices.json.price && prices.json.price.amount),
    pricePerUnit: num(prices.json && prices.json.pricePerUnit && prices.json.pricePerUnit.amount),
    nutritionPer: nv ? nv.portion || '100 g' : null,
    nutrition: nv ? {
      kcal: a('energyKCal'), protein: a('protein'), carbs: a('carbohydrates'), sugars: a('sugars'),
      fat: a('fats'), saturatedFat: a('saturatedFats'), fiber: a('fiber'), salt: a('salt'),
    } : null,
  };
}

async function getCart() {
  const r = await authed('/services/frontend-service/v2/cart');
  if (!r.ok || !r.json) throw new Error('Warenkorb konnte nicht gelesen werden (HTTP ' + r.status + ').');
  const d = r.json.data || {};
  return {
    totalPrice: num(d.totalPrice),
    minimalOrderPrice: num(d.minimalOrderPrice),
    canOrder: !!d.submitConditionPassed,
    items: Object.entries(d.items || {}).map(([pid, it]) => ({
      productId: Number(pid), name: it.productName || '', quantity: it.quantity || 0, price: num(it.price),
    })),
  };
}

async function addToCart({ items }) {
  if (!Array.isArray(items) || !items.length) throw new Error('items fehlt (Liste aus {productId, quantity}).');
  if (items.length > 80) throw new Error('Höchstens 80 Produkte pro Aufruf.');
  const results = [];
  for (const it of items) {
    const productId = Number(it && it.productId), quantity = Number(it && it.quantity);
    if (!Number.isInteger(productId) || productId <= 0 || !Number.isInteger(quantity) || quantity < 1 || quantity > 30) {
      results.push({ productId: it && it.productId, ok: false, error: 'Ungültige productId oder Menge (1–30).' });
      continue;
    }
    try {
      const r = await authed('/services/frontend-service/v2/cart', { method: 'POST',
        body: { actionId: null, productId, quantity, recipeId: null, source: 'true:Shopping Lists' } });
      const ok = r.ok && (!r.json || !r.json.status || r.json.status < 400);
      const msg = r.json && r.json.messages && r.json.messages[0] && r.json.messages[0].content;
      results.push({ productId, quantity, ok, error: ok ? null : (msg || 'HTTP ' + r.status) });
    } catch (e) {
      results.push({ productId, quantity, ok: false, error: e.message });
    }
  }
  return { added: results.filter((x) => x.ok).length, failed: results.filter((x) => !x.ok).length, results };
}

const TOOLS = [
  { name: 'rohlik_search', description: 'Sucht Produkte auf rohlik.cz (Tschechisch suchen, z. B. "kuřecí prsa"). Liefert Name, Marke, Packungsgröße, Preis, Preis pro Einheit (meist Kč/kg), Angebot, Verfügbarkeit. Werbetreffer sind entfernt.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 15 } }, required: ['query'] },
    annotations: { readOnlyHint: true }, run: search },
  { name: 'rohlik_product_details', description: 'Nährwerte pro 100 g (falls Rohlik sie hat) und aktueller Preis eines Produkts.',
    inputSchema: { type: 'object', properties: { productId: { type: 'integer' } }, required: ['productId'] },
    annotations: { readOnlyHint: true }, run: productDetails },
  { name: 'rohlik_get_cart', description: 'Liest den aktuellen Rohlik-Warenkorb des Nutzers.',
    inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true }, run: getCart },
  { name: 'rohlik_add_to_cart', description: 'Legt Produkte in den Rohlik-Warenkorb. Bestellt NICHT. items: [{productId, quantity}] (Menge 1–30).',
    inputSchema: { type: 'object', properties: { items: { type: 'array', items: { type: 'object', properties: { productId: { type: 'integer' }, quantity: { type: 'integer' } }, required: ['productId', 'quantity'] } } }, required: ['items'] },
    annotations: { readOnlyHint: false, destructiveHint: false }, run: addToCart },
];

// ---------------------------------------------------------------- MCP über stdio (JSON-RPC 2.0)
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

async function handle(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  try {
    switch (method) {
      case 'initialize':
        return reply(id, {
          protocolVersion: (params && params.protocolVersion) || '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'rohlik-dashboard', version: VERSION },
          instructions: 'Rohlik.cz: suchen, Nährwerte, Warenkorb lesen und befüllen. Kann nicht bestellen.',
        });
      case 'ping': return reply(id, {});
      case 'tools/list':
        return reply(id, { tools: TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })) });
      case 'tools/call': {
        const tool = TOOLS.find((t) => t.name === (params && params.name));
        if (!tool) return fail(id, -32602, 'Unbekanntes Werkzeug');
        try {
          const data = await tool.run((params && params.arguments) || {});
          return reply(id, { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
        } catch (e) {
          log(tool.name, 'Fehler:', e.message);
          return reply(id, { content: [{ type: 'text', text: e.message }], isError: true });
        }
      }
      default:
        if (isRequest) return fail(id, -32601, 'Methode nicht unterstützt: ' + method);
    }
  } catch (e) {
    if (isRequest) fail(id, -32603, e.message);
  }
}

// Startet immer als Server – außer der Selbsttest lädt die Datei (ROHLIK_SELFTEST=1).
if (process.env.ROHLIK_SELFTEST !== '1') {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 20) { log('Node.js 20 oder neuer wird benötigt (gefunden: ' + process.versions.node + ').'); process.exit(1); }
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch { log('Ungültige Nachricht ignoriert'); continue; }
      handle(msg);
    }
  });
  process.stdin.on('end', () => process.exit(0));
  log('bereit (v' + VERSION + ')');
}

module.exports = { search, productDetails, getCart, addToCart, login, TOOLS, handle };
