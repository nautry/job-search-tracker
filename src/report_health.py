"""Run after publishing so partial results survive coverage alarms."""
import json
import os
from pathlib import Path
from datetime import datetime, timezone


def report(feed):
    rows = feed['source_status']
    good = [r for r in rows if r['status']=='ok']
    lines = [f"Employer coverage: {len(good)}/{len(rows)} complete"]
    for row in rows:
        if row['status']!='ok':
            lines.append(f"{row['company']} — {row['status']}, {row['consecutive_failures']} incomplete. {row['action']}")
    outages = {r['provider'] for r in rows} - {r['provider'] for r in good}
    lines.extend('No complete searches: '+provider for provider in sorted(outages))
    age = (datetime.now(timezone.utc)-datetime.fromisoformat(feed['generated_at'])).total_seconds()
    if age>36*3600:
        lines.append('Feed older than 36 hours')
    return lines, bool(outages or not good or age>36*3600)


if __name__ == '__main__':
    lines, failed = report(json.loads(Path('data/jobs.json').read_text()))
    for line in lines[1:]:
        print('::warning::'+line)
    print(lines[0])
    if os.getenv('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as file:
            file.write('## '+lines[0]+'\n\n'+'\n'.join('- '+s for s in lines[1:]))
    raise SystemExit(int(failed))
