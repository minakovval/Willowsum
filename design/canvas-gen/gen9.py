#!/usr/bin/env python3
# Attempt 8b: compact banner — photo fades in on the right, all figures on solid white, controls moved above the banner.
import os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen8.py")).read()
src = src[:src.index("for k, (title, fn) in {1:")]
# calls: controls row gets left slot; chart for Головна
src = src.replace('[("Активи", eur(ASSETS)), ("Зобов’язання", eur(LIABS)), ("Об’єктів", "14")], 320, top)',
                  '[("Активи", eur(ASSETS)), ("Зобов’язання", eur(LIABS)), ("Об’єктів", "14"), ("За рік", "+11,1 %")], 320, top, nw_chart(), "<h1 style=margin:0;font-size:26px;font-weight:600;letter-spacing:-.01em>Головна</h1>")')
src = src.replace('top = gchip("Простір «Дім» ▾") + gchip("EUR ▾")', 'top = gchip("Простір «Дім» ▾") + gchip("17 груд. 2026 р.") + gchip("EUR ▾")')
src = src.replace('"Чистий капітал · 17 груд. 2026 р."', '"Чистий капітал"')
src = src.replace('[("Вартість", eur(310000)), ("Іпотека", eur(79300)), ("За рік", "+4,1 %")], 280, top)',
                  '[("Вартість", eur(310000)), ("Іпотека", eur(79300)), ("Об’єктів", "2"), ("За рік", "+4,1 %")], 280, top, re_chart(), crumbs)')
src = src.replace('main = (crumbs + b +', 'main = (b +')
src = src.replace('[("Витрачено", eur(2638)), ("Ліміти", eur(3170)), ("Дохід", eur(6440))], 280, top)',
                  '[("Витрачено", eur(2638)), ("Ліміти", eur(3170)), ("Дохід", eur(6440)), ("Залишилось днів", "14")], 280, top, bud_meter(), "<h1 style=margin:0;font-size:26px;font-weight:600;letter-spacing:-.01em>Бюджет</h1>")')
src = src.replace('"Бюджет · залишилось 14 днів"', '"Можна витратити"')
src = src.replace('f"можна витратити до 31 груд. 2026 р. · 190{NB}€ на день"', 'f"до 31 груд. 2026 р. · 190{NB}€ на день"')
src = src.replace('crumbs = f\'<div style="font-size:14px;color:{MUT};margin-bottom:14px">', 'crumbs = f\'<div style="font-size:14px;color:{MUT}">')
assert src.count("nw_chart()") == 1 and src.count(", crumbs)") == 1 and src.count("Бюджет</h1>") == 1
# crumbs is defined after banner call in z2 — move its definition up
src = src.replace('    top = gchip(f\'{svg("users",15)} Доступ\') + gchip("EUR ▾")',
                  '    crumbs = f\'<div style="font-size:14px;color:{MUT}">Активи <span style="margin:0 6px">/</span> <span style="color:{INK};font-size:22px;font-weight:600">Нерухомість</span></div>\'\n    top = gchip(f\'{svg("users",15)} Доступ\') + gchip("EUR ▾")')
exec(src)
OUT9 = sys.argv[1]

def nw_chart():
    W, H = 300, 74; lo, hi = min(HIST), max(HIST)
    sx = lambda i: i / 11 * W; sy = lambda v: 6 + (hi - v) / (hi - lo) * (H - 12)
    pts = " ".join(f"{sx(i):.1f},{sy(v):.1f}" for i, v in enumerate(HIST))
    return (f'<svg viewBox="0 0 {W} {H+18}" width="{W}" role="img" aria-label="Чистий капітал за 12 місяців"><polygon points="0,{H} {pts} {W},{H}" fill="{ACC}" opacity=".08"/>'
            f'<polyline points="{pts}" fill="none" stroke="{ACC}" stroke-width="2"/><circle cx="{W-3}" cy="{sy(HIST[-1]):.1f}" r="3.5" fill="{ACC}"/>'
            f'<text x="0" y="{H+15}" font-size="11" fill="{MUT}">груд. 2025 р.</text><text x="{W}" y="{H+15}" font-size="11" fill="{MUT}" text-anchor="end">груд. 2026 р.</text></svg>')

