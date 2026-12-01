import unittest
from datetime import datetime,timezone
from src.eligibility import publication_age,recency_points

class FreshPriority(unittest.TestCase):
    def test_bands_prefer_today_and_five_days(self):
        self.assertGreater(recency_points(0),recency_points(1))
        self.assertEqual(recency_points(1),recency_points(5))
        self.assertGreater(recency_points(5),recency_points(6))
        self.assertGreater(recency_points(10),recency_points(11))
        self.assertEqual(recency_points(None),0)
        self.assertEqual(recency_points(-1),0)
    def test_local_publication_day_not_elapsed_24_hours(self):
        now=datetime(2026,12,1,4,59,tzinfo=timezone.utc)
        self.assertEqual(publication_age('2026-11-30T05:01:00Z',now),0)
        self.assertEqual(publication_age('2026-11-25',now),5)
        self.assertIsNone(publication_age(None,now))
