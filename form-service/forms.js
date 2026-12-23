// Formular-Definitionen fuer den Avorix-Formular-Dienst (Anweisung 45).
//
// Eine Kennung je Formular. Der Betreff wird HIER gesetzt, nie aus dem
// Formular uebernommen (Anweisung 45, 3.2 Punkt 2 + Abnahme Punkt 2).
//
// Feldlaengen nach 3.2 Punkt 3: Name 100, Betrieb 150, Freitext 5.000.
// Weitere Felder mit sinnvollen Obergrenzen.

const LEN = {
  name: 100,
  betrieb: 150,
  email: 254, // RFC-Obergrenze
  telefon: 40,
  ab_wann: 120,
  auswahl: 120,
  freitext: 5000,
};

// Feld-Definition: { name, required, max, header? }
// header:true -> Wert darf keine Zeilenumbrueche enthalten (3.2 Punkt 4),
//                weil er in eine Mail-Kopfzeile flieszen koennte.
function f(name, required, max, header = false) {
  return { name, required, max, header };
}

// Anweisung 60: feste Werte des Bewerbungsformulars.
// Anweisung 76: Rolle „Leitung" kommt dazu (nur ueber die Profil-Seite erreichbar).
const ROLLEN = { koch: 'Koch', service: 'Servicekraft', leitung: 'Leitung' };
// Anweisung 76: Wege-Auswahl der Profil-Seite (Mehrfachauswahl). Gesendete Werte
// immer deutsch; mehrere kommen als wiederholtes Feld und werden im Dienst
// geprueft und mit Komma verbunden.
const WEGE = ['Bei Avorix angestellt', 'Direkt im Betrieb, dauerhaft', 'Direkt im Betrieb, Saison'];
const ARBEITSZEIT = ['Vollzeit', 'Teilzeit', 'beides'];
const UMZUG = ['ja', 'nein', 'kommt auf die Stelle an'];
const UNTERKUNFT = ['ja', 'nein'];
const REGIONEN = [
  'Bodensee und Oberschwaben',
  'München und Oberbayern',
  'Stuttgart und Region',
  'Frankfurt und Rhein-Main',
  'Tirol',
  'Vorarlberg',
  'Egal, ich bin flexibel',
];
const ERFAHRUNG = ['1 bis 2 Jahre', '3 bis 5 Jahre', 'mehr als 5 Jahre'];
// Anweisung 66: Arbeitserlaubnis. Werte kommen IMMER auf Deutsch an (nur die
// Beschriftung im Formular ist uebersetzt). Fehlt das Feld (z. B. zwischen-
// gespeicherte Seite), wird nicht abgelehnt, sondern "keine Angabe" gezeigt.
const ARBEITSERLAUBNIS = [
  'EU, EWR oder Schweiz',
  'Aufenthaltstitel ohne Einschränkung',
  'Nein oder unklar',
];
// Anweisung 61: HU/EN-Bewerberseiten. Werte kommen IMMER auf Deutsch an,
// egal in welcher Sprache die Seite ist (nur die Beschriftung im Formular ist
// uebersetzt). Darum kommen die neuen Werte hier zu den erlaubten Optionen dazu.
const SPRACHEN = ['Englisch', 'Deutsch', 'Englisch und Deutsch', 'keine der beiden'];
const LAENDER = [
  'Polen', 'Rumänien', 'Slowakei', 'Tschechien', 'Kroatien', 'Ungarn',
  'Slowenien', 'Bulgarien', 'anderes EU-Land', 'anderes Land',
  // Auf der ungarischen Seite gibt es kein Feld `land`; der Dienst setzt diesen Wert.
  'Ungarn (ungarische Seite)',
];
// Die HU/EN-Seiten bieten eine groebere Regionswahl; die Zusatzwerte zusaetzlich erlaubt.
// Anweisung 71: DE-Formular bekommt "Anderswo in Deutschland/Österreich"; EN/HU-Wert
// fuer Oesterreich ist jetzt schlicht "Österreich". Der alte Wert
// "Österreich (Tirol, Vorarlberg)" bleibt erlaubt (zwischengespeicherte Seiten).
const REGIONEN_BEWERBUNG = [...REGIONEN, 'Anderswo in Deutschland', 'Anderswo in Österreich', 'Österreich', 'Österreich (Tirol, Vorarlberg)', 'Deutschland'];
const SPRACHE_SEITE = ['de', 'hu', 'en'];
// WhatsApp-Nummer fuer Bestaetigung und Seite (international, nur Ziffern).
const WHATSAPP = '4915754123492';

