#!/usr/bin/env bash
# Starts the dev stack from a clean state with throwaway secrets, checks that the
# `pixora` realm was imported as written in keycloak/pixora-realm.json and that the object
# storage takes presigned uploads only, then removes everything. Pass --keep to leave the stack
# running. Stop the dev stack first: both use the same ports.
set -euo pipefail

cd "$(dirname "$0")"
keep=false
[ "${1:-}" = "--keep" ] && keep=true

project=pixora-smoke
issuer=http://keycloak.localhost:8180/realms/pixora
admin=http://keycloak.localhost:8180/admin/realms/pixora
envfile=$(mktemp)
cookies=$(mktemp) # the login page's cookies and, next to it, its response headers
jar=$(mktemp) # the gateway's session cookie
kc_cookies=$(mktemp) # Keycloak's own session cookies
failures=0

secret() { openssl rand -hex 16; }
cat >"$envfile" <<ENV
POSTGRES_ADMIN_USER=pixora
POSTGRES_ADMIN_PASSWORD=$(secret)
KEYCLOAK_DB_PASSWORD=$(secret)
PIXORA_USER_DB_PASSWORD=$(secret)
PIXORA_POST_DB_PASSWORD=$(secret)
REDIS_PASSWORD=$(secret)
KEYCLOAK_ADMIN_USER=admin
KEYCLOAK_ADMIN_PASSWORD=$(secret)
PIXORA_BFF_SECRET=$(secret)
S3_ADMIN_SECRET_KEY=$(secret)
S3_USER_SERVICE_SECRET_KEY=$(secret)
S3_POST_SERVICE_SECRET_KEY=$(secret)
S3_GATEWAY_SECRET_KEY=$(secret)
SESSION_IDLE_TIMEOUT=10s
ENV
set -a && . "$envfile" && set +a

