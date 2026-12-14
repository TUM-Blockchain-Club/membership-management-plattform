# Converts the Tally API submissions JSON into Tally's CSV export layout (headers as in the importer tests).
import csv, html, json, sys
src, out = sys.argv[1], sys.argv[2]
d = json.load(open(src))['data']
qs = d['questions']
label = {q['id']: html.unescape(q['label']) if q['label'] else 'Untitled checkboxes field' for q in qs}
ONB = 'I am available for the onboarding weekend: Friday 27th - Sunday 29th November 2026'
PRIV = 'I understand the the information provided by me is subject to the Privacy Policy and that my answers and personal data is stored for the application process. '
headers = ['Submission ID', 'Respondent ID', 'Submitted at']
order = [q['id'] for q in qs]
for qid in order:
    q = next(q for q in qs if q['id'] == qid)
    if q['type'] == 'CHECKBOXES':
        headers += [label[qid], f"{label[qid]} ({ONB if label[qid]=='Onboarding Availability' else PRIV})"]
    else:
        headers.append(label[qid])
def fmt(q, a):
    if a is None: return ''
    if q['type'] == 'FILE_UPLOAD': return ', '.join(f['url'] for f in a)
    if isinstance(a, list): return ', '.join(str(x) for x in a)
    if isinstance(a, float) and a.is_integer(): return str(int(a))
    return str(a)
rows = []
for s in sorted(d['submissions'], key=lambda s: s['submittedAt']):
    resp = {r['questionId']: r['answer'] for r in s['responses']}
    row = [s['id'], '', s['submittedAt'][:19].replace('T', ' ')]
    for qid in order:
        q = next(q for q in qs if q['id'] == qid)
        a = resp.get(qid)
        if q['type'] == 'CHECKBOXES':
            opt = ONB if label[qid] == 'Onboarding Availability' else PRIV
            chosen = a or []
            row += [', '.join(chosen), 'true' if any(c.strip() == opt.strip() for c in chosen) else 'false']
        else:
            row.append(fmt(q, a))
    rows.append(row)
with open(out, 'w', newline='', encoding='utf-8') as f:
    f.write('﻿')
    w = csv.writer(f, quoting=csv.QUOTE_ALL, lineterminator='\n')
    w.writerow(headers); w.writerows(rows)
print(len(headers), 'columns', len(rows), 'rows')
