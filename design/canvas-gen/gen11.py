#!/usr/bin/env python3
# 8г: banner picture А (Головна, Нерухомість) and Б (Бюджет); capsule columns instead of line charts; chevrons (CMP-08 colours).
import os, sys, re
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen10.py")).read()
exec(src[:src.index("V = {1:")])
OUT11 = sys.argv[1]
I["up"] = '<path d="m6 15 6-6 6 6"/>'
GAIN, GAIN_S, LOSS, LOSS_S = "#27704C", "#387F5A", "#B23A3A", "#C34A48"

def chev(d, s=12, sw=2.4):
    return svg({"up": "up", "down": "down", "right": "chev"}[d], s, sw).replace('<svg ', '<svg style="vertical-align:-1px" ', 1)

def delta_html(sign, num, rest="", size=13, good_when_up=True):
    try: v = float(re.search(r"[\d ]+(?:,\d+)?", num).group(0).replace(" ", "").replace(" ", "").replace(",", "."))
    except Exception: v = 0
    if v == 0:
        return f'<span class="num" style="color:{ACC};font-size:{size}px;font-weight:500;white-space:nowrap">— {num}{rest}</span>'
    up = sign == "+"; good = up == good_when_up
    pct_m = re.search(r"([\d,]+)\s?%", num)
    big = float(pct_m.group(1).replace(",", ".")) > 10 if pct_m else False
    col = (GAIN if big else GAIN_S) if good else (LOSS if big else LOSS_S)
    return f'<span class="num" style="color:{col};font-size:{size}px;font-weight:500;white-space:nowrap">{chev("up" if up else "down", size-1)} {num}{rest}</span>'

def delta(t):
    m = re.match(r"([+−-]?)\s*([\d ,]+\s?%?)(.*)", t)
    if not m: return t
    return delta_html(m.group(1) or "0", m.group(2).strip(), (" " + m.group(3).strip()) if m.group(3).strip() else "")

def capsules(vals, l, r, W=300, H=64):
    n = len(vals); gap = 6; bw = (W - gap * (n - 1)) / n; lo = min(vals) * .9; hi = max(vals)
    cols = "".join(f'<rect x="{i*(bw+gap):.1f}" y="{H - max(10,(v-lo)/(hi-lo)*H):.1f}" width="{bw:.1f}" height="{max(10,(v-lo)/(hi-lo)*H):.1f}" rx="{min(bw/2,6):.1f}" fill="{ACC if i==n-1 else "#DCE8E2"}"/>' for i, v in enumerate(vals))
    return (f'<svg viewBox="0 0 {W} {H+20}" width="{W}" role="img" aria-label="Динаміка: {l} — {r}">{cols}'
            f'<text x="0" y="{H+16}" font-size="11" fill="{MUT}">{l}</text><text x="{W}" y="{H+16}" font-size="11" fill="{MUT}" text-anchor="end">{r}</text></svg>')

def nw_chart(): return capsules(HIST, "груд. 2025 р.", "груд. 2026 р.")
def re_chart(): return capsules([237000, 246000, 258000, 271000, 284000, 297800, 310000], "2020 р.", "2026 р.", W=200)

def pace_caps():
    cum = [1290, 1430, 1525, 1685, 1805, 1890, 2040, 2100, 2275, 2385, 2515, 2638]
    days = 31; W, H = 312, 110; gap = 3; bw = (W - gap * (days - 1)) / days
    plan = lambda d: 1290 + (3170 - 1290) * d / (days - 1)
    # 12 data points spread over 17 days → interpolate per day
    import bisect
    xs = [round(i * 16 / 11) for i in range(12)]
    def spent(d):
        for i in range(11):
            if xs[i] <= d <= xs[i+1]:
                return cum[i] + (cum[i+1] - cum[i]) * (d - xs[i]) / max(1, xs[i+1] - xs[i])
        return cum[-1]
    sy = lambda v: v / 3400 * H
    rects = ""
    for d in range(days):
        x = d * (bw + gap)
        if d <= 16:
            v = spent(d); c = ACC if d == 16 else "#C9DDD3"
        else:
            v = plan(d); c = "#EEEFF2"
        rects += f'<rect x="{x:.1f}" y="{H - sy(v):.1f}" width="{bw:.1f}" height="{sy(v):.1f}" rx="{bw/2:.1f}" fill="{c}"/>'
    py = H - sy(plan(16))
    return (f'<svg viewBox="0 0 {W} {H+20}" width="100%" style="margin-top:14px;display:block" role="img" aria-label="Витрати наростаючим підсумком по днях; сірим — план на решту місяця">{rects}'
            f'<text x="0" y="{H+16}" font-size="11" fill="{MUT}">1 груд. 2026 р.</text><text x="{W}" y="{H+16}" font-size="11" fill="{MUT}" text-anchor="end">31 груд. 2026 р.</text></svg>')

