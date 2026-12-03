import json
import unittest
from pathlib import Path
from src.industry import classify_industry
from src.puller import assess

ROOT=Path(__file__).parents[1]

class Industry(unittest.TestCase):
    def test_authoritative_distribution_and_unique_sources(self):
        prefs=json.loads((ROOT/'config/preferences.json').read_text())
        self.assertEqual(prefs['industry_distribution']['defense'],.65)
        self.assertAlmostEqual(sum(prefs['industry_distribution'].values()),1)
        self.assertNotIn('defense_target',prefs)
        boards=json.loads((ROOT/'config/boards.json').read_text())
        self.assertEqual(len(boards),len({(b['provider'],b['slug']) for b in boards}))
        self.assertEqual(next(b for b in boards if b['company']=='RTX')['industry_default'],'defense')
        self.assertIn('RTX',prefs['queue_excluded_companies'])

    def test_specific_program_overrides_employer(self):
        self.assertEqual(classify_industry({'title':'Mechanical Engineer, Starshield','industry_default':'unknown'})['industry_group'],'defense')
        self.assertEqual(classify_industry({'title':'Mechanical Engineer, Starlink','industry_default':'unknown'})['industry_category'],'commercial_aerospace')
        self.assertEqual(classify_industry({'title':'Commercial Aircraft Mechanical Engineer','industry_default':'defense'})['industry_group'],'non_defense')

    def test_mixed_aerospace_and_export_controls_remain_uncertain(self):
        x=classify_industry({'title':'Mechanical Engineer, Spacecraft','description':'ITAR: U.S. persons only. Security clearance may be needed.'})
        self.assertEqual(x['industry_group'],'uncertain')
        self.assertFalse(x['defense'])

    def test_conflicting_program_evidence_is_flagged(self):
        x=classify_industry({'title':'Mechanical Engineer','description':'Develop military aircraft hardware. Design commercial aircraft components.'})
        self.assertEqual(x['industry_group'],'uncertain')

    def test_medical_similarity_is_technical_and_does_not_change_score(self):
        p=json.loads((ROOT/'config/preferences.json').read_text())
        j={'id':'test:x:1','company':'Example','title':'Mechanical Engineer I','location':'Sunnyvale, CA','url':'https://example.com/job',
           'description':'Bachelor degree in mechanical engineering. Design small mechanisms in SolidWorks. Prototype components and perform validation tests.',
           'posted_at':'2026-12-02'}
        a=assess({**j,'industry_default':'medical'},p)
        b=assess({**j,'industry_default':'defense'},p)
        self.assertEqual(a['priority'],b['priority'])
        self.assertEqual(a['role_score'],b['role_score'])
        self.assertGreaterEqual(a['similar_role_score'],3)

    def test_medical_company_does_not_rescue_factory_role(self):
        p=json.loads((ROOT/'config/preferences.json').read_text())
        x=assess({'id':'test:x:1','company':'Medical','title':'Manufacturing Engineer I','location':'Boston, MA','url':'https://example.com/job','description':'Mechanical engineering CAD fixtures and process production equipment.','industry_default':'medical'},p)
        self.assertEqual(x['qualification_category'],'Ineligible')
