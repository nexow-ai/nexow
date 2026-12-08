-- Widgets hold more than before: audio beyond MP3 (WAV, M4A, AAC, OGG, FLAC), text files
-- (Markdown, plain text, JSON) and PowerPoint decks. See ASSET_TYPES in
-- app/widgets/assets.ts, which uploads each with the canonical MIME listed here.
update storage.buckets
set allowed_mime_types = array[
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp', 'image/svg+xml',
  'video/mp4', 'video/webm', 'video/quicktime', 'video/ogg',
  'audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/flac',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/csv',
  'text/markdown', 'text/plain', 'application/json'
]
where id = 'widget-files';
