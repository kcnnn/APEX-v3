# Full inspection backups

Select **Backup / restore** on the home page or **Backup / restore inspection** on the report. A `.backup.json` file contains inspection metadata, drafts, accepted equipment research, deleted items, saved voice recordings and original photos stored by APEX in IndexedDB. API credentials and unrelated browser storage are excluded. Converted HEIC photos are backed up as the JPEG copies stored by APEX.

The file is unencrypted and may contain private claim information. Keep it in a secure location. Confirm the download exists before clearing browser storage or replacing the current inspection. There is no cloud synchronization. Legacy thumbnail-only photos cannot regain missing resolution. A missing referenced original blocks export. Download and restore currently have a 512 MB JSON-file limit.

Restore validates the archive, image formats, metadata and SHA-256 asset checksums. Photos receive new storage keys; the old inspection's assets are not overwritten. The previous record is archived in IndexedDB before the active metadata switches. If writing the new record fails, the old record stays active. If the inspection changes during restore, activation is refused. A successful restore reloads the page so stale forms cannot overwrite it.

When you start a new inspection or restore a backup, APEX keeps the previous inspection on this device. From the home page, open **Backup / restore** and choose **Return to previous inspection** to switch between the two most recent inspections. Starting over again while the new inspection is still empty keeps the same return option. Download a separate backup for each inspection you need to keep. Recovery copies stay in this browser and are excluded from portable backups.

If APEX cannot read a saved inspection, it blocks ordinary changes. Try reloading before starting over. If you choose to start a new inspection, APEX must first save the unreadable text in this browser’s IndexedDB database, in the photos store under a key beginning with `recovery:unreadable:`. That copy is for manual recovery only. It cannot be reopened through **Return to previous inspection**. Clearing browser data also removes these copies.

`tests/backup-unified.browser.cjs` checks original photo round-tripping, deleted photos, checksum failures, restore recovery, metadata persistence, mobile layout and correct photo/note/research grouping with synthetic data. No private user inspection data is deleted by these tests.
