-- Apply once with the WebOS migration owner. Runtime roles are assigned by deployment.
CREATE SCHEMA webos_qcodex;
REVOKE ALL ON SCHEMA webos_qcodex FROM PUBLIC;

CREATE TABLE webos_qcodex.thread (
    owner text NOT NULL REFERENCES webos_identity.account(subject) ON DELETE CASCADE,
    thread_id uuid NOT NULL,
    -- One native name per thread, independent of the number of rollouts.
    -- A fresh UUID also distinguishes a deleted and recreated conversation.
    native_name text CHECK (char_length(native_name) BETWEEN 1 AND 120),
    name_version uuid NOT NULL DEFAULT gen_random_uuid(),
    PRIMARY KEY (owner, thread_id)
);

-- Timestamps in rollout filenames are local calendar values, not instants.
-- A revert can start a distinct immutable rollout for the same thread.
CREATE TABLE webos_qcodex.rollout (
    owner text NOT NULL,
    rollout_id uuid NOT NULL,
    thread_id uuid NOT NULL,
    file_time timestamp(0) without time zone NOT NULL,
    byte_count integer NOT NULL CHECK (byte_count BETWEEN 1 AND 67108864),
    record_count integer NOT NULL CHECK (record_count BETWEEN 1 AND byte_count),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
    cwd text NOT NULL CHECK (char_length(cwd) BETWEEN 1 AND 4096),
    updated timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (owner, rollout_id),
    FOREIGN KEY (owner, thread_id) REFERENCES webos_qcodex.thread ON DELETE CASCADE
);
CREATE INDEX rollout_thread ON webos_qcodex.rollout(owner, thread_id);
CREATE INDEX rollout_picker ON webos_qcodex.rollout(owner, updated DESC, rollout_id);

-- Opaque UTF-8 including the terminating LF. Native ordinals may be absent or
-- offset, so the database key is the physical line number starting at one.
CREATE TABLE webos_qcodex.record (
    owner text NOT NULL,
    rollout_id uuid NOT NULL,
    line_number integer NOT NULL CHECK (line_number > 0),
    line bytea NOT NULL CHECK (octet_length(line) > 1 AND get_byte(line, octet_length(line) - 1) = 10),
    PRIMARY KEY (owner, rollout_id, line_number),
    FOREIGN KEY (owner, rollout_id) REFERENCES webos_qcodex.rollout ON DELETE CASCADE
);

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
