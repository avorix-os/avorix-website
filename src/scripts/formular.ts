// Anweisung 63: gemeinsame Absende-Logik fuer ALLE Formulare.
// - wartet vor dem Senden auf die ALTCHA-Loesung (loest notfalls aus),
// - haengt die Google-Ads-Klick-Kennung an,
// - liest die JSON-Antwort { ok, verdacht } und meldet sie zurueck,
// - zeigt bei einer abgelehnten Anfrage die Fehlermeldung unter dem Knopf
//   (ausser bei Download-Formularen, die immer den Download starten).
// Das Ereignis im dataLayer loest JEDES Formular selbst aus, und zwar nur bei
// ok === true && verdacht !== true.

export type Sprache = 'de' | 'en' | 'hu';
export type Variante = 'kunde' | 'bewerber';

interface Opt {
  sprache?: Sprache;
  variante?: Variante;
  whatsapp?: string; // Link fuer die Bewerber-/HU-Fehlermeldung
  download?: boolean; // Download-Formulare zeigen keine Fehlermeldung
  // Anweisung 75: Formulare mit eigener Fehleranzeige (z. B. Rezept) unterdruecken
  // die generische Meldung und werten den zurueckgegebenen `error`-Code selbst aus.
  stillerFehler?: boolean;
}

// Fehlermeldungen (Teil 4), nach Sprache und Variante (Kunde = Telefon,
// Bewerber = WhatsApp). Der WhatsApp-Platzhalter wird durch einen Link ersetzt.
function fehlerText(opt: Opt): { pre: string; link?: { text: string; href: string }; post: string } {
  const s = opt.sprache || 'de';
  const wa = opt.whatsapp || '';
  if (opt.variante === 'bewerber') {
    if (s === 'en') return { pre: 'Your application could not be sent. Please try again in a moment, your details are kept. Or write to us on ', link: { text: 'WhatsApp', href: wa }, post: '.' };
    if (s === 'hu') return { pre: 'A jelentkezést nem sikerült elküldeni. Kérjük, próbáld meg újra, a megadott adataid megmaradnak. Vagy írj nekünk ', link: { text: 'WhatsAppon', href: wa }, post: '.' };
    return { pre: 'Deine Bewerbung konnte nicht gesendet werden. Bitte versuch es gleich noch einmal, deine Angaben bleiben erhalten. Oder schreib uns per ', link: { text: 'WhatsApp', href: wa }, post: '.' };
  }
  if (s === 'en') return { pre: 'Your request could not be sent. Please try again in a moment, your details are kept. Or call us: +49 7541 3973915 · info@avorix.de', post: '' };
  if (s === 'hu') return { pre: 'A jelentkezést nem sikerült elküldeni. Kérjük, próbáld meg újra, a megadott adataid megmaradnak. Vagy írj nekünk ', link: { text: 'WhatsAppon', href: wa }, post: '.' };
  return { pre: 'Ihre Anfrage konnte nicht gesendet werden. Bitte versuchen Sie es gleich noch einmal, Ihre Angaben bleiben erhalten. Oder rufen Sie uns an: 07541 3973915 · info@avorix.de', post: '' };
}

function zeigeFehler(form: HTMLFormElement, opt: Opt) {
  let el = form.querySelector<HTMLElement>('[data-form-fehler]');
  if (!el) {
    el = document.createElement('p');
    el.setAttribute('data-form-fehler', '');
    el.setAttribute('role', 'alert');
    el.className = 'form-fehler';
    const knopf = form.querySelector('[type="submit"]');
    if (knopf && knopf.parentNode) knopf.parentNode.insertBefore(el, knopf.nextSibling);
    else form.appendChild(el);
    const t = fehlerText(opt);
    el.textContent = t.pre;
    if (t.link) {
      const a = document.createElement('a');
      a.href = t.link.href; a.textContent = t.link.text;
      a.target = '_blank'; a.rel = 'noopener'; a.className = 'typo-link';
      el.appendChild(a);
      el.appendChild(document.createTextNode(t.post));
    }
  }
  el.hidden = false;
}