compose() { docker compose -p "$project" --env-file "$envfile" "$@"; }
cleanup() {
  [ $? -eq 0 ] || compose logs --tail 30 seaweedfs s3-init keycloak gateway user-service post-service 2>&1 || true
  rm -f "$jar" "$kc_cookies" "$cookies" "$cookies.headers" "$cookies.page" "$cookies.location" "$cookies".browser.*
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
check "registration is on, with no email to confirm (AC1)" test \
  "$(jq -c '[.registrationAllowed, .verifyEmail]' <<<"$realm")" = '[true,false]'
check "password policy is length(8), notUsername and the common-password list (AC7)" realm_is passwordPolicy \
  "length(8) and notUsername and passwordBlacklist(pixora-common-passwords.txt)"
blacklist=../keycloak/vendor/password-blacklists
check "the common-password list has 3000+ entries (ASVS 6.2.4)" test "$(wc -l <$blacklist/pixora-common-passwords.txt)" -ge 3000
check "every entry of the list is lower case and 8+ characters" test \
  "$(awk 'length($0) < 8 || $0 != tolower($0)' $blacklist/pixora-common-passwords.txt | wc -l)" -eq 0
check "the common-password list matches the SHA-256 in its README" test \
  "$(sha256sum $blacklist/pixora-common-passwords.txt | cut -d' ' -f1)" = \
  "$(grep -o '[0-9a-f]\{64\}' $blacklist/README.md | head -1)"
check "forgot password is on (AC1)" realm_is resetPasswordAllowed true
check "reset emails go to Mailpit, from Pixora (AC1)" test \
  "$(jq -c '.smtpServer | [.host, .port, .from, .fromDisplayName]' <<<"$realm")" = '["mailpit","1025","no-reply@pixora.localhost","Pixora"]'
check "the realm file holds no SMTP credentials" test \
  "$(jq -c '.smtpServer | [has("password"), has("user"), (.auth // "")]' ../keycloak/pixora-realm.json)" = '[false,false,""]'
check "the reset link lasts 30 minutes, and no other action lifespan is set (AC7)" test \
  "$(jq -c '[.attributes | to_entries[] | select(.key | startswith("actionToken")) | [.key, .value]]' <<<"$realm")" = \
  '[["actionTokenGeneratedByUserLifespan.reset-credentials","1800"]]'
check "a login attempt outlasts the reset link, so the link still opens in the same browser (AC7)" test \
  "$(jq '.accessCodeLifespanLogin > 1800' <<<"$realm")" = true
check "login theme is pixora (PIXO-14)" realm_is loginTheme pixora

check "second user with the same email is rejected (AC2)" test \
  "$(create_user sara.k sara@example.com)$(create_user other sara@example.com)" = "201409"
check "username Sara.K is the user sara.k (AC3)" test \
  "$(api "$admin/users?username=Sara.K&exact=true" | jq -r '.[0].username')" = "sara.k"
check "username Sara.K cannot be created again (AC3)" test "$(create_user Sara.K other@example.com)" = "409"

# The login page, as the gateway sends a browser there (PIXO-14). Each helper starts a new login
# attempt: the form's action URL belongs to that attempt. Keycloak marks its cookies Secure, which
# curl refuses to keep over plain http, so the helpers carry them by hand in a file.
authorize_url="$issuer/protocol/openid-connect/auth?client_id=pixora-bff&response_type=code&scope=openid&redirect_uri=http%3A%2F%2Flocalhost%3A8081%2Flogin%2Foauth2%2Fcode%2Fkeycloak&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256"
login_page() {
  curl -s -D "$cookies.headers" "$@" "$authorize_url"
  tr -d '\r' <"$cookies.headers" | sed -n 's/^[Ss]et-[Cc]ookie: *\([^;]*\);.*/\1/p' | paste -sd';' >"$cookies"
}
form_action() { sed -n 's/.*id="kc-form-login".*action="\([^"]*\)".*/\1/p' <<<"$1" | head -1 | sed 's/&amp;/\&/g'; }
submit_login() { # username, password -> the page Keycloak answers with
  local action
  action=$(form_action "$(login_page)")
  curl -s -H "Cookie: $(cat "$cookies")" "$action" --data-urlencode "username=$1" --data-urlencode "password=$2"
}
login_theme_asset() { # login page, then the asset path -> HTTP status
  status "http://keycloak.localhost:8180/resources/$(sed -n 's#.*href="/resources/\([^"]*\)/login/pixora/css/pixora.css".*#\1#p' <<<"$1" | head -1)/login/pixora/$2"
}

page=$(login_page)
check "login page title is Pixora" grep -q '<title>Pixora</title>' <<<"$page"
check "login page stays in English whatever the browser asks for" grep -q '<title>Pixora</title>' <<<"$(login_page -H 'Accept-Language: fr')"
check "login page loads the Pixora stylesheet" test "$(login_theme_asset "$page" css/pixora.css)" = 200
check "login page serves the Pixora logo" test "$(login_theme_asset "$page" img/logo.svg)" = 200
check "username field says username or email (AC2)" grep -q 'Username or email' <<<"$page"

wrong_password=$(submit_login sara.k wrong-password-1)
unknown_user=$(submit_login nobody.here wrong-password-2)
message() { grep -o 'Invalid username or password\.' <<<"$1" | sort -u; }
check "wrong password shows exactly the message (AC4)" test "$(message "$wrong_password")" = "Invalid username or password."
check "unknown user shows the same message (AC5)" test "$(message "$unknown_user")" = "Invalid username or password."
check "wrong password keeps the username (AC4)" grep -q 'value="sara.k"' <<<"$wrong_password"
check "wrong password empties the password field (AC4)" grep -q 'name="password" value=""' <<<"$wrong_password"

# Sign-up (PIXO-24): the registration form, as the gateway opens it with prompt=create. Same cookie
# handling as the login page. Each call is one sign-up attempt; the answer is the page Keycloak
# returns, or its headers when the sign-up works (a 302 to the callback).
register_url="$authorize_url&prompt=create"
register() { # username, email, password, password confirmation -> the answer's headers and body
  local action
  curl -s -D "$cookies.headers" "$register_url" >"$cookies.page"
  tr -d '\r' <"$cookies.headers" | sed -n 's/^[Ss]et-[Cc]ookie: *\([^;]*\);.*/\1/p' | paste -sd';' >"$cookies"
  action=$(sed -n 's/.*id="kc-register-form".*action="\([^"]*\)".*/\1/p' "$cookies.page" | head -1 | sed 's/&amp;/\&/g')
  curl -s -i -H "Cookie: $(cat "$cookies")" "$action" --data-urlencode "username=$1" --data-urlencode "email=$2" \
    --data-urlencode "password=$3" --data-urlencode "password-confirm=$4" | tr -d '\r'
}
field_error() { # field, answer -> the error text under that field of the form
  tr -d '\n' <<<"$2" | grep -o "id=\"input-error-$1\"[^<]*<span[^>]*>[^<]*" | sed 's/.*kc-feedback-text">[[:space:]]*//; s/[[:space:]]*$//; s/&#39;/'"'"'/g'
}
form=$(curl -s "$register_url")
check "sign-up form asks for username, email, password and confirmation only (AC1)" test \
  "$(grep -o 'name="[a-zA-Z-]*"' <<<"$form" | grep -v -E 'name="(color-scheme|viewport)"' | sort -u | paste -sd' ')" = \
  'name="email" name="password" name="password-confirm" name="username"'
good_password=$(secret)
signup=$(register Mia.Lee Mia@Example.com "$good_password" "$good_password")
check "a sign-up is signed in straight away: redirect to the callback with a code (AC1)" grep -q -E '^[Ll]ocation: http://localhost:8081/login/oauth2/code/keycloak\?.*code=' <<<"$signup"
mia=$(api "$admin/users?username=mia.lee&exact=true" | jq -c '.[0] | [.username, .email, .requiredActions, .emailVerified]')
check "the account is stored in lower case, with no required action (AC1, AC2)" test "$mia" = '["mia.lee","mia@example.com",[],false]'
check "username too short says its length rule (AC3)" test "$(field_error username "$(register ab a1@example.com "$good_password" "$good_password")")" = "The username must be between 3 and 30 characters long."
check "username too long says its length rule (AC3)" test \
  "$(field_error username "$(register "$(printf 'a%.0s' {1..31})" a2@example.com "$good_password" "$good_password")")" = "The username must be between 3 and 30 characters long."
check "username with a dash says which characters are allowed (AC3)" test \
  "$(field_error username "$(register bad-name a3@example.com "$good_password" "$good_password")")" = "The username can only contain letters, digits, dots and underscores."
check "username taken in other capitals is already taken, not invalid (AC4)" test \
  "$(field_error username "$(register Sara.K a4@example.com "$good_password" "$good_password")")" = "This username is already taken."
check "email taken in other capitals is already used (AC5)" test \
  "$(field_error email "$(register other.one SARA@EXAMPLE.COM "$good_password" "$good_password")")" = "This email is already used."
check "email without a domain is not valid (AC6)" test "$(field_error email "$(register other.one 'sara@' "$good_password" "$good_password")")" = "Enter a valid email address, like name@example.com."
check "email without an @ is not valid (AC6)" test "$(field_error email "$(register other.one sara.example.com "$good_password" "$good_password")")" = "Enter a valid email address, like name@example.com."
check "password under 8 characters says its rule (AC7)" test \
  "$(field_error password "$(register other.one a5@example.com short1 short1)")" = "The password must have at least 8 characters."
check "a password equal to the username says so (AC7)" test \
  "$(field_error password "$(register other.one a7@example.com other.one other.one)")" = "The password can't be the same as the username."
check "passwords that don't match say so (AC7)" test \
  "$(field_error password-confirm "$(register other.one a6@example.com "$good_password" "${good_password}x")")" = "The two passwords don't match."
common="The password is too common. Choose another one."
check "a common password is refused, whatever its capitals (PIXO-71)" test \
  "$(field_error password "$(register other.one a8@example.com password password)")|$(field_error password "$(register other.one a9@example.com Password Password)")" = "$common|$common"
check "another common password, 12345678, is refused (PIXO-71)" test \
  "$(field_error password "$(register other.one a10@example.com 12345678 12345678)")" = "$common"
check "a refused common password creates no account (PIXO-71)" test \
  "$(api "$admin/users?email=a8@example.com&exact=true" | jq length)" = 0

# The sign-up page itself (PIXO-25): the Pixora look, a way back to "Log in", the typed values kept.
check "sign-up page title is Pixora" grep -q '<title>Pixora</title>' <<<"$form"
check "sign-up page loads the Pixora stylesheet" test "$(login_theme_asset "$form" css/pixora.css)" = 200
check "sign-up page serves the Pixora logo" test "$(login_theme_asset "$form" img/logo.svg)" = 200
check "sign-up page links to \"Log in\"" grep -q -E 'Already have an account\?[[:space:]]*<a [^>]*>Log in</a>' <<<"$(tr -d '\n' <<<"$form")"
failed=$(register Kept.Name kept@example.com "$good_password" "${good_password}x")
check "a failed sign-up keeps the username (AC4)" grep -q 'id="username" name="username" value="Kept.Name"' <<<"$failed"
check "a failed sign-up keeps the email (AC4)" grep -q 'id="email" name="email" value="kept@example.com"' <<<"$failed"
check "a failed sign-up empties the password (AC4)" grep -q 'id="password" name="password" value=""' <<<"$failed"
check "a failed sign-up empties the password confirmation (AC4)" grep -q 'id="password-confirm" name="password-confirm" value=""' <<<"$failed"

# "Email already used" points to "Log in" and, only when the realm allows it, to "Forgot password?" (AC5).
email_used=$(register other.one SARA@EXAMPLE.COM "$good_password" "$good_password")
help_links() { tr -d '\n' <<<"$1" | grep -o 'id="email-used-help".*' | sed 's#</div>.*##' | grep -o '<a [^>]*>[^<]*</a>' | sed 's/<[^>]*>//g' | paste -sd'|'; }
set_reset_password() { # true | false
  api "$admin" -X PUT -H 'Content-Type: application/json' -d "$(jq -c ".resetPasswordAllowed = $1" <<<"$realm")"
}
set_reset_password false
email_used=$(register other.one SARA@EXAMPLE.COM "$good_password" "$good_password")
set_reset_password true
check "an email already used links to \"Log in\" only when forgot password is off (AC5)" test "$(help_links "$email_used")" = "Log in"
email_used=$(register other.one SARA@EXAMPLE.COM "$good_password" "$good_password")
check "an email already used also links to \"Forgot password?\" when it is allowed (AC5)" test \
  "$(help_links "$email_used")" = "Log in|Forgot password?"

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
  "$(env -u TEST_USER_PASSWORD ./create-test-user.sh qa.user qa@example.com </dev/null >/dev/null 2>&1; echo $?)" != 0

check "create-test-user.sh creates a verified user" test \
  "$(TEST_USER_PASSWORD=$(secret) ./create-test-user.sh qa.user qa@example.com >/dev/null &&
    api "$admin/users?username=qa.user&exact=true" | jq -c '[.[0].email, .[0].emailVerified]')" = '["qa@example.com",true]'

# Object storage (PIXO-120, ADR-0009's spike, ADR-0030 section 9). Every signed request is a presigned URL,
# signed here with openssl (SigV4), as user-service will sign the browser's upload.
s3_host=s3.localhost:8333
s3_curl() { curl -s --resolve "$s3_host:127.0.0.1" "$@"; } # curl older than 7.85 doesn't resolve *.localhost itself
hmac() { openssl dgst -sha256 -mac HMAC -macopt "$1" | sed 's/^.* //'; }
presign() { # method, identity, secret, path, then optionally a signed content type and length -> the URL
  local date scope query key part headers="host:$s3_host" signed=host
  date=$(date -u +%Y%m%dT%H%M%SZ)
  scope=${date%T*}/us-east-1/s3/aws4_request
  [ -z "${5:-}" ] || { headers="content-length:$6"$'\n'"content-type:$5"$'\n'$headers signed="content-length;content-type;host"; }
  query="X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=$2%2F${scope//\//%2F}&X-Amz-Date=$date&X-Amz-Expires=300&X-Amz-SignedHeaders=${signed//;/%3B}"
  key=$(printf %s "${date%T*}" | hmac "key:AWS4$3")
  for part in us-east-1 s3 aws4_request; do key=$(printf %s "$part" | hmac "hexkey:$key"); done
  echo "http://$s3_host/$4?$query&X-Amz-Signature=$(printf 'AWS4-HMAC-SHA256\n%s\n%s\n%s' "$date" "$scope" \
    "$(printf '%s\n/%s\n%s\n%s\n\n%s\nUNSIGNED-PAYLOAD' "$1" "$4" "$query" "$headers" "$signed" | sha256sum | cut -d' ' -f1)" |
    hmac "hexkey:$key")"
}
s3() { # method, identity, path -> HTTP status; a PUT sends 5 bytes
  local secret options=(-X "$1")
  case $2 in user-service) secret=$S3_USER_SERVICE_SECRET_KEY ;; post-service) secret=$S3_POST_SERVICE_SECRET_KEY ;; gateway) secret=$S3_GATEWAY_SECRET_KEY ;; esac
  [ "$1" != HEAD ] || options=(-I)
  [ "$1" != PUT ] || options+=(--data-binary hello)
  s3_curl -o /dev/null -w '%{http_code}' "${options[@]}" "$(presign "$1" "$2" "$secret" "$3")"
}
upload() { # content type and body sent, to a URL signed for a 5-byte image/jpeg -> HTTP status
  s3_curl -o /dev/null -w '%{http_code}' -X PUT -H "Content-Type: $1" --data-binary "$2" \
    "$(presign PUT user-service "$S3_USER_SERVICE_SECRET_KEY" uploads/profiles/smoke image/jpeg 5)"
}
preflight() { # origin, bucket, method -> HTTP status and the allowed origin
  s3_curl -o /dev/null -D - -X OPTIONS -H "Origin: $1" -H "Access-Control-Request-Method: $3" \
    -H 'Access-Control-Request-Headers: content-type' "http://$s3_host/$2/profiles/smoke" | tr -d '\r' |
    awk 'NR == 1 { status = $2 } tolower($1) == "access-control-allow-origin:" { origin = $2 } END { print status, origin }'
}
anonymous() { # bucket -> the statuses of an anonymous GET, LIST and PUT
  echo "$(s3_curl -o /dev/null -w '%{http_code}' "http://$s3_host/$1/profiles/smoke") $(s3_curl -o /dev/null -w '%{http_code}' "http://$s3_host/$1") $(s3_curl -o /dev/null -w '%{http_code}' -X PUT --data-binary x "http://$s3_host/$1/profiles/anonymous")"
}

