import { test, expect } from '@playwright/test';

// avorix.de, Anweisung 94, Nachtrag 2 (23.12.2026): 94-N7 / Abnahme 94-p.
// Nach einem Sendefehler (z. B. Netz weg) scheitert bisher auch der zweite
// Klick: Das Widget startet wegen auto="onfocus" beim Mouse-Down selbst eine
// Pruefung (Zustand 'verifying'), die gemeinsame Funktion einePruefung() gab
// aber null zurueck, und die Wartenden zeigten sofort die Fehlermeldung.
// Seit 94-N7 gilt 'verifying' als laufende Pruefung — der Klick wartet auf das
// Ergebnis. Rueckfall-Test dazu: 94-N6 (gleichzeitige Ausloeser -> genau eine
// Challenge, erster Klick sendet genau ein POST).
//
// Beide Tests fangen ALLE Anfragen ab: /api/altcha/challenge wird mit einer
// synthetischen V1-Challenge beantwortet (das Widget rechnet die PoW selbst,
// die Signatur prueft erst der Server), /api/formular wird fingiert — es geht
// also keine echte Anfrage raus. So laufen die Tests lokal (astro preview)
// und im Deploy-Gate (Testcontainer ohne form-service) gleich.

function v1Challenge() {
  return {
    algorithm: 'SHA-256',
    challenge: '0', // 1 Hex-Zeichen = 4 Bit Schwierigkeit, rechnet in Millisekunden
    salt: 'testsalt?expires=' + String(Math.floor(Date.now() / 1000) + 300),
    maxnumber: 100000,
    signature: '00',
  };
}

async function routeChallenge(page, zaehler, warteMs) {
  await page.route('**/api/altcha/challenge', async (route) => {
    zaehler.n++;
    if (warteMs) await page.waitForTimeout(warteMs); // Pruefung haelt kuenstlich auf
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(v1Challenge()),
    });
  });
}

async function consentAbwimmeln(page) {
  const reject = page.locator('#cb-reject-all');
  if (await reject.count()) await reject.click();
}

async function personalAusfuellen(page, betrieb) {
  await page.fill('#pa-betrieb', betrieb);
  await page.fill('#pa-name', 'Test Nutzer');
  await page.fill('#pa-telefon', '07541 123456');
  await page.fill('#pa-ab-wann', 'sofort');
}

test.describe('Anweisung 94, Nachtrag 2 (94-N7 / 94-p)', () => {
  test('94-p: Nach einem Sendefehler (500) sendet der zweite Klick genau eine Anfrage', async ({ page }) => {
    const challenge = { n: 0 };
    const posts = [];
    await routeChallenge(page, challenge, 300); // onfocus-Pruefung laeuft beim 2. Klick sichtbar

    let n = 0;
    await page.route('**/api/formular', (route) => {
      n++;
      posts.push(n);
      if (n === 1) {
        // erste Anfrage scheitert (z. B. Netz weg) -> Fehlermeldung, richtig so
        route.fulfill({ status: 500, contentType: 'application/json', body: '{"ok":false,"error":"test 500"}' });
      } else {
        route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
      }
    });

    await page.goto('/personal/');
    await consentAbwimmeln(page);
    await personalAusfuellen(page, 'TEST avorix 94 bitte ignorieren');

    // Erster Klick: wartet auf ALTCHA, sendet, bekommt 500 -> Fehlermeldung.
    await page.click('#personal-form button[type="submit"]');
    await expect(page.locator('#personal-form [data-form-fehler]')).toBeVisible({ timeout: 30000 });
    expect(n).toBe(1);

    // Zwei Sekunden warten, dann zweiter Klick mit echten Mausereignissen
    // (Playwright click({ delay }) = mousedown -> Fokus -> widget startet
    // selbst die Pruefung -> mouseup -> click).
    await page.waitForTimeout(2000);
    await page.click('#personal-form button[type="submit"]', { delay: 80 });

    // Soll: der zweite Klick loest genau eine weitere Anfrage aus, Erfolg erscheint.
    await expect(page.locator('#personal-success')).toBeVisible({ timeout: 30000 });
    await page.waitForTimeout(500);
    expect(n).toBe(2);
    expect(challenge.n).toBeGreaterThanOrEqual(2); // Widget hat nach dem Fehler neu geprueft
    await expect(page.locator('#personal-form [data-form-fehler]')).toBeHidden();
  });

  test('94-N6 (Regression): Gleichzeitige Ausloeser waehrend laufender Pruefung -> genau 1 Challenge, kein error, 1. Klick sendet genau 1 POST', async ({ page }) => {
    const challenge = { n: 0 };
    const posts = [];
    await routeChallenge(page, challenge, 1500); // Pruefung haelt kuenstlich auf
    await page.route('**/api/formular', (route) => {
      posts.push(route.request().postData() || '');
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    });

    await page.goto('/personal/');
    await consentAbwimmeln(page);
    await page.evaluate(() => {
      window.__states = [];
      const w = document.querySelector('altcha-widget');
      if (w) w.addEventListener('statechange', (ev) => window.__states.push(ev.detail && ev.detail.state));
    });

    // Zusaetzliche Ausloeser, waehrend die erste Pruefung (pageshow vom Laden) laeuft.
    await page.evaluate(() => {
      window.dispatchEvent(new Event('pageshow'));
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
    });
    await page.waitForTimeout(600);
    expect(challenge.n).toBe(1);

    // Felder fuellen und sofort auf Senden klicken (Klick waehrend Pruefung).
    await personalAusfuellen(page, 'TEST avorix 94-N6 bitte ignorieren');
    await page.click('#pa-name');
    await page.click('#personal-form button[type="submit"]');

    await expect(page.locator('#personal-success')).toBeVisible({ timeout: 30000 });
    await page.waitForTimeout(500);
    const states = await page.evaluate(() => window.__states || []);
    expect(states).not.toContain('error');
    expect(challenge.n).toBe(1);
    expect(posts.length).toBe(1);
  });
});