def re_chart():
    vals = [237000, 246000, 258000, 271000, 284000, 297800, 310000]
    W, H = 300, 74; lo, hi = min(vals), max(vals)
    sx = lambda i: i / 6 * W; sy = lambda v: 6 + (hi - v) / (hi - lo) * (H - 12)
    pts = " ".join(f"{sx(i):.1f},{sy(v):.1f}" for i, v in enumerate(vals))
    return (f'<svg viewBox="0 0 {W} {H+18}" width="{W}" role="img" aria-label="Вартість нерухомості з 2020 року"><polygon points="0,{H} {pts} {W},{H}" fill="{ACC}" opacity=".08"/>'
            f'<polyline points="{pts}" fill="none" stroke="{ACC}" stroke-width="2"/><circle cx="{W-3}" cy="{sy(vals[-1]):.1f}" r="3.5" fill="{ACC}"/>'
            f'<text x="0" y="{H+15}" font-size="11" fill="{MUT}">2020 р.</text><text x="{W}" y="{H+15}" font-size="11" fill="{MUT}" text-anchor="end">2026 р.</text></svg>')

def bud_meter():
    return (f'<div style="width:300px;padding-bottom:8px"><div style="display:flex;justify-content:space-between;font-size:13px;color:{MUT};margin-bottom:8px"><span>використано лімітів</span><b class="num" style="color:{INK};font-weight:500">83 %</b></div>'
            f'{bar(*SPEND_USED, 10, "#EEEFF2")}<div style="display:flex;justify-content:space-between;font-size:12px;color:{MUT};margin-top:8px"><span>1 груд. 2026 р.</span><span>сьогодні 17-й день</span></div></div>')

def banner(img, alt, kicker, value, under, stats, h=300, top_right="", chart="", left=""):
    ctl = top_right.replace('class="glass"', f'class="ctl"')
    st = "".join(f'<div style="padding:0 22px;{"border-left:1px solid "+LINE if i else "padding-left:0"}"><div class="k">{a}</div><div class="num" style="font-size:19px;font-weight:500;margin-top:4px">{b}</div></div>' for i, (a, b) in enumerate(stats))
    return f'''<div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;min-height:40px">{left}<span style="margin-left:auto;display:flex;gap:8px">{ctl}</span></div>
<section class="c" style="position:relative;overflow:hidden;border-radius:24px;padding:26px 32px 24px">
<img src="{img}" alt="{alt}" style="position:absolute;right:0;top:0;height:100%;width:40%;object-fit:cover;-webkit-mask-image:linear-gradient(90deg,transparent 0,#000 55%);mask-image:linear-gradient(90deg,transparent 0,#000 55%)">
<div style="position:relative;max-width:66%">
<div style="display:flex;align-items:flex-end;gap:40px"><div><div class="k">{kicker}</div><div class="num" style="font-size:50px;font-weight:300;letter-spacing:-.02em;line-height:1.05;margin-top:6px">{value}</div><div style="margin-top:6px;font-size:14px;color:{MUT}">{under}</div></div>{chart}</div>
<div style="display:flex;margin-top:22px;padding-top:18px;border-top:1px solid #F0F0F3">{st}</div></div></section>'''

# delta colour inside banner text must work on white
z1_src_under = None
for k, (title, fn) in {1: ("Головна", z1), 2: ("Нерухомість", z2), 3: ("Бюджет", z3)}.items():
    font, body = fn()
    body = body.replace("color:#9BE3BC", "color:#137A4B")
    open(os.path.join(OUT9, f"Z{k:02d}.dc.html"), "w").write(typo(page(f"Спроба 8 · {title}", font, body, css() + css8() +
        f".ctl{{display:inline-flex;align-items:center;gap:6px;height:38px;padding:0 14px;border-radius:12px;font-size:14px;background:#fff;border:1px solid {LINE};color:{INK}}}")))
print("ok")
