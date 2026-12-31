#!/bin/sh
# Runs once, on the first start of an empty data volume.
# Each service gets its own role and database; add the next ones here.
# PostgreSQL lets every role connect to every database (CONNECT is granted to PUBLIC), so a service
# that is attacked could list another service's tables. Every database, the ones the image creates
# and each new one, therefore gets REVOKE ALL ... FROM PUBLIC. Its owner and the admin keep access.
set -eu

psql -v ON_ERROR_STOP=1 -v keycloak_password="$KEYCLOAK_DB_PASSWORD" \
  -v user_password="$PIXORA_USER_DB_PASSWORD" \
  -v post_password="$PIXORA_POST_DB_PASSWORD" -v admin_db="${POSTGRES_DB:-$POSTGRES_USER}" \
  --username "$POSTGRES_USER" --dbname postgres <<'SQL'
CREATE ROLE keycloak LOGIN PASSWORD :'keycloak_password';
CREATE DATABASE keycloak OWNER keycloak;
CREATE ROLE pixora_user LOGIN PASSWORD :'user_password';
CREATE DATABASE pixora_user OWNER pixora_user;
CREATE ROLE pixora_post LOGIN PASSWORD :'post_password';
CREATE DATABASE pixora_post OWNER pixora_post;
REVOKE ALL ON DATABASE postgres, :"admin_db", keycloak, pixora_user, pixora_post FROM PUBLIC;
SQL
