'use strict';

// Avorix-Formular-Dienst (Anweisung 45).
// Nimmt die sieben Website-Formulare (plus Vorsorge fuer Bewerbungen) an,
// prueft, wehrt Spam ab, legt jede Anfrage als Datei ab und stellt sie per
// SMTP an info@avorix.de zu. Formspree faellt damit weg.
//
// Bewusst ohne Web-Framework: Node-http + busboy (Body) + nodemailer (SMTP).
// Ratenbegrenzung und TLS macht nginx davor (3.1). Der Dienst sieht die
// IP-Adresse nie (3.1 / 3.2 Punkt 15).

require('dotenv').config();

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Busboy = require('busboy');
const nodemailer = require('nodemailer');

const { FORMS, ROLLEN, WHATSAPP, WEGE, HERKUNFT_WERTE, HERKUNFT_LABELS, SEITEN_WERTE } = require('./forms');
const altcha = require('./altcha');
const spamfilter = require('./spamfilter');

// ---------------------------------------------------------------------------
// Konfiguration (alles ueber Umgebungsvariablen / .env)
// ---------------------------------------------------------------------------
const CFG = {
  port: parseInt(process.env.PORT || '8081', 10),
  // Im Container 0.0.0.0 (Traefik erreicht den Dienst uebers Docker-Netz).
  // Auf einem klassischen Host mit lokalem nginx besser HOST=127.0.0.1 setzen.
  host: process.env.HOST || '0.0.0.0',
  // Kommagetrennte Liste erlaubter Urspruenge, z. B.
  // "https://avorix.de,https://www.avorix.de". Leer = alles erlauben (nur DEV).
  allowedOrigins: (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  siteBase: (process.env.SITE_BASE || 'https://avorix.de').replace(/\/+$/, ''),
  dataDir: process.env.DATA_DIR || path.join(__dirname, 'data'),
  retentionDays: parseInt(process.env.RETENTION_DAYS || '90', 10),
  retentionDaysBewerbung: parseInt(process.env.RETENTION_DAYS_BEWERBUNG || '180', 10),
  mail: {
    host: process.env.SMTP_HOST || '',
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: String(process.env.SMTP_SECURE || 'false') === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.MAIL_FROM || 'formular@avorix.de',
    to: process.env.MAIL_TO || 'info@avorix.de',
    toBewerbung: process.env.MAIL_TO_BEWERBUNG || '', // leer -> faellt auf `to` zurueck
    failover: process.env.MAIL_FAILOVER || '', // zweite Warn-Adresse bei Sendefehler
    // Anweisung 91: zweiter Versandweg ueber ein ANDERES Postfach (eigene Anmeldung).
    // Faellt die Anmeldung von SMTP_USER aus (14.11.-02.12.2026: App-Passwort ungueltig),
    // geht die vollstaendige Anfrage ueber SMTP2_USER an MAIL_FAILOVER.
    user2: process.env.SMTP2_USER || '',
    pass2: process.env.SMTP2_PASS || '',
  },
  // Anweisung 93, Nachtrag 1 (93-N3.1): DKIM-Signierschluessel fuer ausgehende
  // Mails (siehe dkimOpt() beim SMTP). Leer = keine Signatur (nur DEV).
  dkim: {
    domainName: process.env.DKIM_DOMAIN || '',
    keySelector: process.env.DKIM_SELECTOR || '',
    privateKey: (process.env.DKIM_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
  },
  // Anweisung 93, Teil 5 Zeile 2: Honigtopf heisst nicht mehr "website" (Autofill).
  honeypotField: process.env.HONEYPOT_FIELD || 'honig_topf',
  tsField: process.env.TS_FIELD || 'form_ts',
  minFillMs: parseInt(process.env.MIN_FILL_MS || '3000', 10),
  // Anweisung 63: ALTCHA-Signierschluessel (zufaellig, >= 32 Zeichen, nur in .env).
  altchaKey: process.env.ALTCHA_HMAC_KEY || '',
  // Anweisung 93, Nachtrag 1 (93-N1-Schnelltest / 93-N2): Laufzeit und
  // Schwierigkeit der Aufgabe als Umgebungsvariable (nur DEV/Test; prod = 600 s
  // bzw. 250000). Nachtrag 1, 93-N2: bei took > 3000 ms maxNumber weiter senken.
  altchaExpiresSec: parseInt(process.env.ALTCHA_EXPIRES_SEC || '600', 10),
  altchaMaxNumber: parseInt(process.env.ALTCHA_MAX_NUMBER || '250000', 10),
  // Anweisung 93, Nachtrag 1 (93-N4): Still verworfene Anfragen werden 30 Tage
  // aufbewahrt (eigener Ordner `verworfene` unter DATA_DIR).
  retentionDaysVerworfen: parseInt(process.env.RETENTION_DAYS_VERWORFEN || '30', 10),
  // Ratenfenster (Teil 4 / V5 / Datenschutz: hoechstens 60 Min im Speicher).
  rateWindowMs: 60 * 60 * 1000,
  rateVerdacht: 3, // mehr als 3 je IP oder E-Mail in 60 Min -> Verdacht (V5)
  rateHart: 10,    // mehr als 10 je IP in 60 Min -> harte Sperre 429 (Teil 4)
  // Anweisung 93, Teil 3: IPs auf dieser Liste zaehlen weder fuer V5 noch fuer die
  // harte Sperre (Test-IP des Bueros waehrend der Prueffälle; leer = aus).
  rateWhitelist: (process.env.RATE_WHITELIST || '').split(',').map((s) => s.trim()).filter(Boolean),
  // Link-/Inhaltsfilter: Freitext mit echtem Link -> still verwerfen (Bot glaubt
  // an Erfolg). Standard an. LINK_FILTER=false schaltet ihn aus.
  linkFilter: String(process.env.LINK_FILTER || 'true') !== 'false',
  // Strenger Modus: auch nackte Domains ohne Schema (www.foo.de) blocken.
  // Standard aus, weil echte Interessenten mal ihre Adresse nennen koennten.
  linkFilterStrict: String(process.env.LINK_FILTER_STRICT || 'false') === 'true',
  maxTotalUpload: 10 * 1024 * 1024, // 10 MB gesamt (3.3 Punkt 17)
  maxFiles: 3,
};

// Anzeige-Beschriftungen fuer die Mail (Feld -> Klartext). Fallback: Feldname.
const LABELS = {
  name: 'Name',
  email: 'E-Mail',
  telefon: 'Telefon',
  betrieb: 'Betrieb',
  message: 'Nachricht',
  hinweis: 'Hinweis',
  ab_wann: 'Ab wann',
  // Anweisung 77: Feld „Fuer wie lange?" auf /personal/ (Zeile unter „Ab wann").
  dauer: 'Für wie lange',
  kuechenteam: 'Küchenteam',
  kuechenproblem: 'Küchenproblem',
  nachricht: 'Nachricht',
  einsatzgebiet: 'Einsatzgebiet',
  source: 'Herkunft',
  newsletter: 'Newsletter-Einwilligung',
  rolle: 'Bewirbt sich als',
  region: 'Region',
  erfahrung: 'Erfahrung',
  quelle: 'Quelle',
  // Anweisung 61 (HU/EN-Bewerberseiten)
  sprache: 'Seitensprache',
  sprachen: 'Sprachen',
  land: 'Land',
  // Anweisung 66
  arbeitserlaubnis: 'Arbeitserlaubnis',
  // Anweisung 75
  rezept_text: 'Rezept oder Anmerkung',
  // Anweisung 92
  zeit: 'Passt meistens',
  // Anweisung 76: Profil-Seite
  profil_freigabe: 'Freigabe',
  wege: 'Wege',
  verfuegbar_ab: 'Ab wann',
  arbeitszeit: 'Arbeitszeit',
  umzug: 'Umzug',
  unterkunft: 'Unterkunft',
  gehaltswunsch: 'Gehaltswunsch (nur intern)',
};

// Anweisung 66: die gesendeten (deutschen) Werte je Seitensprache so, wie der
// Bewerber sie angeklickt hat – fuer die Eingangsbestaetigung in der
// Seitensprache. Die HU-Fassung liest Csaba gegen.
const ARBEITSERLAUBNIS_LABELS = {
  de: {
    'EU, EWR oder Schweiz': 'Ja, ich habe einen Pass oder Ausweis aus der EU, dem EWR oder der Schweiz',
    'Aufenthaltstitel ohne Einschränkung': 'Ja, ich habe einen Aufenthaltstitel, der jede Arbeit erlaubt',
    'Nein oder unklar': 'Nein, oder ich weiß es nicht',
  },
  en: {
    'EU, EWR oder Schweiz': 'Yes, I have a passport or ID card from the EU, the EEA or Switzerland',
    'Aufenthaltstitel ohne Einschränkung': 'Yes, I have a residence permit that allows any employment',
    'Nein oder unklar': "No, or I'm not sure",
  },
  hu: {
    'EU, EWR oder Schweiz': 'Igen, uniós, EGT-s vagy svájci útlevelem vagy személyi igazolványom van',
    'Aufenthaltstitel ohne Einschränkung': 'Igen, olyan tartózkodási engedélyem van, amely bármilyen munkát megenged',
    'Nein oder unklar': 'Nem, vagy nem tudom',
  },
};
function arbeitserlaubnisLabel(lang, wert) {
  if (!wert) return '';
  const tab = ARBEITSERLAUBNIS_LABELS[lang] || ARBEITSERLAUBNIS_LABELS.de;
  return tab[wert] || wert;
}

// Anweisung 74: Bewerbung nur mit Arbeitserlaubnis. Meldungen in der Seitensprache
// (Fallback de). Bei "Nein oder unklar" bzw. fehlender Angabe lehnt der Dienst ab.
const AE_SPERRE_TEXT = {
  de: 'Ohne Arbeitserlaubnis für Deutschland und Österreich können wir dich leider nicht einstellen. Bitte bewirb dich, sobald du eine hast. Du bist nicht sicher, ob deine Papiere reichen? Schreib uns kurz per WhatsApp.',
  en: 'Without a work permit for Germany and Austria we unfortunately cannot hire you. Please apply once you have one. Not sure whether your documents are enough? Send us a short WhatsApp message.',
  hu: 'Németországra és Ausztriára érvényes munkavállalási engedély nélkül sajnos nem tudunk felvenni. Kérjük, akkor jelentkezz, ha már megvan. Nem vagy biztos benne, hogy elegendőek-e az irataid? Írj nekünk röviden WhatsAppon.',
};
const AE_FEHLT_TEXT = {
  de: 'Bitte beantworte die Frage, ob du in Deutschland und Österreich ohne Visum arbeiten darfst.',
  en: 'Please answer the question whether you are allowed to work in Germany and Austria without a visa.',
  hu: 'Kérjük, válaszolj arra a kérdésre, hogy dolgozhatsz-e vízum nélkül Németországban és Ausztriában.',
};

const MAGIC = {
  pdf: [0x25, 0x50, 0x44, 0x46], // %PDF
  jpg: [0xff, 0xd8, 0xff],
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
};

// ---------------------------------------------------------------------------
// Anweisung 63: Zustand im Arbeitsspeicher. Alles laeuft nach 60 Min ab, damit
// die IP-Adresse hoechstens 60 Minuten gehalten wird (Datenschutz, Teil 5).
// ---------------------------------------------------------------------------
const usedSolutions = new Map(); // ALTCHA-Signatur -> Ablauf (ms), Einmal-Nutzung
const ipHits = new Map();        // IP -> [ts(ms)]
const emailHits = new Map();     // E-Mail (klein) -> [ts(ms)]

function pruneHits(map) {
  const grenze = Date.now() - CFG.rateWindowMs;
  for (const [k, arr] of map) {
    const neu = arr.filter((t) => t > grenze);
    if (neu.length) map.set(k, neu);
    else map.delete(k);
  }
}

// Zaehlt einen Treffer und gibt die Anzahl im Fenster zurueck (inkl. diesem).
function hit(map, key) {
  if (!key) return 0;
  const grenze = Date.now() - CFG.rateWindowMs;
  const arr = (map.get(key) || []).filter((t) => t > grenze);
  arr.push(Date.now());
  map.set(key, arr);
  return arr.length;
}

// Client-IP aus X-Forwarded-For (Traefik setzt den Kopf). Nur fuer Zaehler im
// Speicher, nie gespeichert, nie in Mail/Log.
function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '');
  let ip = xff ? xff.split(',')[0].trim() : '';
  if (!ip) ip = (req.socket && req.socket.remoteAddress) || '';
  // IPv6-ge túnelte IPv4-Adressen normalisieren (::ffff:79.127.141.17 -> 79.127.141.17),
  // damit die RATE_WHITELIST greift (Anweisung 93, Teil 3).
  if (ip.startsWith('::ffff:') && ip.includes('.')) ip = ip.slice(7);
  return ip;
}

