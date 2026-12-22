CREATE TABLE `image_variants` (
	`original_key` text PRIMARY KEY NOT NULL,
	`thumb_key` text NOT NULL,
	`medium_key` text NOT NULL,
	`width` integer DEFAULT 0 NOT NULL,
	`height` integer DEFAULT 0 NOT NULL,
	`original_bytes` integer DEFAULT 0 NOT NULL,
	`thumb_bytes` integer DEFAULT 0 NOT NULL,
	`medium_bytes` integer DEFAULT 0 NOT NULL,
	`blur_data` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
