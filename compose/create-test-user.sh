#!/usr/bin/env bash
# Creates a verified user in the dev realm, for testing before sign-up exists.
# Usage: ./create-test-user.sh <username> <email>   (username: at least 3 characters)
# The password comes from $TEST_USER_PASSWORD or a prompt; it is never stored.
# Admin credentials come from the environment or from compose/.env.
set -euo pipefail

cd "$(dirname "$0")"
[ $# -eq 2 ] || { echo "Usage: $0 <username> <email>" >&2; exit 2; }
username=$1
email=$2

if [ -z "${TEST_USER_PASSWORD:-}" ]; then
  [ -t 0 ] || { echo "Set TEST_USER_PASSWORD or run from a terminal" >&2; exit 1; }
  read -r -s -p "Password for $username: " TEST_USER_PASSWORD
  echo
fi
[ -n "$TEST_USER_PASSWORD" ] || { echo "The password must not be empty" >&2; exit 1; }

if [ -z "${KEYCLOAK_ADMIN_PASSWORD:-}" ] && [ -f .env ]; then
  set -a && . ./.env && set +a
fi
base=http://keycloak.localhost:8180

token=$(jq -n --arg u "${KEYCLOAK_ADMIN_USER:-admin}" --arg p "${KEYCLOAK_ADMIN_PASSWORD:?Set KEYCLOAK_ADMIN_PASSWORD or create compose/.env}" \
  '"client_id=admin-cli&grant_type=password&username=\($u|@uri)&password=\($p|@uri)"' -r |
  curl -sf "$base/realms/master/protocol/openid-connect/token" -d @- | jq -r .access_token)

jq -n --arg u "$username" --arg e "$email" --arg p "$TEST_USER_PASSWORD" \
  '{username: $u, email: $e, firstName: "Test", lastName: "User", enabled: true, emailVerified: true,
    credentials: [{type: "password", value: $p, temporary: false}]}' |
  curl -sS --fail-with-body -X POST "$base/admin/realms/pixora/users" -H "Authorization: Bearer $token" \
    -H 'Content-Type: application/json' -d @-
echo "Created $username <$email> in realm pixora"
