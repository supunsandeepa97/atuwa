-- Atuwa, migration 004: older versions of a page.
-- It only ADDS two tables. No existing row is changed or removed.
--
-- A version is the whole body of a page as it was before a change (src/data/history.ts decides
-- when one is kept). It is packed JSON, not rows in `blocks`: it takes little room, and search,
-- links and backlinks never see it. Versions go with their page when it is deleted for good.

create table page_versions (
  seq       integer primary key,
  id        text not null unique,
  page_id   text not null references pages(id) on delete cascade,
  title     text not null default '',      -- the title at that time (shown, not put back)
  saved_at  text not null,                 -- when the page had last been changed: what a person sees
  taken_at  text not null,                 -- when this version was written: spaces versions out
  reason    text not null default 'edit' check (reason in ('edit', 'restore')),
  hash      text not null,                 -- of the unpacked body: the same body is not kept twice in a row
  bytes     integer not null check (bytes >= 0),   -- size of `body`
  body      blob not null                  -- deflated JSON: a list of blocks in tree order
);
create index page_versions_page on page_versions (page_id, seq);

-- The stored files a version shows. The weekly clean-up of unused files leaves these alone.
create table version_files (
  version_id  text not null references page_versions(id) on delete cascade,
  file_id     text not null references files(id) on delete restrict,
  primary key (version_id, file_id)
) without rowid;
create index version_files_file on version_files (file_id);

insert into schema_migrations (version, name, applied_at)
values (4, 'page history', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
