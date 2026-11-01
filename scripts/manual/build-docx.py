"""説明書（Markdown）を Word にする。

  python3 scripts/manual/build-docx.py <md> <out.docx> <member|admin> <title> <audience>
  python3 scripts/manual/update-toc.py <out.docx> <out.docx>   # 目次のページ番号を入れる（LibreOffice）

画面の画像と説明を横に並べるには、Markdown に次のように書く（GitHub では画像と説明が縦に並ぶ）。

  <!-- shot -->
  ![画面の名前](images/A01_settings.jpg)

  1. 赤枠 1 の説明
  2. 赤枠 2 の説明
  <!-- /shot -->

Word では「左に画像・右に説明」の枠なしの表になる。
"""
from pathlib import Path
import os
import datetime
import re
import tempfile
import subprocess
import sys

import docx
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, Pt, RGBColor

src, out, kind, title, audience = sys.argv[1:6]

# 色は Rakumy のロゴから（2026-10-26。アプリの globals.css と同じ）
ACCENT = RGBColor(0x15, 0x46, 0xF0)
TEXT = RGBColor(0x0B, 0x15, 0x33)
MUTED = RGBColor(0x56, 0x62, 0x7E)
JP = '游ゴシック'
LATIN = 'Yu Gothic'

# ---------------------------------------------------------------- 前処理
md = open(src, encoding='utf-8').read()
lines = md.split('\n')
# 1 行目の題名は表紙に出すので外す
assert lines[0].startswith('# ')
lines = lines[1:]
md = '\n'.join(lines)
# 手書きの目次は Word の目次に置き換える
md = re.sub(r'\n## 目次\n.*?\n---\n', '\n', md, flags=re.S)
# 区切り線は見出しで足りる
md = re.sub(r'^---\s*$', '', md, flags=re.M)
# 文書の中のリンク（#…・別ファイル）は文字だけにする
md = re.sub(r'(?<!!)\[([^\]]+)\]\((?!https?:)[^)]*\)', r'\1', md)
if kind == 'member':
    # 章（##）を見出し 1、節（###）を見出し 2 に
    md = re.sub(r'^## ', '# ', md, flags=re.M)
    md = re.sub(r'^### ', '## ', md, flags=re.M)
# 画面の画像: 枠の始まりと終わりを目印の段落にする（後で左右 2 列の表にする）
md = md.replace('<!-- shot -->', '\n\nSHOTSTART\n\n').replace('<!-- /shot -->', '\n\nSHOTEND\n\n')
# 画像の幅（スマホの画面 1 枚が A4 の 3 分の 1 強に収まる幅）。
# 縦に長い画面は、Markdown で 1 行に画像を並べて書く（例: 3 枚）。その行は横に並べ、合わせて本文の幅（170mm）に収める
def _widths(line: str) -> str:
    images = re.findall(r'!\[[^\]]*\]\([^)]+\)(?!\{)', line)
    if not images:
        return line
    width = 63 if len(images) == 1 else min(63, int(165 / len(images)))
    return re.sub(r'(!\[[^\]]*\]\([^)]+\))(?!\{)', rf'\1{{width={width}mm}}', line)
md = '\n'.join(_widths(line) for line in md.split('\n'))
# 箇条書きの中の表も、前に空行が無いと表にならない
md = re.sub(r'(\n(?! *\|)[^\n]+)\n( +\|)', r'\1\n\n\2', md)
# 箇条書きの中の引用は、前に空行が無いと地の文として扱われる
md = re.sub(r'(\n(?!  >)[^\n]+)\n(  > )', r'\1\n\n\2', md)
work = tempfile.mkdtemp()
tmp_md, tmp_docx = os.path.join(work, 'tmp.md'), os.path.join(work, 'tmp.docx')
open(tmp_md, 'w', encoding='utf-8').write(md)

subprocess.run(
    ['pandoc', tmp_md, '-f', 'markdown-auto_identifiers+pipe_tables', '-o', tmp_docx,
     '--resource-path', os.path.dirname(os.path.abspath(src))],
    check=True,
)

d = docx.Document(tmp_docx)


def set_font(style_or_run, size=None, bold=None, color=None, font=JP):
    f = style_or_run.font
    f.name = LATIN
    rpr = (style_or_run.element.get_or_add_rPr())
    rfonts = rpr.find(qn('w:rFonts'))
    if rfonts is None:
        rfonts = OxmlElement('w:rFonts')
        rpr.insert(0, rfonts)
    for attr in ('w:ascii', 'w:hAnsi', 'w:cs'):
        rfonts.set(qn(attr), LATIN)
    rfonts.set(qn('w:eastAsia'), font)
    for attr in ('w:asciiTheme', 'w:hAnsiTheme', 'w:eastAsiaTheme', 'w:cstheme'):
        if rfonts.get(qn(attr)) is not None:
            del rfonts.attrib[qn(attr)]
    if size is not None:
        f.size = Pt(size)
    if bold is not None:
        f.bold = bold
    if color is not None:
        f.color.rgb = color


