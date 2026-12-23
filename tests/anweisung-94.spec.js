import { test, expect } from '@playwright/test';

// avorix.de, Anweisung 94 (16.12.2026): Anfrageformular auf den sechs Stadt- und
// Regionsseiten + neue Frage „Wie sind Sie auf Avorix aufmerksam geworden?“ in
// allen Personalformularen + verstecktes Feld `seite`.
// Abnahme 94-a bis 94-f, soweit ohne Live-Versand pruefbar (94-g bis 94-i nach dem Livegang).

const STADTSEITEN = [
  ['/personal/muenchen/', '/personal/muenchen/', 'personal-muenchen'],
  ['/personal/stuttgart/', '/personal/stuttgart/', 'personal-stuttgart'],
  ['/personal/frankfurt/', '/personal/frankfurt/', 'personal-frankfurt'],
  ['/personal/bodensee/', '/personal/bodensee/', 'personal-bodensee'],
  ['/personal/tirol/', '/personal/tirol/', 'personal-tirol'],
  ['/personal/vorarlberg/', '/personal/vorarlberg/', 'personal-vorarlberg'],
];

const HERKUNFT_WERTE = ['', 'google-anzeige', 'google-suche', 'ki', 'empfehlung', 'social', 'kunde', 'anderes'];

test.describe('94-a/94-b/94-c: Stadt- und Regionsseiten', () => {
  for (const [pfad, seite, prefix] of STADTSEITEN) {
    test(`${pfad} — Abschnitt #anfrage zwischen „So läuft ein Einsatz“ und „Fest angestellt“, Formular komplett`, async ({ page }) => {
      await page.goto(pfad);
      const abschnitt = page.locator('section#anfrage');
      await expect(abschnitt).toHaveCount(1);
      // Reihenfolge im DOM
      const html = await page.content();
      const i1 = html.indexOf('So läuft ein Einsatz');
      const i2 = html.indexOf('id="anfrage"');
      const i3 = html.indexOf('Fest angestellt statt auf Rechnung');
      expect(i1 > -1 && i2 > i1 && i3 > i2, 'Reihenfolge').toBe(true);
      // Ueberschrift + Pflicht-Hinweis wortgleich wie auf /personal/
      await expect(abschnitt.locator('h2')).toHaveText('Personal anfragen.');
      await expect(abschnitt.locator('.formular-pflicht')).toHaveText('Felder mit * brauchen wir, alles andere ist freiwillig.');
      // Formular: Kennung, verstecktes seite, Honigtopf, form_ts, ALTCHA
      const form = abschnitt.locator('form#personal-form');
      await expect(form).toHaveAttribute('action', '/api/formular');
      await expect(form.locator('input[name="formular"]')).toHaveAttribute('value', 'personal');
      await expect(form.locator('input[name="seite"]')).toHaveAttribute('value', seite);
      await expect(form.locator('input[name="honig_topf"].hp-field')).toHaveCount(1);
      await expect(form.locator('input[name="form_ts"]')).toHaveCount(1);
      await expect(form.locator('altcha-widget')).toHaveCount(1);
      // Erfolgsmeldung, Knopf, Datenschutzsatz, Kasten
      await expect(form.locator('#personal-success')).toContainText('Ihre Anfrage ist da. Wir melden uns innerhalb von 24 Stunden.');
      await expect(form.locator('button[type="submit"]')).toHaveText('Anfrage senden');
      await expect(form.locator('.formular-hinweis')).toContainText('Datenschutzerklärung');
      await expect(form.locator('.anfrage-ablauf-titel')).toHaveText('Was nach Ihrer Anfrage passiert');
      // Telefonkarte mit seiten-spezifischem data-cta-location
      const karte = abschnitt.locator('.anfrage-telefon-karte');
      await expect(karte.locator('h3')).toHaveText('Im Notfall geht es schneller am Telefon.');
      await expect(karte.locator('a.telefon-link')).toHaveAttribute('data-cta-location', `${prefix}-anfrage`);
      await expect(karte.locator('a.telefon-link')).toHaveAttribute('data-cta-event', 'personal_anruf_click');
      // 94-c: beide Knoepfe springen auf #anfrage derselben Seite, data-cta unveraendert
      await expect(page.locator(`a.btn[data-cta-location="${prefix}-hero"]`)).toHaveAttribute('href', '#anfrage');
      await expect(page.locator(`a.btn[data-cta-location="${prefix}-ende"]`)).toHaveAttribute('href', '#anfrage');
    });
  }
});

