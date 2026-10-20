import sys
from docx import Document
from docx.shared import Pt, Cm
from docx.oxml.ns import qn
p=sys.argv[1]
d=Document(p)
body=d.element.body
for el in list(body):
    txt=''.join(t.text or '' for t in el.iter() if t.tag==qn('w:t'))
    if 'このシートについて' in txt and el.tag==qn('w:p'): break
    if el.tag==qn('w:sectPr'): continue
    body.remove(el)
t=d.add_paragraph(); r=t.add_run('Company OS ご記入シート'); r.bold=True; r.font.size=Pt(20)
body.remove(t._p); body[0].addprevious(t._p)
for para in d.paragraphs:
    para.paragraph_format.page_break_before=False
    for run in para.runs:
        for br in run._r.findall(qn('w:br')):
            if br.get(qn('w:type'))=='page': run._r.remove(br)
total=Cm(16.5)
for tb in d.tables:
    n=len(tb.columns)
    widths={3:[0.24,0.48,0.28],2:[0.25,0.75]}.get(n)
    tb.autofit=False
    for row in tb.rows:
        row.height=Cm(1.0)
        if widths:
            for c,w in zip(row.cells,widths): c.width=int(total*w)
    if widths:
        grid=tb._tbl.tblGrid
        for gc,w in zip(grid.findall(qn('w:gridCol')),widths): gc.set(qn('w:w'),str(int(total*w/635)))
d.save(p)
