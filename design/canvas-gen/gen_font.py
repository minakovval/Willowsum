import re, sys
src = open(sys.argv[1]).read()
out = sys.argv[2]
hs = src.index('<helmet>'); he = src.index('</helmet>')
helmet = src[hs+8:he]
body = src[he+9:src.index('</x-dc>')]
helmet = helmet.replace('family=Onest:wght@300;400;500;600;700', 'family=Onest:wght@300;400;500;600;700&amp;family=Inter:wght@400;500;600;700&amp;family=Inter+Tight:wght@500;600;700')

def to_inter(h):
    # Inter Tight for display sizes (as in code: headings and amounts), Inter elsewhere
    def fix(m):
        st = m.group(1)
        fs = re.search(r'font-size:([\d.]+)px', st)
        st = re.sub(r"font-family:[^;\"]*;?", '', st)
        if fs and float(fs.group(1)) >= 18:
            st = "font-family:'Inter Tight',sans-serif;" + st
        return 'style="' + st + '"'
    return re.sub(r'style="([^"]*)"', fix, h)

INK = '#1B2230'; MUT = '#566174'
def spec(fam_main, fam_disp, tag):
    t = lambda s, fam, size, w, extra='': f'<div style="font-family:{fam};font-size:{size}px;font-weight:{w};{extra}">{s}</div>'
    return f'''<div style="background:#fff;border:1px solid #E5E5E2;border-radius:20px;padding:28px 32px;display:grid;grid-template-columns:1fr 1fr;gap:24px 40px">
<div>{t('ЗАГОЛОВОК', fam_main, 11, 500, f'letter-spacing:.12em;color:{MUT}')}
{t('Бюджет на грудень 2026 р.', fam_disp, 28, 600, 'letter-spacing:-.02em;margin-top:8px')}
{t('Цілі й регулярні платежі', fam_disp, 20, 600, 'letter-spacing:-.01em;margin-top:10px')}</div>
<div>{t('СУМИ', fam_main, 11, 500, f'letter-spacing:.12em;color:{MUT}')}
<div style="font-family:{fam_disp};font-size:44px;font-weight:600;letter-spacing:-.025em;margin-top:6px;font-feature-settings:'tnum' 1,'lnum' 1">498 900 <span style="font-size:.55em">€</span></div>
<div style="font-family:{fam_main};font-size:14px;font-weight:600;font-feature-settings:'tnum' 1;margin-top:6px;color:#27704C">▲ 3,2 % за місяць · −1 240,50 €</div></div>
<div>{t('ТЕКСТ', fam_main, 11, 500, f'letter-spacing:.12em;color:{MUT}')}
{t('Ґанок, їжак, щастя, Київ, «Приватбанк» — у кожної категорії свій ліміт; залишок переноситься на наступний місяць, якщо ви так вирішили.', fam_main, 15, 400, 'line-height:1.5;margin-top:8px;max-width:520px')}</div>
<div>{t('ЦИФРИ В ТАБЛИЦІ', fam_main, 11, 500, f'letter-spacing:.12em;color:{MUT}')}
<div style="font-family:{fam_main};font-size:14px;font-feature-settings:'tnum' 1,'lnum' 1;margin-top:8px;display:grid;grid-template-columns:auto auto;justify-content:start;gap:4px 28px">
<span>Продукти</span><span style="text-align:right">1 111,11 €</span><span>Комунальні</span><span style="text-align:right">  987,60 €</span><span>Транспорт</span><span style="text-align:right">−45,00 €</span></div></div>
</div>'''

def col(title, sub, inner, tag):
    return f'''<div style="width:1280px;flex:none">
<div style="font-family:'Onest',sans-serif;padding:0 4px 16px"><div style="font-size:30px;font-weight:600;letter-spacing:-.02em">{title}</div>
<div style="font-size:15px;color:{MUT};margin-top:6px">{sub}</div></div>
{inner}</div>'''

A_spec = spec("'Inter',sans-serif", "'Inter Tight',sans-serif", 'A')
B_spec = spec("'Onest',sans-serif", "'Onest',sans-serif", 'B')
A_screen = '<div class="fA" style="border:1px solid #E5E5E2;border-radius:12px;overflow:hidden;margin-top:24px">' + to_inter(body) + '</div>'
B_screen = '<div class="fB" style="border:1px solid #E5E5E2;border-radius:12px;overflow:hidden;margin-top:24px">' + body + '</div>'
helmet += "<style>.fA .app,.fA{font-family:'Inter',system-ui,sans-serif !important}.qhead{font-family:'Onest',sans-serif}</style>"

page = f'''<div class="app" style="background:#F4F4F2;padding:40px;color:{INK}">
<div class="qhead" style="max-width:2560px;margin-bottom:28px">
<div style="font-size:12px;letter-spacing:.12em;color:{MUT};font-weight:500">ПИТАННЯ Q-075 · ШРИФТ ІНТЕРФЕЙСУ</div>
<div style="font-size:40px;font-weight:600;letter-spacing:-.025em;margin-top:8px">Inter чи Onest</div>
<div style="font-size:16px;color:{MUT};margin-top:10px;max-width:1500px;line-height:1.5">Той самий екран «Бюджет» і ті самі зразки, змінено лише шрифт. Ліворуч — як у коді й DS-04 зараз: текст Inter, заголовки й суми Inter Tight. Праворуч — як намальовано дошки v2: усе Onest. Рекомендація — <b style="color:{INK}">А</b>: метрики тексту не змінюються, реліз дешевший (C1 ≈ 3 SP проти ≈ 5), ризику переповнення в таблицях немає.</div></div>
<div style="display:flex;gap:40px;align-items:flex-start">
{col('А · Inter (рекомендую)', 'як у коді: Inter + Inter Tight для заголовків і сум', A_spec + A_screen, 'A')}
{col('Б · Onest', 'як на дошках v2: одна гарнітура для всього', B_spec + B_screen, 'B')}
</div></div>'''

html = src[:hs+8] + helmet + '</helmet>\n' + page + '\n' + src[src.index('</x-dc>'):]
html = html.replace('<title>' + re.search(r'<title>(.*?)</title>', src).group(1) + '</title>', '<title>Питання · шрифт</title>')
html = re.sub(r'"\$preview":\{"width":\d+,"height":\d+\}', '"$preview":{"width":2680,"height":HEIGHT}', html)
open(out, 'w').write(html)
