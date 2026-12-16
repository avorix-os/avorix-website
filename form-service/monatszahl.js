'use strict';

// Anweisung 94, Teil 4: Monatszahl an Simon (simon@forstemann.de).
//
// Am ersten Werktag jedes Monats eine kurze Mail mit zwei Tabellen fuer den
// Vormonat: angenommene Anfragen der Kennungen `personal` und `en-staff` ohne
// Verdacht, gezählt nach `herkunft` und nach `seite`. Nur Zahlen, keine Namen,
// Betriebe, Telefonnummern oder Texte.
//
// Erste Mail: Anfang Februar 2027 (fuer den Januar 2027) — das Skript sendet
// vor Februar 2027 nichts.
//
// Laufweg: Cron auf dem VPS, `docker exec avorix-form node /app/monatszahl.js`
// (Container-Env aus der .env des form-service: SMTP_*, MAIL_FROM, DATA_DIR=/data).
// Ablage lesen: <DATA_DIR>/<kennung>/*.json (record.verdacht, record.fields).
// .env wird nur gelesen, niemals ausgegeben.

const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const EMPFAENGER = 'simon@forstemann.de';
const ERSTER_MONAT = '2027-01'; // erste Mail fuer Januar 2027 (Anfang Februar 2027)

const KENNUNGEN = ['personal', 'en-staff'];
// Anzeige-Reihenfolge Teil 4 (Kurzlabels) bzw. Teil 2 (Tabelle der Frage).
const HERKUNFT_REIHENFOLGE = [
  ['google-anzeige', 'Google-Anzeige'],
  ['google-suche', 'Google-Suche'],
  ['ki', 'KI-Assistent'],
  ['empfehlung', 'Empfehlung'],
  ['social', 'LinkedIn, Instagram oder Facebook'],
  ['kunde', 'schon Kunde'],
  ['anderes', 'Anderes'],
];
const SEITEN_REIHENFOLGE = [
  '/personal/', '/personal/koch-mieten/', '/en/staff/',
  '/personal/muenchen/', '/personal/stuttgart/', '/personal/frankfurt/',
  '/personal/bodensee/', '/personal/tirol/', '/personal/vorarlberg/',
];

const MONATSNAMEN = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli',
  'August', 'September', 'Oktober', 'November', 'Dezember'];

// Bundesweite Feiertage (fuer „erster Werktag“; bewegliche via Ostern/Gauß).
function ostern(jahr) {
  const a = jahr % 19, b = Math.floor(jahr / 100), c = jahr % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const monat = Math.floor((h + l - 7 * m + 114) / 31);
  const tag = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(jahr, monat - 1, tag));
}
function feiertage(jahr) {
  const o = ostern(jahr);
  const iso = (d) => d.toISOString().slice(0, 10);
  const addTage = (d, n) => iso(new Date(d.getTime() + n * 86400000));
  return new Set([
    `${jahr}-01-01`, addTage(o, -2), addTage(o, 1), `${jahr}-05-01`,
    addTage(o, 39), addTage(o, 50), `${jahr}-10-03`,
    `${jahr}-12-25`, `${jahr}-12-26`,
  ]);
}
function istWerktag(d, feiertageSet) {
  const dow = d.getDay(); // 0 So, 6 Sa
  if (dow === 0 || dow === 6) return false;
  return !feiertageSet.has(d.toISOString().slice(0, 10));
}
function ersterWerktag(jahr, monat1) { // monat1: 1..12
  const feiertageSet = feiertage(jahr);
  for (let tag = 1; tag <= 31; tag++) {
    const d = new Date(Date.UTC(jahr, monat1 - 1, tag));
    if (d.getUTCMonth() !== monat1 - 1) break;
    if (istWerktag(d, feiertageSet)) return d;
  }
  return null;
}