test.describe('94-a: /personal/ nutzt denselben Abschnitt', () => {
  test('/personal/ — Abschnitt #anfrage mit seite=/personal/ und Telefonkarte „anfrage“', async ({ page }) => {
    await page.goto('/personal/');
    const abschnitt = page.locator('section#anfrage');
    await expect(abschnitt).toHaveCount(1);
    await expect(abschnitt.locator('h2')).toHaveText('Personal anfragen.');
    const form = abschnitt.locator('form#personal-form');
    await expect(form.locator('input[name="seite"]')).toHaveAttribute('value', '/personal/');
    await expect(abschnitt.locator('.anfrage-telefon-karte a.telefon-link')).toHaveAttribute('data-cta-location', 'anfrage');
  });
});

test.describe('94-d: Frage „herkunft“ in allen neun Personalformularen', () => {
  const faelle = [
    ...STADTSEITEN.map(([pfad]) => [pfad, 'Wie sind Sie auf Avorix aufmerksam geworden?', 'Bitte auswählen']),
    ['/personal/', 'Wie sind Sie auf Avorix aufmerksam geworden?', 'Bitte auswählen'],
    ['/personal/koch-mieten/', 'Wie sind Sie auf Avorix aufmerksam geworden?', 'Bitte auswählen'],
    ['/en/staff/', 'How did you hear about Avorix?', 'Please select'],
  ];
  for (const [pfad, labelText, platzhalter] of faelle) {
    test(`${pfad} — Select als letztes Feld vor dem Spamschutz, Werte und Reihenfolge`, async ({ page }) => {
      await page.goto(pfad);
      const form = page.locator('form').filter({ has: page.locator('input[name="formular"]') }).first();
      const select = form.locator('select[name="herkunft"]');
      await expect(select).toHaveCount(1);
      await expect(select).not.toHaveAttribute('required', /.+/);
      const werte = await select.locator('option').evaluateAll((opts) => opts.map((o) => o.value));
      expect(werte).toEqual(HERKUNFT_WERTE);
      await expect(select.locator('option').first()).toHaveText(platzhalter);
      // Beschriftung: label mit for, Text + „(optional)“
      const id = await select.getAttribute('id');
      const lbl = form.locator(`label[for="${id}"]`);
      await expect(lbl).toContainText(labelText);
      await expect(lbl).toContainText('(optional)');
      // Position: letztes Feld vor dem ALTCHA-Widget
      const html = await form.innerHTML();
      const iH = html.indexOf('name="herkunft"');
      const iA = html.indexOf('altcha-widget');
      const iS = html.indexOf('type="submit"');
      expect(iH > -1 && iA > iH && iS > iH, 'herkunft vor Spamschutz und Knopf').toBe(true);
    });
  }
});

test.describe('94-f: unveränderte Stellen', () => {
  test('Menü-Knopf „Personal anfragen“ führt weiter auf /personal/#anfrage', async ({ page }) => {
    await page.goto('/personal/muenchen/');
    const header = page.locator('header');
    await expect(header.locator('a', { hasText: 'Personal anfragen' }).first()).toHaveAttribute('href', '/personal/#anfrage');
  });
  test('/personal/service/ bekommt kein Formular, Knöpfe bleiben /personal/#anfrage', async ({ page }) => {
    await page.goto('/personal/service/');
    await expect(page.locator('section#anfrage')).toHaveCount(0);
    await expect(page.locator('input[name="formular"]')).toHaveCount(0);
    const links = page.locator('a[href="/personal/#anfrage"]');
    expect(await links.count()).toBeGreaterThan(0);
  });
});
