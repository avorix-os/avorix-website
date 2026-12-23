import { test, expect } from '@playwright/test';

// Anweisung 95: Jahreswechsel (Teil 1-2), Marktpreis (Teil 3), Inventur-Titel + Links (Teil 4),
// Schrägstrich an jeder Seitenadresse (Teil 5), lastmod + IndexNow (Teil 6).
// Läuft lokal (Preview) und im Deploy-Gate (PW_BASE_URL) — 95-2 ist dauerhaftes Gate.

const ORIGIN = 'https://avorix.de';

async function sitemapUrls(request) {
  const xml = await (await request.get('/sitemap-0.xml')).text();
  return [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
}

function isFilePath(p) {
  const last = p.split('/').pop();
  if (/\.[a-z0-9]+$/i.test(last)) return true;
  return ['/_astro/', '/bilder/', '/downloads/', '/fonts/', '/film/', '/siegel/', '/partner/'].some((pre) => p.startsWith(pre));
}

// Seitenadresse ohne Schrägstrich am Ende -> Pfad, sonst null
function ohneSlash(u) {
  let m = u.match(/^https:\/\/avorix\.de(\/[^#?]*)?(#.*)?$/);
  if (m) {
    const p = m[1] || '';
    if (p === '') return null;
    if (isFilePath(p)) return null;
    return p.endsWith('/') ? null : p;
  }
  if (u.startsWith('/')) {
    const p = u.split('#')[0];
    if (p === '' || p === '/') return null;
    if (p.startsWith('/api/')) return null;
    if (isFilePath(p)) return null;
    return p.endsWith('/') ? null : p;
  }
  return null;
}

test('95-1: kein „Pilotprogramm 2026“/„60 bis 100 Euro“ mehr im ausgelieferten HTML und llms.txt', async ({ request }) => {
  const urls = await sitemapUrls(request);
  expect(urls.length).toBe(53);
  const verboten = [
    'Pilotprogramm 2026',
    'Pilot Program 2026',
    '2026 Pilotkonditionen',
    'Pilotkonditionen 2026',
    '2026 pilot conditions',
    'nehmen 2026 eine kleine Zahl',
    'Pilotbetriebe 2026',
    '60 bis 100 Euro',
  ];
  for (const u of urls) {
    const html = await (await request.get(new URL(u).pathname)).text();
    for (const v of verboten) {
      expect(html, `${u} enthält „${v}“`).not.toContain(v);
    }
  }
  const llms = await (await request.get('/llms.txt')).text();
  for (const v of verboten) {
    expect(llms, `llms.txt enthält „${v}“`).not.toContain(v);
  }
  // Menü-Label ohne Jahreszahl, aber vorhanden
  const home = await (await request.get('/')).text();
  expect(home).toContain('Pilotprogramm');
  // Teil 2: Sachbezugswert 2027 steht auf /betriebsgastronomie/
  const bg = await (await request.get('/betriebsgastronomie/')).text();
  expect(bg).toContain('4,70 Euro ab dem 1. Januar 2027');
  expect(bg).toContain('4,57 Euro im Jahr 2026');
  // Teil 3: neuer Abschnitt + Tabelle im Artikel
  const mk = await (await request.get('/wissen/mietkoch-kosten/')).text();
  expect(mk).toContain('Mietkoch-Preise im Überblick');
  expect(mk).toContain('35 bis 60 Euro netto');
  expect(mk).toContain('Stand Dezember 2026');
  // Teil 4: Inventur-Titel + Link von drei Seiten
  const inv = await (await request.get('/wissen/inventur-gastronomie/')).text();
  expect(inv).toContain('Inventur in der Gastronomie: Ablauf und Vorlage');
  for (const p of ['/betriebsgastronomie/', '/koch-app/', '/wissen/rezepte-standardisieren/']) {
    const html = await (await request.get(p)).text();
    expect(html, `${p} verlinkt menueplan-einkaufsliste`).toContain('/wissen/menueplan-einkaufsliste/');
  }
});

test('95-2 (dauerhaftes Gate): keine interne Seitenadresse ohne Schrägstrich (HTML, hreflang, Schema, llms.txt)', async ({ request }) => {
  const urls = await sitemapUrls(request);
  const treffer = [];
  for (const u of urls) {
    const html = await (await request.get(new URL(u).pathname)).text();
    for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const b = ohneSlash(m[1]);
      if (b) treffer.push(`${u} attr ${m[1]}`);
    }
    for (const m of html.matchAll(/hreflang="[^"]*" href="([^"]+)"/g)) {
      const b = ohneSlash(m[1]);
      if (b) treffer.push(`${u} hreflang ${m[1]}`);
    }
    for (const m of html.matchAll(/"(?:item|url)":\s*"(https:\/\/avorix\.de[^"]*)"/g)) {
      const b = ohneSlash(m[1]);
      if (b) treffer.push(`${u} schema ${m[1]}`);
    }
  }
  const llms = await (await request.get('/llms.txt')).text();
  for (const m of llms.matchAll(/\((https:\/\/avorix\.de\/[^)]+)\)/g)) {
    const b = ohneSlash(m[1]);
    if (b) treffer.push(`llms.txt ${m[1]}`);
  }
  expect(treffer, 'Seitenadressen ohne Schrägstrich:\n' + treffer.join('\n')).toEqual([]);
});

test('95-3: Knopf „Personal anfragen“ im Menü springt auf /personal/#anfrage (Rechner und Handy)', async ({ page }) => {
  await page.goto('/');
  const links = page.locator('a', { hasText: 'Personal anfragen' });
  const n = await links.count();
  expect(n).toBeGreaterThanOrEqual(2); // Desktop-Menü + mobiles Menü
  for (let i = 0; i < n; i++) {
    await expect(links.nth(i)).toHaveAttribute('href', '/personal/#anfrage');
  }
  // Handy-Menü
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const mobil = page.locator('a', { hasText: 'Personal anfragen' });
  const m = await mobil.count();
  expect(m).toBeGreaterThanOrEqual(1);
  for (let i = 0; i < m; i++) {
    await expect(mobil.nth(i)).toHaveAttribute('href', '/personal/#anfrage');
  }
});
