-- Publishable-method whitelist: add the two SPREADSHEET reads.
--
-- 0132 froze thirteen publishable ctx.data methods into
-- widget_data_endpoints_method_check, the SQL half of a dual whitelist whose
-- client half is PUBLISHABLE_DATA_METHODS in app/widgets/dataSignature.ts — "a
-- method added to one without the other is either dead or a leak". The Google
-- Sheets connector adds ctx.data.sheet (read a range as {columns, rows}) and
-- ctx.data.sheetTabs (list a file's tabs), so this is the SQL half catching up.
--
-- Both belong on the safe side of the split for the same reason `query` does:
-- they are READS of data the author chose to publish, they move no money and
-- destroy nothing, and the endpoint still serves only the exact frozen call the
-- author's widget actually made. The spreadsheet ID itself is stored as an
-- OPAQUE literal rather than a URL-addressable scalar (see OPAQUE_PARAMS), so a
-- published endpoint never exposes the file id — which, for a link-shared sheet,
-- would be the link.

alter table public.widget_data_endpoints
  drop constraint if exists widget_data_endpoints_method_check;

alter table public.widget_data_endpoints
  add constraint widget_data_endpoints_method_check
    check (method in (
      'history', 'query', 'sheet', 'sheetTabs', 'collections', 'collection',
      'search', 'retrieve', 'scroll', 'count', 'feed', 'optionsChain',
      'economy', 'venueGet', 'customApi'
    ));
