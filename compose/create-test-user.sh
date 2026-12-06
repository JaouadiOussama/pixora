#!/usr/bin/env bash
# Creates a verified user in the dev realm, for tests that need a user without going through the registration form.
# Usage: ./create-test-user.sh <username> <email>   (username: 3 to 30 letters, digits, dots or underscores)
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
export TEST_USER_PASSWORD
[ -n "$TEST_USER_PASSWORD" ] || { echo "The password must not be empty" >&2; exit 1; }

if [ -z "${KEYCLOAK_ADMIN_PASSWORD:-}" ] && [ -f .env ]; then
  set -a && . ./.env && set +a
fi
base=http://keycloak.localhost:8180

# Secrets are read from the environment inside jq and sent on stdin or a file descriptor,
# so they never appear in a process's arguments.
export KEYCLOAK_ADMIN_PASSWORD="${KEYCLOAK_ADMIN_PASSWORD:?Set KEYCLOAK_ADMIN_PASSWORD or fill in compose/.env}"
export KEYCLOAK_ADMIN_USER="${KEYCLOAK_ADMIN_USER:-admin}"

token=$(jq -nr '"client_id=admin-cli&grant_type=password&username=\($ENV.KEYCLOAK_ADMIN_USER|@uri)&password=\($ENV.KEYCLOAK_ADMIN_PASSWORD|@uri)"' |
  curl -sf "$base/realms/master/protocol/openid-connect/token" -d @- | jq -r .access_token)

jq -n --arg u "$username" --arg e "$email" \
  '{username: $u, email: $e, firstName: "Test", lastName: "User", enabled: true, emailVerified: true,
    credentials: [{type: "password", value: $ENV.TEST_USER_PASSWORD, temporary: false}]}' |
  curl -sS --fail-with-body -X POST "$base/admin/realms/pixora/users" -H @<(printf 'Authorization: Bearer %s' "$token") \
    -H 'Content-Type: application/json' -d @-
echo "Created $username <$email> in realm pixora"
