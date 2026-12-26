-- NotesApp, phase 1 schema (migration 001)
-- SQLite, opened through Node's built-in node:sqlite. Single user, one local file.
--
-- Set by the app on every connection (these are not stored in the file):
--   PRAGMA foreign_keys = ON;      -- SQLite leaves foreign keys OFF unless told
--   PRAGMA journal_mode = WAL;
--   PRAGMA synchronous = NORMAL;
--   PRAGMA busy_timeout = 5000;
--
-- Conventions
--   id          text, UUIDv7 made in the app (sorts by creation time)
--   seq         integer primary key, only there to give full-text search a stable row number
--   times       text, ISO 8601 in UTC, e.g. 2026-11-29T15:42:00.000Z
--   position    text, a fractional ordering key; siblings sort by (position, id)
--   json        text checked with json_valid()
--   no owner column and no access rules: one user, no accounts
--   block.type is checked in the app's data layer, not by a CHECK, because new
--   block types arrive in every phase and SQLite cannot alter a CHECK in place

create table schema_migrations (
  version     integer primary key,
  name        text not null,
  applied_at  text not null
);

create table settings (
  key         text primary key,
  value       text not null check (json_valid(value)),
  updated_at  text not null
) without rowid;

-- Uploaded files live on disk under files\; this table is the index.
create table files (
  seq            integer primary key,
  id             text not null unique,
  original_name  text not null,
  mime           text not null,
  size_bytes     integer not null check (size_bytes >= 0),
  sha256         text not null,
  rel_path       text not null unique,
  created_at     text not null
);
create index files_sha256 on files (sha256);

create table pages (
  seq                 integer primary key,
  id                  text not null unique,
  parent_id           text references pages(id) on delete cascade,   -- null = top level
  title               text not null default '',
  icon_emoji          text,
  icon_file_id        text references files(id) on delete set null,
  cover_file_id       text references files(id) on delete set null,
  position            text not null,
  is_favourite        integer not null default 0 check (is_favourite in (0, 1)),
  favourite_position  text,
  font                text not null default 'default' check (font in ('default', 'serif', 'mono')),
  small_text          integer not null default 0 check (small_text in (0, 1)),
  full_width          integer not null default 0 check (full_width in (0, 1)),
  is_locked           integer not null default 0 check (is_locked in (0, 1)),
  revision            integer not null default 0,     -- +1 on every saved change to the page body
  trashed_at          text,
  trashed_root_id     text,     -- the page the user actually trashed; equals id on that page itself
  last_opened_at      text,
  created_at          text not null,
  updated_at          text not null,
  check (parent_id is null or parent_id <> id),
  check ((trashed_at is null) = (trashed_root_id is null)),
  check (icon_emoji is null or icon_file_id is null)
);
create index pages_parent       on pages (parent_id, position);
create index pages_trashed      on pages (trashed_at) where trashed_at is not null;
create index pages_trashed_root on pages (trashed_root_id) where trashed_root_id is not null;
create index pages_favourite    on pages (favourite_position) where is_favourite = 1;
create index pages_recent       on pages (last_opened_at) where last_opened_at is not null;
create index pages_updated      on pages (updated_at);
create index pages_icon_file    on pages (icon_file_id) where icon_file_id is not null;
create index pages_cover_file   on pages (cover_file_id) where cover_file_id is not null;

-- A page can never be moved inside itself or one of its own sub-pages.
create trigger pages_no_cycle
before update of parent_id on pages
when new.parent_id is not null
begin
  select raise(abort, 'a page cannot be moved inside itself')
  where exists (
    with recursive up(id) as (
      select new.parent_id
      union all
      select p.parent_id from pages p join up on p.id = up.id
      where p.parent_id is not null
    )
    select 1 from up where id = new.id
  );
end;

