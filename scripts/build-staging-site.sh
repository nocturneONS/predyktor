#!/usr/bin/env bash
# Składa testową kopię strony: bash scripts/build-staging-site.sh <predyktor-www> <katalog wynikowy>
# Podmienia adres API oraz projekt logowania na testowe i sprawdza, że nie został żaden produkcyjny.
set -euo pipefail
src="$1"; out="$2"
mkdir "$out"
(cd "$src" && tar --exclude=./.git --exclude=./.github --exclude=./tests --exclude=./staging --exclude=./_temporary-test-backup --exclude=./README.md --exclude=./.nojekyll -cf - .) | tar -xf - -C "$out"
prod_ref=aruivojpzsotaenoppti; prod_key=sb_publishable_Zhx_fahmjbsnlyHbQsCcrg_9BMeEDpq
staging_url="$(sed -n 's/^SUPABASE_URL = "\(.*\)"$/\1/p' wrangler.user-api.staging.toml)"
staging_key="$(sed -n 's/^SUPABASE_PUBLISHABLE_KEY = "\(.*\)"$/\1/p' wrangler.user-api.staging.toml)"
staging_ref="$(sed -E 's#https://([a-z]+)\.supabase\.co#\1#' <<< "$staging_url")"
[[ "$staging_ref" =~ ^[a-z]{20}$ ]] && test -n "$staging_key"
grep -rlE "predyktor-user-api\.|$prod_ref|$prod_key" "$out" --include='*.js' --include='*.html' | while read -r f; do
  sed -i -e "s#predyktor-user-api\.#predyktor-user-api-staging.#g" -e "s#$prod_ref#$staging_ref#g" -e "s#$prod_key#$staging_key#g" "$f"
done
if grep -rnE "predyktor-user-api\.|$prod_ref|$prod_key" "$out" | cut -c1-160 | grep .; then echo "::error::W testowej stronie został adres produkcyjny"; exit 1; fi
# Widoczny pasek, żeby nikt nie wziął tej strony za prawdziwą.
find "$out" -name index.html -exec sed -i 's#<body\([^>]*\)>#<body\1><div style="position:fixed;bottom:0;left:0;z-index:9999;background:\#b45309;color:\#fff;font:600 12px/1 system-ui;padding:6px 10px;border-radius:0 8px 0 0;pointer-events:none">STRONA TESTOWA: nie wysyłaj prawdziwych pieniędzy</div>#' {} +
printf '/*\n  X-Robots-Tag: noindex, nofollow\n  X-Content-Type-Options: nosniff\n  X-Frame-Options: DENY\n' > "$out/_headers"
