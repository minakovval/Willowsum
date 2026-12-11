# Text lint for canvas boards and markdown drafts against part of the DS-04 / CMP-07 text rules.
# Usage: python3 .claude/skills/flow-redesign/scripts/lint-texts.py <file> [...]
# Catches only what is listed below; "issues: 0" does not mean the text meets DS-04. Exit code 1 on a finding.
#  - a date with a month name but without the year, or with the year but without «р.» («12 груд. 2025 р.»;
#    the end of a range «1–31 жовт. 2026» has no «р.»);
#  - a numeric date «03.12» without the year;
#  - a hyphen or a dash used as minus before an amount with a currency («-45 €», «- 45 €», «–45 €»; a spaced «—» is
#    punctuation and is not flagged);
#  - a currency sign or code before the number («$5», «€100», «UAH 100»);
#  - no space between the number and the currency («1250€», «45,10₴»).
# Markup, styles and scripts are removed and HTML entities decoded before checking. Code spans and fences in markdown
# are skipped: quote a wrong form on purpose in `code`.
import html
import re
import sys

M = r'(?:січ|лют|бер|квіт|трав|черв|лип|серп|вер|жовт|лист|груд)[а-яіїє]*\.?(?![а-яіїє.])'
CUR = r'(?:₴|€|\$|£|zł|грн|UAH|EUR|USD|PLN|GBP)'
NUM = r'\d[\d \u00a0\u202f]*(?:,\d+)?'
RULES = [
    ('DS-04: дата без року', re.compile(r'(?<![\d.])\d{1,2}[ \u00a0\u202f]' + M + r'(?![\s\u00a0\u202f]*\d{4})')),
    ('DS-04: рік без «р.»', re.compile(r'(?<![\d.–—-])\d{1,2}[ \u00a0\u202f]' + M + r'[ \u00a0\u202f]\d{4}(?![ \u00a0\u202f]?р\.)')),
    ('DS-04: числова дата без року', re.compile(r'(?<![\d.,])\d{2}\.\d{2}(?![.\d])(?![ \u00a0\u202f]?' + CUR + ')')),
    ('DS-04: дефіс або тире замість мінуса', re.compile(r'(?<![\w\d])(?:[-–—](?=\d)|-[ \u00a0\u202f](?=\d))' + NUM + r'[ \u00a0\u202f]?' + CUR)),
    ('CMP-07: валюта перед числом', re.compile(r'(?<!\w)(?<!\d[ \u00a0\u202f])' + CUR + r'[ \u00a0\u202f]?\d')),
    ('CMP-07: немає пробілу між числом і валютою', re.compile(r'\d' + CUR)),
]


def clean(text, name):
    text = re.sub(r'<(script|style)\b.*?</\1>', ' ', text, flags=re.S | re.I)
    if name.endswith('.md'):
        text = re.sub(r'```.*?```', ' ', text, flags=re.S)
        text = re.sub(r'`[^`\n]*`', ' ', text)
        text = re.sub(r'(?m)^[ \t]*(?:>[ \t]?)+', '', text)  # blockquote markers
    text = re.sub(r'<[^>]+>', ' ', text)
    return html.unescape(text)


if len(sys.argv) < 2:
    print('usage: lint-texts.py <file> [...]', file=sys.stderr)
    sys.exit(2)
bad = 0
for name in sys.argv[1:]:
    try:
        with open(name, encoding='utf-8') as fh:
            raw = fh.read()
    except (OSError, UnicodeDecodeError) as e:
        print(f'cannot read {name}: {type(e).__name__}', file=sys.stderr)
        sys.exit(2)
    text = clean(raw, name)
    for rule, rx in RULES:
        for m in rx.finditer(text):
            bad += 1
            line = text.count('\n', 0, m.start()) + 1
            print(f'{name}:{line}: {rule}: {m.group(0).strip()!r}')
print('issues:', bad)
sys.exit(1 if bad else 0)
