#!/usr/bin/env python3
# Line chart by DS-16: right value axis with abbreviated ticks, grid at tick levels, month labels under points,
# straight segments, real point circles, last-point marker, legend with last value, tooltip. Three colour treatments.
import os, sys, re, math
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen_ch.py")).read()
exec(src[:src.index("V = [(")])
OUTCH2 = sys.argv[1]
MON = ["січ.", "лют.", "бер.", "квіт.", "трав.", "черв.", "лип.", "серп.", "вер.", "жовт.", "лист.", "груд."]

def nice_ticks(lo, hi, n):
    span = hi - lo; raw = span / max(1, n - 1); mag = 10 ** math.floor(math.log10(raw))
    step = min((s * mag for s in (1, 2, 2.5, 5, 10) if s * mag >= raw), default=10 * mag)
    a = math.ceil(lo / step) * step
    out = []; v = a
    while v <= hi + 1e-6: out.append(v); v += step
    return out

def abbr(v):
    if v >= 1000: 
        t = v / 1000; s = (f"{t:.0f}" if abs(t - round(t)) < .05 else f"{t:.1f}".replace(".", ","))
        return f"{s}{NB}тис."
    return f"{v:.0f}"

def line_chart(vals, xlabels, W, H, col, fill=True, n_ticks=4, axis_w=58, points=True, tip=None, ref=None, comp=None, area_op=.16, label_every=1, aria="", last_lbl=None):
    lo, hi = min(vals + (comp or [])), max(vals + (comp or []) + ([ref[0]] if ref else []))
    pad = (hi - lo) * .10; lo -= pad; hi += pad
    ticks = nice_ticks(lo, hi, n_ticks)
    PW = W - axis_w; top, bot = 6, H - 22
    X = lambda i: 6 + i / (len(vals) - 1) * (PW - 12) if len(vals) > 1 else PW / 2
    Y = lambda v: top + (hi - v) / (hi - lo) * (bot - top)
    out = []
    for t in ticks:
        y = Y(t); out.append(f'<line x1="0" x2="{PW:.1f}" y1="{y:.1f}" y2="{y:.1f}" stroke="{LINE}"/>')
        out.append(f'<text x="{W}" y="{y+4:.1f}" font-size="12" fill="{MUT}" text-anchor="end">{abbr(t)}</text>')
    for i, l in enumerate(xlabels):
        if l and (i % label_every == 0 or i == len(xlabels) - 1):
            out.append(f'<text x="{X(i):.1f}" y="{H-4}" font-size="12" fill="{MUT}" text-anchor="middle">{l}</text>')
    if ref:
        rv, rl = ref; y = Y(rv)
        out.append(f'<line x1="0" x2="{PW:.1f}" y1="{y:.1f}" y2="{y:.1f}" stroke="#8A909B" stroke-width="1.5" stroke-dasharray="4 4"/>')
        out.append(f'<text x="4" y="{y-6:.1f}" font-size="12" fill="{MUT}">{rl}</text>')
    pts = [(X(i), Y(v)) for i, v in enumerate(vals)]
    if comp:
        cp = [(X(i), Y(v)) for i, v in enumerate(comp)]
        out.append(f'<polyline points="{" ".join(f"{x:.1f},{y:.1f}" for x, y in cp)}" fill="none" stroke="#A9AFB8" stroke-width="1.5" stroke-dasharray="4 4" stroke-linejoin="round"/>')
    gid = f"lg{abs(hash((W,H,col,len(vals))))%99999}"
    if fill:
        out.insert(0, f'<defs><linearGradient id="{gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{col}" stop-opacity="{area_op}"/><stop offset="1" stop-color="{col}" stop-opacity="0.02"/></linearGradient></defs>')
        out.append(f'<polygon points="{pts[0][0]:.1f},{bot} {" ".join(f"{x:.1f},{y:.1f}" for x, y in pts)} {pts[-1][0]:.1f},{bot}" fill="url(#{gid})"/>')
    out.append(f'<polyline points="{" ".join(f"{x:.1f},{y:.1f}" for x, y in pts)}" fill="none" stroke="{col}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>')
    if points:
        for x, y in pts[:-1]: out.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="3" fill="#fff" stroke="{col}" stroke-width="2"/>')
    ex, ey = pts[-1]
    out.append(f'<circle cx="{ex:.1f}" cy="{ey:.1f}" r="5.5" fill="{col}" stroke="#fff" stroke-width="2"/>')
    if tip is not None:
        i, title, rows = tip; x, y = pts[i]
        out.append(f'<line x1="{x:.1f}" x2="{x:.1f}" y1="{top}" y2="{bot}" stroke="{INK}" stroke-opacity=".25"/><circle cx="{x:.1f}" cy="{y:.1f}" r="5" fill="{col}" stroke="#fff" stroke-width="2"/>')
        tw, th = 190, 24 + 20 * len(rows); tx = min(max(x - tw / 2, 0), PW - tw); ty = max(top, y - th - 16)
        r = "".join(f'<text x="{tx+12:.1f}" y="{ty+42+20*k:.1f}" font-size="12.5" fill="{MUT}">{a}</text><text x="{tx+tw-12:.1f}" y="{ty+42+20*k:.1f}" font-size="12.5" fill="{c or INK}" text-anchor="end" font-weight="500">{b}</text>' for k, (a, b, c) in enumerate(rows))
        out.append(f'<g><rect x="{tx:.1f}" y="{ty:.1f}" width="{tw}" height="{th+6}" rx="12" fill="#fff" stroke="{LINE}" filter="url(#sh)"/><text x="{tx+12:.1f}" y="{ty+20:.1f}" font-size="12.5" font-weight="600" fill="{INK}">{title}</text>{r}</g>')
        out.insert(0, '<defs><filter id="sh" x="-20%" y="-20%" width="140%" height="160%"><feDropShadow dx="0" dy="6" stdDeviation="8" flood-color="#141820" flood-opacity=".12"/></filter></defs>')
    return f'<svg viewBox="0 0 {W} {H}" width="100%" role="img" aria-label="{aria}" style="display:block;overflow:visible">{"".join(out)}</svg>'