check "a presigned PUT with the signed type and length succeeds" test "$(upload image/jpeg hello)" = 200
check "a presigned PUT with another length is refused" test "$(upload image/jpeg hello!)" = 403
check "a presigned PUT with another type is refused" test "$(upload image/png hello)" = 403
check "CORS: the app may PUT to uploads" test "$(preflight http://localhost:8081 uploads PUT)" = "200 http://localhost:8081"
check "CORS: the app may not GET from uploads" test "$(preflight http://localhost:8081 uploads GET)" = "403 "
check "CORS: another origin may not PUT to uploads" test "$(preflight https://evil.example uploads PUT)" = "403 "
check "CORS: media is closed to browsers" test "$(preflight http://localhost:8081 media GET)" = "403 "
for bucket in uploads media; do
  check "anonymous GET, LIST and PUT on $bucket are refused" test "$(anonymous $bucket)" = "403 403 403"
done
check "post-service reads and writes its prefix of both buckets" test \
  "$(s3 PUT post-service uploads/posts/smoke) $(s3 GET post-service uploads/posts/smoke) $(s3 PUT post-service media/posts/smoke) $(s3 GET post-service media/posts/smoke)" = "200 200 200 200"
check "post-service deletes in its prefix of both buckets" test \
  "$(s3 PUT post-service uploads/posts/delete) $(s3 DELETE post-service uploads/posts/delete) $(s3 PUT post-service media/posts/delete) $(s3 DELETE post-service media/posts/delete)" = "200 204 200 204"
