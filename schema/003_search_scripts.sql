-- Atuwa: search that knows every script.
--
-- The first index split words at vowel signs and other combining marks, so in Sinhala, Tamil, Hindi
-- and similar scripts a search for one syllable also found words that only share its first letter.
-- Marks (M*) now belong to the word, and so do the two joiners used inside Sinhala conjuncts.
-- The index is built again from the pages and blocks; no note is changed.

drop table pages_fts;
create virtual table pages_fts using fts5(
  title,
  content = 'pages', content_rowid = 'seq',
  tokenize = "unicode61 remove_diacritics 2 categories 'L* N* Co M*' tokenchars '‌‍'"
);
insert into pages_fts (pages_fts) values ('rebuild');

drop table blocks_fts;
create virtual table blocks_fts using fts5(
  plain_text,
  content = 'blocks', content_rowid = 'seq',
  tokenize = "unicode61 remove_diacritics 2 categories 'L* N* Co M*' tokenchars '‌‍'"
);
insert into blocks_fts (blocks_fts) values ('rebuild');

insert into schema_migrations (version, name, applied_at)
values (3, 'search: whole words in every script', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
