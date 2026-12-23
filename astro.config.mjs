import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";
import sitemap from "@astrojs/sitemap";
import compress from "astro-compress";
import { mkdirSync, readdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SITE = "https://avorix.de";

// Slot-Tabellen aus Anweisung 05, Abschnitt 3 — Seite → Bilddateien
// /pilotprogramm bewusst ausgelassen (§3.6: keine Bilder)
const PAGE_IMAGES = {
  [`${SITE}/`]: [
    "leerer-pass-morgens.jpg",
    "waage-zutaten.jpg",
    "app-kochmodus-schritt1.png",
    "app-rezept-detail-portionsrechner.png",
    "app-rezepte-liste.png",
  ],
  [`${SITE}/system/`]: [
    "bon-leiste.jpg",
    "schulung-von-hinten.jpg",
  ],
  [`${SITE}/koch-app/`]: [
    "app-kochmodus-schritt1.png",
    "app-kochmodus-schritt2-haccp.png",
    "app-rezept-detail-portionsrechner.png",
    "app-rezepte-liste.png",
    "app-dashboard.png",
    "app-menuplaner-woche.png",
    "app-einkaufsliste.png",
  ],
  [`${SITE}/schulung/`]: [
    "schulung-von-hinten.jpg",
    "anrichten-haende.jpg",
  ],
  [`${SITE}/personal/`]: [
    "dampf-topf.jpg",
  ],
  [`${SITE}/ueber-uns/`]: [
    "vakuumbeutel-kuehlhaus.jpg",
    "koch-von-hinten-pass.jpg",
  ],
  [`${SITE}/fuer-hotels/`]: [
    "hotel-speisesaal.jpg",
    "teller-stapel-reihe.jpg",
  ],
  [`${SITE}/fuer-restaurants/`]: [
    "speiselokal-gastraum.jpg",
    "steak-nahaufnahme.jpg",
  ],
  [`${SITE}/fuer-sporthotels/`]: [
    "sporthotel-speisesaal.jpg",
  ],
};

// Anweisung 95, Teil 6: lastmod je Seite = Tag der letzten inhaltlichen Änderung.
// Wissen-Artikel und /leitfaden/ laut Tabelle (Livegang Teil 3 = 2026-12-17),
// /wissen/ = jüngster Artikel, /betriebsgastronomie/ = Teil 2 (2026-12-17),
// alle übrigen Seiten = letztes Commit an der eigenen Seitendatei vor Anweisung 95.
// Teil 1, 4 und 5 (Jahreszahl, Inventur-Titel, Schrägstriche) ändern kein Datum.
const LASTMOD = {
  "/": "2026-12-02",
  "/betriebsgastronomie/": "2026-12-23",
  "/datenschutz/": "2026-11-03",
  "/en/": "2026-12-02",
  "/en/about/": "2026-11-03",
  "/en/contact/": "2026-12-16",
  "/en/cook-app/": "2026-11-03",
  "/en/jobs/cook/": "2026-11-03",
  "/en/legal-notice/": "2026-11-03",
  "/en/pilot-program/": "2026-12-16",
  "/en/privacy/": "2026-11-03",
  "/en/staff/": "2026-12-23",
  "/en/system/": "2026-11-03",
  "/en/training/": "2026-11-03",
  "/fb-beratung/": "2026-11-03",
  "/fuer-catering/": "2026-12-02",
  "/fuer-hotels/": "2026-11-03",
  "/fuer-restaurants/": "2026-11-03",
  "/fuer-sporthotels/": "2026-11-03",
  "/hu/szakacs-allas/": "2026-11-03",
  "/impressum/": "2026-11-03",
  "/jobs/": "2026-11-03",
  "/koch-app/": "2026-11-03",
  "/kontakt/": "2026-12-16",
  "/leitfaden/": "2026-11-03",
  "/personal/": "2026-12-23",
  "/personal/bodensee/": "2026-12-23",
  "/personal/frankfurt/": "2026-12-23",
  "/personal/muenchen/": "2026-12-23",
  "/personal/service/": "2026-11-03",
  "/personal/stuttgart/": "2026-12-23",
  "/personal/tirol/": "2026-12-23",
  "/personal/vorarlberg/": "2026-12-23",
  "/pilotprogramm/": "2026-12-16",
  "/schulung/": "2026-11-03",
  "/system/": "2026-11-03",
  "/ueber-uns/": "2026-11-03",
  "/wissen/": "2026-12-23",
  "/wissen/arbeitnehmerueberlassung-gastronomie/": "2026-12-23",
  "/wissen/cook-and-chill-hotelkueche/": "2026-09-14",
  "/wissen/fachkraeftemangel-kueche/": "2026-11-03",
  "/wissen/inventur-gastronomie/": "2026-09-14",
  "/wissen/kalkulation-gastronomie/": "2026-08-25",
  "/wissen/koch-kurzfristig-gesucht/": "2026-10-05",
  "/wissen/kueche-outsourcen/": "2026-11-03",
  "/wissen/kuechenchef-kuendigt-notfallplan/": "2026-08-25",
  "/wissen/menueplan-einkaufsliste/": "2026-09-14",
  "/wissen/mietkoch-kosten/": "2026-12-23",
  "/wissen/mietkoch-scheinselbstaendigkeit/": "2026-08-25",
  "/wissen/personalbedarf-kueche/": "2026-11-03",
  "/wissen/rezepte-standardisieren/": "2026-09-14",
  "/wissen/servicekraefte-pro-gast/": "2026-10-05",
  "/wissen/wareneinsatz-berechnen/": "2026-09-14",
};

// Kopiert Originalbilder nach dist/bilder/ für build-stabile, crawlbare Sitemap-URLs.
// Astro-Pipeline erzeugt hash-basierte Namen in _astro/ — diese Kopien bleiben stabil.
const copyBilderToDist = {
  name: "copy-bilder-to-dist",
  hooks: {
    "astro:build:done": async ({ dir }) => {
      const srcBilder = fileURLToPath(new URL("src/assets/bilder/", import.meta.url));
      const dstBilder = fileURLToPath(new URL("bilder/", dir));
      mkdirSync(dstBilder, { recursive: true });
      for (const file of readdirSync(srcBilder)) {
        copyFileSync(join(srcBilder, file), join(dstBilder, file));
      }
    },
  },
};

export default defineConfig({
  site: SITE,
  integrations: [
    sitemap({
      // Anweisung 60: /jobs/koch/ ist nur Anzeigenziel (noindex), nicht in die Sitemap.
      // Anweisung 76: die drei Bewerberprofil-Seiten ebenso (noindex, nur Anzeigen/Links).
      filter: (page) =>
        !page.includes("/produkt") &&
        !page.includes("/404") &&
        !page.includes("/jobs/koch/") &&
        !page.includes("/jobs/profil/") &&
        !page.includes("/en/jobs/profile/") &&
        !page.includes("/hu/profil/") &&
        !page.includes("/hu/adatvedelem-bemutatas/") &&
        // Anweisung 86: Anzeigen-Zielseite (noindex), nicht in die Sitemap.
        !page.includes("/personal/koch-mieten/"),
      serialize(item) {
        const images = PAGE_IMAGES[item.url];
        if (images) {
          item.img = images.map((filename) => ({
            url: `${SITE}/bilder/${filename}`,
          }));
        }
        // Anweisung 95, Teil 6: lastmod nur, wenn inhaltlich geändert (nie Deploy-Datum).
        const lastmod = LASTMOD[new URL(item.url).pathname];
        if (lastmod) item.lastmod = lastmod;
        return item;
      },
    }),
    copyBilderToDist,
    // Dauerschutz (Anweisung 38, Teil C): entfernt HTML-Kommentare aus dem
    // ausgelieferten Markup. Bewusst KEINE CSS/JS/Bild/SVG-Kompression — Bilder
    // laufen ueber die Astro-Pipeline bzw. copyBilderToDist, und JS/CSS-Minify
    // koennte Inline-Skripte/JSON-LD anfassen. Reiner Kommentar-Entferner.
    compress({
      CSS: false,
      Image: false,
      JavaScript: false,
      SVG: false,
      HTML: {
        "html-minifier-terser": {
          // Nur Kommentare entfernen. Alle uebrigen (aggressiven) Transforms
          // ausdruecklich AUS, damit sich das ausgelieferte Markup sonst nicht
          // aendert (keine entfernten Attribut-Quotes, kein Whitespace-Collapse).
          removeComments: true,
          collapseWhitespace: false,
          removeAttributeQuotes: false,
          collapseBooleanAttributes: false,
          removeRedundantAttributes: false,
          removeEmptyAttributes: false,
          minifyCSS: false,
          minifyJS: false,
          sortAttributes: false,
          sortClassName: false,
          caseSensitive: true,
        },
      },
    }),
  ],
  i18n: {
    locales: ["de", "en"],
    defaultLocale: "de",
    routing: {
      prefixDefaultLocale: false,
    },
  },
  vite: {
    plugins: [tailwindcss()],
  },
});