create table blocks (
  seq              integer primary key,
  id               text not null unique,
  page_id          text not null references pages(id) on delete cascade,
  parent_block_id  text references blocks(id) on delete cascade,     -- null = top of the page
  type             text not null,
  props            text not null default '{}' check (json_valid(props)),
  content          text not null default '[]' check (json_valid(content)),   -- rich text runs
  plain_text       text not null default '',      -- the same text without formatting, for search
  ref_page_id      text references pages(id) on delete set null,    -- sub-page and link-to-page blocks
  position         text not null,
  created_at       text not null,
  updated_at       text not null,
  check (parent_block_id is null or parent_block_id <> id)
);
create index blocks_tree     on blocks (page_id, parent_block_id, position);
create index blocks_parent   on blocks (parent_block_id) where parent_block_id is not null;
create index blocks_ref_page on blocks (ref_page_id) where ref_page_id is not null;

-- Deleting a page for good also removes the sub-page block that showed it in its parent.
create trigger pages_drop_child_block
before delete on pages
begin
  delete from blocks where ref_page_id = old.id and type = 'child_page';
end;

-- Backlinks: which blocks point at which pages.
create table page_links (
  source_block_id  text not null references blocks(id) on delete cascade,
  source_page_id   text not null references pages(id) on delete cascade,
  target_page_id   text not null references pages(id) on delete cascade,
  kind             text not null check (kind in ('mention', 'link_to_page', 'text_link')),
  primary key (source_block_id, target_page_id, kind)
) without rowid;
create index page_links_target on page_links (target_page_id);
create index page_links_source on page_links (source_page_id);

-- Which blocks use which uploaded files. A file cannot be removed while a block uses it.
create table block_files (
  block_id  text not null references blocks(id) on delete cascade,
  file_id   text not null references files(id) on delete restrict,
  primary key (block_id, file_id)
) without rowid;
create index block_files_file on block_files (file_id);

-- Open windows and tabs, so the app reopens as it was left.
create table windows (
  id                 text primary key,
  bounds             text not null check (json_valid(bounds)),
  sidebar_width      integer not null default 240 check (sidebar_width between 160 and 600),
  sidebar_collapsed  integer not null default 0 check (sidebar_collapsed in (0, 1)),
  position           integer not null,
  updated_at         text not null
) without rowid;

create table tabs (
  id          text primary key,
  window_id   text not null references windows(id) on delete cascade,
  page_id     text references pages(id) on delete set null,
  position    integer not null,
  is_active   integer not null default 0 check (is_active in (0, 1)),
  scroll_top  integer not null default 0,
  history     text not null default '[]' check (json_valid(history))    -- back / forward list of page ids
) without rowid;
create index tabs_window on tabs (window_id, position);
create index tabs_page   on tabs (page_id) where page_id is not null;

-- Full-text search. Kept in step by triggers, so a save can never forget the index.
create virtual table pages_fts using fts5(
  title,
  content = 'pages', content_rowid = 'seq',
  tokenize = 'unicode61 remove_diacritics 2'
);
create trigger pages_fts_insert after insert on pages begin
  insert into pages_fts (rowid, title) values (new.seq, new.title);
end;
create trigger pages_fts_delete after delete on pages begin
  insert into pages_fts (pages_fts, rowid, title) values ('delete', old.seq, old.title);
end;
create trigger pages_fts_update after update of title on pages begin
  insert into pages_fts (pages_fts, rowid, title) values ('delete', old.seq, old.title);
  insert into pages_fts (rowid, title) values (new.seq, new.title);
end;

create virtual table blocks_fts using fts5(
  plain_text,
  content = 'blocks', content_rowid = 'seq',
  tokenize = 'unicode61 remove_diacritics 2'
);
create trigger blocks_fts_insert after insert on blocks begin
  insert into blocks_fts (rowid, plain_text) values (new.seq, new.plain_text);
end;
create trigger blocks_fts_delete after delete on blocks begin
  insert into blocks_fts (blocks_fts, rowid, plain_text) values ('delete', old.seq, old.plain_text);
end;
create trigger blocks_fts_update after update of plain_text on blocks begin
  insert into blocks_fts (blocks_fts, rowid, plain_text) values ('delete', old.seq, old.plain_text);
  insert into blocks_fts (rowid, plain_text) values (new.seq, new.plain_text);
end;

insert into schema_migrations (version, name, applied_at)
values (1, 'phase 1: pages, blocks, links, files, tabs, search', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
