-- Notifications that aren't about a post. Appeal answers and auto-mod notices
-- have no post to point at, but both columns were NOT NULL, so the whole write
-- failed: no appeal could be decided and auto-mod could not take anything down.
--
-- SQLite can't relax NOT NULL in place. Nothing references this table, so it is
-- copied and swapped. The highest used id is kept, so old ids never come back.

UPDATE sqlite_sequence SET name = '__notifications_keep__' WHERE name = 'notifications';

CREATE TABLE notifications_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_post_id INTEGER REFERENCES posts(id) ON DELETE CASCADE,
  reply_id INTEGER REFERENCES posts(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  read_at INTEGER,
  label TEXT,
  CHECK (read_at IS NULL OR read_at >= created_at)
);
INSERT INTO notifications_new (id, user_id, target_post_id, reply_id, created_at, read_at, label)
  SELECT id, user_id, target_post_id, reply_id, created_at, read_at, label FROM notifications;
DROP TABLE notifications;
ALTER TABLE notifications_new RENAME TO notifications;
CREATE INDEX idx_notifications_user ON notifications(user_id, id DESC);

UPDATE sqlite_sequence SET seq = (SELECT seq FROM sqlite_sequence WHERE name = '__notifications_keep__')
  WHERE name = 'notifications' AND EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = '__notifications_keep__');
DELETE FROM sqlite_sequence WHERE name = '__notifications_keep__';