LABELS_Y = ["груд."] + MON[:11]   # Dec 2025 … Nov 2026, last is Dec 2026
LABELS_Y = ["груд.", "січ.", "лют.", "бер.", "квіт.", "трав.", "черв.", "лип.", "серп.", "вер.", "жовт.", "лист."][:11] + ["груд."]
DAYS = [str(d) if d in (1, 8, 15, 22, 29) else "" for d in range(1, 32)]
XS = [round(i * 16 / 11) for i in range(12)]
CUMD = []
for d in range(17):
    for i in range(11):
        if XS[i] <= d <= XS[i + 1]:
            CUMD.append(round(CUM[i] + (CUM[i + 1] - CUM[i]) * (d - XS[i]) / max(1, XS[i + 1] - XS[i]))); break
PREVM = [1350, 1440, 1520, 1610, 1700, 1790, 1870, 1950, 2010, 2100, 2190, 2280, 2360, 2440, 2560, 2620, 2690]

def legend(items):
    return '<div style="display:flex;gap:18px;font-size:13px;margin-top:10px;flex-wrap:wrap">' + "".join(
        f'<span style="display:inline-flex;align-items:center;gap:8px"><svg width="18" height="8" aria-hidden="true"><line x1="1" x2="17" y1="4" y2="4" stroke="{c}" stroke-width="{w}" {"stroke-dasharray=\"4 3\"" if dash else ""} stroke-linecap="round"/></svg><span style="color:{MUT}">{n}</span><b class="num" style="font-weight:500">{v}</b></span>' for n, v, c, w, dash in items) + '</div>'