def shade(element_pr, fill):
    shd = OxmlElement('w:shd')
    shd.set(qn('w:val'), 'clear')
    shd.set(qn('w:color'), 'auto')
    shd.set(qn('w:fill'), fill)
    element_pr.append(shd)


def para_border(ppr, side, color, sz=12, space=4):
    pbdr = ppr.find(qn('w:pBdr'))
    if pbdr is None:
        pbdr = OxmlElement('w:pBdr')
        ppr.append(pbdr)
    b = OxmlElement(f'w:{side}')
    b.set(qn('w:val'), 'single')
    b.set(qn('w:sz'), str(sz))
    b.set(qn('w:space'), str(space))
    b.set(qn('w:color'), color)
    pbdr.append(b)


styles_all = {st.name: st for st in d.styles}


class _S(dict):
    def __getitem__(self, k):
        return styles_all[k]


styles = _S()
for name in ['Normal', 'Body Text', 'First Paragraph', 'Compact']:
    st = styles[name]
    set_font(st, 10.5, color=TEXT)
    st.paragraph_format.line_spacing = 1.45
    st.paragraph_format.space_after = Pt(5)
    st.paragraph_format.space_before = Pt(0)
styles['Compact'].paragraph_format.space_after = Pt(2)

h_specs = {
    'Heading 1': (17, ACCENT, 18, 8),
    'Heading 2': (13.5, TEXT, 14, 5),
    'Heading 3': (11.5, TEXT, 10, 4),
}
for name, (size, color, before, after) in h_specs.items():
    st = styles[name]
    set_font(st, size, True, color)
    st.font.italic = False
    pf = st.paragraph_format
    pf.space_before = Pt(before)
    pf.space_after = Pt(after)
    pf.keep_with_next = True
    pf.line_spacing = 1.25
if kind == 'admin':
    # 管理者向けは「第 N 部」ごとに改ページ
    styles['Heading 1'].paragraph_format.page_break_before = True
if True:
    # 章の見出しは下線で区切る
    para_border(styles['Heading 1'].element.get_or_add_pPr(), 'bottom', '1546F0', 8, 4)

# 引用（> …）は薄い青の囲みに
bt = styles['Block Text']
set_font(bt, 10, color=TEXT)
bt.paragraph_format.left_indent = Mm(0)
bt.paragraph_format.right_indent = Mm(0)
bt.paragraph_format.space_before = Pt(4)
bt.paragraph_format.space_after = Pt(4)
bt.paragraph_format.line_spacing = 1.4
bppr = bt.element.get_or_add_pPr()
for old in bppr.findall(qn('w:pBdr')):
    bppr.remove(old)
para_border(bppr, 'left', '1546F0', 18, 8)
shade(bppr, 'EDF2FF')
ind = OxmlElement('w:ind')
ind.set(qn('w:left'), str(int(Mm(4).twips if hasattr(Mm(4), 'twips') else 227)))
ind.set(qn('w:right'), '113')
bppr.append(ind)

# 本文の中の `コード` とコードの段落
for st in d.styles:
    if st.name in ('Verbatim Char',):
        set_font(st, 9.5, color=RGBColor(0x0E, 0x1A, 0x4D))
    if st.name in ('Source Code',):
        set_font(st, 9.5, color=TEXT)
        ppr = st.element.get_or_add_pPr()
        shade(ppr, 'F4F6FA')

