-- Prefix lookups on user_docs.doc_id (`doc_id like 'widgetId:%'`, used by the server's widget
-- embed / store reads and the widget build persistence) could not use user_docs_pkey: the
-- database collation is en_US.UTF-8, so a btree on (user_id, collection, doc_id) cannot serve
-- LIKE 'prefix%' and Postgres scanned and filtered EVERY row of the user's collection. One
-- widget holds ~25k widget-data rows, read in pages of 1000 with an exact count each, so one
-- embed read rescanned ~34k rows ~50 times (5 s per call on a cold cache), which saturated the
-- small instance and starved the pooler's auth query.
--
-- text_pattern_ops makes the same lookups a bounded index range.
create index if not exists user_docs_doc_id_prefix_idx
  on public.user_docs (user_id, collection, doc_id text_pattern_ops);