function liesAblage(kennung, monatIso) {
  const dir = path.join(DATA_DIR, kennung);
  const treffer = [];
  let dateien = [];
  try { dateien = fs.readdirSync(dir); } catch (_) { return treffer; }
  for (const datei of dateien) {
    if (!datei.endsWith('.json')) continue;
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(dir, datei), 'utf8'));
      if (String(rec.received || '').slice(0, 7) !== monatIso) continue;
      if (rec.verdacht) continue; // nur Anfragen ohne Verdacht
      treffer.push(rec);
    } catch (_) { /* unleserliche Datei ueberspringen */ }
  }
  return treffer;
}

function tabelle(zeilen) {
  // zeilen: [[label, zahl], ...] -> Text-Tabelle
  const breite = Math.max(...zeilen.map(([l]) => l.length), 0);
  return zeilen.map(([l, n]) => `${l.padEnd(breite)}  ${n}`).join('\n');
}

function main() {
  const jetzt = new Date();
  const jahr = jetzt.getUTCFullYear();
  const monat1 = jetzt.getUTCMonth() + 1;
  const heuteIso = jetzt.toISOString().slice(0, 10);

  // Nur am ersten Werktag des Monats senden (Cron laeuft an den Tagen 1-3).
  const erster = ersterWerktag(jahr, monat1);
  if (!erster || erster.toISOString().slice(0, 10) !== heuteIso) {
    console.log(`[monatszahl] heute (${heuteIso}) ist nicht der erste Werktag — nichts senden.`);
    return;
  }

  // Vormonat
  const vJahr = monat1 === 1 ? jahr - 1 : jahr;
  const vMonat1 = monat1 === 1 ? 12 : monat1 - 1;
  const monatIso = `${vJahr}-${String(vMonat1).padStart(2, '0')}`;
  if (monatIso < ERSTER_MONAT) {
    console.log(`[monatszahl] Vormonat ${monatIso} liegt vor ${ERSTER_MONAT} — keine Mail.`);
    return;
  }

  // Zaehlen
  const recs = [];
  for (const k of KENNUNGEN) recs.push(...liesAblage(k, monatIso));
  const hCount = {}; const sCount = {};
  for (const r of recs) {
    const h = (r.fields && r.fields.herkunft) || '';
    const s = (r.fields && r.fields.seite) || 'unbekannt';
    hCount[h] = (hCount[h] || 0) + 1;
    sCount[s] = (sCount[s] || 0) + 1;
  }
  const hZeilen = HERKUNFT_REIHENFOLGE.map(([w, label]) => [label, hCount[w] || 0]);
  hZeilen.push(['keine Angabe', hCount[''] || 0]);
  const sZeilen = SEITEN_REIHENFOLGE.map((p) => [p, sCount[p] || 0]);
  sZeilen.push(['unbekannt', sCount['unbekannt'] || 0]);

  const monatName = MONATSNAMEN[vMonat1 - 1];
  const subject = `avorix.de: Personalanfragen ${monatName} ${vJahr}`;
  const text =
    `Personalanfragen (Kennung personal und en-staff, ohne Verdacht) für ${monatName} ${vJahr}.\n` +
    `Gesamt: ${recs.length}\n\n` +
    `Aufmerksam geworden über:\n${tabelle(hZeilen)}\n\n` +
    `Seite:\n${tabelle(sZeilen)}\n`;

  // Versand ueber denselben SMTP wie der Dienst (Env aus dem Container).
  const nodemailer = require('nodemailer');
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || '',
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: String(process.env.SMTP_SECURE || 'false') === 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
  transporter.sendMail({
    from: process.env.MAIL_FROM || 'formular@avorix.de',
    to: EMPFAENGER,
    subject,
    text,
  }).then(() => {
    console.log(`[monatszahl] ${subject} gesendet (${recs.length} Anfragen).`);
  }).catch((e) => {
    console.error(`[monatszahl] Versand fehlgeschlagen: ${e.message}`);
    process.exit(1);
  });
}

main();
