import { test, expect } from '@playwright/test';

// avorix.de, Anweisung 94, Nachtrag 2 (23.12.2026): 94-N7 / Abnahme 94-p.
// Nach einem Sendefehler (z. B. Netz weg) scheitert bisher auch der zweite
// Klick: Das Widget startet wegen auto="onfocus" beim Mouse-Down selbst eine
// Pruefung (Zustand 'verifying'), die gemeinsame Funktion einePruefung() gab
// aber null zurueck, und die Wartenden zeigten sofort die Fehlermeldung.
// Seit 94-N7 gilt 'verifying' als laufende Pruefung — der Klick wartet auf das
// Ergebnis. Rueckfall-Test dazu: 94-N6 (gleichzeitige Ausloeser -> genau eine
// Pruefung, erster Klick sendet genau ein POST).
//
// Beide Tests fangen ALLE Anfragen ab: /api/formular wird fingiert — es geht
// keine echte Anfrage raus. ALTCHA haengt vom sicheren Kontext ab: lokal
// (http://localhost:4321 = sicherer Kontext) laeuft das echte Widget, die
// Challenge wird abgefangen und kuenstlich verzoegert. Im Deploy-Gate
// (http://avorix-website-test = http, KEIN sicherer Kontext, crypto.subtle
// fehlt) kann das Widget nicht rechnen — dort wird es durch einen Stub mit
// gleichem Interface ersetzt (getState/verify/reset/statechange + auto=onfocus
// ueber mousedown; das interne focusin des echten Widgets wird blockiert).

function v1Challenge() {
  return {
    algorithm: 'SHA-256',
    challenge: '0', // 1 Hex-Zeichen = 4 Bit Schwierigkeit, rechnet in Millisekunden
    salt: 'testsalt?expires=' + String(Math.floor(Date.now() / 1000) + 300),
    maxnumber: 100000,
    signature: '00',
  };
}