# ---------------------------------------------------------------- 表
TABLE_W = Mm(170)
for t in d.tables:
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    tbl = t._tbl
    tblpr = tbl.tblPr
    for old in tblpr.findall(qn('w:tblBorders')):
        tblpr.remove(old)
    borders = OxmlElement('w:tblBorders')
    for side in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'):
        b = OxmlElement(f'w:{side}')
        b.set(qn('w:val'), 'single')
        b.set(qn('w:sz'), '4')
        b.set(qn('w:space'), '0')
        b.set(qn('w:color'), 'CDD5E2')
        borders.append(b)
    tblpr.append(borders)
    # 幅を本文いっぱいに
    tw = tblpr.find(qn('w:tblW'))
    if tw is None:
        tw = OxmlElement('w:tblW')
        tblpr.append(tw)
    tw.set(qn('w:type'), 'pct')
    tw.set(qn('w:w'), '5000')
    # 列の幅を中身の長さに合わせる（短い列は狭く、説明の列は広く）
    ncol = len(t.columns)
    lens = [[] for _ in range(ncol)]
    for row in t.rows:
        for ci, cell in enumerate(row.cells[:ncol]):
            lens[ci].append(len(cell.text))
    weights = []
    for ls in lens:
        ls = sorted(ls)
        typical = ls[int(len(ls) * 0.8)] if ls else 4
        weights.append(min(max(typical, 3), 70) ** 0.8)
    total_tw = int(Mm(170).twips)
    col_tw = [max(int(total_tw * w / sum(weights)), int(Mm(14).twips)) for w in weights]
    grid = tbl.tblGrid
    for gc, w in zip(grid.findall(qn('w:gridCol')), col_tw):
        gc.set(qn('w:w'), str(w))
    for row in t.rows:
        for cell, w in zip(row.cells[:ncol], col_tw):
            tcpr = cell._tc.get_or_add_tcPr()
            tcw = tcpr.find(qn('w:tcW'))
            if tcw is None:
                tcw = OxmlElement('w:tcW'); tcpr.insert(0, tcw)
            tcw.set(qn('w:type'), 'dxa'); tcw.set(qn('w:w'), str(w))
    lay = OxmlElement('w:tblLayout'); lay.set(qn('w:type'), 'fixed'); tblpr.append(lay)
    cm = OxmlElement('w:tblCellMar')
    for side, v in (('top', 50), ('bottom', 50), ('left', 100), ('right', 100)):
        e = OxmlElement(f'w:{side}')
        e.set(qn('w:w'), str(v))
        e.set(qn('w:type'), 'dxa')
        cm.append(e)
    tblpr.append(cm)
    for ri, row in enumerate(t.rows):
        if ri == 0:
            trpr = row._tr.get_or_add_trPr()
            th = OxmlElement('w:tblHeader')
            trpr.append(th)
        for cell in row.cells:
            if ri == 0:
                shade(cell._tc.get_or_add_tcPr(), 'F1F4F9')
            for p in cell.paragraphs:
                p.paragraph_format.space_after = Pt(0)
                p.paragraph_format.line_spacing = 1.3
                for r in p.runs:
                    r.font.size = Pt(9.5)
                    if ri == 0:
                        r.font.bold = True

# ---------------------------------------------------------------- 画面の画像（左に画像・右に説明）
def _text(el):
    return ''.join(t.text or '' for t in el.iter(qn('w:t'))).strip()


def _no_borders(tbl):
    tblpr = tbl.tblPr
    borders = OxmlElement('w:tblBorders')
    for side in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'):
        b = OxmlElement(f'w:{side}')
        b.set(qn('w:val'), 'nil')
        borders.append(b)
    tblpr.append(borders)


body_el = d.element.body
shots = 0
while True:
    start = next((el for el in body_el if el.tag == qn('w:p') and _text(el) == 'SHOTSTART'), None)
    if start is None:
        break
    items = []
    el = start.getnext()
    while el is not None and not (el.tag == qn('w:p') and _text(el) == 'SHOTEND'):
        items.append(el)
        el = el.getnext()
    end = el
    assert end is not None, 'SHOTEND がありません'
    left = [e for e in items if list(e.iter(qn('w:drawing')))]
    # 画像の直後の説明（pandoc の Image Caption）は画像と一緒に左へ
    for e in list(left):
        nxt = e.getnext()
        if nxt is not None and nxt in items and nxt.tag == qn('w:p'):
            ps = nxt.find(qn('w:pPr'))
            st = ps.find(qn('w:pStyle')) if ps is not None else None
            if st is not None and 'Caption' in (st.get(qn('w:val')) or ''):
                left.append(nxt)
    right = [e for e in items if e not in left]
    t = d.add_table(rows=1, cols=2)
    _no_borders(t._tbl)
    t.autofit = False
    widths = (Mm(66), Mm(104))
    for cell, w in zip(t.rows[0].cells, widths):
        cell.width = w
        tcpr = cell._tc.get_or_add_tcPr()
        va = OxmlElement('w:vAlign'); va.set(qn('w:val'), 'top'); tcpr.append(va)
    for gc, w in zip(t._tbl.tblGrid.findall(qn('w:gridCol')), widths):
        gc.set(qn('w:w'), str(int(w.twips)))
    trpr = t.rows[0]._tr.get_or_add_trPr()
    cs = OxmlElement('w:cantSplit'); trpr.append(cs)
    for cell, els in zip(t.rows[0].cells, (left, right)):
        placeholder = cell.paragraphs[0]._p
        for e in els:
            placeholder.addprevious(e)
        if els and els[-1].tag == qn('w:p'):
            cell._tc.remove(placeholder)
    # 画像の段落は中央・前後の余白なし
    for e in left:
        if e.tag == qn('w:p'):
            ppr = e.find(qn('w:pPr'))
            if ppr is None:
                ppr = OxmlElement('w:pPr'); e.insert(0, ppr)
            jc = OxmlElement('w:jc'); jc.set(qn('w:val'), 'center'); ppr.append(jc)
    start.addprevious(t._tbl)
    # 直前の見出し代わりの段落（「① 領収書を送る」など）を表と同じページに置く
    prev = t._tbl.getprevious()
    if prev is not None and prev.tag == qn('w:p'):
        ppr = prev.find(qn('w:pPr'))
        if ppr is None:
            ppr = OxmlElement('w:pPr'); prev.insert(0, ppr)
        ppr.append(OxmlElement('w:keepNext'))
    # 表のあとに少し間を空ける
    gap = OxmlElement('w:p'); t._tbl.addnext(gap)
    body_el.remove(start)
    body_el.remove(end)
    shots += 1