check "user-service reads and writes its prefix of both buckets" test \
  "$(s3 PUT user-service media/profiles/smoke) $(s3 GET user-service media/profiles/smoke) $(s3 HEAD user-service uploads/profiles/smoke)" = "200 200 200"
check "user-service can't read or write outside profiles/, or list a bucket" test \
  "$(s3 GET user-service media/posts/smoke) $(s3 GET user-service uploads/posts/smoke) $(s3 PUT user-service media/posts/smoke) $(s3 PUT user-service uploads/posts/smoke) $(s3 GET user-service uploads)" = "403 403 403 403 403"
check "user-service deletes in its prefix of both buckets" test \
  "$(s3 PUT user-service uploads/profiles/delete) $(s3 DELETE user-service uploads/profiles/delete) $(s3 PUT user-service media/profiles/delete) $(s3 DELETE user-service media/profiles/delete)" = "200 204 200 204"
check "user-service can't delete outside profiles/" test \
  "$(s3 DELETE user-service uploads/posts/smoke) $(s3 DELETE user-service media/posts/smoke)" = "403 403"
check "post-service can't read, write or delete under profiles/, or list a bucket" test \
  "$(s3 GET post-service media/profiles/smoke) $(s3 GET post-service uploads/profiles/smoke) $(s3 PUT post-service media/profiles/smoke) $(s3 PUT post-service uploads/profiles/smoke) $(s3 DELETE post-service media/profiles/smoke) $(s3 DELETE post-service uploads/profiles/smoke) $(s3 GET post-service uploads)" = "403 403 403 403 403 403 403"
check "the gateway reads media" test "$(s3 GET gateway media/profiles/smoke)" = 200
check "the gateway can't write or delete media, or read uploads" test \
  "$(s3 PUT gateway media/profiles/smoke) $(s3 DELETE gateway media/profiles/smoke) $(s3 GET gateway uploads/profiles/smoke)" = "403 403 403"
check "creating the buckets again works and keeps the files" test \
  "$(compose run --rm -T s3-init >/dev/null 2>&1 && s3 GET gateway media/profiles/smoke)" = 200
check "only the S3 HTTP and gRPC ports of the storage answer on the Compose network" test "$(docker run --rm --network "${project}_default" postgres:18.7-alpine \
  sh -c 'for port in 8333 18333 8080 18080 8888 18888 9333 19333; do nc -z -w 2 seaweedfs $port && echo $port; done' | paste -sd' ')" = "8333 18333"
for service in user-service post-service gateway; do
  check "$service reaches the storage under the browser's host name" compose exec -T $service bash -c 'exec 3<>/dev/tcp/s3.localhost/8333'
done
check "user-service, post-service and the gateway get the storage settings, each with its own key" test \
  "$(compose config --format json | jq -c '[.services["user-service", "post-service", "gateway"].environment | [.S3_ENDPOINT, .S3_REGION, .S3_ACCESS_KEY, .S3_UPLOADS_BUCKET, .S3_MEDIA_BUCKET]]')" = \
  '[["http://s3.localhost:8333","us-east-1","user-service","uploads","media"],["http://s3.localhost:8333","us-east-1","post-service","uploads","media"],["http://s3.localhost:8333","us-east-1","gateway",null,"media"]]'
check "user-service has 1.5 GB of memory and a 512 MB heap (ADR-0032)" test \
  "$(compose config --format json | jq -r '.services["user-service"] | "\(.mem_limit) \(.environment.JAVA_TOOL_OPTIONS)"')" = "1610612736 -Xmx512m"
check "post-service has 2.5 GB of memory and a 768 MB heap (ADR-0039)" test \
  "$(compose config --format json | jq -r '.services["post-service"] | "\(.mem_limit) \(.environment.JAVA_TOOL_OPTIONS)"')" = "2684354560 -Xmx768m"
check "post-service gets user-service's JWT issuer, and the gateway gets POST_SERVICE_URL" test \
  "$(compose config --format json | jq -c '[.services["user-service", "post-service"].environment.JWT_ISSUER_URI, .services.gateway.environment.POST_SERVICE_URL]')" = \
  "[\"$issuer\",\"$issuer\",\"http://post-service:8080\"]"

