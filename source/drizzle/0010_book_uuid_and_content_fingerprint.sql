ALTER TABLE books ADD COLUMN book_uuid text;
--> statement-breakpoint
ALTER TABLE books ADD COLUMN content_fingerprint text NOT NULL DEFAULT '';