def right_a_re():
    return (f'<div style="position:absolute;right:12px;top:12px;bottom:12px;width:44%;display:grid;gap:6px;grid-template-columns:85fr 15fr;grid-template-rows:2fr 1fr">'
            f'<div style="grid-row:1 / 3;position:relative;border-radius:12px;overflow:hidden"><img src="{COVER}" alt="Квартира на Подолі" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"><span style="position:absolute;left:8px;bottom:8px">{pill("Квартира на Подолі · 85 %")}</span></div>'
            f'<div style="border-radius:12px;background:#EEF1F6;color:#3F6FD8;display:flex;align-items:center;justify-content:center" title="Будинок у Ворзелі · 15 %">{svg("home",22,1.5)}</div>'
            f'<div style="border-radius:12px;background:#F2F3F5;color:{MUT};display:flex;align-items:center;justify-content:center" title="Додати об’єкт">{svg("plus",18,1.6)}</div></div>')

IMG_ANY = re.compile(r'<img src="[^"]+" alt="(Вітальня|Квартира|Заощадження)" style="position:absolute;right:0;top:0;height:100%;width:40%;[^"]*">')
def post(body, right):
    body = IMG_ANY.sub(lambda m: right(), body, count=1).replace('max-width:66%', 'max-width:56%')
    body = re.sub(r'<span style="color:#9BE3BC">↗ \+([^<]+)</span> · \+([\d,]+ %) за грудень',
                  lambda m: delta_html("+", m.group(1)) + f' <span style="color:{MUT}">·</span> ' + delta_html("+", m.group(2), " за грудень"), body)
    body = re.sub(r'(<div class="num" style="font-size:19px;font-weight:500;margin-top:4px">)\+([\d,]+ %)(</div>)', lambda m: m.group(1) + delta_html("+", m.group(2), size=19) + m.group(3), body)
    body = body.replace(f'<span style="color:{MUT}">→</span>', f'<span style="color:{MUT}">{chev("right",16,2)}</span>')
    body = body.replace("Усі активи →", f"Усі активи {chev('right',14,2)}")
    body = body.replace("color:#137A4B", f"color:{GAIN_S}").replace("color:#B4372B", f"color:{LOSS}")
    body = re.sub(r'(<span class="k">Темп місяця</span>\s*)<svg .*?</svg>', lambda m: m.group(1) + pace_caps(), body, flags=re.S)
    body = body.replace("чиста вартість двох об’єктів після іпотеки", "чиста вартість після іпотеки")
    assert "↗" not in body and "→" not in body, re.findall(".{40}[↗→].{20}", body)[:3]
    return body

CTL = f".ctl{{display:inline-flex;align-items:center;gap:6px;height:38px;padding:0 14px;border-radius:12px;font-size:14px;background:#fff;border:1px solid {LINE};color:{INK}}}"
for k, (t, fn, right) in {1: ("Головна", z1, right_a), 2: ("Нерухомість", z2, right_a_re), 3: ("Бюджет", z3, right_b)}.items():
    font, body = fn()
    body = post(body, right)
    open(os.path.join(OUT11, f"Z3{k}.dc.html"), "w").write(typo(page(f"Спроба 8г · {t}", font, body, css() + css8() + CTL)))
print("ok")