# The login through the gateway, as a browser does it (PIXO-19): the gateway's login entry, Keycloak's
# form, the callback, then the current user. The helper reuses the Keycloak cookie handling above.
gateway=http://localhost:8081
gateway_login() { # username, password, cookie jar -> the current user, or Keycloak's page when it refuses
  local entry action callback
  : >"$3"
  entry=$(curl -s -c "$3" -o /dev/null -w '%{redirect_url}' "$gateway/oauth2/authorization/keycloak")
  curl -s -D "$cookies.headers" "$entry" >"$cookies.page"
  tr -d '\r' <"$cookies.headers" | sed -n 's/^[Ss]et-[Cc]ookie: *\([^;]*\);.*/\1/p' | paste -sd';' >"$cookies"
  action=$(form_action "$(cat "$cookies.page")")
  callback=$(curl -s -o "$cookies.page" -w '%{redirect_url}' -H "Cookie: $(cat "$cookies")" "$action" \
    --data-urlencode "username=$1" --data-urlencode "password=$2")
  if [ -z "$callback" ]; then cat "$cookies.page"; return; fi
  curl -s -b "$3" -c "$3" -o /dev/null "$callback"
  curl -s -b "$3" "$gateway/api/v1/me"
}
login_password=$(secret)
TEST_USER_PASSWORD=$login_password ./create-test-user.sh login.user login@example.com >/dev/null

# Keycloak creates a public admin-cli client in every realm. With direct access grants on, a script
# can test passwords against the token endpoint, skipping the login form and the proxy's per-IP
# limit (PIXO-92, ASVS 6.3.1 and 2.4.1). Only pixora-bff may call the token endpoint of this realm.
admin_cli_grant() { # username, password -> the OAuth error the token endpoint answers with
  curl -s "$issuer/protocol/openid-connect/token" -d client_id=admin-cli -d grant_type=password \
    --data-urlencode "username=$1" --data-urlencode "password=$2" | jq -r '.error // "token issued"'
}
check "a password grant on admin-cli is refused, even with the right password (ASVS 6.3.1, 2.4.1)" test \
  "$(admin_cli_grant login.user "$login_password" | grep -c -E '^(unauthorized_client|invalid_client)$')" = 1

check "pixora_user can log in to its own database" test \
  "$(PGPASSWORD=$PIXORA_USER_DB_PASSWORD compose exec -T -e PGPASSWORD postgres psql -h 127.0.0.1 -U pixora_user -d pixora_user -Atc 'select current_user' 2>&1)" = pixora_user
check "pixora_post can log in to its own database" test \
  "$(PGPASSWORD=$PIXORA_POST_DB_PASSWORD compose exec -T -e PGPASSWORD postgres psql -h 127.0.0.1 -U pixora_post -d pixora_post -Atc 'select current_user' 2>&1)" = pixora_post
for database in pixora_user pixora_post; do
  check "the keycloak role cannot open the $database database" test \
    "$(PGPASSWORD=$KEYCLOAK_DB_PASSWORD compose exec -T -e PGPASSWORD postgres psql -h 127.0.0.1 -U keycloak -d "$database" -Atc 'select 1' >/dev/null 2>&1; echo $?)" != 0
done
for database in keycloak postgres pixora_user "$POSTGRES_ADMIN_USER"; do
  check "the pixora_post role cannot open the $database database" test \
    "$(PGPASSWORD=$PIXORA_POST_DB_PASSWORD compose exec -T -e PGPASSWORD postgres psql -h 127.0.0.1 -U pixora_post -d "$database" -Atc 'select 1' >/dev/null 2>&1; echo $?)" != 0
done
for database in keycloak postgres pixora_post "$POSTGRES_ADMIN_USER"; do
  check "the pixora_user role cannot open the $database database" test \
    "$(PGPASSWORD=$PIXORA_USER_DB_PASSWORD compose exec -T -e PGPASSWORD postgres psql -h 127.0.0.1 -U pixora_user -d "$database" -Atc 'select 1' >/dev/null 2>&1; echo $?)" != 0
done
check "gateway, post-service, user-service and web are healthy" test \
  "$(compose ps --format '{{.Service}} {{.Health}}' gateway post-service user-service web | sort | paste -sd',')" = "gateway healthy,post-service healthy,user-service healthy,web healthy"
check "only the gateway of the four is published, on 8081" test \
  "$(compose config --format json | jq -c '[[.services.gateway.ports[0] | .published, .host_ip], .services["user-service"].ports, .services["post-service"].ports, .services.web.ports]')" = '[["8081","127.0.0.1"],null,null,null]'
check "the app is served through the gateway" grep -q '<app-root' <<<"$(curl -s "$gateway/")"
check "no session: the current user is 401 (AC6)" test "$(status "$gateway/api/v1/me")" = 401
check "the login redirect asks Keycloak for the password again (AC8)" test \
  "$(curl -s -o /dev/null -w '%{redirect_url}' "$gateway/oauth2/authorization/keycloak" | grep -c 'prompt=login')" = 1
check "login with the username shows the username (AC1)" test "$(gateway_login login.user "$login_password" "$jar" | jq -r .username)" = login.user
check "a reload keeps the session (AC7)" test "$(curl -s -b "$jar" "$gateway/api/v1/me" | jq -r .username)" = login.user
check "login with the email shows the username (AC2)" test "$(gateway_login login@example.com "$login_password" "$jar" | jq -r .username)" = login.user
check "login with other capitals shows the username (AC3)" test "$(gateway_login Login.User "$login_password" "$jar" | jq -r .username)" = login.user
check "a wrong password gets Keycloak's message and no session (AC4)" test \
  "$(message "$(gateway_login login.user wrong-password-3 "$jar")")" = "Invalid username or password."
check "an unknown user gets the same message (AC5)" test \
  "$(message "$(gateway_login nobody.here wrong-password-4 "$jar")")" = "Invalid username or password."

