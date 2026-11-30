ALTER TABLE "profile_drafts" ADD COLUMN "lastfm_settings" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "profile_revisions" ADD COLUMN "lastfm_settings" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
-- Move any settings saved by the preview release out of the version 1 documents.
-- This is a storage change only: preserve revision IDs, order and publication pointers.
ALTER TABLE "profile_drafts" DISABLE TRIGGER "draft_version_guard";
--> statement-breakpoint
ALTER TABLE "profile_revisions" DISABLE TRIGGER "profile_revision_guard";
--> statement-breakpoint
DO $migration$
DECLARE
  table_name text;
  lastfm_url constant text := '^https://(www[.])?last[.]fm/([a-z]{2}/)?user/[a-z][a-z0-9_-]{1,14}/?$';
  title_whitespace constant text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
BEGIN
  FOREACH table_name IN ARRAY ARRAY['profile_drafts', 'profile_revisions'] LOOP
    EXECUTE format($update$
      UPDATE public.%I AS profile
      SET (document, lastfm_settings) = (
        SELECT jsonb_set(profile.document, '{embeds}', jsonb_agg(
          CASE WHEN is_lastfm AND btrim(embed->>'title', $2) = ''
            THEN jsonb_set(embed - 'lastFm', '{title}', '"last.fm"'::jsonb)
            ELSE embed - 'lastFm'
          END ORDER BY ordinal)),
          coalesce(jsonb_object_agg(lower(embed->>'id'),
            jsonb_build_object('url', embed->>'url', 'options', embed->'lastFm'))
            FILTER (WHERE is_lastfm AND embed->>'id' IS NOT NULL AND jsonb_typeof(embed->'lastFm') = 'object'), '{}'::jsonb)
        FROM jsonb_array_elements(profile.document->'embeds') WITH ORDINALITY AS entry(embed, ordinal)
        CROSS JOIN LATERAL (SELECT (embed->>'url') ~* $1 AS is_lastfm) AS provider
      )
      WHERE CASE WHEN jsonb_typeof(profile.document->'embeds') = 'array' THEN EXISTS (
        SELECT 1 FROM jsonb_array_elements(profile.document->'embeds') AS entry(embed)
        WHERE embed ? 'lastFm' OR ((embed->>'url') ~* $1 AND btrim(embed->>'title', $2) = '')
      ) ELSE false END
    $update$, table_name) USING lastfm_url, title_whitespace;
  END LOOP;
END
$migration$;
--> statement-breakpoint
ALTER TABLE "profile_revisions" ENABLE TRIGGER "profile_revision_guard";
--> statement-breakpoint
ALTER TABLE "profile_drafts" ENABLE TRIGGER "draft_version_guard";
