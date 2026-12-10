CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- A "document" is the logical thing the user cares about ("Employee Handbook").
-- Each upload of it is a version. Only current_version_id is ever searched.
CREATE TABLE IF NOT EXISTS documents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title              text NOT NULL,
  current_version_id uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS documents_user_idx ON documents(user_id);

CREATE TABLE IF NOT EXISTS document_versions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id  uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version_no   int  NOT NULL,
  filename     text NOT NULL,
  mime_type    text NOT NULL,
  size_bytes   int  NOT NULL,
  sha256       text NOT NULL,
  -- processing -> ready | failed. superseded = an older version whose content was purged.
  status       text NOT NULL CHECK (status IN ('processing','ready','failed','superseded')),
  error        text,
  page_count   int,
  chunk_count  int,
  warnings     jsonb NOT NULL DEFAULT '[]',
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, version_no)
);
CREATE INDEX IF NOT EXISTS versions_user_idx ON document_versions(user_id);

DO $$ BEGIN
  ALTER TABLE documents ADD CONSTRAINT documents_current_version_fk
    FOREIGN KEY (current_version_id) REFERENCES document_versions(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS chunks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_id  uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  ord         int  NOT NULL,
  page_start  int,
  page_end    int,
  heading     text,
  content     text NOT NULL,
  embedding   vector(384) NOT NULL,
  tsv         tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce(heading,'') || ' ' || content)) STORED
);
CREATE INDEX IF NOT EXISTS chunks_user_version_idx ON chunks(user_id, version_id);
CREATE INDEX IF NOT EXISTS chunks_tsv_idx ON chunks USING gin(tsv);
CREATE INDEX IF NOT EXISTS chunks_embedding_idx ON chunks USING hnsw (embedding vector_cosine_ops);

CREATE TABLE IF NOT EXISTS conversations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS conversations_user_idx ON conversations(user_id);

CREATE TABLE IF NOT EXISTS messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('user','assistant')),
  -- For assistant messages: segments [{text, citations:[sourceIdx...]}] and sources [{...}].
  content         text NOT NULL,
  segments        jsonb,
  sources         jsonb,
  -- answered | not_found | unsupported (text with no citations) | error | redacted | stale
  status          text NOT NULL DEFAULT 'answered',
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_conv_idx ON messages(conversation_id, created_at);

-- Which document versions an answer drew on. Lets us redact answers when a document is
-- deleted and flag answers whose source was replaced by a newer version.
CREATE TABLE IF NOT EXISTS message_sources (
  message_id  uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  document_id uuid NOT NULL,
  version_id  uuid NOT NULL,
  PRIMARY KEY (message_id, version_id)
);
CREATE INDEX IF NOT EXISTS message_sources_doc_idx ON message_sources(document_id);
CREATE INDEX IF NOT EXISTS message_sources_version_idx ON message_sources(version_id);
