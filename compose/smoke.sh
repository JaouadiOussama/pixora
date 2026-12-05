#!/usr/bin/env bash
# Starts the dev stack from a clean state with throwaway secrets, checks that the
# `pixora` realm was imported as written in keycloak/pixora-realm.json, then removes
# everything. Pass --keep to leave the stack running. Stop the dev stack first:
# both use the same ports.
set -euo pipefail

cd "$(dirname "$0")"
keep=false
[ "${1:-}" = "--keep" ] && keep=true

project=pixora-smoke
issuer=http://keycloak.localhost:8180/realms/pixora
admin=http://keycloak.localhost:8180/admin/realms/pixora
envfile=$(mktemp)
failures=0

secret() { openssl rand -hex 16; }
cat >"$envfile" <<ENV
POSTGRES_ADMIN_USER=pixora
POSTGRES_ADMIN_PASSWORD=$(secret)
KEYCLOAK_DB_PASSWORD=$(secret)
REDIS_PASSWORD=$(secret)
KEYCLOAK_ADMIN_USER=admin
KEYCLOAK_ADMIN_PASSWORD=$(secret)
PIXORA_BFF_SECRET=$(secret)
ENV
set -a && . "$envfile" && set +a

compose() { docker compose -p "$project" --env-file "$envfile" "$@"; }
cleanup() {
  [ $? -eq 0 ] || compose logs --tail 30 keycloak 2>&1 || true
  if $keep; then echo "Stack left running (project $project, env file $envfile)"; return; fi
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  rm -f "$envfile"
}
trap cleanup EXIT

check() { # name, then a command whose success means the check passed
  local name=$1
  shift
  if "$@" >/dev/null 2>&1; then echo "ok    $name"; else echo "FAIL  $name"; failures=$((failures + 1)); fi
}
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
api() { curl -sf -H "Authorization: Bearer $token" "$@"; }
create_user() { # username, email -> HTTP status
  status -X POST "$admin/users" -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
    -d "{\"username\":\"$1\",\"email\":\"$2\",\"enabled\":true}"
}

compose down -v --remove-orphans >/dev/null 2>&1 || true
check "compose config is valid" compose config -q
compose up -d --wait

token=$(curl -sf "http://keycloak.localhost:8180/realms/master/protocol/openid-connect/token" \
  -d client_id=admin-cli -d grant_type=password -d username="$KEYCLOAK_ADMIN_USER" \
  -d password="$KEYCLOAK_ADMIN_PASSWORD" | jq -r .access_token)

# shouldImportRealmPixoraOnStartup: same issuer from the host and from the Compose network
check "issuer is $issuer (host)" test "$(curl -sf "$issuer/.well-known/openid-configuration" | jq -r .issuer)" = "$issuer"
check "issuer is $issuer (container)" test \
  "$(docker run --rm --network "${project}_default" postgres:18.7-alpine wget -qO- "$issuer/.well-known/openid-configuration" | jq -r .issuer)" = "$issuer"

realm=$(api "$admin")
realm_is() { test "$(jq -r ".$1" <<<"$realm")" = "$2"; }
check "email login allowed (AC2)" realm_is loginWithEmailAllowed true
check "duplicate emails not allowed (AC2)" realm_is duplicateEmailsAllowed false
check "SSO idle timeout is 30 minutes (AC8)" realm_is ssoSessionIdleTimeout 1800
check "brute-force protection is on (temporary lockout)" test \
  "$(jq -c '[.bruteForceProtected, .permanentLockout]' <<<"$realm")" = '[true,false]'
check "registration is off" realm_is registrationAllowed false
check "forgot password is off" realm_is resetPasswordAllowed false

check "second user with the same email is rejected (AC2)" test \
  "$(create_user sara.k sara@example.com)$(create_user other sara@example.com)" = "201409"
check "username Sara.K is the user sara.k (AC3)" test \
  "$(api "$admin/users?username=Sara.K&exact=true" | jq -r '.[0].username')" = "sara.k"
check "username Sara.K cannot be created again (AC3)" test "$(create_user Sara.K other@example.com)" = "409"

user_id=$(api "$admin/users?username=sara.k&exact=true" | jq -r '.[0].id')
check "new users get the realm role user" test \
  "$(api "$admin/users/$user_id/role-mappings/realm/composite" | jq '[.[].name] | index("user")')" != "null"

client=$(api "$admin/clients?clientId=pixora-bff" | jq '.[0]')
client_is() { test "$(jq -c "$1" <<<"$client")" = "$2"; }
check "pixora-bff is confidential" client_is .publicClient false
check "pixora-bff uses the authorization code flow only" client_is \
  '[.standardFlowEnabled, .implicitFlowEnabled, .directAccessGrantsEnabled, .serviceAccountsEnabled]' '[true,false,false,false]'
check "pixora-bff requires PKCE S256" client_is '.attributes["pkce.code.challenge.method"]' '"S256"'
check "pixora-bff has the exact gateway redirect URI" client_is .redirectUris '["http://localhost:8081/login/oauth2/code/keycloak"]'
check "pixora-bff adds the pixora-api audience" client_is \
  '[.protocolMappers[] | select(.protocolMapper == "oidc-audience-mapper") | .config["included.custom.audience"]]' '["pixora-api"]'
client_id=$(jq -r .id <<<"$client")
# Keycloak adds offline_access to the default role on import whatever the file says, so the
# client must not be able to ask for offline tokens (they ignore the 30-minute idle timeout, AC8).
no_offline_scope() { ! { api "$admin/clients/$client_id/default-client-scopes"; api "$admin/clients/$client_id/optional-client-scopes"; } | grep -q offline_access; }
check "pixora-bff cannot request offline_access" no_offline_scope
check "pixora-bff secret comes from PIXORA_BFF_SECRET" test \
  "$(api "$admin/clients/$client_id/client-secret" | jq -r .value)" = "$PIXORA_BFF_SECRET"
check "the realm file holds no literal secret" grep -q '"secret": "\${PIXORA_BFF_SECRET}"' ../keycloak/pixora-realm.json

check "create-test-user.sh refuses to run without a password" test \
  "$(env -u TEST_USER_PASSWORD ./create-test-user.sh qa-user qa@example.com </dev/null >/dev/null 2>&1; echo $?)" != 0

check "create-test-user.sh creates a verified user" test \
  "$(TEST_USER_PASSWORD=$(secret) ./create-test-user.sh qa-user qa@example.com >/dev/null &&
    api "$admin/users?username=qa-user&exact=true" | jq -c '[.[0].email, .[0].emailVerified]')" = '["qa@example.com",true]'

if [ "$failures" -gt 0 ]; then echo "$failures check(s) failed"; exit 1; fi
echo "All checks passed"
