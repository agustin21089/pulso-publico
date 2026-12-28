#!/usr/bin/env bash
# Ejecutar en Google Cloud Shell con la cuenta propietaria de PULSO.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
project=pulso-rosario-21089
umask 077
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
if command -v firebase >/dev/null; then
  cli=(firebase)
else
  cli=(npx --yes firebase-tools@16.0.1)
fi
fb() { "${cli[@]}" "$@" --non-interactive; }
if ! fb projects:list --json > "$tmp/projects"; then
  echo 'Falta autorizar Google en esta terminal. Ejecutá firebase login --no-localhost y luego repetí el comando de publicación. El código se usa solo en esta terminal.'
  exit 1
fi
if ! jq -e --arg id "$project" '.result | any(.projectId == $id)' "$tmp/projects" >/dev/null; then
  fb projects:create "$project" --display-name "PULSO Rosario"
fi
fb hosting:sites:list --project "$project" --json > "$tmp/sites"
targets=()
for site in pulsoar pulso-ar; do
  if jq -e --arg name "$site" '.result.sites | any(.name | endswith("/"+$name))' "$tmp/sites" >/dev/null; then
    code=$(curl -sSL --max-time 25 -o "$tmp/$site" -w '%{http_code}' "https://$site.web.app/")
    if [[ $code != 404 ]] && ! grep -q 'PULSO · Observatorio hidrológico' "$tmp/$site"; then
      echo "Se conserva $site porque no se pudo identificar su contenido."
      continue
    fi
  elif ! fb hosting:sites:create "$site" --project "$project"; then
    echo "No se pudo crear $site. Revisá el mensaje de Firebase."
    continue
  fi
  targets+=("hosting:$site")
done
if [[ ${#targets[@]} == 0 ]]; then echo 'No se pudo habilitar ninguna dirección.'; exit 1; fi
only=$(IFS=,; echo "${targets[*]}")
fb deploy --only "$only" --project "$project"
for target in "${targets[@]}"; do
  site=${target#hosting:}
  url="https://$site.web.app/"
  curl -fsSL --retry 3 --max-time 30 "$url" -o "$tmp/home"
  grep -q 'PULSO · Observatorio hidrológico' "$tmp/home"
  echo "PULSO publicado en $url"
done
[[ ${#targets[@]} == 2 ]] || { echo 'Queda pendiente una de las dos direcciones.'; exit 1; }