def variant(name, desc, col, fill, area_op):
    def bchart(W=320, H=96):
        return line_chart(HIST, ["груд.", "", "", "бер.", "", "", "черв.", "", "", "вер.", "", "груд."], W, H, col, fill, n_ticks=3, axis_w=56, points=False, area_op=area_op, aria="Чистий капітал за 12 місяців")
    bn = post(banner(COVER, "Вітальня", "Чистий капітал", money(NW, .55), delta_html("+", f"3{NB}140{NB}€") + " · " + delta_html("+", "0,8 %", " за грудень"),
                     [("Активи", eur(ASSETS)), ("Зобов’язання", eur(LIABS)), ("Об’єктів", "14"), ("За рік", "+11,1 %")], h=240, chart=f'<div style="width:320px">{bchart()}</div>'), right_a)
    bn = bn.replace('<div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;min-height:40px"><span style="margin-left:auto;display:flex;gap:8px"></span></div>', "")
    pace = (f'<div class="c" style="padding:22px 24px"><span class="k">Темп місяця</span><div style="margin-top:14px">'
            + line_chart(CUMD, DAYS[:17], 312, 150, col, fill, n_ticks=4, axis_w=52, points=False, ref=(3170, f"ліміти {eur(3170)}"), area_op=area_op, aria="Витрати грудня наростаючим підсумком і ліміт")
            + '</div>' + legend([("витрачено", eur(2638), col, 2.5, False), ("ліміти", eur(3170), "#8A909B", 1.5, True)])
            + f'<div style="font-size:14px;margin-top:10px"><span style="color:{GAIN_S};font-weight:500">на 210{NB}€ нижче плану</span> <span style="color:{MUT}">на сьогодні</span></div></div>')
    big = (f'<div class="c" style="padding:22px 24px"><div style="display:flex;justify-content:space-between;align-items:baseline"><span class="k">Чистий капітал · груд. 2025 р. — груд. 2026 р.</span>'
           f'<span style="display:flex;gap:6px">{"".join(f"<span class=ctl style=\"height:30px;padding:0 10px;font-size:13px;{s}\">{t}</span>" for t, s in [("3 міс.", ""), ("Рік", f"background:{INK};color:#fff;border-color:{INK}"), ("5 років", ""), ("Усе", "")])}</span></div>'
           f'<div style="margin-top:16px">' + line_chart(HIST, LABELS_Y, 740, 230, col, fill, n_ticks=5, axis_w=64, points=True, comp=PREV, area_op=area_op,
                tip=(8, "серп. 2026 р.", [("Чистий капітал", eur(398700), None), ("Торік", eur(368400), None), ("Більше, ніж торік", eur(30300), GAIN)]),
                aria="Чистий капітал по місяцях, пунктиром — минулий рік") + '</div>'
           + legend([("2026 р.", eur(412380), col, 2.5, False), ("2025 р.", eur(371200), "#A9AFB8", 1.5, True)]) + '</div>')
    big = re.sub(r'<text([^>]*)>(<svg.*?</svg>) ([^<]*)</text>', lambda m: f'<text{m.group(1)}>▲ {m.group(3)}</text>', big)
    return (f'<section style="margin-top:40px"><div style="display:flex;align-items:baseline;gap:14px"><h2 style="margin:0;font-size:22px;font-weight:600">{name}</h2><span style="font-size:14px;color:{MUT}">{desc}</span></div>'
            f'<div style="margin-top:16px">{bn}</div><div style="display:grid;grid-template-columns:360px 1fr;gap:20px;margin-top:20px;align-items:start">{pace}{big}</div></section>')

def board2():
    why = ("Чому було порожньо: не було шкали значень, сітки, підписів місяців і легенди — лише лінія на білому. "
           "Тепер графік за DS-16: шкала праворуч («380 тис.»), сітка на її рівнях, місяць під кожною точкою, пряма лінія з точками, маркер останньої точки, легенда з останнім значенням, підказка при наведенні, пунктир плану чи минулого року.")
    return board("Графік за правилами DS-16 · три кольори", why,
                 variant("А · Зелений «верба»", "лінія brand 2,5, заливка brand 16 % → 2 %", ACC, True, .16)
                 + variant("Б · Чорнильний", "лінія ink, заливка сіра, акцент лише на останній точці", INK, True, .08)
                 + variant("В · Синій без заливки", "лінія chart-cat-1 #5872D2, без заливки — найлегший", "#5872D2", False, 0))

open(os.path.join(OUTCH2, "CH02.dc.html"), "w").write(typo(page("Графік · за DS-16", "Onest", board2(), css() + css8() + CTL)))
print("ok")
