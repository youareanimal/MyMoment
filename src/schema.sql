PRAGMA foreign_keys=ON;
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS games(id TEXT PRIMARY KEY,title TEXT);
INSERT OR IGNORE INTO games VALUES('lol','英雄联盟'),('val','无畏契约');
CREATE TABLE IF NOT EXISTS account_identities(game TEXT NOT NULL,account TEXT NOT NULL,display_name TEXT NOT NULL,seen INTEGER NOT NULL,complete INTEGER NOT NULL,PRIMARY KEY(game,account));
CREATE TABLE IF NOT EXISTS accounts(game TEXT,account TEXT,alias TEXT,PRIMARY KEY(game,account));
CREATE TABLE IF NOT EXISTS sources(path TEXT COLLATE NOCASE PRIMARY KEY,game TEXT,manual INTEGER);
CREATE TABLE IF NOT EXISTS scan_state(source TEXT PRIMARY KEY,fingerprint TEXT,count INTEGER);
CREATE TABLE IF NOT EXISTS matches(account TEXT,mid TEXT,meta TEXT,PRIMARY KEY(account,mid));
CREATE TABLE IF NOT EXISTS snapshots(account TEXT,mid TEXT,award TEXT,PRIMARY KEY(account,mid));
CREATE TABLE IF NOT EXISTS official(key TEXT PRIMARY KEY,account TEXT,mid TEXT,root TEXT,poster TEXT,size INTEGER,extra TEXT,processing INTEGER);
CREATE TABLE IF NOT EXISTS events(key TEXT,account TEXT,ms INTEGER,kind TEXT,PRIMARY KEY(key,ms,kind));
CREATE TABLE IF NOT EXISTS videos(
 id INTEGER PRIMARY KEY AUTOINCREMENT,key TEXT UNIQUE NOT NULL,path TEXT NOT NULL,game TEXT,
 account TEXT,mid TEXT,kind TEXT,source TEXT,size INTEGER,stamp INTEGER,identity TEXT,
 duration INTEGER,width INTEGER,height INTEGER,cover TEXT,issue TEXT,
 online INTEGER DEFAULT 1,hidden INTEGER DEFAULT 0,favorite INTEGER DEFAULT 0,digest TEXT,collection TEXT DEFAULT '');
CREATE INDEX IF NOT EXISTS identities ON videos(identity);
CREATE TABLE IF NOT EXISTS tags(name TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS video_tags(video INTEGER REFERENCES videos(id) ON DELETE CASCADE, tag TEXT REFERENCES tags(name),PRIMARY KEY(video,tag));
CREATE TABLE IF NOT EXISTS collections(name TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS settings_backups(id INTEGER PRIMARY KEY,adapter TEXT,version TEXT,created INTEGER);
CREATE TABLE IF NOT EXISTS preferences(key TEXT PRIMARY KEY,value TEXT);
CREATE TABLE IF NOT EXISTS lol_history(account TEXT,mid TEXT,fingerprint TEXT,meta TEXT,PRIMARY KEY(account,mid));
CREATE TABLE IF NOT EXISTS relocations(
 id INTEGER PRIMARY KEY AUTOINCREMENT,src TEXT UNIQUE COLLATE NOCASE,dst TEXT UNIQUE COLLATE NOCASE,
 game TEXT,phase TEXT,manifest TEXT);

-- Last successful scan of public, plaintext LoL logs. Not official matches or links.
CREATE TABLE IF NOT EXISTS lol_local_sessions(
 account TEXT NOT NULL, mid TEXT NOT NULL, hero TEXT, skin INTEGER,
 start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, reconnected INTEGER NOT NULL, closed INTEGER NOT NULL);

-- Rebuilt per scan; provenance is per field, never a synthetic official video link.
CREATE TABLE IF NOT EXISTS val_evidence_view(
 video INTEGER PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
 key TEXT NOT NULL, identity TEXT NOT NULL, size INTEGER NOT NULL, stamp INTEGER NOT NULL,
 mid TEXT NOT NULL, meta TEXT NOT NULL, sources TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS val_history(
 key TEXT PRIMARY KEY NOT NULL,account TEXT NOT NULL,mid TEXT NOT NULL,source TEXT NOT NULL,
 size INTEGER NOT NULL,stamp INTEGER NOT NULL,identity TEXT NOT NULL,meta TEXT NOT NULL,award TEXT NOT NULL);

-- Verified repair outputs do not replace or alter their source recording.
CREATE TABLE IF NOT EXISTS moov_repair_history(
  source_key TEXT NOT NULL,size INTEGER NOT NULL,stamp INTEGER NOT NULL,identity TEXT NOT NULL,
  output TEXT NOT NULL,output_size INTEGER NOT NULL,output_stamp INTEGER NOT NULL,
  output_identity TEXT NOT NULL,PRIMARY KEY(source_key,size,stamp,identity)
);

-- Exact fingerprint of a repaired output. Imported flags describe only this
-- particular successfully validated file, never an entire arbitrary directory.
CREATE TABLE IF NOT EXISTS moov_repair_artifacts(
  key TEXT NOT NULL,path TEXT NOT NULL,game TEXT NOT NULL,account TEXT NOT NULL,
  mid TEXT NOT NULL,kind TEXT NOT NULL,size INTEGER NOT NULL,stamp INTEGER NOT NULL,
  identity TEXT NOT NULL,meta TEXT NOT NULL,official INTEGER NOT NULL,
  imported INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(key,size,stamp,identity)
);
