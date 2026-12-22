ALTER TABLE sandbox_maps ADD COLUMN base_kind TEXT NOT NULL DEFAULT 'blank';
--> statement-breakpoint
ALTER TABLE sandbox_maps ADD COLUMN source_map_id INTEGER;
--> statement-breakpoint
ALTER TABLE sandbox_maps ADD COLUMN composition TEXT NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE sandbox_maps ADD COLUMN composition_saved_at INTEGER;
--> statement-breakpoint
ALTER TABLE sandbox_elements ADD COLUMN material_kind TEXT NOT NULL DEFAULT 'svg';
