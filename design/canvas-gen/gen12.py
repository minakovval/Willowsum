#!/usr/bin/env python3
# 8д: 8г screens with the owner's choices — navy brand #0B2545 with DS-14/DS-06 states; DS-16 line chart in blue В1.
import os, sys, re
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen_ch2.py")).read()
exec(src[:src.index("def board2():")])
OUT12 = sys.argv[1]

# ---- tokens (DS-06 as it stands; brand states from DS-14)
ACC, ACC_BG = "#0B2545", "#E6ECF4"          # brand, brand-tint
BR_H, BR_P, ON_BR = "#173A66", "#061833", "#F6F1E8"
FOCUS = LINK = "#1D4E89"
GOLD = "#E3A33B"                              # accent: goal only
BLUE = "#5872D2"                              # chart-cat-1, line В1
GOAL_STOPS = [(0, "#FFD000"), (25, "#E6CF1A"), (55, "#9ACD32"), (80, "#4CAF50"), (100, "#2E7D32")]
def _mix(a, b, t):
    A = [int(a[i:i+2], 16) for i in (1, 3, 5)]; B = [int(b[i:i+2], 16) for i in (1, 3, 5)]
    return "#" + "".join(f"{round(A[i] + (B[i]-A[i])*t):02X}" for i in range(3))
def goal_color(p):
    p = max(0, min(100, p))
    for (p0, c0), (p1, c1) in zip(GOAL_STOPS, GOAL_STOPS[1:]):
        if p <= p1: return _mix(c0, c1, (p - p0) / (p1 - p0))
    return GOAL_STOPS[-1][1]
def goalbar(p, h=6, track="#EEEFF2"): return plainbar(p, goal_color(p), h, track)

_dh = delta_html
def delta_html(sign, num, rest="", size=13, good_when_up=True):
    h = _dh(sign, num, rest, size, good_when_up).replace(f"color:{ACC};", f"color:{MUT};")
    # owner 2026-12-17: change sign is the CMP-08 triangle, not a chevron
    tri = f'<span style="font-size:.74em;vertical-align:1px">{"▲" if sign == "+" else "▼"}</span>'
    return re.sub(r'<svg style="vertical-align:-1px".*?</svg>', lambda m: tri, h, count=1)

# owner 2026-12-17: neutrals from DS-06 (warm), disabled control cool grey, debt payoff on the goal scale
NEUTRAL_MAP = [("#15181C", "#1B2230"), ("#6E7480", "#566174"), ("#E8E8EC", "#E5E5E2"), ("#FAFAFA", "#FBFBFA"),
               ("#EEEFF2", "#F1F1EF"), ("#E6E8EC", "#F1F1EF"), ("#F0F0F3", "#EFEFEC"), ("#F7F7F9", "#F6F6F4"), ("#ECECEF", "#F1F1EF")]
# owner 2026-12-17: the real Willowsum mark (packages/ui/src/brand/assets/mark-light.svg) and the DS-02 wordmark
MARK = ('<svg width="26" height="26" viewBox="0 0 64 64" role="img" aria-label="Willowsum"><path d="M8 56 V32 A24 24 0 0 1 32 8 H56 V32 A24 24 0 0 1 32 56 Z" fill="#0B2545"/>'
        '<path d="M8 56 V40 A16 16 0 0 1 24 24 H40 V40 A16 16 0 0 1 24 56 Z" fill="#1D4E89"/><path d="M8 56 V48 A8 8 0 0 1 16 40 H24 V48 A8 8 0 0 1 16 56 Z" fill="#E3A33B"/></svg>')
OLD_LOGO = '<span style="display:flex;align-items:center;gap:10px;font-weight:600;font-size:18px;letter-spacing:-.01em"><svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true"><path d="M13 2c6 5 6 17 0 22C7 19 7 7 13 2Z" fill="#0B2545"/><path d="M13 7v17" stroke="#fff" stroke-width="1.6"/></svg>Willowsum</span>'
NEW_LOGO = ('<span style="display:flex;align-items:center;gap:10px">' + MARK.replace('role="img" aria-label="Willowsum"', 'aria-hidden="true"')
            + '<span style="font-family:\'Inter Tight\',\'Onest\',sans-serif;font-weight:600;font-size:20px;letter-spacing:-.02em;color:#15181C">Willowsum</span></span>')
def brand(html):
    if OLD_LOGO in html:
        html = html.replace(OLD_LOGO, NEW_LOGO)
        html = html.replace("<helmet>", '<helmet>\n<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@600&amp;display=swap">', 1)
    return html