// Anweisung 94, Teil 2+3: freiwillige Frage „Wie sind Sie auf Avorix aufmerksam
// geworden?“ (Feld `herkunft`) und verstecktes Feld `seite` (fest im HTML der Seite)
// in den Personalformularen. Feldwerte in beiden Sprachen dieselben.
const HERKUNFT_WERTE = ['google-anzeige', 'google-suche', 'ki', 'empfehlung', 'social', 'kunde', 'anderes'];
// Anzeige in der Benachrichtigung: deutscher Klartext aus der Tabelle in Teil 2,
// auch bei en-staff. Leere Auswahl -> „keine Angabe“ (setzt server.js).
const HERKUNFT_LABELS = {
  'google-anzeige': 'Google-Anzeige',
  'google-suche': 'Google-Suche',
  'ki': 'KI-Assistent, z. B. ChatGPT',
  'empfehlung': 'Empfehlung',
  'social': 'LinkedIn, Instagram oder Facebook',
  'kunde': 'Wir sind schon Kunde bei Avorix',
  'anderes': 'Anderes',
};
// Seitenpfade, die das Feld `seite` annehmen darf (Teil 3); fehlt es -> „unbekannt“.
const SEITEN_WERTE = [
  '/personal/', '/personal/koch-mieten/', '/en/staff/',
  '/personal/muenchen/', '/personal/stuttgart/', '/personal/frankfurt/',
  '/personal/bodensee/', '/personal/tirol/', '/personal/vorarlberg/',
];

