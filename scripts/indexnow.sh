#!/usr/bin/env bash
# Anweisung 95, Teil 6: IndexNow-Meldung nach jedem erfolgreichen Deploy.
# Aufruf: scripts/indexnow.sh <ALT-Commit> <NEU-Commit>
# - geaenderte Seitendateien (src/pages/...) -> deren URLs
# - Aenderung ausserhalb von src/pages (Komponenten/Layouts/config) -> alle Sitemap-URLs
# - erster Lauf (Marker fehlt) -> einmal alle Sitemap-URLs
# Antwort 200/202 = angenommen. Fehler brechen den Deploy NICHT ab (nur Log).
# Kein node noetig (Host hat keins): JSON-Payload per Shell.
set -u
REPO="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO"
ALT="${1:-}"
NEU="${2:-}"
LOG=/var/log/avorix-deploy.log
MARKER=/root/.indexnow-erster-lauf
KEY="$(sed -n 's/^INDEXNOW_KEY=//p' scripts/indexnow-key.txt 2>/dev/null)"
[ -n "$KEY" ] || { echo "[$(date '+%Y-%m-%d %H:%M:%S')] IndexNow: kein Schluessel (scripts/indexnow-key.txt fehlt) - uebersprungen." >> "$LOG"; exit 0; }

SITEMAP=/tmp/indexnow-sitemap.xml
# immer die Sitemap des LIVE-Containers nehmen; repo-dist kann veraltet sein (anderes Projekt)
docker exec avorix-website cat /usr/share/nginx/html/sitemap-0.xml > "$SITEMAP" 2>/dev/null || true
if [ ! -s "$SITEMAP" ] || ! grep -q "avorix.de" "$SITEMAP"; then
  [ -f dist/sitemap-0.xml ] && grep -q "avorix.de" dist/sitemap-0.xml && cp dist/sitemap-0.xml "$SITEMAP"
fi
if [ ! -s "$SITEMAP" ]; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] IndexNow: keine Sitemap gefunden - uebersprungen." >> "$LOG"
  exit 0
fi

URLS=()
if [ ! -f "$MARKER" ]; then
  while IFS= read -r u; do URLS+=("$u"); done < <(grep -o '<loc>[^<]*</loc>' "$SITEMAP" | sed 's/<[^>]*>//g')
  touch "$MARKER"
elif [ -n "$ALT" ] && [ -n "$NEU" ] && git rev-parse -q --verify "$ALT" >/dev/null && git rev-parse -q --verify "$NEU" >/dev/null; then
  AUSSERHALB=$(git diff --name-only "$ALT" "$NEU" -- src astro.config.mjs public package.json 2>/dev/null | grep -v '^src/pages/' | head -1)
  if [ -n "$AUSSERHALB" ]; then
    while IFS= read -r u; do URLS+=("$u"); done < <(grep -o '<loc>[^<]*</loc>' "$SITEMAP" | sed 's/<[^>]*>//g')
  else
    for f in $(git diff --name-only "$ALT" "$NEU" -- src/pages 2>/dev/null); do
      p="${f#src/pages/}"
      p="${p%.astro}"
      if [ "$p" = "index" ]; then URLS+=("https://avorix.de/")
      else URLS+=("https://avorix.de/$p/"); fi
    done
  fi
fi

# nur Sitemap-URLs melden (nie /personal/koch-mieten/, /jobs/koch/ etc.)
FILTERED=()
for u in "${URLS[@]:-}"; do
  [ -n "$u" ] || continue
  grep -q "<loc>$u</loc>" "$SITEMAP" 2>/dev/null && FILTERED+=("$u")
done
if [ ${#FILTERED[@]} -eq 0 ]; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] IndexNow: keine neuen/geaenderten Sitemap-URLs." >> "$LOG"
  exit 0
fi

# JSON-Payload ohne node
LIST=""
for u in "${FILTERED[@]}"; do LIST+="\"$u\","; done
LIST="${LIST%,}"
PAYLOAD="{\"host\":\"avorix.de\",\"key\":\"$KEY\",\"keyLocation\":\"https://avorix.de/$KEY.txt\",\"urlList\":[$LIST]}"

CODE=$(curl -s -o /tmp/indexnow-antwort.txt -w "%{http_code}" -X POST https://api.indexnow.org/indexnow \
  -H "Content-Type: application/json; charset=utf-8" -d "$PAYLOAD")
echo "[$(date '+%Y-%m-%d %H:%M:%S')] IndexNow: ${#FILTERED[@]} URL(s) gemeldet, HTTP $CODE $(head -c 120 /tmp/indexnow-antwort.txt 2>/dev/null)" >> "$LOG"
exit 0