def remap(html):
    html = brand(html)
    # owner 2026-12-17: dropdown arrow is the same chevron as elsewhere, 16 px, not a tiny text triangle
    html = html.replace(' ▾', '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#566174" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="margin-right:-4px"><path d="m6 9 6 6 6-6"/></svg>').replace('▾', '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#566174" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>')
    # owner 2026-12-17: bell shows the unread counter (UX-09), not a dot
    html = html.replace('<span style="position:absolute;top:9px;right:10px;width:7px;height:7px;border-radius:50%;background:#E5484D;border:2px solid #fff"></span>',
        '<span class="num" style="position:absolute;top:-6px;right:-6px;min-width:20px;height:20px;padding:0 5px;box-sizing:border-box;border-radius:10px;background:#E5484D;color:#fff;font-size:11.5px;font-weight:600;display:flex;align-items:center;justify-content:center;border:2px solid #fff">3</span>')
    for a, b in NEUTRAL_MAP:
        html = re.sub(re.escape(a), b, html, flags=re.I)
    return html.replace("__DISBG__", "#EEEFF2").replace("__DISINK__", "#8A909B")
def debt_bars(html):
    return re.sub(r'<div style="height:6px;border-radius:6px;background:(#[0-9A-Fa-f]{6})"><div style="height:6px;border-radius:6px;width:(\d+)%;background:#0B2545"></div></div>(</div><div class="num" style="display:flex;justify-content:space-between;font-size:12.5px;color:[^"]*;margin-top:6px"><span>сплачено)',
                  lambda m: goalbar(int(m.group(2))) + m.group(3), html)

# ---- charts: DS-16 line, blue, light fill (В1)
AREA = .18
def nw_chart():
    return f'<div style="width:268px">' + line_chart(HIST, ["груд.", "", "", "бер.", "", "", "черв.", "", "", "вер.", "", "груд."], 268, 96, BLUE, True, n_ticks=3, axis_w=56, points=False, area_op=AREA, aria="Чистий капітал за 12 місяців") + '</div>'
def re_chart():
    v = [237000, 246000, 258000, 271000, 284000, 297800, 310000]
    return f'<div style="width:240px">' + line_chart(v, ["2020", "", "2022", "", "2024", "", "2026"], 240, 96, BLUE, True, n_ticks=3, axis_w=56, points=False, area_op=AREA, aria="Вартість нерухомості з 2020 року") + '</div>'
def pace_caps():
    return ('<div style="margin-top:14px">' + line_chart(CUMD, DAYS[:17], 312, 150, BLUE, True, n_ticks=4, axis_w=52, points=False, ref=(3170, f"ліміти {eur(3170)}"), area_op=AREA, aria="Витрати грудня наростаючим підсумком і ліміт")
            + '</div>' + legend([("витрачено", eur(2638), BLUE, 2.5, False), ("ліміти", eur(3170), "#8A909B", 1.5, True)]))

def screens_8d():
    out = {}
    for k, (t, fn, right) in {1: ("Головна", z1, right_a), 2: ("Нерухомість", z2, right_a_re), 3: ("Бюджет", z3, right_b)}.items():
        font, body = fn()
        if k == 3:  # owner 2026-12-17: «Бюджет» belongs to «Планування» (SCR-01)
            assert header("Гроші") in body
            body = body.replace(header("Гроші"), header("Планування"))
            sub = "".join(f'<a href="#" style="display:inline-flex;align-items:center;height:32px;padding:0 12px;border-radius:8px;font-size:14px;{"background:#F1F1EF;color:"+INK+";font-weight:600" if t == "Бюджет" else "color:"+MUT}">{t}</a>' for t in ["Бюджет", "Цілі", "Регулярні платежі", "Чи можу я дозволити", "Борги", "Прогноз", "Звіти"])
            body = body.replace(header("Планування"), header("Планування") + f'<div style="height:48px;display:flex;align-items:center;gap:4px;padding:0 34px;background:#fff;border-bottom:1px solid {LINE}">{sub}</div>')
        body = post(body, right)
        # primary button: brand + on-brand text
        body = body.replace(f'class="btn" style="background:{ACC};color:#fff"', f'class="btn" style="background:{ACC};color:{ON_BR}"')
        # page action: tonal (DS-06 brand-tint «головна дія сторінки»)
        body = body.replace(f'class="btn" style="background:{INK};color:#fff;height:36px"', f'class="btn" style="background:{ACC_BG};color:{ACC};height:36px"')
        # goal bars: goal scale colour at the point (DS-06 goal-0…100)
        body = re.sub(r'(<span class="num" style="color:#6E7480">)(\d+) %(</span></div><div style="margin-top:8px">)<div style="height:6px;border-radius:6px;background:#EEEFF2"><div style="height:6px;border-radius:6px;width:(\d+)%;background:#0B2545"></div></div>',
                      lambda m: m.group(1) + m.group(2) + " %" + m.group(3) + goalbar(int(m.group(4))), body)
        body = debt_bars(body)
        body = re.sub(r'>\+(\d[\d,]* %)<', r'><span style="font-size:.74em;vertical-align:2px">▲</span> \1<', body)
        out[k] = (t, body)
    return out

if __name__ == "__main__" and "--no-write" not in sys.argv:
    for k, (t, body) in screens_8d().items():
        open(os.path.join(OUT12, f"Z4{k}.dc.html"), "w").write(remap(typo(page(f"Екрани · {t}", "Onest", body, css() + css8() + CTL))))
    print("ok")
