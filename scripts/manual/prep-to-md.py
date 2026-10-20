"""事前準備の Web 版（docs/manual/web/preparation.html）から、Word 用の preparation-guide.md を作る。

  python3 scripts/manual/prep-to-md.py

Web 版が元です。Web 版を直したら、これを実行してから Word 版を作り直します（docs/manual/README.md）。
"""
import pathlib
import re
import subprocess

from bs4 import BeautifulSoup

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC = ROOT / 'docs/manual/web/preparation.html'
OUT = ROOT / 'docs/manual/preparation-guide.md'

soup = BeautifulSoup(SRC.read_text(encoding='utf-8'), 'html.parser')
wrap = soup.select_one('header.intro').parent

# 印刷に要らないもの（リハーサル用の説明・コピーのボタン・進み具合）
for el in wrap.select('[hidden], [data-rehearsal], button, script, .finish, figure.shot'):
    el.decompose()
# チェックの箱は ☐ に
for box in wrap.select('input[type=checkbox]'):
    box.replace_with('☐ ')
# 画面のボタン・項目の名前は「」で囲む（印刷では色が付かないため）
for ui in wrap.select('span.ui'):
    ui.replace_with(f"「{ui.get_text()}」")
# 囲みの注意書きは引用に
for note in wrap.select('.note'):
    note.name = 'blockquote'
# 冒頭の 3 つの数字は箇条書きに
facts = wrap.select_one('.facts')
if facts is not None:
    ul = soup.new_tag('ul')
    for fact in facts.select('.fact'):
        li = soup.new_tag('li')
        b = soup.new_tag('b'); b.string = fact.b.get_text(); li.append(b)
        li.append(f"（{fact.span.get_text()}）")
        ul.append(li)
    facts.replace_with(ul)
# 手順の見出しは「## 番号. 題」と、印（必ず・使う場合だけ）
for step in wrap.select('section.step'):
    num = step.select_one('.num').get_text(strip=True)
    head = step.select_one('.step-head')
    h2 = soup.new_tag('h2'); h2.string = f"{num}. {head.h2.get_text()}"
    parts = [h2]
    tag = head.select_one('.tag')
    if tag is not None:
        p = soup.new_tag('p'); p.string = f"（{tag.get_text()}）"; parts.append(p)
    head.replace_with(*parts)
    step.select_one('.num').decompose()
# よくある質問は、見出しと本文に
for det in wrap.select('details'):
    summ = det.summary
    h3 = soup.new_tag('h3'); h3.string = summ.get_text(); summ.replace_with(h3)
    det.name = 'div'

html = str(wrap)
md = subprocess.run(['pandoc', '-f', 'html', '-t', 'gfm', '--wrap=none'], input=html, capture_output=True, text=True, check=True).stdout
md = re.sub(r'<[^>]+>', '', md)
md = md.replace('[ ] ', '☐ ')          # pandoc が残した div などの殻
md = re.sub(r'\n{3,}', '\n\n', md).strip()
# 冒頭の題名のあとに、印刷版の断り書きを入れる
md = md.replace('# 導入前のご準備のお願い\n', '# 導入前のご準備のお願い\n\n> この Word 版は、Web ページ「導入前のご準備のお願い」を印刷用にしたものです。内容は同じです。\n', 1)
md = md.replace('（チェックはこの端末に残ります）', '')
OUT.write_text(md + '\n', encoding='utf-8')
print(f'saved {OUT.relative_to(ROOT)}')
