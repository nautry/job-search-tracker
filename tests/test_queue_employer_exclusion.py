import unittest
from src.puller import apply_recency_policy

class EmployerQueueExclusion(unittest.TestCase):
    def test_retains_records_and_history_but_excludes_employer_queue(self):
        rows=[{'id':company,'company':company,'posted_at':'2026-12-02',
               'queue_eligible':True,'category':'Recommended','first_seen':'2026-11-01'}
              for company in ['RTX','rtx','Axon']]
        out=apply_recency_policy(rows,{'queue_excluded_companies':['RTX']},'2026-12-02T18:00:00Z')
        self.assertEqual(len(out),3)
        self.assertEqual([j['queue_eligible'] for j in out],[False,False,True])
        self.assertTrue(all(j['category']=='Recommended' and j['first_seen']=='2026-11-01' for j in out))