# Logout at Keycloak (PIXO-33): the end-session endpoint as the gateway will call it. kc_login signs in
# at Keycloak directly and keeps its session cookies, like a browser, then returns the id_token.
kc_login() { # username, password -> the id_token
  local action callback code
  action=$(form_action "$(login_page)")
  callback=$(curl -s -D "$cookies.headers" -o /dev/null -w '%{redirect_url}' -H "Cookie: $(cat "$cookies")" "$action" \
    --data-urlencode "username=$1" --data-urlencode "password=$2")
  tr -d '\r' <"$cookies.headers" | sed -n 's/^[Ss]et-[Cc]ookie: *\(KEYCLOAK_[A-Z_]*=[^;][^;]*\);.*/\1/p' | paste -sd';' >"$kc_cookies"
  code=$(sed -n 's/.*[?&]code=\([^&]*\).*/\1/p' <<<"$callback")
  curl -s "$issuer/protocol/openid-connect/token" -d grant_type=authorization_code -d client_id=pixora-bff \
    -d client_secret="$PIXORA_BFF_SECRET" -d code="$code" -d code_verifier=dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk \
    --data-urlencode "redirect_uri=http://localhost:8081/login/oauth2/code/keycloak" | jq -r .id_token
}
end_session() { # id_token, post_logout_redirect_uri -> the HTTP status and where Keycloak sends the browser
  curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -H "Cookie: $(cat "$kc_cookies")" -G "$issuer/protocol/openid-connect/logout" \
    --data-urlencode "id_token_hint=$1" --data-urlencode "post_logout_redirect_uri=$2"
}
authorize_status() { curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -H "Cookie: $(cat "$kc_cookies")" "$authorize_url"; }
id_token=$(kc_login login.user "$login_password")
check "pixora-bff allows exactly one post-logout redirect URI: the app's start page (AC1)" client_is \
  '.attributes["post.logout.redirect.uris"]' '"http://localhost:8081/welcome"'
check "end-session refuses the gateway's root as a redirect (AC1)" test \
  "$(end_session "$id_token" http://localhost:8081/ | cut -c1-3)" = 400
check "end-session refuses another origin as a redirect (AC1)" test \
  "$(end_session "$id_token" https://evil.example/welcome | cut -c1-3)" = 400
check "end-session refuses a path under the start page as a redirect (AC1)" test \
  "$(end_session "$id_token" http://localhost:8081/welcome/x | cut -c1-3)" = 400
check "while the session lives a new authorization signs in silently (control for AC3)" test \
  "$(authorize_status | grep -c 'code=')" = 1
check "end-session with the allowed URI redirects to the start page (AC1)" test \
  "$(end_session "$id_token" http://localhost:8081/welcome)" = "302 http://localhost:8081/welcome"
check "after end-session a new authorization shows the login form, not a silent sign-in (AC3)" test \
  "$(authorize_status | cut -c1-3)$(curl -s -H "Cookie: $(cat "$kc_cookies")" "$authorize_url" | grep -c 'id="kc-form-login"')" = 2001

# Forgot password (PIXO-38): the reset form as the login page links to it, the emails Mailpit catches,
# and the lifetime of the link. Each request is one attempt, with the cookies of a fresh login page.
mailpit=http://localhost:8025/api/v1
inbox_total() { curl -sf "$mailpit/messages" | jq -r .total; }
clear_inbox() { curl -sf -X DELETE "$mailpit/messages" >/dev/null; }
forgot_link() { # the login page -> the "Forgot password?" URL
  sed -n 's/.*href="\([^"]*reset-credentials[^"]*\)".*/\1/p' <<<"$1" | head -1 | sed 's/&amp;/\&/g; s#^/#http://keycloak.localhost:8180/#'
}
reset_request() { # username or email -> the page Keycloak answers with
  local page action
  page=$(login_page)
  action=$(curl -s -H "Cookie: $(cat "$cookies")" "$(forgot_link "$page")" | sed -n 's/.*id="kc-reset-password-form".*action="\([^"]*\)".*/\1/p' | head -1 | sed 's/&amp;/\&/g')
  curl -s -H "Cookie: $(cat "$cookies")" "$action" --data-urlencode "username=$1"
}
# What differs between two answers by design: the attempt's URL parameters, its session-check token and the username echoed back.
without_attempt() { sed -E 's/(session_code|execution|tab_id|client_data|client_id)=[^&"]*//g; s/^ *"[A-Za-z0-9+\/=]{40,}"$//; s/(name="username" value=")[^"]*/\1/' <<<"$1"; }
last_link() { # the reset link in the newest email
  curl -sf "$mailpit/message/latest" | jq -r .Text | grep -o -m1 'http://keycloak.localhost:8180[^[:space:]]*action-token[^[:space:]]*'
}
jwt_claim() { # token, claim -> its value
  local payload
  payload=$(cut -d. -f2 <<<"$1" | tr '_-' '/+')
  base64 -d <<<"$payload$(printf '%*s' $(((4 - ${#payload} % 4) % 4)) '' | tr ' ' '=')" 2>/dev/null | jq -r ".$2"
}
check "the login page offers \"Forgot password?\" (AC1)" test -n "$(forgot_link "$(login_page)")"
check "Mailpit's inbox and API answer on the host" test "$(status "$mailpit/messages")" = 200
create_user reset.user reset@example.com >/dev/null
clear_inbox || true
answer=$(reset_request reset.user || true)
check "a reset for a username puts one email with a reset link in Mailpit (AC1)" test \
  "$(inbox_total)$(last_link | grep -c 'key=')" = 11
check "the reset email comes from Pixora, to the account's address (AC1)" test \
  "$(curl -sf "$mailpit/message/latest" | jq -c '[.From.Name, .To[0].Address]')" = '["Pixora","reset@example.com"]'
sent_at=$(curl -sf "$mailpit/message/latest" | jq -r .Date || true)
expires_in=$(($(jwt_claim "$(last_link | sed 's/.*[?&]key=\([^&]*\).*/\1/' || true)" exp || echo 0) - $(date -d "${sent_at:-now}" +%s || echo 0)))
check "the link's token expires 30 minutes after it was sent (AC7)" test "$expires_in" -ge 1740 -a "$expires_in" -le 1800

