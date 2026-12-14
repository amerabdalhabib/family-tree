// Tables are created (and older single-tree databases upgraded) automatically on first request.
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
    pass TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user', created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS trees (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, created_by TEXT, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS tree_members (
    tree_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, joined_at INTEGER NOT NULL,
    PRIMARY KEY (tree_id, user_id))`,
  `CREATE INDEX IF NOT EXISTS tree_members_user ON tree_members (user_id)`,
  `CREATE TABLE IF NOT EXISTS invites (
    token TEXT PRIMARY KEY, tree_id TEXT, role TEXT NOT NULL, created_by TEXT,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_by TEXT)`,
  `CREATE TABLE IF NOT EXISTS people (
    tree_id TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL,
    updated_by TEXT, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (tree_id, id))`,
  `CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT, tree_id TEXT, at INTEGER NOT NULL, user_id TEXT,
    action TEXT, person_id TEXT, summary TEXT)`,
  `CREATE TABLE IF NOT EXISTS resets (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, window_start INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`,
  `CREATE TABLE IF NOT EXISTS email_codes (
    user_id TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, sent_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS mail_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT, to_email TEXT,
    ok INTEGER NOT NULL, via TEXT, error TEXT)`,
];

// Run after SCHEMA, once the people table is known to have the tree_id column.
export const INDEXES = [
  `CREATE INDEX IF NOT EXISTS people_tree_updated ON people (tree_id, updated_at)`,
  `CREATE INDEX IF NOT EXISTS activity_tree ON activity (tree_id, id)`,
  `CREATE INDEX IF NOT EXISTS users_created ON users (created_at)`,
];

// Columns added after the first release: [table, column, definition].
// `verified` defaults to 1 so accounts made before email verification existed keep working;
// new sign-ups are inserted with verified = 0.
export const ADDED_COLUMNS = [
  ['users', 'lang', 'TEXT'],
  ['users', 'verified', 'INTEGER NOT NULL DEFAULT 1'],
  ['users', 'ip', 'TEXT'],
  ['users', 'country', 'TEXT'],
  ['users', 'last_login_at', 'INTEGER'],
  ['users', 'logins', 'INTEGER NOT NULL DEFAULT 0'],
];

// Upgrade a version-1 (single tree) database: everything becomes one tree,
// the old owner(s) become owners of it and site admins.
export function legacyMigration(treeId, title, now) {
  return [
    ['INSERT INTO trees (id, title, created_by, created_at) VALUES (?, ?, NULL, ?)', [treeId, title, now]],
    ['INSERT OR IGNORE INTO tree_members (tree_id, user_id, role, joined_at) SELECT ?, id, role, created_at FROM users', [treeId]],
    [`CREATE TABLE people_v2 (
      tree_id TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL,
      updated_by TEXT, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (tree_id, id))`, []],
    ['INSERT INTO people_v2 (tree_id, id, data, updated_at, updated_by, deleted) SELECT ?, id, data, updated_at, updated_by, deleted FROM people', [treeId]],
    ['DROP TABLE people', []],
    ['ALTER TABLE people_v2 RENAME TO people', []],
    ['ALTER TABLE invites ADD COLUMN tree_id TEXT', []],
    ['UPDATE invites SET tree_id = ?', [treeId]],
    ['ALTER TABLE activity ADD COLUMN tree_id TEXT', []],
    ['UPDATE activity SET tree_id = ?', [treeId]],
    ["UPDATE users SET role = CASE WHEN role = 'owner' THEN 'admin' ELSE 'user' END", []],
  ];
}