function versteckeFehler(form: HTMLFormElement) {
  const el = form.querySelector<HTMLElement>('[data-form-fehler]');
  if (el) el.hidden = true;
}

// Anweisung 93, Teil 5 Zeile 1: Ablaufzeitpunkt der ALTCHA-Loesung aus dem Payload
// lesen (steht als ?expires=<unixsec> im Salt).
function altchaAblaufMs(wert: string): number | null {
  try {
    const p = JSON.parse(atob(wert));
    const m = /[?&]expires=(\d+)/.exec(String((p && p.salt) || ''));
    return m ? parseInt(m[1], 10) * 1000 : null;
  } catch (e) { return null; }
}

// Anweisung 93, Teil 5 Zeile 1: Widget zuruecksetzen und Loesungsfeld leeren,
// damit eine Loesung nie zweimal geschickt wird (der Server lehnt das ab).
function resetAltcha(form: HTMLFormElement): void {
  const widget = form.querySelector<HTMLElement & { reset?: () => void }>('altcha-widget');
  if (widget && typeof widget.reset === 'function') { try { widget.reset(); } catch (e) { /* ignore */ } }
  const feld = form.querySelector<HTMLInputElement>('[name="altcha"]');
  if (feld) feld.value = '';
}

// ---------------------------------------------------------------------------
// Anweisung 93, Nachtrag 1 (93-N1): Der ERSTE Klick auf Senden muss immer
// senden, auch wenn die ALTCHA-Loesung abgelaufen ist. Hintergrund: Bei Ablauf
// geht das Widget auf 'expired' und nimmt den Haken aus seinem (required-)
// Kaestchen; der Browser bricht dann vor dem submit-Event ab, an dem die
// Absende-Logik haengt. Deshalb:
//   1. bei statechange 'expired' sofort eine neue Loesung holen (verify()),
//   2. beim Zurueckkommen auf die Seite (visibilitychange/pageshow) erneuern,
//      wenn der Zustand nicht 'verified' ist oder die Loesung in < 60 s ablaeuft,
//   3. beim Klick auf den Senden-Knopf VOR der Browser-Pruefung: rechtzeitig
//      erneuern und danach selbst absenden (requestSubmit()).
// Gilt fuer alle Formulare (gemeinsamer Code), keine Text-/Design-Aenderung.
// ---------------------------------------------------------------------------
type AltchaWidget = HTMLElement & {
  verify?: () => unknown;
  reset?: () => void;
  getState?: () => string;
};

function altchaWidget(form: HTMLFormElement): AltchaWidget | null {
  return form.querySelector<AltchaWidget>('altcha-widget');
}

// Anweisung 94, Nachtrag 1 (94-N6): Je Formular laeuft hoechstens eine Pruefung.
// Weitere Ausloeser (pageshow, visibilitychange, 'expired', Klick auf Senden)
// warten auf die laufende, statt eine zweite verify() zu starten, die die erste
// abbrechen und als 'error' melden wuerde. Rueckgabe: die laufende Promise oder
// null, wenn kein verify() verfuegbar ist.
// Anweisung 94, Nachtrag 2 (94-N7): Prueft das Widget gerade von sich aus
// (z. B. auto="onfocus", nachdem ein Sendefehler das Widget zurueckgesetzt
// hat), gilt das ebenfalls als laufende Pruefung — der Aufrufer wartet auf
// deren Ergebnis (statechange), statt null (Fehlschlag) zu erhalten.
function einePruefung(w: AltchaWidget): Promise<unknown> | null {
  let state = '';
  try { state = typeof w.getState === 'function' ? (w.getState() || '') : ''; } catch (e) { state = ''; }
  const wAny = w as AltchaWidget & { __laufend?: Promise<unknown> };
  if (!wAny.__laufend && state !== 'verifying') {
    let p: Promise<unknown>;
    try {
      p = Promise.resolve(typeof w.verify === "function" ? (w.verify() as unknown) : undefined);
    } catch (e) {
      return null;
    }
    wAny.__laufend = p.catch(() => null).finally(() => { wAny.__laufend = undefined; });
  }
  return wAny.__laufend || (state === 'verifying' ? Promise.resolve() : null);
}

