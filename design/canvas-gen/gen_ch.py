#!/usr/bin/env python3
# Line chart restyled: four treatments for the banner chart and the «Темп місяця» card.
import os, sys, re
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen_ds.py")).read()
exec(src[:src.index("EMPTY_CTL =")])
OUTCH = sys.argv[1]

def smooth(pts, t=.18):
    d = f"M{pts[0][0]:.1f},{pts[0][1]:.1f}"
    for i in range(len(pts) - 1):
        p0 = pts[i - 1] if i else pts[i]; p1 = pts[i]; p2 = pts[i + 1]; p3 = pts[i + 2] if i + 2 < len(pts) else p2
        c1 = (p1[0] + (p2[0] - p0[0]) * t, p1[1] + (p2[1] - p0[1]) * t); c2 = (p2[0] - (p3[0] - p1[0]) * t, p2[1] - (p3[1] - p1[1]) * t)
        d += f" C{c1[0]:.1f},{c1[1]:.1f} {c2[0]:.1f},{c2[1]:.1f} {p2[0]:.1f},{p2[1]:.1f}"
    return d

PREV = [352800, 355900, 358200, 357400, 361900, 364800, 366200, 365100, 368400, 369800, 370600, 371200]
MONTHS = ["січ.", "лют.", "бер.", "квіт.", "трав.", "черв.", "лип.", "серп.", "вер.", "жовт.", "лист.", "груд."]
GID = [0]
def grad(op_top=.20):
    GID[0] += 1; g = f"g{GID[0]}"
    return g, f'<defs><linearGradient id="{g}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{ACC}" stop-opacity="{op_top}"/><stop offset="1" stop-color="{ACC}" stop-opacity="0"/></linearGradient></defs>'

def scale(vals, W, H, lo=None, hi=None, pad=8):
    lo = min(vals) if lo is None else lo; hi = max(vals) if hi is None else hi
    return [(i / (len(vals) - 1) * W, pad + (hi - v) / (hi - lo) * (H - 2 * pad)) for i, v in enumerate(vals)]

def lbl(x, y, t, anchor="start", col=None, w=400):
    return f'<text x="{x:.1f}" y="{y:.1f}" font-size="11" fill="{col or MUT}" text-anchor="{anchor}" font-weight="{w}">{t}</text>'

# ---- banner charts (W×H inside the banner) ----
def b1(W=330, H=84):   # спокійна площа
    p = scale(HIST, W - 10, H); g, defs = grad(.22); d = smooth(p); ex, ey = p[-1]
    grid = "".join(f'<line x1="0" x2="{W-10}" y1="{y}" y2="{y}" stroke="#EEEFF2" stroke-dasharray="2 4"/>' for y in (8, H/2, H-8))
    return (f'<svg viewBox="0 0 {W} {H+20}" width="{W}" role="img" aria-label="Чистий капітал за 12 місяців, зростання">{defs}{grid}<path d="{d} L{ex:.1f},{H} L0,{H} Z" fill="url(#{g})"/>'
            f'<path d="{d}" fill="none" stroke="{ACC}" stroke-width="2.25" stroke-linecap="round"/><circle cx="{ex:.1f}" cy="{ey:.1f}" r="9" fill="{ACC}" opacity=".14"/><circle cx="{ex:.1f}" cy="{ey:.1f}" r="4" fill="#fff" stroke="{ACC}" stroke-width="2.25"/>'
            + lbl(0, H + 16, "груд. 2025 р.") + lbl(W - 10, H + 16, "груд. 2026 р.", "end") + '</svg>')

