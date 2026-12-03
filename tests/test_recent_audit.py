import json
from pathlib import Path
import unittest
from unittest.mock import patch
from src.puller import location_fit,workday_publication,collect,assess

PREFS=json.loads((Path(__file__).parents[1]/'config/preferences.json').read_text())

class RecentAudit(unittest.TestCase):
    def test_explicit_state_names_match_existing_metros(self):
        for a,b,metro in [('Sterling, Virginia, United States','Sterling, VA','Washington DC'),('Arlington, Virginia','Arlington, VA','Washington DC'),('Kent, Washington','Kent, WA','Seattle'),('Golden, Colorado','Golden, CO','Denver'),('Wilmington, Massachusetts','Wilmington, MA','Boston')]:
            self.assertEqual(location_fit(a,PREFS),location_fit(b,PREFS))
            self.assertIn(metro,location_fit(a,PREFS)[0])
        self.assertEqual(location_fit('Sterling, Illinois, United States',PREFS)[1],-15)
        self.assertEqual(location_fit('Sterling, Colorado',PREFS)[0],'Location review')
        self.assertIn('Boston',location_fit('United States - Massachusetts - Burlington',PREFS)[0])
        self.assertIn('Los Angeles',location_fit('United States - California - Sylmar',PREFS)[0])
    def test_workday_publication_field_is_not_discarded(self):
        self.assertEqual(workday_publication({'startDate':'2026-11-30','postedOn':'Posted Today'}),'2026-11-30')
        self.assertEqual(workday_publication({'datePosted':'2026-11-20','startDate':'2026-11-30'}),'2026-11-20')
        self.assertEqual(workday_publication({'postedOn':'Posted 30+ Days Ago'}),'')
        self.assertEqual(workday_publication({'startDate':'2099-01-01'}),'')
    def test_workday_collect_preserves_employer_date_and_separate_timing(self):
        board={'provider':'workday','slug':'test','company':'Employer','host':'test.example','tenant':'test','site':'Careers','search_terms':['mechanical'],'max_pages':1,'max_details':1}
        listing={'jobPostings':[{'title':'Mechanical Engineer I','externalPath':'/job/test_1','locationsText':'Sterling, Virginia'}],'total':1}
        detail={'jobPostingInfo':{'title':'Mechanical Engineer I','jobReqId':'1','startDate':'2026-11-30','postedOn':'Posted Today','location':'Sterling, Virginia','jobDescription':"Bachelor degree in Mechanical Engineering. CAD prototypes. No prior experience required.",'canApply':True}}
        with patch('src.puller.get_json',side_effect=[listing,detail]),patch('src.puller.time.sleep'):
            jobs,complete,_=collect(board)
        self.assertTrue(complete);self.assertEqual(jobs[0]['posted_at'],'2026-11-30')
        screened=assess(jobs[0],PREFS)
        self.assertEqual(screened['qualification_category'],'Recommended')
        self.assertIn('timing unconfirmed',screened['start_eligibility'])

