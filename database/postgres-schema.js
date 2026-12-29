const MAILBOX_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS emails (
    id TEXT PRIMARY KEY,
    message_id TEXT,
    type TEXT NOT NULL DEFAULT 'inbox',
    subject TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    body_html TEXT NOT NULL DEFAULT '',
    from_address TEXT NOT NULL DEFAULT '',
    to_address TEXT NOT NULL DEFAULT '',
    cc_address TEXT NOT NULL DEFAULT '',
    bcc_address TEXT NOT NULL DEFAULT '',
    date_value TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    name TEXT NOT NULL DEFAULT '',
    image TEXT NOT NULL DEFAULT '',
    read BOOLEAN NOT NULL DEFAULT FALSE,
    starred BOOLEAN NOT NULL DEFAULT FALSE,
    bin BOOLEAN NOT NULL DEFAULT FALSE,
    archived BOOLEAN NOT NULL DEFAULT FALSE,
    spam BOOLEAN NOT NULL DEFAULT FALSE,
    in_inbox BOOLEAN NOT NULL DEFAULT TRUE,
    labels JSONB NOT NULL DEFAULT '[]'::jsonb,
    references_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    in_reply_to TEXT NOT NULL DEFAULT '',
    read_summary TEXT NOT NULL DEFAULT '',
    read_summary_status TEXT NOT NULL DEFAULT '',
    read_summary_at TIMESTAMPTZ,
    read_aloud_status TEXT NOT NULL DEFAULT '',
    imap_mailbox TEXT NOT NULL DEFAULT 'INBOX',
    imap_uid TEXT NOT NULL DEFAULT '',
    imap_deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS emails_message_id_unique_idx
ON emails (message_id)
WHERE message_id IS NOT NULL AND message_id <> '';

CREATE INDEX IF NOT EXISTS emails_in_reply_to_idx
ON emails (in_reply_to)
WHERE in_reply_to <> '';

CREATE INDEX IF NOT EXISTS emails_references_json_gin_idx
ON emails USING GIN (references_json);

CREATE INDEX IF NOT EXISTS emails_date_value_idx
ON emails (date_value DESC);

CREATE INDEX IF NOT EXISTS emails_thread_subject_idx
ON emails (LOWER(REGEXP_REPLACE(subject, '^((re|fwd|fw):\\s*)+', '', 'i')));

CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    email_id TEXT NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
    attachment_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    size BIGINT NOT NULL DEFAULT 0,
    storage_path TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS attachments_email_id_idx
ON attachments (email_id);

CREATE TABLE IF NOT EXISTS mailbox_ingest_jobs (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL,
    imap_mailbox TEXT NOT NULL DEFAULT 'INBOX',
    imap_uid TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    failure_reason TEXT NOT NULL DEFAULT '',
    server_delete_status TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS labels (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    color TEXT NOT NULL DEFAULT '#5f6368',
    user_id TEXT NOT NULL DEFAULT 'default'
);

CREATE TABLE IF NOT EXISTS contacts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    phone TEXT NOT NULL DEFAULT '',
    company TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    settings_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS dev_threads (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'idle',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS dev_messages (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES dev_threads(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'user',
    content TEXT NOT NULL DEFAULT '',
    meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS dev_messages_thread_idx
ON dev_messages (thread_id, created_at);

CREATE TABLE IF NOT EXISTS integration_audit_events (
    id BIGSERIAL PRIMARY KEY,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    request_id TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'api',
    credential_audience TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    resource_type TEXT NOT NULL DEFAULT '',
    resource_id TEXT NOT NULL DEFAULT '',
    status_code INTEGER NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS integration_audit_events_resource_idx
ON integration_audit_events (resource_type, resource_id, occurred_at DESC);
`;

const MAILBOX_SCHEMA_MIGRATIONS = [
    "ALTER TABLE emails ADD COLUMN IF NOT EXISTS read_summary_model TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE dev_threads ADD COLUMN IF NOT EXISTS usage JSONB NOT NULL DEFAULT '{}'::jsonb",
    'ALTER TABLE dev_threads ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ',
    'CREATE INDEX IF NOT EXISTS dev_threads_deleted_idx ON dev_threads (deleted_at)',
    'ALTER TABLE emails ADD COLUMN IF NOT EXISTS muted_until TIMESTAMPTZ',
    'ALTER TABLE emails ADD COLUMN IF NOT EXISTS snoozed_until TIMESTAMPTZ',
    'ALTER TABLE emails ADD COLUMN IF NOT EXISTS scheduled_send_at TIMESTAMPTZ',
    "ALTER TABLE emails ADD COLUMN IF NOT EXISTS preview_text TEXT NOT NULL DEFAULT ''",
    'CREATE INDEX IF NOT EXISTS emails_snoozed_until_idx ON emails (snoozed_until) WHERE snoozed_until IS NOT NULL',
    'CREATE INDEX IF NOT EXISTS emails_scheduled_send_at_idx ON emails (scheduled_send_at) WHERE scheduled_send_at IS NOT NULL',
    'CREATE INDEX IF NOT EXISTS emails_inbox_date_idx ON emails (date_value DESC) WHERE in_inbox = TRUE AND bin = FALSE AND archived = FALSE AND spam = FALSE',
    'CREATE INDEX IF NOT EXISTS emails_flags_date_idx ON emails (bin, spam, archived, date_value DESC)',
    'CREATE INDEX IF NOT EXISTS emails_type_date_idx ON emails (type, date_value DESC)',
    'CREATE INDEX IF NOT EXISTS emails_labels_gin_idx ON emails USING GIN (labels)',
    'CREATE INDEX IF NOT EXISTS emails_unread_idx ON emails (date_value DESC) WHERE read = FALSE',
    "CREATE INDEX IF NOT EXISTS emails_fts_idx ON emails USING GIN (to_tsvector('simple', COALESCE(subject, '') || ' ' || COALESCE(from_address, '') || ' ' || COALESCE(to_address, '') || ' ' || COALESCE(body, '')))"
];

export const ensurePostgresSchema = async (pool) => {
    if (!pool?.query) {
        throw new Error('A Postgres pool with query(sql) is required.');
    }

    await pool.query(MAILBOX_SCHEMA_SQL);
    for (const statement of MAILBOX_SCHEMA_MIGRATIONS) {
        await pool.query(statement);
    }
};

export { MAILBOX_SCHEMA_SQL };
