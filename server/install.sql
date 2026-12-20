-- psql -X -v ON_ERROR_STOP=1 -v runtime=ROLE -f install.sql
-- One additive migration. Use a database owner that can reference
-- webos_identity.account and webos_inference.api_key.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
\ir schema.sql
\ir identity.sql
GRANT USAGE ON SCHEMA webos_qcodex TO :"runtime";
GRANT SELECT, INSERT, DELETE ON webos_qcodex.thread TO :"runtime";
GRANT UPDATE (native_name, name_version) ON webos_qcodex.thread TO :"runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON webos_qcodex.rollout TO :"runtime";
GRANT SELECT, INSERT ON webos_qcodex.record, webos_qcodex.billing_key TO :"runtime";
GRANT SELECT, INSERT, UPDATE ON webos_qcodex.goal_revision TO :"runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON webos_qcodex.goal TO :"runtime";
COMMIT;
