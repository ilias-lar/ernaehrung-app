#!/usr/bin/env node
/*
 * Selbsttest – legt NICHTS in den Warenkorb.
 * Aufruf (PowerShell, im Ordner rohlik-server):
 *   $env:ROHLIK_EMAIL="deine@mail.cz"; $env:ROHLIK_PASSWORD="..."; node test.js
 * Ohne Zugangsdaten werden nur Suche und Nährwerte getestet.
 */
'use strict';
process.env.ROHLIK_SELFTEST = '1';
const S = require('./server.js');

(async () => {
  const ok = (m) => console.log('  ✓ ' + m), bad = (m) => console.log('  ✗ ' + m);
  console.log('1) Suche "kuřecí prsa"');
  try {
    const r = await S.search({ query: 'kuřecí prsa', limit: 3 });
    r.products.forEach((p) => ok(p.name + ' · ' + p.amount + ' · ' + p.price + ' Kč (' + p.pricePerUnit + ' Kč/' + p.unit + ')'));
    console.log('2) Nährwerte für das erste Produkt');
    const d = await S.productDetails({ productId: r.products[0].productId });
    ok(d.nutrition ? JSON.stringify(d.nutrition) : 'Keine Nährwerte hinterlegt (bei Frischfleisch normal)');
  } catch (e) { bad(e.message); }
  if (!process.env.ROHLIK_EMAIL) { console.log('3) Login übersprungen (keine Zugangsdaten gesetzt)'); return; }
  console.log('3) Login + Warenkorb lesen');
  try {
    const c = await S.getCart();
    ok('Login ok · Warenkorb: ' + c.items.length + ' Artikel, ' + c.totalPrice + ' Kč');
  } catch (e) { bad(e.message); }
})();
