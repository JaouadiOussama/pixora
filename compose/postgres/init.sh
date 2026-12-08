#!/bin/sh
# Runs once, on the first start of an empty data volume.
# Each service gets its own role and database; add the next ones here.
set -eu

psql -v ON_ERROR_STOP=1 -v keycloak_password="$KEYCLOAK_DB_PASSWORD" \
  -v user_password="$PIXORA_USER_DB_PASSWORD" --username "$POSTGRES_USER" --dbname postgres <<'SQL'
CREATE ROLE keycloak LOGIN PASSWORD :'keycloak_password';
CREATE DATABASE keycloak OWNER keycloak;
REVOKE ALL ON DATABASE keycloak FROM PUBLIC;
CREATE ROLE pixora_user LOGIN PASSWORD :'user_password';
CREATE DATABASE pixora_user OWNER pixora_user;
REVOKE ALL ON DATABASE pixora_user FROM PUBLIC;
SQL