# The reset email itself (PIXO-40): the Pixora email theme, in its HTML and plain-text parts.
reset_email=$(curl -sf "$mailpit/message/latest" || true)
reset_html=$(jq -r .HTML <<<"$reset_email" | tr -d '\n' | sed "s/&#39;/'/g")
reset_text=$(jq -r .Text <<<"$reset_email")
ignore_it="If you didn't ask for this, you can ignore this email"
check "email theme is pixora (PIXO-40)" realm_is emailTheme pixora
check "the reset email's subject names Pixora (PIXO-40)" test "$(jq -r .Subject <<<"$reset_email")" = "Reset your Pixora password"
check "the HTML part has the Pixora name, a reset button and the same link as plain text (PIXO-40)" test \
  "$(grep -c -E 'Pixora' <<<"$reset_html")$(grep -o -E '<a [^>]*href="http://keycloak\.localhost:8180[^"]*action-token[^"]*"' <<<"$reset_html" | wc -l)$(grep -c -E '>[[:space:]]*Reset password[[:space:]]*</a>' <<<"$reset_html")$(grep -o -E '>http://keycloak\.localhost:8180[^<]*action-token[^<]*</a>' <<<"$reset_html" | wc -l)" = 1211
check "the HTML part says the link lasts 30 minutes (PIXO-40)" grep -q -E 'expires? in 30 minutes' <<<"$reset_html"
check "the HTML part says to ignore the email if it wasn't you (PIXO-40)" grep -q -F "$ignore_it" <<<"$reset_html"
check "the HTML part loads nothing remote (PIXO-40)" test \
  "$(grep -c -i -E '(src|srcset|background)=|<link|<script|<img|@import|url\(' <<<"$reset_html")" = 0
check "the plain-text part has the link, the 30 minutes and the ignore line (PIXO-40)" test \
  "$(last_link | grep -c 'key=')$(grep -c -E 'expires? in 30 minutes' <<<"$reset_text")$(grep -c -F "$ignore_it" <<<"$reset_text")" = 111
clear_inbox || true
reset_request reset@example.com >/dev/null || true
check "a reset for an email puts one email with a reset link in Mailpit (AC1)" test \
  "$(inbox_total)$(last_link | grep -c 'key=')" = 11
clear_inbox || true
unknown_username=$(reset_request nobody.here || true)
unknown_email=$(reset_request nobody@example.com || true)
check "a reset for an unknown username or email sends no email (AC2)" test "$(inbox_total)" = 0
check "an unknown username or email gets the same page as a known one (AC2)" test \
  "$(without_attempt "$answer" | md5sum)" = "$(without_attempt "$unknown_username" | md5sum)" -a \
  "$(without_attempt "$unknown_username" | md5sum)" = "$(without_attempt "$unknown_email" | md5sum)"

