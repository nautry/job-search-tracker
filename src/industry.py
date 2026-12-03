"""Product/program classification and technical similarity, never ethical scoring."""
import re

NON_DEFENSE = {'medical', 'robotics', 'consumer', 'commercial_aerospace', 'sports_other'}
PROFILE = {
    'mechanisms': r'\b(?:small mechanisms?|precision (?:mechanical|assembl)|mechanisms?|kinematics)\b',
    'design': r'\b(?:mechanical design|product design|CAD|SolidWorks|engineering drawings)\b',
    'verification': r'\b(?:verification|validation|component test|test methods?|test fixtures?)\b',
    'prototyping': r'\b(?:prototyp\w*|design and develop|design development)\b',
    'integration': r'\b(?:electromechanical|mechatronic\w*|hardware integration)\b',
}


def classify_industry(job):
    title = job.get('title', '')
    desc = job.get('description', '')
    text = title + '\n' + desc
    group, category, basis = 'uncertain', 'unknown', 'Product/program industry unconfirmed'
    # Specific program evidence takes precedence over a mixed employer's name.
    defense = re.search(r'\b(?:Starshield|missiles?|munitions?|warheads?|fighter|military|defense|national security)\b', title, re.I)
    commercial = re.search(r'\b(?:commercial aviation|commercial aircraft|civil aviation|passenger aircraft|Starlink)\b', title, re.I)
    if defense:
        group, category, basis = 'defense', 'defense', 'Role title/program: ' + defense.group(0)
    elif commercial:
        group, category, basis = 'non_defense', 'commercial_aerospace', 'Role title/program: ' + commercial.group(0)
    else:
        declared = job.get('industry_default', 'unknown')
        if declared == 'defense':
            group, category, basis = 'defense', 'defense', 'Defense-oriented employer; exact program unconfirmed'
        elif declared in NON_DEFENSE:
            group, category, basis = 'non_defense', declared, job.get('industry_basis') or 'Employer product focus; role duties screened separately'
        else:
            # Only explicit product-duty statements count; ITAR/clearance or a
            # company overview alone does not establish the role's end use.
            military = re.search(r'(?:design|develop|test|integrat|work on)\w*.{0,70}\b(?:military aircraft|missiles?|weapon systems|defense systems)\b', desc, re.I)
            civil = re.search(r'(?:design|develop|test|integrat|work on)\w*.{0,70}\b(?:commercial aircraft|commercial aviation|civil aviation|passenger aircraft|surgical (?:robot|instrument)|medical devices?)\b', desc, re.I)
            if military and not civil:
                group, category, basis = 'defense', 'defense', 'Product-duty wording: ' + military.group(0)[:100]
            elif civil and not military:
                group = 'non_defense'
                category = 'medical' if re.search(r'surgical|medical', civil.group(0), re.I) else 'commercial_aerospace'
                basis = 'Product-duty wording: ' + civil.group(0)[:100]
            elif civil and military:
                basis = 'Both civilian and defense product evidence; exact program requires review'
    matches = [name for name, pattern in PROFILE.items() if re.search(pattern, text, re.I)]
    return {'industry_group': group, 'industry_category': category,
            'industry_confidence': 'Uncertain' if group == 'uncertain' else 'Program evidence' if basis.startswith(('Role title', 'Product-duty')) else 'Employer focus',
            'industry_evidence': basis, 'similar_role_features': matches,
            'similar_role_score': len(matches), 'defense': group == 'defense'}