// Richtet Routen + Widget-Stub ein. challengeDelayMs haelt die Pruefung
// kuenstlich auf (damit Ausloeser waehrenddessen feuern koennen).
// Rueckgabe: { challenges } — Anzahl abgefangener Challenge-Requests (nur
// echtes Widget; im Stub zaehlt stattdessen window.__verifyCalls).
async function altchaTestSetup(page, challengeDelayMs = 0) {
  const state = { challenges: 0 };
  await page.route('**/api/altcha/challenge', async (route) => {
    state.challenges++;
    if (challengeDelayMs) await page.waitForTimeout(challengeDelayMs);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(v1Challenge()),
    });
  });
  await page.addInitScript(() => {
    window.__states = [];
    window.__verifyCalls = 0;
    const setup = () => {
      if (window.__altchaSetupDone) return;
      const form = document.getElementById('personal-form');
      const w = form && form.querySelector('altcha-widget');
      if (!form || !w) return;
      window.__altchaSetupDone = true;
      w.addEventListener('statechange', (ev) => {
        window.__states.push(ev.detail && ev.detail.state);
      });
      if (window.isSecureContext) {
        // Echtes Widget (lokal): jede Pruefung holt eine Challenge — die
        // Anzahl zaehlt der Route-Handler in state.challenges. (verify ist
        // ein Getter auf dem Prototyp, ein Instance-Wrapper greift nicht.)
        return;
      }
      // Deploy-Gate (http, kein sicherer Kontext): Stub mit Widget-Interface.
      // (verify/getState/reset sind Getter auf dem Prototyp — Own-Property
      // per defineProperty, eine Zuweisung wuerde non-strict scheitern.)
      let zustand = 'unverified';
      const feld = () => form.querySelector('[name="altcha"]');
      const dispatch = (s) => w.dispatchEvent(new CustomEvent('statechange', { detail: { state: s } }));
      const checkbox = () => w.querySelector('input[type="checkbox"]');
      Object.defineProperty(w, 'getState', { configurable: true, value: () => zustand });
      Object.defineProperty(w, 'reset', {
        configurable: true,
        value: () => {
          zustand = 'unverified';
          const f = feld(); if (f) f.value = '';
          const cb = checkbox(); if (cb) { cb.checked = false; cb.required = true; cb.setCustomValidity(''); }
          dispatch('unverified');
        },
      });
      Object.defineProperty(w, 'verify', {
        configurable: true,
        value: () => {
          window.__verifyCalls++;
          if (zustand === 'verifying') return Promise.resolve(null);
          zustand = 'verifying';
          dispatch('verifying');
          setTimeout(() => {
            zustand = 'verified';
            const f = feld();
            if (f) f.value = 'stub-payload';
            const cb = checkbox(); if (cb) { cb.checked = true; cb.setCustomValidity(''); }
            dispatch('verified');
          }, 250);
          return Promise.resolve(null);
        },
      });
      // auto="onfocus" nachbilden: mousedown startet die Pruefung, bevor der
      // Fokus das echte Widget (das im Gate nicht rechnen kann) triggert.
      document.addEventListener('mousedown', (ev) => {
        if (form.contains(ev.target) && zustand === 'unverified') w.verify();
      }, true);
      document.addEventListener('focusin', (ev) => {
        if (form.contains(ev.target)) ev.stopImmediatePropagation();
      }, true);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup);
    else setup();
  });
  return state;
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
    await altchaTestSetup(page, 300); // onfocus-Pruefung laeuft beim 2. Klick sichtbar

    let n = 0;
    await page.route('**/api/formular', (route) => {
      n++;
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
    // (Playwright click({ delay }) = mousedown -> Fokus -> Widget startet
    // selbst die Pruefung -> mouseup -> click).
    await page.waitForTimeout(2000);
    await page.click('#personal-form button[type="submit"]', { delay: 80 });

    // Soll: der zweite Klick loest genau eine weitere Anfrage aus, Erfolg erscheint.
    await expect(page.locator('#personal-success')).toBeVisible({ timeout: 30000 });
    await page.waitForTimeout(500);
    expect(n).toBe(2);
    await expect(page.locator('#personal-form [data-form-fehler]')).toBeHidden();
  });

  test('94-N6 (Regression): Gleichzeitige Ausloeser waehrend laufender Pruefung -> genau 1 Pruefung, kein error, 1. Klick sendet genau 1 POST', async ({ page }) => {
    const state = await altchaTestSetup(page, 1500); // Pruefung haelt kuenstlich auf
    const posts = [];
    await page.route('**/api/formular', (route) => {
      posts.push(route.request().postData() || '');
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    });

    await page.goto('/personal/');
    await consentAbwimmeln(page);

    // Zusaetzliche Ausloeser, waehrend die erste Pruefung (pageshow vom Laden) laeuft.
    await page.evaluate(() => {
      window.dispatchEvent(new Event('pageshow'));
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
    });
    await page.waitForTimeout(600);
    // genau eine Pruefung: echte Widget -> Challenge-Requests, Stub -> verifyCalls
    const pruefungen1 = state.challenges + (await page.evaluate(() => window.__verifyCalls || 0));
    expect(pruefungen1).toBe(1);

    // Felder fuellen und sofort auf Senden klicken (Klick waehrend Pruefung).
    await personalAusfuellen(page, 'TEST avorix 94-N6 bitte ignorieren');
    await page.click('#pa-name');
    await page.click('#personal-form button[type="submit"]');

    await expect(page.locator('#personal-success')).toBeVisible({ timeout: 30000 });
    await page.waitForTimeout(500);
    const states = await page.evaluate(() => window.__states || []);
    expect(states).not.toContain('error');
    const pruefungen2 = state.challenges + (await page.evaluate(() => window.__verifyCalls || 0));
    expect(pruefungen2).toBe(1);
    expect(posts.length).toBe(1);
  });
});
