"""Public collection health and request pacing. No private application state."""
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from threading import Lock
from urllib.error import HTTPError
import time


def retry_delay(value, attempt):
    delay = 2 ** (attempt + 1)
    if value:
        try:
            seconds = int(value)
        except ValueError:
            try:
                seconds = (parsedate_to_datetime(value) - datetime.now(timezone.utc)).total_seconds()
            except (ValueError, TypeError, OverflowError):
                return None
        delay = max(delay, seconds)
    return delay if delay <= 20 else None


class Workday:
    """One in-flight request across tenants. Cache only successful reads per run."""
    def __init__(self):
        self.lock = Lock()
        self.cache = {}
        self.next_at = 0
        self.cooldown = {}

    def request(self, key, host, fetch):
        with self.lock:
            if key in self.cache:
                return self.cache[key]
            if host in self.cooldown:
                raise self.cooldown[host]
            for attempt in range(3):
                time.sleep(max(0, self.next_at - time.monotonic()))
                try:
                    self.cache[key] = fetch()
                    return self.cache[key]
                except HTTPError as error:
                    delay = retry_delay((error.headers or {}).get('Retry-After'), attempt)
                    if error.code not in (429, 502, 503, 504) or delay is None or attempt == 2:
                        if error.code in (403, 429, 503):
                            self.cooldown[host] = error
                        raise
                    time.sleep(delay)
                finally:
                    self.next_at = time.monotonic() + 1.25


def annotate(job, timestamp):
    evidence = job.get('screening_evidence') or {}
    q = job.get('qualification_category')
    confirmed = job.get('availability_state') == 'Verified active' and job.get('accepting_applications')
    listed = job.get('last_seen') == timestamp
    job['availability_label'] = ('Confirmed closed' if job.get('availability_state') == 'Confirmed closed'
                                 else 'Confirmed open' if confirmed else 'Listed by employer' if listed else 'Unconfirmed')
    strong = evidence.get('entry_signal') and evidence.get('degree','').startswith('Compatible')
    job['alignment'] = {'Recommended': 'Strong' if strong else 'Likely', 'Stretch':'Stretch',
                        'Ineligible':'Ineligible'}.get(q, 'Needs review')
    job['information_confidence'] = ('Low' if not evidence or not job.get('posted_at') or not listed
                                     else 'High' if confirmed and evidence.get('required_years') is not None
                                     and evidence.get('degree','').startswith('Compatible') else 'Medium')


def enrich(health, previous, jobs, old_ids):
    for row in health:
        key = row['source']
        prior = previous.get(key, {})
        ok = row['status'] == 'ok'
        row['last_success'] = row['checked_at'] if ok else prior.get('last_success')
        row['consecutive_failures'] = 0 if ok else prior.get('consecutive_failures', 0) + 1
        row['new_qualified'] = sum(j['source'] == key and j['id'] not in old_ids and
                                   j.get('queue_eligible') and j.get('qualification_category') in
                                   ('Recommended','Stretch') for j in jobs)
        row['action'] = ('None' if ok else 'Review search caps and coverage' if 'cap reached' in row['error']
                         else 'Use employer alerts and check careers page manually' if row['provider']=='workday'
                         else 'Check employer page and response schema')