// Zaehl-Log fuer Sperren und Verdacht: Datum, Uhrzeit, Kennung, Regel. KEINE
// Namen, E-Mail-Adressen oder Texte (Teil 4).
function logSpam(kennung, regel) {
  try {
    const now = new Date();
    const monat = now.toISOString().slice(0, 7);
    const dir = path.join(CFG.dataDir, 'spam-log');
    fs.mkdirSync(dir, { recursive: true });
    const zeile = `${now.toISOString()},${kennung},${regel}\n`;
    fs.appendFileSync(path.join(dir, `${monat}.csv`), zeile);
  } catch (e) { errlog('spam-log', e.message); }
  log('spam', kennung, regel);
}

// Einfache HTML-Fehlerseite fuer Nicht-JS-Absendungen (Teil 1): Meldung + Link
// zurueck, statt rohem JSON.
function sendHtmlError(req, res, code, text) {
  let back = CFG.siteBase + '/';
  if (req.headers.referer) {
    try { const u = new URL(req.headers.referer); back = u.origin + u.pathname; } catch (_) {}
  }
  const body = '<!doctype html><html lang="de"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Anfrage nicht gesendet</title></head><body style="font-family:system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem;color:#26251f">' +
    '<p>' + text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])) + '</p>' +
    '<p><a href="' + back + '">Zurück zum Formular</a></p></body></html>';
  res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

// ---------------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------------
function log(...args) {
  console.log(new Date().toISOString(), ...args);
}
function errlog(...args) {
  console.error(new Date().toISOString(), 'ERROR', ...args);
}

function originAllowed(req) {
  if (CFG.allowedOrigins.length === 0) return true; // DEV
  let origin = req.headers.origin;
  if (!origin && req.headers.referer) {
    try {
      const u = new URL(req.headers.referer);
      origin = u.origin;
    } catch (_) {
      origin = undefined;
    }
  }
  return !!origin && CFG.allowedOrigins.includes(origin);
}

function wantsJson(req) {
  const a = String(req.headers.accept || '');
  const x = String(req.headers['x-requested-with'] || '');
  return a.includes('application/json') || x.toLowerCase() === 'xmlhttprequest';
}

function isValidEmail(v) {
  // bewusst simpel, keine RFC-Vollpruefung
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
}

function hasCRLF(v) {
  return /[\r\n]/.test(v);
}

