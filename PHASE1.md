# Tracker operations

GitHub Actions runs the collector daily and on supported main pushes or manual dispatch. It saves public JSON and CSV before checking provider coverage. A red coverage step may mean a usable partial feed. Check the run summary and Source Health. Partial rows are retained. A complete search means the configured scope completed, including caps, not that the employer publishes every vacancy there. Incomplete streaks count partial and failed runs. The initial checkpoint is reconstructed from distinct generated timestamps in git through Dec 29. Missing last success means none observed.

Workday uses one collection worker, serialized API calls, 1.25 seconds between calls, a run-local cache, and two bounded retries. Long Retry-After or repeated limits stop the tenant for this run. Recheck native alerts during outages. Workday searches remain scoped. Detail caps favor entry hardware over manufacturing. Form checks use the existing 40/8 budgets and 72-hour expiry. A listing alone is insufficient for Apply. Missing evidence can yield Needs review.

## Sheet installation

The repository cannot update bound code by itself. Copy google_apps_script/Code.gs in full to Extensions → Apps Script → Code.gs. Save and run syncJobs. Confirm Settings B25 reports phase1-v9.1, B3 matches the feed and B4 is the import time. Run installDailyTrigger once for 15 and 22 UTC windows. Verify both in Triggers. Do not run a web deployment. Reopening the sheet reloads the menu. If a source outage persists, use the careers links in Sources and employer alerts. The second trigger catches delayed collection. Jobs A:D and AI are private controls. AJ:AL are generated. Dashboard review groups start at row 42 and are limited to three each. Original publication dates alone govern age bands. Review uncertain applications and employer requirements directly.

To roll back, revert the implementation commit, restore the previous bound script and run its trigger installer. Use the pre-change Drive copy to recover individual private cells by Job ID. Never upload the workbook to this repository.