const FORMS = {
  kontakt: {
    lang: 'de',
    subject: 'Demo-Anfrage über avorix.de',
    fields: [
      f('name', true, LEN.name, true),
      f('email', true, LEN.email, true),
      f('message', true, LEN.freitext),
    ],
    ack: true,
  },
  personal: {
    lang: 'de',
    subject: 'Personal-Anfrage',
    fields: [
      f('betrieb', true, LEN.betrieb, true),
      f('name', true, LEN.name, true),
      f('telefon', true, LEN.telefon, true),
      f('email', false, LEN.email, true),
      f('ab_wann', true, LEN.ab_wann, true),
      // Anweisung 77: freiwilliges Feld „Fuer wie lange?", direkt unter „Ab wann".
      f('dauer', false, LEN.auswahl, true),
      f('hinweis', false, LEN.freitext),
      // Anweisung 94, Teil 3: zwei neue freiwillige Felder (nie Pflicht).
      f('herkunft', false, LEN.auswahl, true),
      f('seite', false, 100, true),
    ],
    ack: true,
    herkunftSeite: true,
  },
  pilot: {
    lang: 'de',
    subject: 'Pilot-Anfrage über avorix.de',
    fields: [
      f('name', true, LEN.name, true),
      f('betrieb', true, LEN.betrieb, true),
      f('email', true, LEN.email, true),
      f('telefon', false, LEN.telefon, true),
      f('kuechenteam', false, LEN.auswahl, true),
      f('kuechenproblem', false, LEN.freitext),
    ],
    ack: true,
  },
  'en-contact': {
    lang: 'en',
    subject: 'Demo request via avorix.de',
    fields: [
      f('name', true, LEN.name, true),
      f('email', true, LEN.email, true),
      f('message', true, LEN.freitext),
    ],
    ack: true,
  },
  'en-staff': {
    lang: 'en',
    subject: 'Staff enquiry via avorix.de',
    fields: [
      f('betrieb', true, LEN.betrieb, true),
      f('name', true, LEN.name, true),
      f('telefon', true, LEN.telefon, true),
      f('email', false, LEN.email, true),
      f('ab_wann', true, LEN.ab_wann, true),
      f('hinweis', false, LEN.freitext),
      // Anweisung 94, Teil 3: zwei neue freiwillige Felder (nie Pflicht).
      f('herkunft', false, LEN.auswahl, true),
      f('seite', false, 100, true),
    ],
    ack: true,
    herkunftSeite: true,
  },
  'en-pilot': {
    lang: 'en',
    subject: 'Pilot enquiry via avorix.de',
    fields: [
      f('name', true, LEN.name, true),
      f('betrieb', true, LEN.betrieb, true),
      f('email', true, LEN.email, true),
      f('telefon', false, LEN.telefon, true),
      f('kuechenteam', false, LEN.auswahl, true),
      f('kuechenproblem', false, LEN.freitext),
    ],
    ack: true,
  },
  // Anweisung 75: Rezept fuer die App-Demo. Upload (Foto/PDF) ODER Freitext,
  // mindestens eines (Pruefung im Handler). Betreff + Eingangsbestaetigung
  // kommen aus eigenen Funktionen in server.js (def.rezept). Geht an info@.
  rezept: {
    lang: 'de',
    subject: 'Rezept für App-Demo',
    fields: [
      f('name', true, LEN.name, true),
      f('email', true, LEN.email, true),
      f('betrieb', false, LEN.betrieb, true),
      f('rezept_text', false, LEN.freitext),
    ],
    ack: true,
    attachments: true,
    rezept: true,
  },
  'en-rezept': {
    lang: 'en',
    subject: 'Recipe for app demo',
    fields: [
      f('name', true, LEN.name, true),
      f('email', true, LEN.email, true),
      f('betrieb', false, LEN.betrieb, true),
      f('rezept_text', false, LEN.freitext),
    ],
    ack: true,
    attachments: true,
    rezept: true,
  },
  // Anweisung 92: Terminanfrage fuer die App-Demo (ersetzt Calendly). Geht an info@.
  // `zeit` ist freiwillig; fremde oder leere Werte speichert der Dienst als `egal`.
  // Betreff und Bestaetigung kommen aus eigenen Funktionen in server.js (def.termin).
  termin: {
    lang: 'de',
    subject: 'Terminanfrage App-Demo',
    fields: [
      f('name', true, LEN.name, true),
      f('email', true, LEN.email, true),
      f('betrieb', false, LEN.betrieb, true),
      f('zeit', false, LEN.auswahl, true),
    ],
    ack: true,
    termin: true,
  },
  'en-termin': {
    lang: 'en',
    subject: 'Terminanfrage App-Demo (Englisch)',
    fields: [
      f('name', true, LEN.name, true),
      f('email', true, LEN.email, true),
      f('betrieb', false, LEN.betrieb, true),
      f('zeit', false, LEN.auswahl, true),
    ],
    ack: true,
    termin: true,
  },
  // Sonderfall Leitfaden (Anweisung 45, 2.1):
  // - Redirect-Antwort bei Nicht-JS-Absendung auf die Download-Seite MIT Schraegstrich.
  // - verstecktes Feld `source` wandert in die Mail.
  // - eigenes, nicht vorausgewaehltes Werbe-Haekchen `newsletter` (Zustand in die Mail).
  //   Der Download haengt NICHT vom Haekchen ab.
  leitfaden: {
    lang: 'de',
    subject: 'Lead-Magnet: Leitfaden-Download',
    fields: [
      f('name', true, LEN.name, true),
      f('email', true, LEN.email, true),
      f('betrieb', false, LEN.betrieb, true),
      f('source', false, LEN.auswahl, true),
      // Werbe-Einwilligung: Checkbox. Wert (an/aus) wird dokumentiert.
      f('newsletter', false, 10, true),
    ],
    ack: true,
    // Redirect-Ziel relativ zu SITE_BASE (mit Schraegstrich, 2.1 Warnung).
    redirect: '/leitfaden/?download=1',
  },
  // Vorlagen-Downloads (Anweisung 51/3, B6). Gleiche Mechanik wie Leitfaden:
  // eigenes, nicht vorausgewaehltes Werbe-Haekchen; Download haengt NICHT davon ab.
  'vorlage-inventur': {
    lang: 'de',
    subject: 'Vorlage-Download: Inventurliste',
    fields: [
      f('name', true, LEN.name, true),
      f('email', true, LEN.email, true),
      f('betrieb', false, LEN.betrieb, true),
      f('source', false, LEN.auswahl, true),
      f('newsletter', false, 10, true),
    ],
    ack: true,
    redirect: '/wissen/inventur-gastronomie/?download=1',
  },
  'vorlage-kalkulation': {
    lang: 'de',
    subject: 'Vorlage-Download: Rezeptkalkulation',
    fields: [
      f('name', true, LEN.name, true),
      f('email', true, LEN.email, true),
      f('betrieb', false, LEN.betrieb, true),
      f('source', false, LEN.auswahl, true),
      f('newsletter', false, 10, true),
    ],
    ack: true,
    redirect: '/wissen/kalkulation-gastronomie/?download=1',
  },
  // Bewerbungsformular (Anweisung 60). Kein Upload, kein Lebenslauf.
  // Betreff, Mailtext und Eingangsbestaetigung kommen aus eigenen Funktionen
  // in server.js (subjectFn/ackFn), weil Rolle und Region in den Betreff
  // gehoeren und die Bestaetigung duzt. Auswahlfelder nur mit festen Werten
  // (options), damit nichts Fremdes in den Betreff gelangt.
  bewerbung: {
    lang: 'de',
    subject: 'Bewerbung über avorix.de',
    // Reihenfolge = Reihenfolge in der Benachrichtigung. Anweisung 61: `sprache`
    // und `land` stehen gleich unter der Telefonnummer. `sprachen`/`land` sind
    // serverseitig nur bedingt Pflicht (abhaengig von der Seitensprache, siehe
    // server.js), darum hier required:false mit fester Options-Liste.
    // Anweisung 76: Die Reihenfolge ist die der Benachrichtigung. Nach Telefon,
    // Sprache und Land kommt die Freigabe mit Zeitpunkt und Fassung, dann der
    // Wuensche-Block, dann die uebrigen Bewerbungsfelder; gehaltswunsch steht
    // ganz unten mit „(nur intern)". Auf den vier bestehenden Bewerbungsseiten
    // bleiben alle Profil-Felder leer und werden in buildBody uebersprungen, die
    // Benachrichtigung dort sieht also aus wie bisher.
    fields: [
      f('telefon', true, LEN.telefon, true),
      { ...f('sprache', false, LEN.auswahl, true), options: SPRACHE_SEITE },
      { ...f('land', false, LEN.auswahl, true), options: LAENDER },
      // Anweisung 76: Freigabe fuer Betriebe (ja/nein). Der Dienst setzt den Wert.
      { ...f('profil_freigabe', false, 10, true), options: ['ja', 'nein'] },
      // Anweisung 76: Wuensche-Block (alle freiwillig). wege ist Mehrfachauswahl
      // und wird vor der Pruefung aus den wiederholten Feldern zusammengesetzt,
      // darum hier ohne options (Pruefung der Einzelwerte im Handler).
      f('wege', false, 200, true),
      f('verfuegbar_ab', false, LEN.ab_wann, true),
      { ...f('arbeitszeit', false, LEN.auswahl, true), options: ARBEITSZEIT },
      { ...f('umzug', false, LEN.auswahl, true), options: UMZUG },
      { ...f('unterkunft', false, LEN.auswahl, true), options: UNTERKUNFT },
      // Anweisung 66: nicht Pflicht im Dienst (fehlt -> keine Angabe, siehe
      // buildBody); nur feste Werte zugelassen.
      { ...f('arbeitserlaubnis', false, LEN.auswahl, true), options: ARBEITSERLAUBNIS },
      f('name', true, LEN.name, true),
      f('email', false, LEN.email, true),
      { ...f('rolle', true, LEN.auswahl, true), options: Object.keys(ROLLEN) },
      { ...f('region', true, LEN.auswahl, true), options: REGIONEN_BEWERBUNG },
      { ...f('erfahrung', true, LEN.auswahl, true), options: ERFAHRUNG },
      { ...f('sprachen', false, LEN.auswahl, true), options: SPRACHEN },
      f('nachricht', false, LEN.freitext),
      { ...f('quelle', false, LEN.auswahl, true), options: ['jobs', 'lp-koch', 'lp-hu', 'lp-en', 'profil', 'profil-en', 'profil-hu'] },
      // Anweisung 76: Gehaltswunsch – Freitext, „nur intern", ganz unten.
      f('gehaltswunsch', false, 120, true),
    ],
    ack: true, // nur wenn E-Mail angegeben (deliver prueft replyTo)
    bewerbung: true,
    toBewerbung: true, // an bewerbung@ statt info@ (falls MAIL_TO_BEWERBUNG gesetzt)
  },
};

module.exports = { FORMS, LEN, ROLLEN, WHATSAPP, WEGE, HERKUNFT_WERTE, HERKUNFT_LABELS, SEITEN_WERTE };