// Link-/Inhaltsfilter (Empfehlung 1 der Spamschutz-Uebergabe 2026-09-14).
// Echte Personal-/Demo-Anfragen enthalten so gut wie nie einen Hyperlink;
// klassischer Formspam dagegen fast immer (Gewinnspiel-Link, URL-Shortener,
// telegra.ph/t.me). Hochpraezise per Default: nur echte Links, Link-Markup und
// reine Spam-Hosts. Nackte Domains (www.foo.de) nur im strengen Modus.
const LINK_RE = /(https?:\/\/|<a\s|\[url\b|\[\/url\]|\]\(\s*https?:|\bt\.me\/|\btelegra\.ph\b)/i;
const BARE_DOMAIN_RE = /\bwww\.[a-z0-9-]+\.[a-z]{2,}/i;

// Gibt den Feldnamen zurueck, in dem ein Link steckt, sonst null.
function linkSpamField(def, fields) {
  for (const fld of def.fields) {
    if (fld.name === CFG.honeypotField || fld.name === 'newsletter') continue;
    const v = fields[fld.name];
    if (typeof v !== 'string' || v === '') continue;
    if (LINK_RE.test(v)) return fld.name;
    if (CFG.linkFilterStrict && BARE_DOMAIN_RE.test(v)) return fld.name;
  }
  return null;
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendRedirect(res, location) {
  res.writeHead(303, { Location: location });
  res.end();
}

// Antwort je nach Aufrufart: JSON (Hintergrundversand) oder Redirect (Nicht-JS).
// Anweisung 63: `verdacht` haengt das Flag an das JSON, damit das Skript bei
// Verdacht KEIN dataLayer-Ereignis ausloest (sonst zaehlt Google Ads Spam).
function respondOk(req, res, def, verdacht) {
  if (wantsJson(req)) return sendJson(res, 200, verdacht ? { ok: true, verdacht: true } : { ok: true });
  if (def && def.redirect) return sendRedirect(res, CFG.siteBase + def.redirect);
  // Standard: zurueck zur Formularseite mit ?sent=1
  let back = CFG.siteBase + '/';
  if (req.headers.referer) {
    try {
      const u = new URL(req.headers.referer);
      back = u.origin + u.pathname + '?sent=1';
    } catch (_) {}
  }
  return sendRedirect(res, back);
}

// Anweisung 63, Teil 4: harte Sperre (ALTCHA ungueltig, zu viele Anfragen).
// JSON { ok:false } mit Statuscode; Nicht-JS bekommt eine HTML-Fehlerseite.
function respondBlock(req, res, code, def) {
  if (wantsJson(req)) return sendJson(res, code, { ok: false });
  const mail = def && def.bewerbung ? BEWERBUNG_MAIL : 'info@avorix.de';
  return sendHtmlError(req, res, code,
    'Ihre Anfrage konnte nicht gesendet werden. Bitte versuchen Sie es gleich noch einmal, Ihre Angaben bleiben erhalten. Oder rufen Sie uns an: 07541 3973915 · ' + mail);
}

function respondErr(req, res, code, error) {
  if (wantsJson(req)) return sendJson(res, code, { ok: false, error });
  const msg = encodeURIComponent(error);
  let back = CFG.siteBase + '/';
  if (req.headers.referer) {
    try {
      const u = new URL(req.headers.referer);
      back = u.origin + u.pathname + '?error=' + msg;
    } catch (_) {}
  }
  return sendRedirect(res, back);
}

function magicOk(buf) {
  for (const sig of Object.values(MAGIC)) {
    if (buf.length >= sig.length && sig.every((b, i) => buf[i] === b)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// SMTP
// ---------------------------------------------------------------------------
// Anweisung 93, Nachtrag 1 (93-N3.1): eigene DKIM-Signatur (d=avorix.de) fuer
// ausgehende Mails, damit Empfaenger dkim=pass header.d=avorix.de sehen, auch
// wenn der Google-Relay (smtp.gmail.com) selbst nicht signiert. Schluessel
// liegt nur im .env auf dem Server (nie im Repo):
//   DKIM_DOMAIN=avorix.de  DKIM_SELECTOR=formular1
//   DKIM_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
// (Zeilenumbrueche als \n geschrieben; wird unten zurueckgewandelt.)
function dkimOpt() {
  const k = CFG.dkim;
  if (!k.domainName || !k.privateKey) return {};
  return { dkim: { domainName: k.domainName, keySelector: k.keySelector, privateKey: k.privateKey } };
}

let transporter = null;
function getTransport() {
  if (transporter) return transporter;
  transporter = nodemailer.createTransport({
    host: CFG.mail.host,
    port: CFG.mail.port,
    secure: CFG.mail.secure, // true bei 465, sonst STARTTLS auf 587
    auth: CFG.mail.user ? { user: CFG.mail.user, pass: CFG.mail.pass } : undefined,
    ...dkimOpt(),
  });
  return transporter;
}

// Anweisung 91: zweiter Versandweg, gleicher SMTP-Server, anderes Postfach.
// null, wenn nicht eingerichtet (dann bleibt es beim alten Warnweg ueber getTransport()).
let transporter2 = null;
function getTransport2() {
  if (!CFG.mail.user2 || !CFG.mail.pass2) return null;
  if (transporter2) return transporter2;
  transporter2 = nodemailer.createTransport({
    host: CFG.mail.host,
    port: CFG.mail.port,
    secure: CFG.mail.secure,
    auth: { user: CFG.mail.user2, pass: CFG.mail.pass2 },
    ...dkimOpt(),
  });
  return transporter2;
}

function buildBody(def, kennung, fields, files, reasons) {
  const lines = [];
  // Anweisung 63, Teil 3: bei Verdacht sagt die erste Zeile, warum.
  if (reasons && reasons.length) {
    lines.push(`Verdacht, weil: ${reasons.join(', ')}`);
    lines.push('');
  }
  lines.push(`Formular: ${kennung}`);
  lines.push(`Eingegangen: ${new Date().toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })}`);
  lines.push('');
  for (const fld of def.fields) {
    if (fld.name === CFG.honeypotField) continue;
    // Anweisung 94: herkunft/seiten erscheinen nicht als eigene Feld-Zeilen,
    // sondern als zwei Zeilen unter die uebrigen Angaben (siehe unten).
    if (def.herkunftSeite && (fld.name === 'herkunft' || fld.name === 'seite')) continue;
    // Anweisung 61: Sprache/Land/Sprachen nur zeigen, wenn belegt (deutsche
    // /jobs/-Bewerbungen senden sie nicht; die Seitensprache de ist der Normalfall
    // und bleibt aus der Benachrichtigung).
    if (fld.name === 'sprache' && (!fields.sprache || fields.sprache === 'de')) continue;
    if ((fld.name === 'land' || fld.name === 'sprachen') && !fields[fld.name]) continue;
    // Anweisung 77: „Fuer wie lange?" ist freiwillig – leer bleibt die Zeile weg.
    if (fld.name === 'dauer' && !fields.dauer) continue;
    // Anweisung 76: Profil-Felder nur zeigen, wenn belegt. Auf den bestehenden
    // Bewerbungsseiten sind sie leer, die Benachrichtigung bleibt dort gleich.
    if (['wege', 'verfuegbar_ab', 'arbeitszeit', 'umzug', 'unterkunft', 'gehaltswunsch'].includes(fld.name) && !fields[fld.name]) continue;
    if (fld.name === 'profil_freigabe' && !fields.profil_freigabe) continue;
    const label = LABELS[fld.name] || fld.name;
    let val = fields[fld.name];
    if (fld.name === 'rolle' && def.bewerbung) val = ROLLEN[val] || val;
    // Anweisung 76: Freigabe mit Zeitpunkt und Fassung als Nachweis.
    if (fld.name === 'profil_freigabe') {
      if (fields.profil_freigabe === 'ja') {
        const zusatz = [fields.freigabe_zeit, fields.freigabe_fassung].filter(Boolean).join(', ');
        val = zusatz ? `ja (${zusatz})` : 'ja';
      } else {
        val = 'nein';
      }
    }
    // Anweisung 66: fehlt die Angabe (z. B. zwischengespeicherte Seite), steht
    // "keine Angabe" an der Stelle des Feldes, nicht der Platzhalter "—".
    if (fld.name === 'arbeitserlaubnis' && def.bewerbung && !val) val = 'keine Angabe';
    if (fld.name === 'newsletter') {
      val = fields.newsletter ? 'JA – eingewilligt' : 'nein – nicht eingewilligt';
    }
    // Anweisung 92: Wunschzeit als Klartext.
    if (fld.name === 'zeit' && def.termin) val = ZEIT_LABELS[val] || ZEIT_LABELS.egal;
    lines.push(`${label}: ${val || '—'}`);
  }
  // Anweisung 94, Teil 3: zwei Zeilen unter die uebrigen Angaben. Anzeige der
  // Herkunft als deutscher Klartext (auch bei en-staff), leere Auswahl -> „keine Angabe“.
  if (def.herkunftSeite) {
    lines.push(`Aufmerksam geworden über: ${HERKUNFT_LABELS[fields.herkunft] || 'keine Angabe'}`);
    lines.push(`Seite: ${fields.seite || 'unbekannt'}`);
  }
  // Anweisung 92: Sprache der Terminanfrage (Antwort in dieser Sprache).
  if (def.termin) lines.push(`Sprache: ${def.lang === 'en' ? 'Englisch' : 'Deutsch'}`);
  if (files && files.length) {
    lines.push('');
    lines.push(`Anhänge: ${files.length}`);
    for (const f of files) lines.push(`  - ${f.filename} (${f.size} Bytes)`);
  }
  // Anweisung 53 (A7): Klick-Kennung als letzte Zeile, nur wenn vorhanden.
  if (fields.gclid) {
    lines.push(`Google-Ads-Klick: ${fields.gclid}`);
  }
  return lines.join('\n');
}

function ackBody(def) {
  if (def.lang === 'en') {
    return (
      'Thank you for your enquiry. We have received it and will get back to you shortly.\n\n' +
      'If it is urgent, call us on 07541 3973915.\n\n' +
      'Avorix GmbH'
    );
  }
  return (
    'vielen Dank für Ihre Anfrage. Sie ist bei uns eingegangen, wir melden uns in Kürze.\n\n' +
    'Wenn es eilig ist, erreichen Sie uns unter 07541 3973915.\n\n' +
    'Avorix GmbH'
  );
}

// Anweisung 60: Betreff der Bewerbung mit Rolle und Region.
// Anweisung 63: bei Verdacht "[Verdacht] " davor.
function subjectFor(def, fields, verdacht) {
  let s;
  if (def.bewerbung && String(fields.quelle || '').startsWith('profil')) {
    // Anweisung 76: Profil-Seite. Betreff mit Rolle, Region und Freigabe.
    s = `Profil: ${ROLLEN[fields.rolle] || fields.rolle}, ${fields.region}, Freigabe ${fields.profil_freigabe === 'ja' ? 'ja' : 'nein'}`;
  } else if (def.bewerbung) {
    s = `Bewerbung: ${ROLLEN[fields.rolle] || fields.rolle}, ${fields.region}`;
    // Anweisung 66: zum Vorsortieren. Nur bei "Nein oder unklar", nicht bei
    // "keine Angabe" (dort ist offen, ob eine Erlaubnis besteht).
    if (fields.arbeitserlaubnis === 'Nein oder unklar') s += ' · ohne Arbeitserlaubnis';
  } else if (def.termin) {
    // Anweisung 92: "Terminanfrage App-Demo[ (Englisch)]: [Name], [Betrieb]" (Betrieb optional).
    s = `${def.subject}: ${fields.name}`;
    if (fields.betrieb && String(fields.betrieb).trim()) s += `, ${fields.betrieb}`;
  } else if (def.rezept) {
    // Anweisung 75: "Rezept für App-Demo: [Name], [Betrieb]" (Betrieb optional).
    s = `Rezept für App-Demo: ${fields.name}`;
    if (fields.betrieb && String(fields.betrieb).trim()) s += `, ${fields.betrieb}`;
  } else {
    s = def.subject;
  }
  return verdacht ? `[Verdacht] ${s}` : s;
}

function escHtml(v) {
  return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Anweisung 60: Eingangsbestaetigung der Bewerbung, im Du. Zeigt die Felder
// ohne gclid und ohne quelle. WhatsApp ist in der HTML-Fassung ein Link.
function bewerbungAck(fields) {
  const wa = `https://wa.me/${WHATSAPP}`;
  const zeilen = [
    ['Name', fields.name],
    ['Telefon', fields.telefon],
    ['E-Mail', fields.email],
    ['Ich bewerbe mich als', ROLLEN[fields.rolle] || fields.rolle],
    ['Wo du arbeiten willst', fields.region],
    ['Darfst du in Deutschland und Österreich ohne Visum arbeiten?', arbeitserlaubnisLabel('de', fields.arbeitserlaubnis)],
    ['Erfahrung in der Gastronomie', fields.erfahrung],
    ['Was du zuletzt gemacht hast', fields.nachricht],
  ].filter(([, v]) => v && String(v).trim() !== '');
  const text = [
    `Hallo ${fields.name},`,
    '',
    'danke für deine Bewerbung. Sie ist bei uns angekommen, wir melden uns innerhalb von 24 Stunden, meistens telefonisch.',
    '',
    `Wenn du vorher etwas fragen willst: 07541 3973915, Montag bis Freitag von 8 bis 17 Uhr, oder per WhatsApp (${wa}).`,
    '',
    'Viele Grüße',
    'dein Avorix-Team',
    '',
    'Das hast du uns geschickt:',
    ...zeilen.map(([k, v]) => `${k}: ${v}`),
    '',
    'Avorix GmbH',
  ].join('\n');
  const html =
    `<p>Hallo ${escHtml(fields.name)},</p>` +
    '<p>danke für deine Bewerbung. Sie ist bei uns angekommen, wir melden uns innerhalb von 24 Stunden, meistens telefonisch.</p>' +
    `<p>Wenn du vorher etwas fragen willst: 07541 3973915, Montag bis Freitag von 8 bis 17 Uhr, oder per <a href="${wa}">WhatsApp</a>.</p>` +
    '<p>Viele Grüße<br>dein Avorix-Team</p>' +
    '<p><strong>Das hast du uns geschickt:</strong><br>' +
    zeilen.map(([k, v]) => `${escHtml(k)}: ${escHtml(v).replace(/\r?\n/g, '<br>')}`).join('<br>') +
    '</p><p>Avorix GmbH</p>';
  return { subject: 'Deine Bewerbung bei Avorix', text, html };
}

// Anweisung 84: Bewerber sehen und erreichen bewerbung@ statt info@ (Reply-To der
// Bestaetigung, Fusszeile, Widerruf). Zustellung der Benachrichtigung steuert
// weiter MAIL_TO_BEWERBUNG in der .env.
const BEWERBUNG_MAIL = 'bewerbung@avorix.de';

// Anweisung 61, Teil 7: Pflichtangaben nach § 35a GmbHG unter jede
// Eingangsbestaetigung (Geschaeftsbrief). DE fuer deutsche Formulare und
// deutschsprachige Bewerbungen, EN fuer englische Formulare, /en/jobs/cook/ und
// die ungarische Seite (Registerdaten, englisch, das versteht jeder Bewerber).
function pflichtFooter(lang, bewerber) {
  const mail = bewerber ? BEWERBUNG_MAIL : 'info@avorix.de';
  const zeilenDe = [
    'AVORIX GmbH, Sitz Friedrichshafen · Fallenbrunnen 14 · 88045 Friedrichshafen',
    'Geschäftsführer: Börge Penk · Amtsgericht Ulm, HRB 751118 · USt-IdNr. DE368762673',
    `${mail} · 07541 3973915 · https://avorix.de/datenschutz/`,
  ];
  const zeilenEn = [
    'AVORIX GmbH, registered office Friedrichshafen · Fallenbrunnen 14 · 88045 Friedrichshafen, Germany',
    'Managing Director: Börge Penk · Registered at Amtsgericht Ulm, HRB 751118 · VAT ID DE368762673',
    `${mail} · +49 7541 3973915 · https://avorix.de/en/privacy/`,
  ];
  const zeilen = lang === 'en' ? zeilenEn : zeilenDe;
  const text = '\n\n' + zeilen.join('\n');
  const html =
    '<hr style="border:none;border-top:1px solid #ddd;margin:16px 0">' +
    '<p style="color:#888;font-size:12px;line-height:1.5;margin:0">' +
    zeilen.map((z) => escHtml(z)).join('<br>') +
    '</p>';
  return { text, html };
}

// WhatsApp-Link mit vorformulierter englischer Nachricht (Anweisung 61, Teil 1).
const WA_BEWERBUNG = `https://wa.me/${WHATSAPP}?text=Hello%20Avorix%2C%20I%20would%20like%20to%20apply%20as%20a%20cook.`;

// Anweisung 61: ungarische Eingangsbestaetigung. Felder uebersetzt, ohne
// gclid/quelle/sprache/land; WhatsApp als Link.
function bewerbungAckHu(fields) {
  const zeilen = [
    ['A neved', fields.name],
    ['Telefonszám', fields.telefon],
    ['E-mail', fields.email],
    ['Hol szeretnél dolgozni?', fields.region],
    ['Dolgozhatsz vízum nélkül Németországban és Ausztriában?', arbeitserlaubnisLabel('hu', fields.arbeitserlaubnis)],
    ['Mennyi tapasztalatod van a vendéglátásban?', fields.erfahrung],
    ['Milyen nyelven beszélsz?', fields.sprachen],
    ['Milyen pozícióban dolgoztál?', fields.nachricht],
  ].filter(([, v]) => v && String(v).trim() !== '');
  const text = [
    `Szia ${fields.name}!`,
    '',
    'Köszönjük a jelentkezésedet, megérkezett hozzánk. 24 órán belül jelentkezünk, telefonon vagy WhatsAppon, angolul vagy németül.',
    '',
    `Ha addig kérdésed van, írj nekünk WhatsAppon (${WA_BEWERBUNG}).`,
    '',
    'Üdvözlettel,',
    'az Avorix csapata',
    '',
    'Amit elküldtél nekünk:',
    ...zeilen.map(([k, v]) => `${k}: ${v}`),
  ].join('\n');
  const html =
    `<p>Szia ${escHtml(fields.name)}!</p>` +
    '<p>Köszönjük a jelentkezésedet, megérkezett hozzánk. 24 órán belül jelentkezünk, telefonon vagy WhatsAppon, angolul vagy németül.</p>' +
    `<p>Ha addig kérdésed van, írj nekünk <a href="${WA_BEWERBUNG}">WhatsAppon</a>.</p>` +
    '<p>Üdvözlettel,<br>az Avorix csapata</p>' +
    '<p><strong>Amit elküldtél nekünk:</strong><br>' +
    zeilen.map(([k, v]) => `${escHtml(k)}: ${escHtml(v).replace(/\r?\n/g, '<br>')}`).join('<br>') +
    '</p>';
  return { subject: 'Jelentkezésed az Avorixnál', text, html };
}

// Anweisung 61: englische Eingangsbestaetigung.
function bewerbungAckEn(fields) {
  const zeilen = [
    ['Your name', fields.name],
    ['Phone number', fields.telefon],
    ['Email', fields.email],
    ['Where do you live?', fields.land],
    ['Where would you like to work?', fields.region],
    ['Are you allowed to work in Germany and Austria without a visa?', arbeitserlaubnisLabel('en', fields.arbeitserlaubnis)],
    ['How long have you worked in hospitality?', fields.erfahrung],
    ['Which languages can you work in?', fields.sprachen],
    ['What did you do most recently?', fields.nachricht],
  ].filter(([, v]) => v && String(v).trim() !== '');
  const text = [
    `Hello ${fields.name},`,
    '',
    'thank you for your application, it has reached us. We will get back to you within 24 hours, by phone or WhatsApp, in English or German.',
    '',
    `If you have a question before then, write to us on WhatsApp (${WA_BEWERBUNG}).`,
    '',
    'Kind regards,',
    'the Avorix team',
    '',
    'What you sent us:',
    ...zeilen.map(([k, v]) => `${k}: ${v}`),
  ].join('\n');
  const html =
    `<p>Hello ${escHtml(fields.name)},</p>` +
    '<p>thank you for your application, it has reached us. We will get back to you within 24 hours, by phone or WhatsApp, in English or German.</p>' +
    `<p>If you have a question before then, write to us on <a href="${WA_BEWERBUNG}">WhatsApp</a>.</p>` +
    '<p>Kind regards,<br>the Avorix team</p>' +
    '<p><strong>What you sent us:</strong><br>' +
    zeilen.map(([k, v]) => `${escHtml(k)}: ${escHtml(v).replace(/\r?\n/g, '<br>')}`).join('<br>') +
    '</p>';
  return { subject: 'Your application at Avorix', text, html };
}

// Anweisung 76: Eingangsbestaetigung der Profil-Seite. Wie die Bewerbungs-
// bestaetigungen (Block „Das hast du uns geschickt" + Pflichtfooter in deliver),
// aber mit eigenem Brieftext und einem Absatz, der von der Freigabe abhaengt.
// Betreff und Absatz richten sich nach profil_freigabe (ja/nein). Der Gehalts-
// wunsch bleibt „nur intern" und steht NICHT in der Bestaetigung an den Bewerber.
function bewerbungProfilAck(fields) {
  const lang = fields.sprache === 'hu' ? 'hu' : fields.sprache === 'en' ? 'en' : 'de';
  const mit = fields.profil_freigabe === 'ja';
  const wa = `https://wa.me/${WHATSAPP}`;

  if (lang === 'en') {
    const zeilen = [
      ['Your name', fields.name],
      ['Phone number', fields.telefon],
      ['Email', fields.email],
      ['I am applying as', ROLLEN[fields.rolle] || fields.rolle],
      ['Where do you live?', fields.land],
      ['Where would you like to work?', fields.region],
      ['Are you allowed to work in Germany and Austria without a visa?', arbeitserlaubnisLabel('en', fields.arbeitserlaubnis)],
      ['How long have you worked in hospitality?', fields.erfahrung],
      ['Which languages can you work in?', fields.sprachen],
      ['What did you do most recently?', fields.nachricht],
    ].filter(([, v]) => v && String(v).trim() !== '');
    const absatz = mit
      ? 'After that we show your short profile to suitable businesses, without your name and contact details. A business only learns your name once you have agreed. You can withdraw your consent at any time; a short message via WhatsApp or to bewerbung@avorix.de is enough.'
      : 'We only show your profile to businesses once you agree. You can do that during the call.';
    const text = [
      `Hello ${fields.name},`, '',
      'thank you, your profile has reached us. We will get back to you within 24 hours, by phone or WhatsApp, in English or German, and talk about what you are looking for.',
      '', absatz, '',
      `If you have a question before then, write to us on WhatsApp (${wa}).`,
      '', 'Kind regards,', 'the Avorix team', '',
      'What you sent us:', ...zeilen.map(([k, v]) => `${k}: ${v}`),
    ].join('\n');
    const html =
      `<p>Hello ${escHtml(fields.name)},</p>` +
      '<p>thank you, your profile has reached us. We will get back to you within 24 hours, by phone or WhatsApp, in English or German, and talk about what you are looking for.</p>' +
      `<p>${escHtml(absatz)}</p>` +
      `<p>If you have a question before then, write to us on <a href="${wa}">WhatsApp</a>.</p>` +
      '<p>Kind regards,<br>the Avorix team</p>' +
      '<p><strong>What you sent us:</strong><br>' +
      zeilen.map(([k, v]) => `${escHtml(k)}: ${escHtml(v).replace(/\r?\n/g, '<br>')}`).join('<br>') +
      '</p>';
    return { subject: mit ? 'Your profile at Avorix' : 'Your application at Avorix', text, html };
  }

  if (lang === 'hu') {
    const zeilen = [
      ['A neved', fields.name],
      ['Telefonszám', fields.telefon],
      ['E-mail', fields.email],
      ['Ebben a szerepben jelentkezem', ROLLEN[fields.rolle] || fields.rolle],
      ['Hol szeretnél dolgozni?', fields.region],
      ['Dolgozhatsz vízum nélkül Németországban és Ausztriában?', arbeitserlaubnisLabel('hu', fields.arbeitserlaubnis)],
      ['Mennyi tapasztalatod van a vendéglátásban?', fields.erfahrung],
      ['Milyen nyelven beszélsz?', fields.sprachen],
      ['Milyen pozícióban dolgoztál?', fields.nachricht],
    ].filter(([, v]) => v && String(v).trim() !== '');
    const absatz = mit
      ? 'Ezután a rövid profilodat megmutatjuk a hozzád illő munkahelyeknek, a neved és az elérhetőségeid nélkül. A nevedet egy munkahely csak akkor tudja meg, ha hozzájárultál. A hozzájárulásodat bármikor visszavonhatod, elég egy rövid üzenet WhatsAppon vagy a bewerbung@avorix.de címre.'
      : 'A profilodat csak akkor mutatjuk meg munkahelyeknek, ha hozzájárulsz. Ezt a telefonbeszélgetésben is megteheted.';
    const text = [
      `Szia ${fields.name}!`, '',
      'Köszönjük, megérkezett hozzánk a profilod. 24 órán belül jelentkezünk, telefonon vagy WhatsAppon, angolul vagy németül, és megbeszéljük, mit keresel.',
      '', absatz, '',
      `Ha addig kérdésed van, írj nekünk WhatsAppon (${wa}).`,
      '', 'Üdvözlettel,', 'az Avorix csapata', '',
      'Amit elküldtél nekünk:', ...zeilen.map(([k, v]) => `${k}: ${v}`),
    ].join('\n');
    const html =
      `<p>Szia ${escHtml(fields.name)}!</p>` +
      '<p>Köszönjük, megérkezett hozzánk a profilod. 24 órán belül jelentkezünk, telefonon vagy WhatsAppon, angolul vagy németül, és megbeszéljük, mit keresel.</p>' +
      `<p>${escHtml(absatz)}</p>` +
      `<p>Ha addig kérdésed van, írj nekünk <a href="${wa}">WhatsAppon</a>.</p>` +
      '<p>Üdvözlettel,<br>az Avorix csapata</p>' +
      '<p><strong>Amit elküldtél nekünk:</strong><br>' +
      zeilen.map(([k, v]) => `${escHtml(k)}: ${escHtml(v).replace(/\r?\n/g, '<br>')}`).join('<br>') +
      '</p>';
    return { subject: mit ? 'Profilod az Avorixnál' : 'Jelentkezésed az Avorixnál', text, html };
  }

  // Deutsch
  const zeilen = [
    ['Name', fields.name],
    ['Telefon', fields.telefon],
    ['E-Mail', fields.email],
    ['Ich bewerbe mich als', ROLLEN[fields.rolle] || fields.rolle],
    ['Wo du arbeiten willst', fields.region],
    ['Darfst du in Deutschland und Österreich ohne Visum arbeiten?', arbeitserlaubnisLabel('de', fields.arbeitserlaubnis)],
    ['Erfahrung in der Gastronomie', fields.erfahrung],
    ['Was du zuletzt gemacht hast', fields.nachricht],
  ].filter(([, v]) => v && String(v).trim() !== '');
  const absatz = mit
    ? 'Danach zeigen wir dein Kurzprofil passenden Betrieben, ohne deinen Namen und ohne deine Kontaktdaten. Deinen Namen erfährt ein Betrieb erst, wenn du zugestimmt hast. Du kannst die Freigabe jederzeit widerrufen, eine kurze Nachricht per WhatsApp oder an bewerbung@avorix.de reicht.'
    : 'Betrieben zeigen wir dein Profil erst, wenn du zustimmst. Das kannst du beim Telefonat nachholen.';
  const text = [
    `Hallo ${fields.name},`, '',
    'danke, dein Profil ist bei uns angekommen. Wir melden uns innerhalb von 24 Stunden, meistens telefonisch, und klären mit dir, was du suchst.',
    '', absatz, '',
    `Wenn du vorher etwas fragen willst: 07541 3973915, Montag bis Freitag von 8 bis 17 Uhr, oder per WhatsApp (${wa}).`,
    '', 'Viele Grüße', 'dein Avorix-Team', '',
    'Das hast du uns geschickt:', ...zeilen.map(([k, v]) => `${k}: ${v}`),
  ].join('\n');
  const html =
    `<p>Hallo ${escHtml(fields.name)},</p>` +
    '<p>danke, dein Profil ist bei uns angekommen. Wir melden uns innerhalb von 24 Stunden, meistens telefonisch, und klären mit dir, was du suchst.</p>' +
    `<p>${escHtml(absatz)}</p>` +
    `<p>Wenn du vorher etwas fragen willst: 07541 3973915, Montag bis Freitag von 8 bis 17 Uhr, oder per <a href="${wa}">WhatsApp</a>.</p>` +
    '<p>Viele Grüße<br>dein Avorix-Team</p>' +
    '<p><strong>Das hast du uns geschickt:</strong><br>' +
    zeilen.map(([k, v]) => `${escHtml(k)}: ${escHtml(v).replace(/\r?\n/g, '<br>')}`).join('<br>') +
    '</p>';
  return { subject: mit ? 'Dein Profil bei Avorix' : 'Deine Bewerbung bei Avorix', text, html };
}

// Anweisung 75: Eingangsbestaetigung fuer das Rezeptformular (Teil 4a), DE/EN,
// mit Name und derselben Telefonzeile wie die uebrigen Bestaetigungen. Der
// Pflichtfooter (Anweisung 61, Teil 7) kommt in deliver() dazu.
// Anweisung 92: Wunschzeit der Terminanfrage. Erlaubte Werte; alles andere -> egal.
const ZEIT_WERTE = ['vormittags', 'nachmittags', 'egal'];
const ZEIT_LABELS = { vormittags: 'Vormittags', nachmittags: 'Nachmittags', egal: 'Beides geht' };

// Anweisung 92, Teil 4a: Eingangsbestaetigung der Terminanfrage. Rezept-Satz
// wortgleich aus Anweisung 75, Teil 3. Pflichtfooter kommt in deliver() dazu.
function terminAck(def, fields) {
  if (def.lang === 'en') {
    const text = [
      `Hello ${fields.name},`,
      '',
      'thank you for your request. Within two working days we will send you two suggested times for the demo, 30 minutes. All you do then is reply with the one that works.',
      '',
      'Would you like to see your own dish in the demo? Send a photo of the recipe to info@avorix.de by the day before your appointment.',
      '',
      'If it is urgent, call us on 07541 3973915.',
      '',
      'Your Avorix team',
    ].join('\n');
    return { subject: 'Your demo request has arrived', text };
  }
  const text = [
    `Guten Tag ${fields.name},`,
    '',
    'danke für Ihre Anfrage. Wir schicken Ihnen innerhalb von zwei Werktagen zwei Terminvorschläge für die Demo, 30 Minuten. Sie antworten dann nur noch mit dem, der passt.',
    '',
    'Möchten Sie in der Demo Ihr eigenes Gericht sehen? Schicken Sie uns bis einen Tag vor dem Termin ein Foto des Rezepts an info@avorix.de.',
    '',
    'Wenn es eilig ist, erreichen Sie uns unter 07541 3973915.',
    '',
    'Ihr Avorix-Team',
  ].join('\n');
  return { subject: 'Ihre Anfrage für die App-Demo ist angekommen', text };
}

function rezeptAck(def, fields) {
  if (def.lang === 'en') {
    const text = [
      `Hello ${fields.name},`,
      '',
      'thank you for your recipe. We will set it up in the Avorix Cook App and get back to you within two working days with two screenshots of it.',
      '',
      'Your recipe stays yours. We only use it for your demo and never show it to any other business.',
      '',
      'If it is urgent, call us on 07541 3973915.',
      '',
      'Your Avorix team',
    ].join('\n');
    return { subject: 'We have received your recipe', text };
  }
  const text = [
    `Guten Tag ${fields.name},`,
    '',
    'danke für Ihr Rezept. Wir legen es in der Avorix Koch-App an und melden uns innerhalb von zwei Werktagen mit zwei Bildern davon.',
    '',
    'Ihr Rezept bleibt Ihres. Wir nutzen es nur für Ihre Demo und zeigen es keinem anderen Betrieb.',
    '',
    'Wenn es eilig ist, erreichen Sie uns unter 07541 3973915.',
    '',
    'Ihr Avorix-Team',
  ].join('\n');
  return { subject: 'Ihr Rezept ist bei uns angekommen', text };
}

// Anweisung 91: `weg` waehlt den Versandweg. Standard = Hauptweg (SMTP_USER, MAIL_FROM,
// Empfaenger je Formular). Zweiter Weg: { t: getTransport2(), from: SMTP2_USER,
// to: MAIL_FAILOVER, prefix: '[Zustellfehler, ueber Ausweichweg] ' }.
async function deliver(def, kennung, fields, files, verdacht, reasons, weg = {}) {
  const t = weg.t || getTransport();
  const from = weg.from || CFG.mail.from;
  const to = weg.to ||
    (def.toBewerbung && CFG.mail.toBewerbung ? CFG.mail.toBewerbung : CFG.mail.to);
  const replyTo = fields.email && isValidEmail(fields.email) ? fields.email : undefined;

  const mail = {
    from,
    to,
    replyTo, // Antwort geht direkt an den Absender (3.2 Punkt 9)
    subject: (weg.prefix || '') + subjectFor(def, fields, verdacht), // vom Dienst gesetzt, nie frei aus dem Formular (3.2 Punkt 2)
    text: (weg.hinweis || '') + buildBody(def, kennung, fields, files, reasons),
  };
  if (files && files.length) {
    mail.attachments = files.map((f) => ({ filename: f.filename, content: f.buffer }));
  }
  await t.sendMail(mail);

  // Anweisung 63, Teil 3: bei Verdacht KEINE Eingangsbestaetigung an den Absender
  // (sonst Spam-Schleuder an Dritte).
  if (verdacht) return;

  // Eingangsbestaetigung an den Absender (3.2 Punkt 11), nur mit E-Mail.
  if (def.ack && replyTo) {
    try {
      let ack;
      if (def.bewerbung && String(fields.quelle || '').startsWith('profil')) {
        // Anweisung 76: eigene Bestaetigung der Profil-Seite (DE/EN/HU, Absatz je Freigabe).
        ack = bewerbungProfilAck(fields);
      } else if (def.bewerbung) {
        ack = fields.sprache === 'hu' ? bewerbungAckHu(fields)
            : fields.sprache === 'en' ? bewerbungAckEn(fields)
            : bewerbungAck(fields);
      } else if (def.rezept) {
        ack = rezeptAck(def, fields);
      } else if (def.termin) {
        ack = terminAck(def, fields);
      } else {
        ack = {
          subject: def.lang === 'en' ? 'We received your enquiry' : 'Ihre Anfrage bei Avorix',
          text: ackBody(def),
        };
      }
      // Anweisung 61, Teil 7: Pflichtangaben unter jede Eingangsbestaetigung.
      const footLang = def.bewerbung
        ? (fields.sprache && fields.sprache !== 'de' ? 'en' : 'de')
        : (def.lang === 'en' ? 'en' : 'de');
      const foot = pflichtFooter(footLang, !!def.bewerbung);
      ack.text = (ack.text || '') + foot.text;
      if (ack.html) ack.html = ack.html + foot.html;
      // Anweisung 84: antwortet ein Bewerber auf die Bestaetigung, landet es in bewerbung@.
      if (def.bewerbung) ack.replyTo = BEWERBUNG_MAIL;
      await t.sendMail({ from, to: replyTo, ...ack });
    } catch (e) {
      errlog('Eingangsbestaetigung fehlgeschlagen', e.message);
    }
  }
}

// ---------------------------------------------------------------------------
// Ablage (erst speichern, dann senden; 3.2 Punkt 12)
// ---------------------------------------------------------------------------
function storeRequest(kennung, fields, files, verdacht) {
  const dir = path.join(CFG.dataDir, kennung);
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const rand = crypto.randomBytes(4).toString('hex');
  const base = `${stamp}-${rand}`;
  const record = {
    kennung,
    received: new Date().toISOString(),
    verdacht: !!verdacht, // Anweisung 94, Teil 4: Monatszahl zaehlt nur ohne Verdacht
    fields: { ...fields },
    attachments: (files || []).map((f) => ({ filename: f.filename, size: f.size })),
  };
  delete record.fields[CFG.honeypotField];
  fs.writeFileSync(path.join(dir, base + '.json'), JSON.stringify(record, null, 2));
  // Anhaenge separat neben der JSON ablegen
  for (let i = 0; i < (files || []).length; i++) {
    fs.writeFileSync(path.join(dir, `${base}-anhang-${i + 1}-${files[i].filename}`), files[i].buffer);
  }
  return base;
}

// ---------------------------------------------------------------------------
// Anweisung 93, Nachtrag 1 (93-N4): Still verworfene Anfragen (Honigtopf,
// Zeitfalle, nur Links) werden als Datei in einem EIGENEN Ordner abgelegt —
// mit Regel und Zeitpunkt —, damit sich nachtraeglich pruefen laesst, ob eine
// echte Anfrage darunter war. Loeschung nach 30 Tagen (cleanup()).
// Keine Mail an info@, keine Eingangsbestaetigung, die Antwort an den Browser
// bleibt, wie sie ist. Der Waechter meldet je Fall eine Telegram-Zeile.
// ---------------------------------------------------------------------------
function storeVerworfen(kennung, regel, fields, files) {
  try {
    const dir = path.join(CFG.dataDir, 'verworfene');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const rand = crypto.randomBytes(4).toString('hex');
    const base = `${stamp}-${rand}`;
    const record = {
      kennung,
      regel,
      received: new Date().toISOString(),
      fields: { ...fields },
      attachments: (files || []).map((f) => ({ filename: f.filename, size: f.size })),
    };
    fs.writeFileSync(path.join(dir, base + '.json'), JSON.stringify(record, null, 2));
    for (let i = 0; i < (files || []).length; i++) {
      fs.writeFileSync(path.join(dir, `${base}-anhang-${i + 1}-${files[i].filename}`), files[i].buffer);
    }
    return base;
  } catch (e) {
    errlog('verworfene store', e.message);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Body parsen (busboy: multipart/form-data UND urlencoded)
// ---------------------------------------------------------------------------
function parseBody(req, allowFiles) {
  return new Promise((resolve, reject) => {
    let bb;
    try {
      bb = Busboy({
        headers: req.headers,
        limits: {
          fields: 40,
          fieldSize: 20000, // > groesstes Freitextlimit (5000) mit Puffer
          files: allowFiles ? CFG.maxFiles : 0,
          fileSize: CFG.maxTotalUpload,
        },
      });
    } catch (e) {
      return reject(Object.assign(new Error('bad_content_type'), { code: 400 }));
    }

    const fields = {};
    const multi = {}; // Anweisung 76: wiederholte Felder (Haekchen „wege") sammeln.
    const files = [];
    let totalBytes = 0;
    let tooBig = false;
    let tooMany = false;

    bb.on('field', (name, val) => {
      if (Object.prototype.hasOwnProperty.call(fields, name)) {
        if (!multi[name]) multi[name] = [fields[name]];
        multi[name].push(val);
      }
      fields[name] = val;
    });

    bb.on('file', (name, stream, info) => {
      if (!allowFiles) {
        stream.resume();
        return;
      }
      if (files.length >= CFG.maxFiles) {
        tooMany = true;
        stream.resume();
        return;
      }
      const chunks = [];
      let size = 0;
      stream.on('data', (d) => {
        size += d.length;
        totalBytes += d.length;
        if (totalBytes > CFG.maxTotalUpload) tooBig = true;
        chunks.push(d);
      });
      stream.on('limit', () => {
        tooBig = true;
      });
      stream.on('close', () => {
        files.push({ filename: path.basename(info.filename || 'datei'), size, buffer: Buffer.concat(chunks) });
      });
    });

    bb.on('close', () => {
      if (tooBig) return reject(Object.assign(new Error('upload_too_large'), { code: 400 }));
      if (tooMany) return reject(Object.assign(new Error('too_many_files'), { code: 400 }));
      resolve({ fields, files, multi });
    });
    bb.on('error', (e) => reject(Object.assign(new Error('parse_error'), { code: 400, cause: e })));

    req.pipe(bb);
  });
}

// ---------------------------------------------------------------------------
// Request-Verarbeitung
// ---------------------------------------------------------------------------
async function handleForm(req, res) {
  if (!originAllowed(req)) return respondErr(req, res, 403, 'origin_not_allowed');

  // Kennung brauchen wir vor dem Parsen nicht; wir parsen erst, dann pruefen.
  let parsed;
  try {
    // Wir erlauben Dateien nur, wenn es die Kennung spaeter zulaesst. Da wir die
    // Kennung erst nach dem Parsen kennen, parsen wir grosszuegig und verwerfen
    // Dateien bei Formularen ohne Anhang-Erlaubnis.
    parsed = await parseBody(req, true);
  } catch (e) {
    errlog('parse', e.message);
    return respondErr(req, res, e.code || 400, e.message);
  }

  const { fields, multi } = parsed;
  let { files } = parsed;
  const kennung = String(fields.formular || '').trim();
  const def = FORMS[kennung];
  if (!def) return respondErr(req, res, 400, 'unknown_form');

  // --- Anweisung 63, Teil 1: ALTCHA zuerst, vor allem anderen ---
  if (CFG.altchaKey) {
    const v = altcha.verifySolution(fields.altcha, CFG.altchaKey);
    if (!v.ok) { logSpam(kennung, 'ALTCHA ' + v.reason); return respondBlock(req, res, 400, def); }
    // Jede Loesung gilt nur einmal (Teil 1).
    if (usedSolutions.has(v.signature)) { logSpam(kennung, 'ALTCHA benutzt'); return respondBlock(req, res, 400, def); }
    usedSolutions.set(v.signature, v.expires ? v.expires * 1000 : Date.now() + CFG.rateWindowMs);
    // Anweisung 93, Nachtrag 1 (93-N2): Rechenzeit des Clients je Anfrage ins
    // Log des Dienstes (nie in Mail/Ablage). Ab > 3000 ms maxNumber weiter senken.
    if (v.took !== null && v.took !== undefined) log('took', kennung, v.took);
  }

  // --- Ratenbegrenzung je IP (Teil 4: mehr als 10 in 60 Min -> harte Sperre) ---
  const ip = clientIp(req);
  const ipCount = CFG.rateWhitelist.includes(ip) ? 0 : hit(ipHits, ip);
  if (ipCount > CFG.rateHart) { logSpam(kennung, 'Rate >10/IP'); return respondBlock(req, res, 429, def); }

  // --- Stille Ablehnungen: Erfolg fuer den Absender, aber verdacht:true (damit
  //     Google Ads keinen Spam als Conversion zaehlt) und KEINE Mail (Teil 4) ---
  // Honigtopf (3.2 Punkt 5). Nachtrag 1 (93-N4): Anfrage als Datei ablegen.
  if (fields[CFG.honeypotField]) {
    storeVerworfen(kennung, 'Honigtopf', fields, files);
    logSpam(kennung, 'Honigtopf');
    return respondOk(req, res, def, true);
  }
  // Zeitfalle (3.2 Punkt 6): nur pruefen, wenn ts gesetzt ist (Nicht-JS hat keinen).
  const ts = parseInt(fields[CFG.tsField], 10);
  // Anweisung 93, Teil 5 Zeile 3: nur werfen, wenn die Differenz in [0, minFillMs)
  // liegt. Eine Client-Uhr in der Zukunft (ts groesser jetzt) ist kein Bot-Beweis.
  const tsDiff = Date.now() - ts;
  if (!Number.isNaN(ts) && tsDiff >= 0 && tsDiff < CFG.minFillMs) {
    // Nachtrag 1 (93-N4): Anfrage als Datei ablegen.
    storeVerworfen(kennung, 'Zeitfalle', fields, files);
    logSpam(kennung, 'Zeitfalle');
    return respondOk(req, res, def, true);
  }

  // Dateien nur behalten, wenn die Kennung sie zulaesst
  if (!def.attachments) files = [];
  if (files.length) {
    for (const f of files) {
      if (!magicOk(f.buffer)) return respondErr(req, res, 400, 'file_type_not_allowed');
    }
  }

  // newsletter-Checkbox auf Boolean normalisieren (an -> true)
  if (Object.prototype.hasOwnProperty.call(def.fields.reduce((a, x) => ((a[x.name] = 1), a), {}), 'newsletter')) {
    const nv = String(fields.newsletter || '').toLowerCase();
    fields.newsletter = ['on', 'true', '1', 'ja', 'yes'].includes(nv);
  }

  // Anweisung 61: Seitensprache und Land ableiten/setzen VOR der Validierung,
  // damit die gesetzten Werte gegen die Options-Listen geprueft werden.
  if (def.bewerbung) {
    if (fields.quelle === 'lp-hu') fields.sprache = 'hu';
    else if (fields.quelle === 'lp-en') fields.sprache = 'en';
    else if (!fields.sprache) fields.sprache = 'de';
    // Die ungarische Seite hat kein Land-Feld.
    if (fields.sprache === 'hu' && !String(fields.land || '').trim()) {
      fields.land = 'Ungarn (ungarische Seite)';
    }
    // Anweisung 76: Profil-Seite. wege aus den wiederholten Haekchen-Feldern
    // zusammensetzen (nur erlaubte Werte), Freigabe auf ja/nein normalisieren
    // und bei „ja" Zeitpunkt und Fassung des Einwilligungstexts als Nachweis
    // festhalten (zunaechst freigabe-v1; aendert die Kanzlei den Text -> v2).
    const istProfil = String(fields.quelle || '').startsWith('profil');
    if (istProfil) {
      const rohWege = (multi && multi.wege) ? multi.wege
        : (fields.wege !== undefined && fields.wege !== '' ? [fields.wege] : []);
      const gewaehlt = rohWege.map(String).filter((w) => WEGE.includes(w));
      if (gewaehlt.length) fields.wege = gewaehlt.join(', ');
      else delete fields.wege;
      const ja = String(fields.profil_freigabe || '') === 'ja';
      fields.profil_freigabe = ja ? 'ja' : 'nein';
      if (ja) {
        fields.freigabe_zeit = new Date().toLocaleString('de-DE', { timeZone: 'Europe/Berlin' });
        fields.freigabe_fassung = 'freigabe-v1';
      }
    } else {
      // Die vier bestehenden Bewerbungsseiten haben diese Felder nicht.
      for (const k of ['profil_freigabe', 'wege', 'verfuegbar_ab', 'arbeitszeit', 'umzug', 'unterkunft', 'gehaltswunsch']) delete fields[k];
    }
    // Pflicht je nach Seitensprache: Sprachen auf HU und EN, Land nur auf EN.
    if ((fields.sprache === 'hu' || fields.sprache === 'en') && !String(fields.sprachen || '').trim()) {
      return respondErr(req, res, 400, 'missing_sprachen');
    }
    if (fields.sprache === 'en' && !String(fields.land || '').trim()) {
      return respondErr(req, res, 400, 'missing_land');
    }
  }

  // Anweisung 92: Wunschzeit vor der Pruefung vereinheitlichen. Leer oder fremd -> egal.
  if (def.termin) {
    const z = String(fields.zeit || '').trim();
    fields.zeit = ZEIT_WERTE.includes(z) ? z : 'egal';
  }

  // --- Validierung (3.2 Punkt 3 + 4) ---
  for (const fld of def.fields) {
    let v = fields[fld.name];
    if (fld.name === 'newsletter') continue; // Boolean, keine Textpruefung
    if (v === undefined || v === null) v = '';
    v = String(v);
    if (fld.required && v.trim() === '') return respondErr(req, res, 400, `missing_${fld.name}`);
    if (v.length > fld.max) return respondErr(req, res, 400, `too_long_${fld.name}`);
    if (fld.header && hasCRLF(v)) return respondErr(req, res, 400, `invalid_${fld.name}`);
    // Anweisung 60: Auswahlfelder nur mit festen Werten.
    if (fld.options && v !== '' && !fld.options.includes(v)) return respondErr(req, res, 400, `invalid_${fld.name}`);
    fields[fld.name] = v;
  }
  if (fields.email && fields.email.trim() !== '' && !isValidEmail(fields.email)) {
    return respondErr(req, res, 400, 'invalid_email');
  }

  // Anweisung 94, Teil 3: `herkunft` und `seite` normalisieren. Alles andere als
  // die sieben Werte wird als leer gespeichert, fehlende/ungueltige Seite als
  // „unbekannt“. Beide Felder sind nie Pflicht.
  if (def.herkunftSeite) {
    const h = String(fields.herkunft || '').trim();
    fields.herkunft = HERKUNFT_WERTE.includes(h) ? h : '';
    const sw = String(fields.seite || '').trim();
    fields.seite = SEITEN_WERTE.includes(sw) ? sw : 'unbekannt';
  }

  // Anweisung 74: Bewerbung nur mit Arbeitserlaubnis. Fehlt die Angabe oder lautet
  // sie "Nein oder unklar", lehnt der Dienst ab: nichts speichern, nichts senden,
  // kein Ereignis (ok:false). Faengt direkte Anfragen ab, die die Browser-Sperre umgehen.
  if (def.bewerbung) {
    const aeLang = (fields.sprache === 'en' || fields.sprache === 'hu') ? fields.sprache : 'de';
    const ae = String(fields.arbeitserlaubnis || '').trim();
    if (ae === '') return respondErr(req, res, 400, AE_FEHLT_TEXT[aeLang]);
    if (ae === 'Nein oder unklar') return respondErr(req, res, 400, AE_SPERRE_TEXT[aeLang]);
  }

  // Anweisung 75: Rezept nur mit Foto ODER Text absendbar. Fehlen beide,
  // lehnt der Dienst ab (Backstop zur Browser-Pruefung); Code 'kein_foto_kein_text'.
  if (def.rezept) {
    const hatText = String(fields.rezept_text || '').trim() !== '';
    if (files.length === 0 && !hatText) {
      return respondErr(req, res, 400, 'kein_foto_kein_text');
    }
  }

  // Anweisung 53 (A7): Google-Ads-Klick-Kennung. Optionales Feld, hoechstens 200
  // Zeichen, nur Buchstaben, Ziffern, Unter- und Bindestrich. Alles andere still
  // verwerfen (kein Fehler). Reist mit der Anfrage mit (keine eigene Speicherung),
  // erscheint in der Benachrichtigung als letzte Zeile, nie in der Bestaetigung.
  {
    const raw = String(fields.gclid || '').trim();
    if (/^[A-Za-z0-9_-]{1,200}$/.test(raw)) {
      fields.gclid = raw;
    } else {
      delete fields.gclid;
    }
  }

  // --- Anweisung 63, Teil 2+4: Verdachtsfilter (nach ALTCHA und Validierung) ---
  // "Nur Links" in allen Freitextfeldern -> stille Ablehnung (keine Mail),
  // Erfolgsmeldung fuer den Absender, verdacht:true.
  if (spamfilter.nurLinks(def, fields)) {
    // Nachtrag 1 (93-N4): Anfrage als Datei ablegen.
    storeVerworfen(kennung, 'nur Links', fields, files);
    logSpam(kennung, 'nur Links');
    return respondOk(req, res, def, true);
  }
  const reasons = spamfilter.regelnFelder(kennung, def, fields);
  // V5: Haeufung je IP oder E-Mail in 60 Min (nicht fuer Download-Formulare).
  if (!spamfilter.DOWNLOAD_FORMULARE.includes(kennung)) {
    const em = String(fields.email || '').toLowerCase().trim();
    const emailCount = em ? hit(emailHits, em) : 0;
    if (ipCount > CFG.rateVerdacht || emailCount > CFG.rateVerdacht) reasons.push('V5 Häufung');
  }
  const verdacht = reasons.length > 0;
  if (verdacht) reasons.forEach((r) => logSpam(kennung, r));

  // --- Ablegen, dann senden (3.2 Punkt 12) ---
  let base;
  try {
    base = storeRequest(kennung, fields, files, verdacht);
  } catch (e) {
    errlog('store', e.message);
    return respondErr(req, res, 500, 'store_failed');
  }

  try {
    await deliver(def, kennung, fields, files, verdacht, reasons);
    log('ok', kennung, base, verdacht ? '(Verdacht)' : '');
  } catch (e) {
    // Anfrage ist gespeichert -> nicht verloren. Fehler muss auffallen (3.2 Punkt 13).
    errlog('mail send failed', kennung, base, e.message);
    const t2 = getTransport2();
    if (CFG.mail.failover && t2) {
      // Anweisung 91: vollstaendige Anfrage (mit Anhaengen und Eingangsbestaetigung)
      // ueber das zweite Postfach. Der Waechter auf dem Server meldet den Hauptfehler trotzdem.
      try {
        await deliver(def, kennung, fields, files, verdacht, reasons, {
          t: t2,
          from: CFG.mail.user2,
          to: CFG.mail.failover,
          prefix: '[Zustellfehler, über Ausweichweg] ',
          hinweis: `ACHTUNG: Der normale Versand ist fehlgeschlagen (${String(e.message).slice(0, 120)}).\n` +
            `Diese Anfrage kommt deshalb über den Ausweichweg. Ablage: ${kennung}/${base}\n\n`,
        });
        log('ok ausweichweg', kennung, base, verdacht ? '(Verdacht)' : '');
      } catch (e2) {
        errlog('failover notify failed', kennung, base, e2.message);
      }
    } else if (CFG.mail.failover) {
      try {
        await getTransport().sendMail({
          from: CFG.mail.from,
          to: CFG.mail.failover,
          subject: `[Avorix Formular] Zustellfehler ${kennung}`,
          text: `Mailversand fehlgeschlagen fuer ${kennung} (${base}).\nAnfrage liegt als Datei vor.\nFehler: ${e.message}`,
        });
      } catch (e2) {
        errlog('failover notify failed', e2.message);
      }
    }
    // Fuer den Nutzer trotzdem Erfolg: seine Anfrage ist sicher abgelegt.
    return respondOk(req, res, def, verdacht);
  }

  return respondOk(req, res, def, verdacht);
}

// ---------------------------------------------------------------------------
// Aufraeumen (3.2 Punkt 16): taeglich, mtime-basiert
// ---------------------------------------------------------------------------
function cleanup() {
  try {
    if (!fs.existsSync(CFG.dataDir)) return;
    const now = Date.now();
    for (const kennung of fs.readdirSync(CFG.dataDir)) {
      const dir = path.join(CFG.dataDir, kennung);
      if (!fs.statSync(dir).isDirectory()) continue;
      // Anweisung 93, Nachtrag 1 (93-N4): verworfene Anfragen nur 30 Tage.
      const days = kennung === 'bewerbung' ? CFG.retentionDaysBewerbung
        : kennung === 'verworfene' ? CFG.retentionDaysVerworfen
        : CFG.retentionDays;
      const maxAge = days * 24 * 60 * 60 * 1000;
      for (const name of fs.readdirSync(dir)) {
        const p = path.join(dir, name);
        try {
          if (now - fs.statSync(p).mtimeMs > maxAge) {
            fs.unlinkSync(p);
            log('cleanup removed', path.join(kennung, name));
          }
        } catch (_) {}
      }
    }
  } catch (e) {
    errlog('cleanup', e.message);
  }
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------
// Anweisung 63, Teil 1: alte Aufgaben/Zaehler aus dem Speicher werfen. Haeufig,
// damit die IP hoechstens 60 Min gehalten wird (Teil 5).
function pruneState() {
  const now = Date.now();
  for (const [sig, exp] of usedSolutions) if (exp < now) usedSolutions.delete(sig);
  pruneHits(ipHits);
  pruneHits(emailHits);
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && u.pathname === '/api/formular/health') {
    return sendJson(res, 200, { ok: true, service: 'avorix-form', forms: Object.keys(FORMS), altcha: !!CFG.altchaKey });
  }
  // Anweisung 63: signierte ALTCHA-Aufgabe ausgeben.
  if (req.method === 'GET' && u.pathname === '/api/altcha/challenge') {
    if (!CFG.altchaKey) return sendJson(res, 503, { error: 'altcha_not_configured' });
    // Anweisung 93, Teil 5 Zeile 4: maxNumber gesenkt, damit alte Handys unter 3 s bleiben.
    // Nachtrag 1: expiresSec/maxNumber ueber .env steuerbar (Schnelltest 93-N1, 93-N2).
    const ch = altcha.createChallenge(CFG.altchaKey, {
      maxNumber: CFG.altchaMaxNumber,
      expiresSec: CFG.altchaExpiresSec,
    });
    const body = JSON.stringify(ch);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    return res.end(body);
  }
  if (u.pathname !== '/api/formular') return respondErr(req, res, 404, 'not_found');
  if (req.method !== 'POST') return respondErr(req, res, 405, 'method_not_allowed');
  handleForm(req, res).catch((e) => {
    errlog('unhandled', e.stack || e.message);
    respondErr(req, res, 500, 'server_error');
  });
});

server.listen(CFG.port, CFG.host, () => {
  log(`avorix-form hört auf ${CFG.host}:${CFG.port}`);
  if (CFG.allowedOrigins.length === 0) log('WARNUNG: ALLOWED_ORIGINS leer – alle Ursprünge erlaubt (nur DEV!)');
  if (!CFG.mail.host) log('WARNUNG: SMTP_HOST leer – Mailversand wird fehlschlagen (nur DEV!)');
  if (!CFG.altchaKey) log('WARNUNG: ALTCHA_HMAC_KEY leer – ALTCHA-Prüfung ist AUS (nur DEV!)');
  cleanup();
  setInterval(cleanup, 24 * 60 * 60 * 1000);
  pruneState();
  setInterval(pruneState, 5 * 60 * 1000);
});

// Interne Exporte fuer Tests (Anweisung 94).
module.exports = { buildBody, subjectFor };
