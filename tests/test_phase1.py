import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from src.coverage import Workday, annotate, enrich, retry_delay
from src.puller import experience, assess_eligibility, collect
from src.report_health import report


class PhaseOne(unittest.TestCase):
    def test_sections(self):
        self.assertEqual(experience('Minimum: 1 year of experience\nPreferred qualifications:\n5 years of experience'),1)
        self.assertEqual(experience('B.S. and 2 years of experience or M.S. and 0 years of experience'),2)
        self.assertEqual(experience('1 year experience required, 4 years preferred'),1)
        self.assertEqual(experience('Preferred qualifications:\n3 years of experience\nRequired: 2 years experience'),2)

    def test_constraints(self):
        def check(desc, years=None):
            return assess_eligibility({'title':'Mechanical Engineer I','description':desc},{},years,'Austin metro')['category']
        self.assertEqual(check(''),'Hold')
        self.assertEqual(check('CAD. Graduation between January 2027 and June 2027.'),'Recommended')
        self.assertEqual(check('CAD. 2 years of experience. Internships do not count.',2),'Stretch')
        self.assertEqual(check('Hardware validation. Bachelor in electrical engineering required.'),'Ineligible')

    @patch('src.coverage.time.sleep')
    def test_pacing(self, sleep):
        wd=Workday()
        limited=HTTPError('https://example.com',429,'limited',{'Retry-After':'7'},None)
        fetch=Mock(side_effect=[limited,{'data':1}])
        for _ in range(2):
            self.assertEqual(wd.request('key','host',fetch),{'data':1})
        sleep.assert_any_call(7)
        self.assertEqual(fetch.call_count,2)
        self.assertIsNone(retry_delay('500',1))
        fail=Mock(side_effect=limited)
        for _ in range(2):
            with self.assertRaises(HTTPError):
                wd.request('another','host',fail)
        self.assertEqual(fail.call_count,3)

    def test_outage(self):
        rows=[dict(source='a',provider='workday',status='failed',error='429',company='A')]
        enrich(rows,{'a':dict(last_success='then',consecutive_failures=2)},[],{})
        self.assertEqual(rows[0]['consecutive_failures'],3)
        self.assertEqual(rows[0]['last_success'],'then')
        self.assertTrue(report(dict(source_status=rows,generated_at='2026-12-30T00:00:00+00:00'))[1])
        j=dict(last_seen='now',qualification_category='Stretch',verification_detail='HTTP 403')
        annotate(j,'now')
        self.assertEqual((j['alignment'],j['availability_label']),('Stretch','Listed by employer'))

    @patch('src.puller.get_json')
    def test_workday_cap(self, get):
        get.return_value={'jobPostings':[],'total':50}
        _,complete,errors=collect(dict(provider='workday',slug='x',tenant='x',site='x',host='x',max_pages=1,search_terms=['cad','cad']))
        self.assertFalse(complete)
        self.assertIn('cap reached',errors[0])
        self.assertEqual(get.call_count,1)