// true, wenn eine neue Loesung gebraucht wird: Zustand nicht 'verified' oder
// Loesung laeuft in unter 60 s ab (bzw. gar keine Loesung im Feld).
function altchaErneuernNoetig(form: HTMLFormElement): boolean {
  const w = altchaWidget(form);
  if (!w) return false;
  let state = '';
  try { state = typeof w.getState === 'function' ? (w.getState() || '') : ''; } catch (e) { state = ''; }
  if (state && state !== 'verified') return true;
  const feld = form.querySelector<HTMLInputElement>('[name="altcha"]');
  if (!feld || !feld.value) return state !== 'verified';
  const ablauf = altchaAblaufMs(feld.value);
  if (ablauf !== null && ablauf - Date.now() < 60 * 1000) return true;
  return false;
}

// Neue Loesung holen und auf 'verified' warten (abbrechen bei 'error').
function altchaNeuHolen(form: HTMLFormElement): Promise<boolean> {
  const w = altchaWidget(form);
  if (!w) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let fertig = false;
    const done = (ok: boolean) => {
      if (fertig) return;
      fertig = true;
      w.removeEventListener('statechange', onState);
      resolve(ok);
    };
    const onState = (ev: Event) => {
      const s = (ev as CustomEvent).detail && (ev as CustomEvent).detail.state;
      if (s === 'verified') done(true);
      else if (s === 'error') done(false);
    };
    w.addEventListener('statechange', onState);
    // 94-N6: nie zwei Pruefungen gleichzeitig – laufende wird abgewartet.
    if (!einePruefung(w)) done(false);
    // Sicherheitsnetz: nach 25 s aufgeben (Fehlerseite ueber absenden()).
    setTimeout(() => {
      const feld = form.querySelector<HTMLInputElement>('[name="altcha"]');
      done(!!(feld && feld.value));
    }, 25000);
  });
}

// Einmalig je Formular einhaengen (ruf aus dem gemeinsamen Altcha-Baustein).
export function altchaAbsichern(form: HTMLFormElement): void {
  if (!form || form.getAttribute('data-altcha-abgesichert')) return;
  form.setAttribute('data-altcha-abgesichert', '1');
  const w = altchaWidget(form);
  if (!w) return;

  const erneuern = () => {
    // 94-N6: guarded – wartet auf eine laufende Pruefung statt abzubrechen.
    einePruefung(w);
  };

  // 1) Bei Ablauf sofort neu holen.
  w.addEventListener('statechange', (ev: Event) => {
    const s = (ev as CustomEvent).detail && (ev as CustomEvent).detail.state;
    if (s === 'expired') erneuern();
  });

  // 2) Zurueck auf die Seite: Zustand/Frist pruefen, ggf. erneuern.
  const pruefen = () => { if (altchaErneuernNoetig(form)) erneuern(); };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pruefen();
  });
  window.addEventListener('pageshow', () => pruefen());

  // 3) Klick auf Senden vor der Browser-Validierung abfangen: falls erneuert
  //    werden muss, Klick canceln, neu holen und danach selbst absenden.
  let laeuft = false;
  form.addEventListener('click', (ev: MouseEvent) => {
    const ziel = ev.target as HTMLElement | null;
    const knopf = ziel && ziel.closest ? ziel.closest('[type="submit"]') : null;
    if (!knopf || !form.contains(knopf)) return;
    if (!altchaErneuernNoetig(form)) return; // alles gut -> normaler Submit
    ev.preventDefault();
    ev.stopPropagation();
    if (laeuft) return;
    laeuft = true;
    altchaNeuHolen(form).then((ok) => {
      laeuft = false;
      if (!ok) {
        // Erneuern fehlgeschlagen: Kaestchen-Sperre neutralisieren, damit der
        // Submit durchlaeuft und absenden() die normale Fehlermeldung zeigt.
        const cb = w.querySelector<HTMLInputElement>('input[type="checkbox"]');
        if (cb) { cb.required = false; cb.setCustomValidity(''); }
      }
      try {
        form.requestSubmit(knopf as HTMLButtonElement);
      } catch (e) {
        try { form.requestSubmit(); } catch (e2) { /* ignore */ }
      }
    });
  }, true);
}

