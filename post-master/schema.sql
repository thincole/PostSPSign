-- Shopee Post Master (post.aptm.io.vn) — Standalone PostgreSQL Schema on Samsung SM-G990E Master

CREATE TABLE IF NOT EXISTS machines (
  machine_id TEXT PRIMARY KEY,
  hostname TEXT NOT NULL DEFAULT '',
  local_url TEXT NOT NULL DEFAULT '',
  app_version TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'online',
  metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL DEFAULT '',
  cookie TEXT NOT NULL DEFAULT '',
  proxy TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT 'vn',
  is_active INTEGER NOT NULL DEFAULT 1,
  mcn_end_at BIGINT,
  mcn_checked_at BIGINT,
  mcn_name TEXT NOT NULL DEFAULT '',
  mcn_status TEXT NOT NULL DEFAULT '',
  mcn_days_left INTEGER,
  shopee_username TEXT NOT NULL DEFAULT '',
  created_at TEXT DEFAULT '',
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_country ON users(country);
CREATE INDEX IF NOT EXISTS idx_users_active ON users(is_active);
CREATE INDEX IF NOT EXISTS idx_users_mcn_status ON users(mcn_status);
CREATE INDEX IF NOT EXISTS idx_users_username ON users(lower(username));

CREATE TABLE IF NOT EXISTS threads (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  videos_uploaded INTEGER NOT NULL DEFAULT 0,
  count_video_upload INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  status TEXT NOT NULL DEFAULT 'inprogress',
  delaytime INTEGER DEFAULT 1,
  delaytime_count INTEGER DEFAULT 0,
  delay_min INTEGER DEFAULT 60,
  delay_max INTEGER DEFAULT 180,
  next_run_at BIGINT DEFAULT 0,
  proxy_host TEXT,
  proxy_port INTEGER,
  proxy_username TEXT,
  proxy_password TEXT,
  caption TEXT,
  upload_mode TEXT DEFAULT 'normal',
  auto_fill_products INTEGER DEFAULT 0,
  country TEXT NOT NULL DEFAULT 'vn',
  is_duet INTEGER DEFAULT 0,
  created_at TEXT DEFAULT '',
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_threads_user_id ON threads(user_id);
CREATE INDEX IF NOT EXISTS idx_threads_status ON threads(status);
CREATE INDEX IF NOT EXISTS idx_threads_country ON threads(country);

CREATE TABLE IF NOT EXISTS video_tasks (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  video_path TEXT NOT NULL DEFAULT '',
  video_filename TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL DEFAULT '',
  products TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  error TEXT,
  post_id TEXT,
  video_link TEXT,
  excel_row INTEGER,
  created_at TEXT DEFAULT '',
  completed_at TEXT,
  video_deleted INTEGER DEFAULT 0,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tasks_user_status ON video_tasks(user_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON video_tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_completed_at ON video_tasks(completed_at DESC);
CREATE INDEX IF NOT EXISTS idx_tasks_username ON video_tasks(lower(username));

CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  error TEXT,
  post_id TEXT,
  failed_function TEXT,
  extra_info TEXT,
  created_at TEXT DEFAULT '',
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_logs_status ON logs(status);
CREATE INDEX IF NOT EXISTS idx_logs_username ON logs(lower(username));
CREATE INDEX IF NOT EXISTS idx_logs_created ON logs(created_at DESC);

CREATE TABLE IF NOT EXISTS proxies (
  id INTEGER PRIMARY KEY,
  proxy TEXT NOT NULL,
  ping INTEGER,
  created_at TEXT DEFAULT '',
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS config (
  id INTEGER PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS remote_commands (
  id SERIAL PRIMARY KEY,
  machine_id TEXT NOT NULL DEFAULT 'ALL',
  action TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'queued',
  result JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_remote_cmds_status ON remote_commands(status, id);

-- Ensure autonomous Master inserts get auto-incrementing IDs cleanly above synced max IDs
CREATE SEQUENCE IF NOT EXISTS users_id_seq;
ALTER TABLE users ALTER COLUMN id SET DEFAULT nextval('users_id_seq');
SELECT setval('users_id_seq', GREATEST(COALESCE((SELECT MAX(id) FROM users), 0), 1));

CREATE SEQUENCE IF NOT EXISTS threads_id_seq;
ALTER TABLE threads ALTER COLUMN id SET DEFAULT nextval('threads_id_seq');
SELECT setval('threads_id_seq', GREATEST(COALESCE((SELECT MAX(id) FROM threads), 0), 1));

CREATE SEQUENCE IF NOT EXISTS video_tasks_id_seq;
ALTER TABLE video_tasks ALTER COLUMN id SET DEFAULT nextval('video_tasks_id_seq');
SELECT setval('video_tasks_id_seq', GREATEST(COALESCE((SELECT MAX(id) FROM video_tasks), 0), 1));

CREATE SEQUENCE IF NOT EXISTS logs_id_seq;
ALTER TABLE logs ALTER COLUMN id SET DEFAULT nextval('logs_id_seq');
SELECT setval('logs_id_seq', GREATEST(COALESCE((SELECT MAX(id) FROM logs), 0), 1));

CREATE SEQUENCE IF NOT EXISTS proxies_id_seq;
ALTER TABLE proxies ALTER COLUMN id SET DEFAULT nextval('proxies_id_seq');
SELECT setval('proxies_id_seq', GREATEST(COALESCE((SELECT MAX(id) FROM proxies), 0), 1));