# The forgot-password pages (PIXO-39). A browser here is a file of Keycloak's cookies, one name=value per
# line, because curl refuses the Secure cookies over plain http. browser_get follows Keycloak's redirects;
# when one leaves for the app, it stops and keeps the address in "$cookies.location".
browser_get() { # cookie file, URL, then optional curl arguments for the first request -> the page
  local file=$1 url=$2 hop location
  shift 2
  : >"$cookies.location"
  for hop in 1 2 3 4 5; do
    curl -s -D "$cookies.headers" -o "$cookies.page" -H "Cookie: $(paste -sd';' "$file")" "$@" "$url"
    while IFS= read -r cookie; do sed -i "/^${cookie%%=*}=/d" "$file"; echo "$cookie" >>"$file"; done < <(
      tr -d '\r' <"$cookies.headers" | sed -n 's/^[Ss]et-[Cc]ookie: *\([^;]*\);.*/\1/p')
    location=$(tr -d '\r' <"$cookies.headers" | sed -n 's/^[Ll]ocation: *//p')
    case $location in
      "") break ;;
      /*) url=http://keycloak.localhost:8180$location ;;
      http://keycloak.localhost:8180/*) url=$location ;;
      *) echo "$location" >"$cookies.location"; break ;;
    esac
    set --
  done
  cat "$cookies.page"
}
new_browser() { mktemp "$cookies.browser.XXXXXX"; }
feedback() { tr -d '\n' <<<"$1" | grep -o 'kc-feedback-text">[^<]*' | head -1 | sed "s/.*kc-feedback-text\">//; s/&#39;/'/g; s/&quot;/\"/g"; }
reset_form() { # browser -> the request form, as the login page's "Forgot password?" opens it
  browser_get "$1" "$(forgot_link "$(browser_get "$1" "$authorize_url")")"
}
ask_for_reset() { # browser, username -> the page after the form; the email lands in Mailpit
  browser_get "$1" "$(sed -n 's/.*id="kc-reset-password-form".*action="\([^"]*\)".*/\1/p' <<<"$(reset_form "$1")" | head -1 | sed 's/&amp;/\&/g')" \
    --data-urlencode "username=$2"
}
set_password() { # browser, the update page, new password, confirmation -> the page after it
  local hidden=() field # the form's hidden fields are sent too, as a browser does
  while IFS= read -r field; do hidden+=(--data-urlencode "$field"); done < <(
    grep -o '<input type="hidden" name="[^"]*" value="[^"]*"' <<<"$2" | sed 's/.*name="\([^"]*\)" value="\([^"]*\)"/\1=\2/')
  browser_get "$1" "$(sed -n 's/.*id="kc-passwd-update-form".*action="\([^"]*\)".*/\1/p' <<<"$2" | head -1 | sed 's/&amp;/\&/g')" \
    --data-urlencode "password-new=$3" --data-urlencode "password-confirm=$4" "${hidden[@]}"
}
set_reset_link_lifespan() { # seconds
  local realm
  realm=$(api "$admin")
  api "$admin" -X PUT -H 'Content-Type: application/json' \
    -d "$(jq -c '.attributes["actionTokenGeneratedByUserLifespan.reset-credentials"] = "'"$1"'"' <<<"$realm")"
}
forgot_password=$(secret)
TEST_USER_PASSWORD=$forgot_password ./create-test-user.sh forgot.user forgot@example.com >/dev/null
forgot_id=$(api "$admin/users?username=forgot.user&exact=true" | jq -r '.[0].id')
confirmation="If an account matches, we have sent you an email with a link to reset your password."
clear_inbox || true
reset_browser=$(new_browser)
asked=$(ask_for_reset "$reset_browser" forgot.user || true)
asked_unknown=$(ask_for_reset "$(new_browser)" nobody.here || true)
check "the answer for a known account is exactly the confirmation (AC1)" test "$(feedback "$asked")" = "$confirmation"
check "the answer for an unknown account is exactly the same text (AC2)" test "$(feedback "$asked_unknown")" = "$confirmation"
check "the request form says \"Forgot your password?\" with a \"Back to log in\" link, in the Pixora look" test \
  "$(reset_form "$(new_browser)" | tr -d '\n' | grep -c -E '<title>Pixora</title>.*pixora.css.*Forgot your password\?.*Back to log in')" = 1

link=$(last_link || true)
kc_login forgot.user "$forgot_password" >/dev/null || true
before=$(api "$admin/users/$forgot_id/sessions" | jq -c '[.[].id]')
password_date() { api "$admin/users/$forgot_id/credentials" | jq -r '.[0].createdDate'; }
password_set_on=$(password_date)
update_page=$(browser_get "$reset_browser" "$link" || true)
check "the new-password page asks for the password twice, in the Pixora look (AC3)" test \
  "$(tr -d '\n' <<<"$update_page" | grep -c -E '<title>Pixora</title>.*pixora.css.*name="password-new".*name="password-confirm"')" = 1
check "the new-password page has no \"Sign out from other devices\" box, only a hidden logout-sessions=on (R10)" test \
  "$(grep -c 'type="checkbox"' <<<"$update_page")$(grep -c '<input type="hidden" name="logout-sessions" value="on"' <<<"$update_page")" = 01
# Each answer is the page again with a new form action, so the next attempt posts to that one.
too_short=$(set_password "$reset_browser" "$update_page" short1 short1 || true)
check "a password under 8 characters says its rule (AC5)" test "$(feedback "$too_short")" = "The password must have at least 8 characters."
no_match=$(set_password "$reset_browser" "$too_short" "$good_password" "${good_password}x" || true)
check "passwords that don't match say so (AC5)" test "$(field_error password-confirm "$no_match")" = "The two passwords don't match."
check "the two refused attempts left the password as it was (AC5)" test "$(password_date)" = "$password_set_on"
set_password "$reset_browser" "$no_match" "$good_password" "$good_password" >/dev/null || true
check "the reset signs the browser in: it ends at the app's callback with a code (AC3)" grep -q 'code=' "$cookies.location"
check "a valid new password replaces the old one (AC3)" test "$(password_date)" != "$password_set_on"
after=$(api "$admin/users/$forgot_id/sessions" | jq -c '[.[].id]')
check "the session opened before the reset is gone, and the reset browser has its own (R10, AC8)" test \
  "$(jq -n --argjson b "$before" --argjson a "$after" '($b | length) == 1 and ($a | length) == 1 and ($a[0] != $b[0])')" = true

used=$(browser_get "$reset_browser" "$link" || true)
used_fresh=$(browser_get "$(new_browser)" "$link" || true)
new_link_href() { sed -n 's/.*id="pixora-new-reset-link"[^>]*href="\([^"]*\)".*/\1/p' <<<"$1" | head -1 | sed 's/&amp;/\&/g; s#^/#http://keycloak.localhost:8180/#'; }
check "a used link says it is no longer valid and offers a new link, in the Pixora look (AC6)" test \
  "$(tr -d '\n' <<<"$used" | grep -c -E '<title>Pixora</title>.*pixora.css.*This link is no longer valid\..*pixora-new-reset-link')" = 1
check "a used link opened in another browser says the same (AC6)" test \
  "$(tr -d '\n' <<<"$used_fresh" | grep -c -E 'This link is no longer valid\..*pixora-new-reset-link')" = 1
check "the new-link button works with no login in progress: it opens the request form (AC6)" test \
  "$(browser_get "$(new_browser)" "$(new_link_href "$used_fresh")" | grep -c 'id="kc-reset-password-form"')" = 1

# Keycloak sends the same message key for a used link and for a login form posted twice (back button, second tab):
# the login page must not talk about a link then.
stale_browser=$(new_browser)
stale_action=$(form_action "$(browser_get "$stale_browser" "$authorize_url")")
browser_get "$stale_browser" "$stale_action" --data-urlencode username=forgot.user --data-urlencode password=wrong-password-5 >/dev/null || true
stale=$(browser_get "$stale_browser" "$stale_action" --data-urlencode username=forgot.user --data-urlencode password=wrong-password-5 || true)
check "a login form posted twice says the page expired, not that a link is invalid (AC6)" test \
  "$(feedback "$stale")" = "This page has expired. Please try again."

# The link opened in another browser: the password is changed, and Keycloak ends on its info page.
clear_inbox || true
ask_for_reset "$(new_browser)" forgot.user >/dev/null || true
other_browser=$(new_browser)
other_update=$(browser_get "$other_browser" "$(last_link || true)" || true)
changed=$(set_password "$other_browser" "$other_update" "$good_password" "$good_password" || true)
check "a reset with no login in progress says the password was changed and links to the app" test \
  "$(tr -d '\n' <<<"$changed" | grep -c -E 'Password changed.*Your password was changed\..*href="http://localhost:8081/welcome"')" = 1

# An expired link, with a one-second lifespan: no login in progress (error page) and one in progress (login page).
set_reset_link_lifespan 1
clear_inbox || true
progress_browser=$(new_browser)
ask_for_reset "$progress_browser" forgot.user >/dev/null || true
expired_link=$(last_link || true)
sleep 2
expired=$(browser_get "$(new_browser)" "$expired_link" || true)
expired_in_progress=$(browser_get "$progress_browser" "$expired_link" || true)
set_reset_link_lifespan 1800
check "an expired link with no login in progress says so and offers a new link (AC7)" test \
  "$(tr -d '\n' <<<"$expired" | grep -c -E '<title>Pixora</title>.*pixora.css.*This link has expired\..*pixora-new-reset-link')" = 1
check "an expired link with a login in progress says so on the login page, next to \"Forgot password?\" (AC7)" test \
  "$(feedback "$expired_in_progress")" = 'This link has expired. Choose "Forgot password?" to get a new one.' -a \
  "$(grep -c 'id="kc-form-login"' <<<"$expired_in_progress")" = 1

gateway_login login.user "$login_password" "$jar" >/dev/null
sleep 12
check "after the idle timeout the current user is 401 again (AC8)" test "$(status -b "$jar" "$gateway/api/v1/me")" = 401

if [ "$failures" -gt 0 ]; then echo "$failures check(s) failed"; exit 1; fi
echo "All checks passed"