// Auf eine gueltige ALTCHA-Loesung warten. Ist sie schon da, sofort weiter;
// sonst Pruefung ausloesen und auf 'verified' warten. Eine abgelaufene Loesung
// wird dabei neu geholt (ALTCHA laedt bei Ablauf neu).
function ensureAltcha(form: HTMLFormElement): Promise<boolean> {
  const widget = form.querySelector<HTMLElement & { verify?: () => void; getState?: () => string }>('altcha-widget');
  if (!widget) return Promise.resolve(true); // kein Widget -> nichts zu pruefen
  const w = widget;
  const feld = () => form.querySelector<HTMLInputElement>('[name="altcha"]');
  // Schneller Pfad: liegt schon eine Loesung im Feld, absenden. Die echte
  // Pruefung macht ohnehin der Server; der Client sorgt nur dafuer, dass eine
  // Loesung mitgeht (das Widget fuellt das Feld erst im Zustand 'verified').
  const vorhanden = feld();
  if (vorhanden && vorhanden.value) {
    // Anweisung 93, Teil 5 Zeile 1: Loesung laeuft in unter einer Minute ab
    // (aelter als 9 Minuten) -> vor dem Absenden erneuern.
    const ablauf = altchaAblaufMs(vorhanden.value);
    if (ablauf !== null && ablauf - Date.now() < 60 * 1000) resetAltcha(form);
    else return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    let fertig = false;
    const onState = (ev: Event) => {
      const s = (ev as CustomEvent).detail && (ev as CustomEvent).detail.state;
      if (s === 'verified') { done(true); }
      else if (s === 'error') { done(false); }
    };
    function done(ok: boolean) {
      if (fertig) return;
      fertig = true;
      w.removeEventListener('statechange', onState);
      resolve(ok);
    }
    w.addEventListener('statechange', onState);
    // 94-N6: guarded – wartet auf eine laufende Pruefung statt abzubrechen.
    if (!einePruefung(w)) done(false);
    // Sicherheitsnetz: nach 20 s aufgeben (Loesung nehmen, falls doch da).
    setTimeout(() => { const f = feld(); done(!!(f && f.value)); }, 20000);
  });
}

function gclid(): string {
  try {
    const fn = (window as any).avorixGclid;
    return typeof fn === 'function' ? (fn() || '') : '';
  } catch (e) { return ''; }
}

export async function absenden(form: HTMLFormElement, opt: Opt = {}): Promise<{ ok: boolean; verdacht: boolean; error?: string }> {
  versteckeFehler(form);
  const zeigen = !opt.download && !opt.stillerFehler;
  const okAltcha = await ensureAltcha(form);
  if (!okAltcha) {
    if (zeigen) zeigeFehler(form, opt);
    return { ok: false, verdacht: false };
  }
  try {
    const fd = new FormData(form);
    const g = gclid();
    if (g) fd.append('gclid', g);
    const res = await fetch(form.action, { method: 'POST', body: fd, headers: { Accept: 'application/json' } });
    const daten = await res.json().catch(() => null as any);
    const ok = !!(res.ok && daten && daten.ok === true);
    const verdacht = !!(daten && daten.verdacht === true);
    const error = daten && typeof daten.error === 'string' ? daten.error : undefined;
    if (!ok) {
      // Anweisung 93, Teil 5 Zeile 1: nach einer Ablehnung ALTCHA zuruecksetzen.
      resetAltcha(form);
      if (zeigen) zeigeFehler(form, opt);
      return { ok: false, verdacht, error };
    }
    return { ok: true, verdacht };
  } catch (e) {
    if (zeigen) zeigeFehler(form, opt);
    return { ok: false, verdacht: false };
  }
}
