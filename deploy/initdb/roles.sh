#!/bin/sh
# Runs once, as the postgres image's first-run set-up, before migrations.
# Passwords come from the secret files through psql's backticks, so none is on a command line.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<'SQL'
\set owner_pw `cat /run/secrets/aios_owner_password`
\set auth_pw `cat /run/secrets/aios_auth_password`
\set app_pw `cat /run/secrets/aios_app_password`
create role aios_owner login nosuperuser nocreaterole nocreatedb noreplication bypassrls password :'owner_pw';
create role aios_auth login nosuperuser nocreaterole nocreatedb noreplication nobypassrls password :'auth_pw';
create role aios_app login nosuperuser nocreaterole nocreatedb noreplication nobypassrls password :'app_pw';
-- Owned by aios_owner, so migration 0001 can revoke TEMPORARY from public.
create database aios owner aios_owner;
\connect aios
-- aios_owner may not create a schema owned by another role.
create schema auth authorization aios_auth;
SQL
