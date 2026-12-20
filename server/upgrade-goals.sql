-- psql -X -v ON_ERROR_STOP=1 -v runtime=ROLE -f upgrade-goals.sql
-- For an existing rollout schema. Leave the additive tables in place on downgrade.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

-- A revision without a goal is an explicit clear. No revision means a
-- transcript that has never had a checkpoint. Keep this block identical
-- to upgrade-goals.sql. Never store a guest database or permission state.
CREATE TABLE webos_qcodex.goal_revision (
    owner text NOT NULL,
    rollout_id uuid NOT NULL,
    version uuid NOT NULL DEFAULT gen_random_uuid(),
    request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    -- Last prefix covered by the checkpoint, including ordinary appends.
    -- A change without a matching checkpoint must not restore an old goal.
    covered_bytes integer NOT NULL CHECK (covered_bytes BETWEEN 1 AND 67108864),
    PRIMARY KEY (owner, rollout_id),
    FOREIGN KEY (owner, rollout_id) REFERENCES webos_qcodex.rollout ON DELETE CASCADE
);

CREATE TABLE webos_qcodex.goal (
    owner text NOT NULL,
    rollout_id uuid NOT NULL,
    goal_id uuid NOT NULL,
    objective text NOT NULL CHECK (char_length(objective) BETWEEN 1 AND 4000),
    status text NOT NULL CHECK (status IN (
        'active', 'paused', 'blocked', 'usage_limited', 'budget_limited', 'complete'
    )),
    token_budget bigint CHECK (token_budget > 0),
    tokens_used bigint NOT NULL CHECK (tokens_used >= 0),
    time_used_seconds bigint NOT NULL CHECK (time_used_seconds >= 0),
    created_at_ms bigint NOT NULL CHECK (created_at_ms >= 0),
    updated_at_ms bigint NOT NULL CHECK (updated_at_ms >= 0),
    PRIMARY KEY (owner, rollout_id),
    FOREIGN KEY (owner, rollout_id) REFERENCES webos_qcodex.goal_revision ON DELETE CASCADE
);
GRANT SELECT, INSERT, UPDATE ON webos_qcodex.goal_revision TO :"runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON webos_qcodex.goal TO :"runtime";
COMMIT;
