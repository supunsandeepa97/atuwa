-- NotesApp, phase 2 schema (migration 002): databases
-- Runs on top of migration 001 (001_pages.sql). It only ADDS: new tables, two new columns
-- on pages, triggers. No phase 1 row is changed or removed. The app writes a backup copy of the
-- database file before it runs this (data/db.ts, backupBeforeMigrate).
--
-- The model:
--   a database is a page (pages.kind = 'database') with one row in `databases`
--   it holds one or more data sources; a data source has properties and rows
--   a row is a page: parent_id = the database page, data_source_id = its data source
--   the title of a row is pages.title (the title property has no stored values)
--   every other value is one row in property_values (page, property, JSON value)
--   a view belongs to a database and shows one data source; its settings are JSON
--   an inline database is shown in its host page by a 'child_database' block, the same way a
--   'child_page' block shows a sub-page
--
-- Same conventions as 001: ids are UUIDv7 text, times ISO 8601 UTC text, positions are
-- fractional order keys, JSON checked with json_valid(). Property types and view layouts are
-- checked in the data layer, not by CHECK, because the lists grow in every milestone.

-- ---------- databases ----------

create table databases (
  page_id      text primary key references pages(id) on delete cascade,
  is_inline    integer not null default 0 check (is_inline in (0, 1)),
  description  text not null default '' ,                  -- plain text for now (rich text later)
  is_locked    integer not null default 0 check (is_locked in (0, 1)),   -- structure locked
  created_at   text not null,
  updated_at   text not null
) without rowid;

create table data_sources (
  seq          integer primary key,
  id           text not null unique,
  database_id  text not null references databases(page_id) on delete cascade,
  title        text not null default '',
  position     text not null,
  created_at   text not null,
  updated_at   text not null
);
create index data_sources_database on data_sources (database_id, position);

create table properties (
  seq             integer primary key,
  id              text not null unique,
  data_source_id  text not null references data_sources(id) on delete cascade,
  name            text not null,
  type            text not null,
  config          text not null default '{}' check (json_valid(config)),
  description     text not null default '',
  position        text not null,          -- order on the row page and for new views
  deleted_at      text,                    -- set = in the deleted-properties bin (values kept)
  created_at      text not null,
  updated_at      text not null,
  check (name <> ''),
  check (type <> 'title' or deleted_at is null)
);
create index properties_source on properties (data_source_id, position);
-- exactly one title property per data source (the data layer creates it with the source)
create unique index properties_one_title on properties (data_source_id) where type = 'title';
-- names are unique inside a data source among properties not in the bin (ignoring ASCII case),
-- so a formula can name a property without doubt
create unique index properties_name on properties (data_source_id, name collate nocase) where deleted_at is null;

create table property_values (
  page_id      text not null references pages(id) on delete cascade,
  property_id  text not null references properties(id) on delete cascade,
  value        text not null check (json_valid(value)),   -- shape per type: src/data/dbtypes.ts
  updated_at   text not null,
  primary key (page_id, property_id)
) without rowid;
create index property_values_property on property_values (property_id);

create table views (
  seq             integer primary key,
  id              text not null unique,
  database_id     text not null references databases(page_id) on delete cascade,
  data_source_id  text not null references data_sources(id) on delete cascade,
  name            text not null default '',
  layout          text not null,
  position        text not null,
  config          text not null default '{}' check (json_valid(config)),   -- filters, sorts, columns...
  created_at      text not null,
  updated_at      text not null
);
create index views_database on views (database_id, position);
create index views_source on views (data_source_id);

-- ---------- pages: rows and database pages ----------

-- Plain columns (SQLite cannot add a column with a foreign key that has a non-null default;
-- these default to null / 'page', and the triggers below keep them honest).
alter table pages add column kind text not null default 'page' check (kind in ('page', 'database'));
alter table pages add column data_source_id text references data_sources(id) on delete cascade;
create index pages_data_source on pages (data_source_id, position) where data_source_id is not null;

-- A row sits directly in its own database: data_source_id is set exactly when the parent is a
-- database page, and then the data source belongs to that database.
create trigger pages_row_place_insert
before insert on pages
when new.data_source_id is not null
  or (new.parent_id is not null and exists (select 1 from databases d where d.page_id = new.parent_id))
begin
  select raise(abort, 'a database row must sit directly in its own database')
  where new.data_source_id is null
     or not exists (select 1 from data_sources s where s.id = new.data_source_id and s.database_id = new.parent_id);
end;

create trigger pages_row_place_update
before update of parent_id, data_source_id on pages
when new.data_source_id is not null
  or (new.parent_id is not null and exists (select 1 from databases d where d.page_id = new.parent_id))
begin
  select raise(abort, 'a database row must sit directly in its own database')
  where new.data_source_id is null
     or not exists (select 1 from data_sources s where s.id = new.data_source_id and s.database_id = new.parent_id);
end;

-- A database page has no ordinary sub-pages and no body: making a page a database requires that
-- nothing sits under it yet.
create trigger databases_page_empty
before insert on databases
begin
  select raise(abort, 'only an empty page can become a database')
  where exists (select 1 from pages p where p.parent_id = new.page_id)
     or exists (select 1 from blocks b where b.page_id = new.page_id);
end;

create trigger databases_mark_page
after insert on databases
begin
  update pages set kind = 'database' where id = new.page_id;
end;

-- ---------- blocks: the inline database block ----------

-- 001's trigger removed only sub-page blocks of a page deleted for good; an inline database's
-- block must go too.
drop trigger pages_drop_child_block;
create trigger pages_drop_child_block
before delete on pages
begin
  delete from blocks where ref_page_id = old.id and type in ('child_page', 'child_database');
end;

insert into schema_migrations (version, name, applied_at)
values (2, 'phase 2: databases, data sources, properties, values, views', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