def b2(W=330, H=84):   # точки місяців
    p = scale(HIST, W - 10, H, pad=10); d = smooth(p, .12)
    dots = "".join(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{4.5 if i==11 else 3}" fill="{ACC if i==11 else "#fff"}" stroke="{ACC}" stroke-width="1.75"/>' for i, (x, y) in enumerate(p))
    labs = "".join(lbl(p[i][0], H + 16, MONTHS[i], "middle" if 0 < i < 11 else ("start" if i == 0 else "end")) for i in (0, 3, 6, 9, 11))
    return f'<svg viewBox="-4 0 {W+4} {H+20}" width="{W}" role="img" aria-label="Чистий капітал по місяцях 2026 року">{f"<line x1=0 x2={W-10} y1={H} y2={H} stroke={LINE} />"}<path d="{d}" fill="none" stroke="{ACC}" stroke-width="1.75" stroke-linecap="round"/>{dots}{labs}</svg>'

def b3(W=330, H=84):   # з минулим роком
    lo, hi = min(PREV), max(HIST); p = scale(HIST, W - 10, H, lo, hi); q = scale(PREV, W - 10, H, lo, hi); g, defs = grad(.14)
    d = smooth(p); dq = smooth(q); ex, ey = p[-1]
    return (f'<svg viewBox="0 0 {W} {H+20}" width="{W}" role="img" aria-label="Цей рік проти минулого">{defs}<path d="{d} L{ex:.1f},{H} L0,{H} Z" fill="url(#{g})"/>'
            f'<path d="{dq}" fill="none" stroke="#B9BEC6" stroke-width="1.5" stroke-dasharray="3 4" stroke-linecap="round"/><path d="{d}" fill="none" stroke="{ACC}" stroke-width="2.25" stroke-linecap="round"/>'
            f'<circle cx="{ex:.1f}" cy="{ey:.1f}" r="4" fill="{ACC}"/>'
            + f'<g font-size="11"><line x1="0" x2="14" y1="{H+12}" y2="{H+12}" stroke="{ACC}" stroke-width="2.25"/>{lbl(20, H+16, "2026 р.")}<line x1="80" x2="94" y1="{H+12}" y2="{H+12}" stroke="#B9BEC6" stroke-width="1.5" stroke-dasharray="3 4"/>{lbl(100, H+16, "2025 р.")}</g>' + lbl(W - 10, H + 16, f"на 41{NB}140{NB}€ більше, ніж торік", "end", GAIN_S, 500) + '</svg>')

def b4(W=330, H=96):   # у панелі з мін/макс
    p = scale(HIST, W - 32, H - 30, pad=4); p = [(x + 16, y + 22) for x, y in p]; g, defs = grad(.18); d = smooth(p)
    imin = HIST.index(min(HIST)); mx, my = p[imin]; ex, ey = p[-1]
    return (f'<svg viewBox="0 0 {W} {H+4}" width="{W}" role="img" aria-label="Чистий капітал: мінімум і максимум за рік"><rect x="0" y="0" width="{W}" height="{H}" rx="14" fill="#F4F5F7"/>{defs}'
            f'<path d="{d} L{ex:.1f},{H-6} L{p[0][0]:.1f},{H-6} Z" fill="url(#{g})"/><path d="{d}" fill="none" stroke="{ACC}" stroke-width="2" stroke-linecap="round"/>'
            f'<circle cx="{mx:.1f}" cy="{my:.1f}" r="3" fill="#fff" stroke="{MUT}" stroke-width="1.5"/><circle cx="{ex:.1f}" cy="{ey:.1f}" r="4" fill="{ACC}"/>'
            + lbl(16, 15, f"мін {eur(min(HIST))} · січ. 2026 р.") + lbl(W - 16, 15, "12 міс.", "end") + '</svg>')

# ---- «Темп місяця» charts (312 × 120) ----
CUM = [1290, 1430, 1525, 1685, 1805, 1890, 2040, 2100, 2275, 2385, 2515, 2638]
XS = [round(i * 16 / 11) for i in range(12)]
def pace_frame(inner, note):
    return f'<div class="c" style="padding:22px 24px"><span class="k">Темп місяця</span>{inner}<div style="font-size:14px;margin-top:10px"><span style="color:{GAIN_S};font-weight:500">на 210{NB}€ нижче плану</span> <span style="color:{MUT}">на сьогодні</span></div><div style="font-size:12px;color:{MUT};margin-top:4px">{note}</div></div>'
def px(d, W=312): return d / 30 * W
def py(v, H=120): return 8 + (3400 - v) / 3400 * (H - 16)
def p1():
    W, H = 312, 120; pts = [(px(x), py(v)) for x, v in zip(XS, CUM)]; g, defs = grad(.22); d = smooth(pts); ex, ey = pts[-1]
    return (f'<svg viewBox="0 0 {W} {H+20}" width="100%" style="margin-top:14px;display:block" role="img" aria-label="Витрати наростаючим підсумком проти плану">{defs}'
            f'<line x1="0" y1="{py(1290):.1f}" x2="{W}" y2="{py(3170):.1f}" stroke="#B9BEC6" stroke-width="1.5" stroke-dasharray="3 4"/>'
            f'<path d="{d} L{ex:.1f},{H} L0,{H} Z" fill="url(#{g})"/><path d="{d}" fill="none" stroke="{ACC}" stroke-width="2.25" stroke-linecap="round"/>'
            f'<line x1="{ex:.1f}" x2="{ex:.1f}" y1="{ey:.1f}" y2="{H}" stroke="{ACC}" stroke-opacity=".3"/><circle cx="{ex:.1f}" cy="{ey:.1f}" r="9" fill="{ACC}" opacity=".14"/><circle cx="{ex:.1f}" cy="{ey:.1f}" r="4" fill="#fff" stroke="{ACC}" stroke-width="2.25"/>'
            + lbl(0, H + 16, "1 груд.") + lbl(ex, H + 16, "сьогодні", "middle", INK, 500) + lbl(W, H + 16, "31 груд.", "end") + '</svg>')
def p2():
    W, H = 312, 120; pts = [(px(x), py(v)) for x, v in zip(XS, CUM)]; d = smooth(pts, .12)
    dots = "".join(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{4.5 if i==11 else 2.75}" fill="{ACC if i==11 else "#fff"}" stroke="{ACC}" stroke-width="1.6"/>' for i, (x, y) in enumerate(pts))
    return (f'<svg viewBox="-4 0 {W+8} {H+20}" width="100%" style="margin-top:14px;display:block" role="img" aria-label="Витрати по днях проти плану">'
            f'<line x1="0" y1="{H}" x2="{W}" y2="{H}" stroke="{LINE}"/><line x1="0" y1="{py(1290):.1f}" x2="{W}" y2="{py(3170):.1f}" stroke="#B9BEC6" stroke-width="1.5" stroke-dasharray="3 4"/>'
            f'<path d="{d}" fill="none" stroke="{ACC}" stroke-width="1.75"/>{dots}' + lbl(0, H + 16, "1 груд.") + lbl(W, H + 16, "31 груд.", "end") + '</svg>')
def p3():
    W, H = 312, 120; pts = [(px(x), py(v)) for x, v in zip(XS, CUM)]; g, defs = grad(.14)
    prev = [1350, 1520, 1610, 1790, 1950, 2010, 2190, 2280, 2440, 2560, 2690, 2810]; q = [(px(x), py(v)) for x, v in zip(XS, prev)]
    d = smooth(pts); ex, ey = pts[-1]
    return (f'<svg viewBox="0 0 {W} {H+20}" width="100%" style="margin-top:14px;display:block" role="img" aria-label="Цей місяць проти листопада">{defs}'
            f'<path d="{d} L{ex:.1f},{H} L0,{H} Z" fill="url(#{g})"/><path d="{smooth(q)}" fill="none" stroke="#B9BEC6" stroke-width="1.5" stroke-dasharray="3 4"/><path d="{d}" fill="none" stroke="{ACC}" stroke-width="2.25" stroke-linecap="round"/><circle cx="{ex:.1f}" cy="{ey:.1f}" r="4" fill="{ACC}"/>'
            f'<line x1="0" x2="14" y1="{H+12}" y2="{H+12}" stroke="{ACC}" stroke-width="2.25"/>{lbl(20, H+16, "грудень")}<line x1="86" x2="100" y1="{H+12}" y2="{H+12}" stroke="#B9BEC6" stroke-width="1.5" stroke-dasharray="3 4"/>{lbl(106, H+16, "листопад")}</svg>')
def p4():
    W, H = 312, 132; pts = [(px(x, W - 28) + 14, py(v, H - 34) + 24) for x, v in zip(XS, CUM)]; g, defs = grad(.18); d = smooth(pts); ex, ey = pts[-1]
    band = f'<path d="M14,{py(1450,H-34)+24:.1f} L{W-14},{py(3300,H-34)+24:.1f} L{W-14},{py(3040,H-34)+24:.1f} L14,{py(1130,H-34)+24:.1f} Z" fill="#E3E6EA" opacity=".7"/>'
    return (f'<svg viewBox="0 0 {W} {H+4}" width="100%" style="margin-top:14px;display:block" role="img" aria-label="Витрати проти коридору плану"><rect width="{W}" height="{H}" rx="14" fill="#F4F5F7"/>{defs}{band}'
            f'<path d="{d} L{ex:.1f},{H-8} L{pts[0][0]:.1f},{H-8} Z" fill="url(#{g})"/><path d="{d}" fill="none" stroke="{ACC}" stroke-width="2" stroke-linecap="round"/><circle cx="{ex:.1f}" cy="{ey:.1f}" r="4" fill="{ACC}"/>'
            + lbl(14, 16, "сірим — коридор плану ± 5 %") + '</svg>')

V = [("1 · Спокійна площа", "плавна лінія 2,25, заливка м’яким градієнтом до прозорого, точка «зараз» з ореолом, пунктирна сітка", b1, p1, "пунктир — план, вертикаль і ореол — сьогодні"),
     ("2 · Точки місяців", "тонка лінія 1,75 з білою точкою на кожен місяць, без заливки, підписи кварталів", b2, p2, "точка — кожна дата з даними"),
     ("3 · Порівняння", "те саме, що 1, плюс пунктир минулого року чи місяця і коротка легенда", b3, p3, "пунктир — листопад"),
     ("4 · У панелі", "графік на сірій підкладці r-lg, з мінімумом за рік або коридором плану", b4, p4, "")]

def big(fn):
    return fn(W=740, H=180).replace('width="740"', 'width="100%"')

def chart_board():
    rows = ""
    for n, d, bfn, pfn, pn in V:
        globals()["nw_chart"] = bfn
        bn = post(banner(COVER, "Вітальня", "Чистий капітал", money(NW, .55), delta_html("+", f"3{NB}140{NB}€") + " · " + delta_html("+", "0,8 %", " за грудень"),
                         [("Активи", eur(ASSETS)), ("Зобов’язання", eur(LIABS)), ("Об’єктів", "14"), ("За рік", "+11,1 %")], h=240, chart=bfn()), right_a)
        bn = bn.replace('<div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;min-height:40px"><span style="margin-left:auto;display:flex;gap:8px"></span></div>', "")
        rows += (
                 "" if False else "") + (f'<section style="margin-top:40px"><div style="display:flex;align-items:baseline;gap:14px"><h2 style="margin:0;font-size:22px;font-weight:600">{n}</h2><span style="font-size:14px;color:{MUT}">{d}</span></div>'
                 f'<div style="margin-top:16px">{bn}</div><div style="display:grid;grid-template-columns:360px 1fr;gap:20px;margin-top:20px;align-items:start">{pace_frame(pfn(), pn)}<div class="c" style="padding:22px 24px"><span class="k">Великий графік · сторінка «Тренд»</span><div style="margin-top:14px">{big(bfn)}</div></div></div></section>')
    why = ("Що було не так у старому графіку: гострі зламі ламаної, плаский блідий трикутник заливки, що обривався, дрібні сірі підписи, "
           "надто сплюснута форма і точка без контексту. Тепер у всіх чотирьох: плавна крива, круглі кінці, заливка розчиняється до прозорого, "
           "«зараз» виділено, підписи тим самим шрифтом, висота графіка ≥ 84 px.")
    return board("Графік: чотири оформлення", why, rows)

open(os.path.join(OUTCH, "CH01.dc.html"), "w").write(typo(page("Графік · варіанти", "Onest", chart_board(), css() + css8() + CTL)))
print("ok")