print('shots', shots)

# ---------------------------------------------------------------- 用紙・ヘッダー・フッター
sec = d.sections[0]
sec.page_width, sec.page_height = Mm(210), Mm(297)
sec.top_margin = sec.bottom_margin = Mm(20)
sec.left_margin = sec.right_margin = Mm(20)
sec.header_distance = sec.footer_distance = Mm(10)


def add_field(paragraph, instr):
    r = paragraph.add_run()
    f1 = OxmlElement('w:fldChar'); f1.set(qn('w:fldCharType'), 'begin')
    it = OxmlElement('w:instrText'); it.set(qn('xml:space'), 'preserve'); it.text = instr
    f2 = OxmlElement('w:fldChar'); f2.set(qn('w:fldCharType'), 'separate')
    t = OxmlElement('w:t'); t.text = '1'
    f3 = OxmlElement('w:fldChar'); f3.set(qn('w:fldCharType'), 'end')
    for e in (f1, it, f2, t, f3):
        r._r.append(e)
    return r


# ---------------------------------------------------------------- 表紙と目次
body = d.element.body
first = body[0]


def new_para(text='', style=None, before=None):
    p = d.add_paragraph(text, style=style)
    body.remove(p._p)
    first.addprevious(p._p)
    return p


p = new_para()
p.paragraph_format.space_before = Pt(170)
# 表紙のロゴ（紺の文字の版）
LOGO = Path(__file__).resolve().parents[2] / 'public/brand/rakumy-logo.png'
r = p.add_run()
r.add_picture(str(LOGO), width=Mm(52))
p.paragraph_format.space_after = Pt(18)
p = new_para()
r = p.add_run(title)
set_font(r, 28, True, TEXT)
p.paragraph_format.space_after = Pt(6)
p = new_para()
r = p.add_run(audience)
set_font(r, 12, False, MUTED)
p.paragraph_format.space_after = Pt(150)
p = new_para()
# 版の年月は作った日（日本時間）から（2026-11-01。以前は固定の文字だった）
_today = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9)))
r = p.add_run(f'{_today.year}年{_today.month}月版')
set_font(r, 10.5, False, MUTED)
p = new_para()
r = p.add_run('画面や機能が変わったときは、この説明書も合わせて更新します。')
set_font(r, 9, False, MUTED)
r.add_break(WD_BREAK.PAGE)

p = new_para()
r = p.add_run('目次')
set_font(r, 17, True, ACCENT)
p.paragraph_format.space_after = Pt(10)
p = new_para()
add_field(p, 'TOC \\o "1-2" \\h \\z \\u')
p.runs[-1].add_break(WD_BREAK.PAGE)

# ページ番号（中央）と、右上に説明書の名前
footer = sec.footer.paragraphs[0]
footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
add_field(footer, 'PAGE')
for r in footer.runs:
    set_font(r, 9, color=MUTED)
header = sec.header.paragraphs[0]
header.alignment = WD_ALIGN_PARAGRAPH.RIGHT
r = header.add_run(f'Rakumy　{title}')
set_font(r, 8.5, color=MUTED)
sec.different_first_page_header_footer = True

d.core_properties.title = f'Rakumy {title}'
d.core_properties.author = 'Rakumy'
d.save(out)
print('saved', out)
