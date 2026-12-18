-- The owner lives in api_key. This relation marks service-managed qcodex
-- identities so an ordinary API key with the same display label cannot be
-- mistaken for a WebOS qcodex session.
CREATE TABLE webos_qcodex.billing_key (
    key_id uuid PRIMARY KEY REFERENCES webos_inference.api_key(id) ON DELETE CASCADE
);
