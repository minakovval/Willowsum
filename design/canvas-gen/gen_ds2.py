#!/usr/bin/env python3
# Willowsum design system v2 (from 8д): navy brand with DS-14 states, DS-16 blue line chart В1, and the components
# the first version lacked. DS11 Основи · DS12 Дія і введення · DS13 Дані · DS14 Стани і вікна · DS15 Графіки · DS16 Патерни.
import os, sys, re, math
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen12.py")).read()
exec(src[:src.index('if __name__ == "__main__"')])
OUTD = sys.argv[1]

I.update({
 "logout": '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
 "sort-list": '<path d="M4 7h9M4 12h6M4 17h3M17 5v14M14 16l3 3 3-3"/>',
 "columns": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16"/>',
 "more": '<path d="M5.5 12h.01M12 12h.01M18.5 12h.01" stroke-width="2.6"/>',
 "more-nav": '<circle cx="12" cy="12" r="9"/><path d="M8 12h.01M12 12h.01M16 12h.01"/>',
 "check": '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
 "x": '<path d="M6 6l12 12M18 6 6 18"/>',
 "upload": '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
 "cal": '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
 "filter": '<path d="M4 5h16l-6 8v5l-4 2v-7Z"/>',
 "info": '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
 "refresh": '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/>',
 "eyeoff": '<path d="M3 3l18 18"/><path d="M10.6 5.1A10.8 10.8 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.1 4M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
 "folder": '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
 "link": '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
 "trash": '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
 "edit": '<path d="M4 20h4L19 9l-4-4L4 16Z"/>',
 "bank": '<path d="M3 10 12 4l9 6"/><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18"/>',
 "drag": '<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01"/>',
})

# ---- tokens of v2 (neutrals as in 8д; brand and states from DS-06 / DS-14)
BC = "#7B8494"; S3 = "#F1F1EF"; LN2 = "#E5E5E2"; DIS_BG, DIS_INK = "__DISBG__", "__DISINK__"
CAT = ["#5872D2", "#0E9161", "#9C7305", "#097FCD", "#C35047", "#9B5BB6", "#0F899B", "#678800"]
REF = "rgba(27,34,48,.6)"
FR = f"box-shadow:0 0 0 2px #fff,0 0 0 5px {FOCUS}"
SH2 = "0 4px 8px rgba(20,24,30,.06),0 16px 40px rgba(20,24,30,.10)"

def lab(t, s=""): return f'<div style="font-size:12px;color:{MUT};margin-top:8px;line-height:1.45">{t}{(" · " + s) if s else ""}</div>'
def cell(inner, t, s=""): return f'<div>{inner}{lab(t, s)}</div>'
# owner 2026-12-17: samples in one row share a fixed-height box, centred, so they do not jump up and down
def cellb(inner, t, s="", h=72): return f'<div><div style="height:{h}px;display:flex;align-items:center">{inner}</div>{lab(t, s)}</div>'
def G(inner, n=6, gap=20, al="end"): return f'<div style="display:grid;grid-template-columns:repeat({n},minmax(0,1fr));gap:{gap}px;align-items:{al}">{inner}</div>'
def two(a, b, cols="1fr 1fr"): return f'<div style="display:grid;grid-template-columns:{cols};gap:24px">{a}{b}</div>'
def ic(n, s=18, sw=1.8): return svg(n, s, sw)
def B(t, bg, fg, extra="", h=40, icon=None, fs=14):
    i = f'{ic(icon, 16, 2)}' if icon else ""
    return f'<span style="display:inline-flex;align-items:center;gap:8px;height:{h}px;padding:0 {16 if h>=36 else 12}px;border-radius:12px;font-size:{fs}px;font-weight:500;white-space:nowrap;background:{bg};color:{fg};{extra}">{i}{t}</span>'
PRI = lambda t, extra="", **k: B(t, ACC, ON_BR, extra, **k)
SEC = lambda t, extra="", **k: B(t, "#fff", INK, f"border:1px solid {BC};" + extra, **k)
TON = lambda t, extra="", **k: B(t, ACC_BG, ACC, extra, **k)
QUI = lambda t, extra="", **k: B(t, "transparent", LINK, extra, **k)
DNG = lambda t, extra="", **k: B(t, LOSS, "#fff", extra, **k)
def iconbtn(n, extra="", size=40, bg="#fff", fg=INK, border=True):
    return f'<span style="width:{size}px;height:{size}px;border-radius:12px;{"border:1px solid "+BC+";" if border else ""}background:{bg};color:{fg};display:inline-flex;align-items:center;justify-content:center;{extra}">{ic(n, 18)}</span>'
def chip(t, on=False, x=False, plus=False):
    st = f"background:{ACC};color:{ON_BR};border:1px solid {ACC}" if on else f"background:#fff;color:{INK};border:1px solid {BC}"
    return f'<span style="display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;border-radius:999px;font-size:13.5px;font-weight:500;white-space:nowrap;{st}">{ic("check",14,2.2) if on else ""}{ic("plus",14,2.2) if plus else ""}{t}{(" " + ic("x",13,2)) if x else ""}</span>'
def badge(t, kind):
    k = {"ok": ("#12B76A", "#1F6B45", "#EAF6EF"), "warn": ("#F79009", "#8A4E06", "#FDF3E4"), "err": (LOSS, "#9A2F2F", "#FBECEC"), "info": (FOCUS, FOCUS, "#EAF0F7"), "neutral": ("#9AA3AF", "#4A515C", "#F1F2F4")}[kind]
    return f'<span style="display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;border-radius:8px;font-size:12.5px;font-weight:500;white-space:nowrap;background:{k[2]};color:{k[1]}"><span style="width:7px;height:7px;border-radius:50%;background:{k[0]}"></span>{t}</span>'
def field(label, value, state="", hint="", prefix="", suffix="", w="100%", ph=False):
    brd, extra, bg, col = BC, "", "#fff", INK
    if state == "hover": brd = INK
    if state == "focus": brd = INK; extra = FR
    if state == "error": brd = LOSS
    if state == "disabled": brd = "transparent"; bg = DIS_BG; col = DIS_INK
    if state == "readonly": bg = "#FAFAFA"
    if ph: col = MUT
    hint_html = ""
    if hint:
        hc = LOSS if state == "error" else MUT
        hint_html = f'<div style="font-size:12.5px;color:{hc};margin-top:6px;display:flex;gap:6px;align-items:center">{ic("alert",14) if state=="error" else ""}{hint}</div>'
    pre = f'<span style="color:{MUT}">{prefix}</span>' if prefix else ""
    suf = f'<span style="color:{MUT};margin-left:auto">{suffix}</span>' if suffix else ""
    return (f'<div style="width:{w}"><div style="font-size:13px;font-weight:500;margin-bottom:6px;color:{INK if state!="disabled" else DIS_INK}">{label}</div>'
            f'<div style="height:40px;border-radius:12px;border:1px solid {brd};background:{bg};display:flex;align-items:center;gap:8px;padding:0 12px;font-size:14px;color:{col};{extra}">{pre}<span class="num">{value}</span>{suf}</div>{hint_html}</div>')
def checkbox(on, label, dis=False, ind=False):
    box = (f'<span style="width:20px;height:20px;border-radius:6px;background:{ACC};color:{ON_BR};display:inline-flex;align-items:center;justify-content:center">{ic("check" if on else "x",13,2.6) if on else "<span style=\"width:10px;height:2px;background:" + ON_BR + ";border-radius:1px\"></span>"}</span>'
           if (on or ind) else f'<span style="width:20px;height:20px;border-radius:6px;border:1.5px solid {BC};background:#fff;display:inline-block"></span>')
    return f'<span style="display:inline-flex;align-items:center;gap:10px;font-size:14px;{"opacity:.35" if dis else ""}">{box}{label}</span>'
def radio(on, label):
    d = f'<span style="width:20px;height:20px;border-radius:50%;border:{"6px solid "+ACC if on else "1.5px solid "+BC};background:#fff;display:inline-block;box-sizing:border-box"></span>'
    return f'<span style="display:inline-flex;align-items:center;gap:10px;font-size:14px">{d}{label}</span>'
def switch(on, label="", dis=False):
    t = f'<span style="width:40px;height:24px;border-radius:12px;background:{ACC if on else "#fff"};border:{"0" if on else "1.5px solid "+BC};position:relative;display:inline-block;box-sizing:border-box"><span style="position:absolute;top:{3 if on else 2}px;{"right:3px" if on else "left:2px"};width:{18 if on else 17}px;height:{18 if on else 17}px;border-radius:50%;background:{ON_BR if on else BC}"></span></span>'
    return f'<span style="display:inline-flex;align-items:center;gap:10px;font-size:14px;{"opacity:.35" if dis else ""}">{t}{label}</span>'
def segmented(items, act=0):
    return (f'<span style="display:inline-flex;padding:3px;border-radius:12px;background:{S3};gap:2px">' +
            "".join(f'<span style="height:32px;padding:0 14px;border-radius:9px;display:inline-flex;align-items:center;font-size:13.5px;font-weight:500;white-space:nowrap;{"background:#fff;color:"+INK+";box-shadow:0 1px 2px rgba(20,24,30,.12)" if i==act else "color:"+MUT}">{t}</span>' for i, t in enumerate(items)) + '</span>')
def pilltabs(items, act=0):
    return '<span style="display:inline-flex;gap:8px">' + "".join(f'<span style="height:34px;padding:0 14px;border-radius:999px;display:inline-flex;align-items:center;font-size:14px;font-weight:500;white-space:nowrap;{"background:"+INK+";color:#fff" if i==act else "background:#fff;border:1px solid "+LINE+";color:"+INK}">{t}</span>' for i, t in enumerate(items)) + '</span>'
def menu(items, title=""):
    rows = ""
    for it in items:
        if it == "-": rows += f'<div style="height:1px;background:{LINE};margin:6px 0"></div>'; continue
        t, icn, extra = (it + ("", ""))[:3] if isinstance(it, tuple) else (it, "", "")
        act = extra == "on"; dang = extra == "danger"
        rows += (f'<div style="display:flex;align-items:center;gap:10px;height:36px;padding:0 10px;border-radius:8px;font-size:14px;{"background:"+S3+";" if extra=="hover" else ""}color:{LOSS if dang else INK}">'
                 f'{ic(icn,16) if icn else ""}<span style="flex:1">{t}</span>{ic("check",15,2.2) if act else ""}</div>')
    head = f'<div class="k" style="padding:6px 10px 4px">{title}</div>' if title else ""
    return f'<div style="width:240px;background:#fff;border:1px solid {LINE};border-radius:14px;box-shadow:{SH2};padding:6px">{head}{rows}</div>'
def avatar(t, c, s=32): return f'<span style="width:{s}px;height:{s}px;border-radius:50%;background:{c};color:#fff;font-size:{round(s*.42)}px;font-weight:600;display:inline-flex;align-items:center;justify-content:center">{t}</span>'
def tile(icn, c, t, s=44, r=14, isz=20): return f'<span style="width:{s}px;height:{s}px;flex:0 0 {s}px;border-radius:{r}px;background:{t};color:{c};display:inline-flex;align-items:center;justify-content:center">{ic(icn, isz)}</span>'
def kv(a, b): return f'<div style="display:flex;justify-content:space-between;font-size:14px;padding:9px 0;border-top:1px solid #F0F0F3"><span style="color:{MUT}">{a}</span><span class="num">{b}</span></div>'

# ================================================================ DS11 · Основи
def swatch2(name, hexv, role, border=False):
    return (f'<div><div style="height:56px;border-radius:12px;background:{hexv};{"border:1px solid "+LINE if border else ""}"></div>'
            f'<div style="margin-top:8px;font-size:13px;font-weight:600">{name}</div><div style="font-size:12px;color:{MUT}">{hexv.upper() if hexv.startswith("#") else hexv} · {role}</div></div>')
# ================================================================ Willowsum icon set (owner 2026-12-17: redraw every DS-12 icon in this board's own style)
SH = lambda c: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6Z"/>' + c
WS = {
 # sections
 "home": I["home"], "accounts": I["bank"], "transactions": I["tx"],
 "budget": '<circle cx="12" cy="12" r="9"/><path d="M12 3v9l6.4 6.4"/>', "goals": I["goal"], "assets": I["gem"], "investments": I["chart"],
 "debts": I["debt"], "locations": I["pin"], "documents": I["doc"],
 "vault": '<rect x="3" y="4" width="18" height="15" rx="2"/><circle cx="12" cy="11.5" r="3.5"/><path d="M12 8v1M7 19v2M17 19v2"/>',
 "insurance": I["shield"], "reports": '<path d="M6 3h8l5 5v13H6Z"/><path d="M14 3v5h5"/><path d="M9.5 17v-3M12.5 17v-5M15.5 17v-2"/>',
 "notifications": I["bell"], "assistant": '<path d="M11 3q1 6 7 7q-6 1-7 7q-1-6-7-7q6-1 7-7Z"/><path d="M19 15.5v5M16.5 18h5"/>',
 "household": I["users"],
 "settings": '<path d="M10.14 5.05 L10.33 2.55 L13.67 2.55 L13.86 5.05 L15.60 5.76 L17.51 4.14 L19.86 6.49 L18.24 8.40 L18.95 10.14 L21.45 10.33 L21.45 13.67 L18.95 13.86 L18.24 15.60 L19.86 17.51 L17.51 19.86 L15.60 18.24 L13.86 18.95 L13.67 21.45 L10.33 21.45 L10.14 18.95 L8.40 18.24 L6.49 19.86 L4.14 17.51 L5.76 15.60 L5.05 13.86 L2.55 13.67 L2.55 10.33 L5.05 10.14 L5.76 8.40 L4.14 6.49 L6.49 4.14 L8.40 5.76Z"/><circle cx="12" cy="12" r="3"/>',
 "plans": '<path d="M12 3 3 8l9 5 9-5Z"/><path d="m3 13 9 5 9-5"/>', "wishlist": I["heart"],
 "integrations": '<path d="M9 3v5M15 3v5"/><path d="M6 8h12v3a6 6 0 0 1-12 0Z"/><path d="M12 17v4"/>', "search": I["search"], "more": I["more"],
 # asset types
 "property": '<path d="M2.5 11.5 12 3.5l9.5 8"/><path d="M16.5 7.2V4.5h2.5v4.8"/><path d="M5 9.6V20.5h14V9.6"/><path d="M10 20.5v-6h4v6"/>', "art": I["frame"], "wine": '<path d="M8 3h8l-.5 5a3.5 3.5 0 0 1-7 0Z"/><path d="M12 11.5V20M8.5 20h7"/>',
 "collectable": '<rect x="3" y="9" width="18" height="11" rx="2"/><path d="M3 13h18M12 9v11"/><path d="M12 9C10.5 6 7 5 7 7.2S10 9 12 9s5 0 5-1.8S13.5 6 12 9Z"/>',
 "watch": '<circle cx="12" cy="12" r="5.5"/><path d="M12 9.8V12l1.5 1.5"/><path d="M9 6.8 9.5 3h5l.5 3.8M9 17.2l.5 3.8h5l.5-3.8"/>',
 "ins-shield-health": SH('<path d="M12 9v6M9 12h6"/>'), "ins-shield-life": SH('<path d="M12 16.8s-4.8-2.9-4.8-6a2.4 2.4 0 0 1 4.8-1 2.4 2.4 0 0 1 4.8 1c0 3.1-4.8 6-4.8 6Z"/>'), "ins-shield-home": SH('<path d="M7.2 11.6 12 7.6l4.8 4"/><path d="M8.6 10.6v6h6.8v-6"/>'), "ins-shield-vehicle": SH('<path d="M7.2 15.2v-2.7l1.4-3.4h6.8l1.4 3.4v2.7Z"/><path d="M7.2 12.5h9.6M8.6 15.2v1.6M15.4 15.2v1.6"/>'), "ins-shield-travel": SH('<rect x="7.2" y="10.2" width="9.6" height="6.4" rx="1.2"/><path d="M10 10.2V8.4h4v1.8"/>'), "vehicle": '<path d="M3 16.5v-3.2c0-.6.4-1.1 1-1.3l2.6-.8 2.2-3.2c.4-.6 1-.9 1.7-.9h4.4c.6 0 1.2.3 1.6.8l2.6 3.3 1.4.4c.6.2 1 .7 1 1.3v3.6h-1.8"/><path d="M5.2 16.5H3M15.2 16.5H8.8"/><circle cx="7" cy="16.5" r="1.9"/><circle cx="17" cy="16.5" r="1.9"/><path d="M6.6 11.8h12.2M12 8.1v3.7"/>', "boat": '<path d="M3 15h18l-2.5 5h-13Z"/><path d="M12 3v12M12 4l6 8h-6"/>',
 "company": '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18"/>',
 "cash": '<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
 "crypto": '<path d="M12 2.5 20.5 7.5v9L12 21.5 3.5 16.5v-9Z"/><path d="M10 8v8M10 8h2.8a2 2 0 0 1 0 4H10h3.2a2 2 0 0 1 0 4H10"/>',
 "pension": '<path d="M7 3h10M7 21h10M8 3v3l4 6-4 6v3M16 3v3l-4 6 4 6v3"/>',
 "metals": '<path d="M2 20l2-5.5h5l2 5.5Z"/><path d="M13 20l2-5.5h5l2 5.5Z"/><path d="M7.5 14.5 9.5 9h5l2 5.5Z"/>',
 # money and cover
 "card": '<rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M2.5 10h19M6 15h4"/>',
 "mortgage": '<path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9v12h13V9"/><path d="m9.5 17.5 5-5M10 13h.01M14 17h.01"/>',
 "investment-public": '<path d="m3 17 6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
 "investment-private": '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5h6v2"/><path d="m7 16.5 3-3 2 2 5-5"/>',
 "insurance-health": '<defs><mask id="wsins-health"><rect width="24" height="24" fill="#fff"/><path d="M18 13.2 14.4 14.5v2.6c0 2.3 1.6 3.7 3.6 4.2 2-.5 3.6-1.9 3.6-4.2v-2.6Z" fill="#000" stroke="#000" stroke-width="4.2"/></mask></defs><g mask="url(#wsins-health)"><rect x="2.5" y="5" width="15" height="12" rx="2.2"/><path d="M10 8v6M7 11h6"/><path d="M7.5 5V3.5h5V5"/></g><path d="M18 13.2 14.4 14.5v2.6c0 2.3 1.6 3.7 3.6 4.2 2-.5 3.6-1.9 3.6-4.2v-2.6Z"/>',
 "insurance-life": '<defs><mask id="wsins-life"><rect width="24" height="24" fill="#fff"/><path d="M18 13.2 14.4 14.5v2.6c0 2.3 1.6 3.7 3.6 4.2 2-.5 3.6-1.9 3.6-4.2v-2.6Z" fill="#000" stroke="#000" stroke-width="4.2"/></mask></defs><g mask="url(#wsins-life)"><path d="M10 18.5S2.5 14.2 2.5 9a3.9 3.9 0 0 1 7.5-1.6A3.9 3.9 0 0 1 17.5 9c0 5.2-7.5 9.5-7.5 9.5Z"/></g><path d="M18 13.2 14.4 14.5v2.6c0 2.3 1.6 3.7 3.6 4.2 2-.5 3.6-1.9 3.6-4.2v-2.6Z"/>',
 "insurance-home": '<defs><mask id="wsins-home"><rect width="24" height="24" fill="#fff"/><path d="M18 13.2 14.4 14.5v2.6c0 2.3 1.6 3.7 3.6 4.2 2-.5 3.6-1.9 3.6-4.2v-2.6Z" fill="#000" stroke="#000" stroke-width="4.2"/></mask></defs><g mask="url(#wsins-home)"><path d="M2 10.5 10 3.5l8 7"/><path d="M4.3 8.6V19h11.4V8.6"/><path d="M8 19v-5h4v5"/></g><path d="M18 13.2 14.4 14.5v2.6c0 2.3 1.6 3.7 3.6 4.2 2-.5 3.6-1.9 3.6-4.2v-2.6Z"/>',
 "insurance-vehicle": '<defs><mask id="wsins-vehicle"><rect width="24" height="24" fill="#fff"/><path d="M18 13.2 14.4 14.5v2.6c0 2.3 1.6 3.7 3.6 4.2 2-.5 3.6-1.9 3.6-4.2v-2.6Z" fill="#000" stroke="#000" stroke-width="4.2"/></mask></defs><g mask="url(#wsins-vehicle)"><g transform="translate(-0.6 -2.2) scale(.78)" stroke-width="2.3"><path d="M3 16.5v-3.2c0-.6.4-1.1 1-1.3l2.6-.8 2.2-3.2c.4-.6 1-.9 1.7-.9h4.4c.6 0 1.2.3 1.6.8l2.6 3.3 1.4.4c.6.2 1 .7 1 1.3v3.6h-1.8"/><path d="M5.2 16.5H3M15.2 16.5H8.8"/><circle cx="7" cy="16.5" r="1.9"/><circle cx="17" cy="16.5" r="1.9"/><path d="M6.6 11.8h12.2M12 8.1v3.7"/></g></g><path d="M18 13.2 14.4 14.5v2.6c0 2.3 1.6 3.7 3.6 4.2 2-.5 3.6-1.9 3.6-4.2v-2.6Z"/>',
 "insurance-travel": '<defs><mask id="wsins-travel"><rect width="24" height="24" fill="#fff"/><path d="M18 13.2 14.4 14.5v2.6c0 2.3 1.6 3.7 3.6 4.2 2-.5 3.6-1.9 3.6-4.2v-2.6Z" fill="#000" stroke="#000" stroke-width="4.2"/></mask></defs><g mask="url(#wsins-travel)"><rect x="2.5" y="7" width="15" height="11" rx="2"/><path d="M7 7V4.5h6V7M7 7v11M13 7v11"/></g><path d="M18 13.2 14.4 14.5v2.6c0 2.3 1.6 3.7 3.6 4.2 2-.5 3.6-1.9 3.6-4.2v-2.6Z"/>',
 # actions
 "plus": I["plus"], "minus": '<path d="M5 12h14"/>', "close": I["x"], "check": I["check"], "calendar": I["cal"],
 "chevron-left": '<path d="m15 18-6-6 6-6"/>', "chevron-right": I["chev"], "chevron-up": I["up"], "chevron-down": I["down"],
 "chevrons-up-down": '<path d="m7 9 5-5 5 5M7 15l5 5 5-5"/>', "eye": I["eye"], "eye-off": I["eyeoff"], "edit": I["edit"],
 "tag": '<path d="M3 3h8l10 10-8 8L3 11Z"/><path d="M7.5 7.5h.01"/>',
 "note": '<path d="M5 3h14v13l-5 5H5Z"/><path d="M14 21v-5h5M8.5 8h7M8.5 12h4"/>', "trash": I["trash"], "upload": I["upload"],
 "download": '<path d="M12 4v12M7 11l5 5 5-5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
 "camera": '<path d="M3 8a2 2 0 0 1 2-2h2.5L9 4h6l1.5 2H19a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><circle cx="12" cy="13" r="3.5"/>',
 "image": '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="9.5" r="1.5"/><path d="m21 15-5-5L5 20"/>',
 "filter": I["filter"], "sort": I["sort-list"],
 "share": '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="5.5" r="2.5"/><circle cx="18" cy="18.5" r="2.5"/><path d="m8.2 10.8 7.6-4M8.2 13.2l7.6 4"/>',
 "external": '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
 "expand": '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>', "play": '<path d="M7 4.5v15l12-7.5Z"/>', "grid": I["grid"], "list": I["list"], "pie": I["pie"],
 "bars": '<path d="M3 21h18"/><path d="M6 17v-5M10.5 17V5M15 17v-8M19.5 17v-3"/>', "chart-view": I["chart"],
 "chart-stacked": '<path d="M3 21h18"/><rect x="5" y="10" width="5" height="8" rx="1"/><rect x="14" y="5" width="5" height="13" rx="1"/><path d="M5 14h5M14 11h5"/>',
 "chart-waterfall": '<path d="M3 21h18"/><path d="M5 8h3.5v10H5ZM10.5 5H14v5h-3.5ZM16 10h3.5v8H16Z"/>',
 "table": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 10v10"/>', "trend": '<path d="m3 17 6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
 "map": '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2Z"/><path d="M9 4v14M15 6v14"/>', "lock": I["lock"], "star": I["star"],
 "target": '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12h.01"/>',
 "plane": '<path d="M21 15.5 13.5 11V5.5a1.5 1.5 0 0 0-3 0V11L3 15.5V17l7.5-2.5v4L8.5 20v1l3.5-1 3.5 1v-1l-2-1.5v-4L21 17Z"/>',
 "bag": '<path d="M5 8h14l-1 13H6Z"/><path d="M9 10V6a3 3 0 0 1 6 0v4"/>', "laptop": '<rect x="4.5" y="5" width="15" height="10" rx="1.5"/><path d="M2.5 19h19"/>',
 "shield": I["shield"], "collapse": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15.5 10l-2 2 2 2"/>', "options": I["sliders"],
 "columns": I["columns"], "sign-out": I["logout"],
 # navigation and status
 "money": I["coin"], "planning": '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="m9 15 2 2 4-4"/>',
 "recurring": I["rec"], "afford": '<path d="M12 4v17M8 21h8M5 7h14"/><path d="M2 13l3-6 3 6a3 3 0 0 1-6 0ZM16 13l3-6 3 6a3 3 0 0 1-6 0Z"/>',
 "warning": I["alert"], "info": I["info"],
}
WS_GROUPS = [("Розділи", ["home", "accounts", "transactions", "budget", "goals", "assets", "investments", "debts", "locations", "documents", "vault", "insurance", "reports", "notifications", "assistant", "household", "settings", "plans", "wishlist", "integrations", "search", "more"]),
             ("Типи активів", ["property", "art", "wine", "collectable", "watch", "vehicle", "boat", "company", "cash", "crypto", "pension", "metals"]),
             ("Гроші й страхування", ["card", "mortgage", "investment-public", "investment-private", "insurance-health", "insurance-life", "insurance-home", "insurance-vehicle", "insurance-travel"]),
             ("Дії й вигляди", ["plus", "minus", "close", "check", "calendar", "chevron-left", "chevron-right", "chevron-up", "chevron-down", "chevrons-up-down", "eye", "eye-off", "edit", "tag", "note", "trash", "upload", "download", "camera", "image", "filter", "sort", "share", "external", "expand", "play", "grid", "list", "pie", "bars", "chart-view", "chart-stacked", "chart-waterfall", "table", "trend", "map", "lock", "star", "target", "plane", "bag", "laptop", "shield", "collapse", "options", "columns", "sign-out"]),
             ("Навігація і стан", ["money", "planning", "recurring", "afford", "warning", "info"])]
def ws_svg(n, s=20, sw=1.8):
    return f'<svg width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{WS[n]}</svg>'
def ws_set():
    out = ""
    for title, names in WS_GROUPS:
        cells = "".join(f'<div style="display:flex;flex-direction:column;align-items:center;gap:7px;padding:12px 2px 10px;border-radius:10px;font-size:10.5px;color:{MUT};text-align:center;word-break:break-word"><span style="color:{INK};display:inline-flex">{ws_svg(n)}</span>{n}</div>' for n in names)
        out += (f'<div style="margin-top:{0 if not out else 18}px"><div style="display:flex;align-items:baseline;gap:10px"><span style="font-size:14px;font-weight:600">{title}</span><span style="font-size:12px;color:{MUT}">{len(names)}</span></div>'
                f'<div style="display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:4px;margin-top:6px">{cells}</div></div>')
    sizes = "".join(f'<span style="display:inline-flex;flex-direction:column;align-items:center;gap:6px;font-size:11.5px;color:{MUT}"><span style="color:{INK};display:inline-flex;gap:10px">{ws_svg("home",s,sw)}{ws_svg("wallet" if False else "budget",s,sw)}{ws_svg("assets",s,sw)}</span>{s} · лінія {str(sw).replace(".",",")}</span>' for s, sw in [(16, 2), (18, 1.8), (20, 1.8), (24, 1.6)])
    return (out + f'<div style="display:flex;gap:36px;align-items:flex-end;margin-top:22px;padding-top:16px;border-top:1px solid {LINE}">{sizes}'
            f'<span style="font-size:12.5px;color:{MUT};margin-left:auto;max-width:440px;line-height:1.5">Власний набір: сітка 24, контур, кінці й з’єднання округлі, мінімум деталей. На малих розмірах лінія товща, щоб вага трималась.</span></div>')

# ================================================================ DS11 · Бренд (owner 2026-12-17: «так» — mark and logo, light and dark, per DS-02)
LEAF = ["M8 56 V32 A24 24 0 0 1 32 8 H56 V32 A24 24 0 0 1 32 56 Z", "M8 56 V40 A16 16 0 0 1 24 24 H40 V40 A16 16 0 0 1 24 56 Z", "M8 56 V48 A8 8 0 0 1 16 40 H24 V48 A8 8 0 0 1 16 56 Z"]
MARK_C = {"light": ("#0B2545", "#1D4E89", "#E3A33B"), "dark": ("#EBDFC6", "#9DB2C8", "#E3A33B"), "mono": ("#0B2545", "#F6F1E8", "#0B2545")}
def mark(s=48, kind="light", extra=""):
    c = MARK_C[kind]
    return f'<svg width="{s}" height="{s}" viewBox="0 0 64 64" role="img" aria-label="Willowsum" style="display:block;{extra}">' + "".join(f'<path d="{d}" fill="{col}"/>' for d, col in zip(LEAF, c)) + '</svg>'
def app_icon(s=64):
    c = MARK_C["dark"]
    return (f'<svg width="{s}" height="{s}" viewBox="0 0 64 64" style="display:block"><rect width="64" height="64" rx="14" fill="#0B2545"/><g transform="translate(11.5 11.5) scale(0.64)">'
            + "".join(f'<path d="{d}" fill="{col}"/>' for d, col in zip(LEAF, c)) + '</g></svg>')
WM = "font-family:'Inter Tight','Onest',sans-serif;font-weight:600;letter-spacing:-.02em"
def logo_h(ms=48, fs=32, kind="light"):
    col = "#0B2545" if kind == "light" else "#F6F1E8"
    return f'<span style="display:inline-flex;align-items:center;gap:{round(ms*.33)}px">{mark(ms, kind)}<span style="{WM};font-size:{fs}px;line-height:1;color:{col}">Willowsum</span></span>'
def logo_v(ms=48, fs=21, kind="light"):
    col = "#0B2545" if kind == "light" else "#F6F1E8"
    return f'<span style="display:inline-flex;flex-direction:column;align-items:center;gap:{round(ms*.3)}px">{mark(ms, kind)}<span style="{WM};font-size:{fs}px;line-height:1;color:{col}">Willowsum</span></span>'
def brand_section():
    PAPER, NAVY = "#F6F1E8", "#0B2545"
    tile = lambda inner, bg, h=200, extra="": f'<div style="height:{h}px;border-radius:18px;background:{bg};display:flex;align-items:center;justify-content:center;{extra}">{inner}</div>'
    hero = (f'<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px">'
            f'<div>{tile(logo_h(), PAPER, 220, "flex-direction:column;gap:18px")}{lab("Горизонтальний · світлий", "основний: усюди, де є місце")}</div>'
            f'<div>{tile(logo_h(kind="dark"), NAVY, 220)}{lab("Горизонтальний · темний", "на темній темі й тлі brand")}</div></div>'
            f'<div style="text-align:center;margin-top:18px;{WM};font-size:22px;color:{NAVY}">Know your sum.</div>'
            + lab("Слоган — з крапкою; на обкладинці, у вітальних і рекламних матеріалах. Назва — одне слово, без перекладу й транслітерації").replace("margin-top:8px", "margin-top:4px;text-align:center"))
    variants = G(cellb(tile(logo_v(), PAPER, 150, "width:100%"), "вертикальний · світлий", "", 150)
                 + cellb(tile(logo_v(kind="dark"), NAVY, 150, "width:100%"), "вертикальний · темний", "", 150)
                 + cellb(tile(mark(56), "#fff", 150, f"width:100%;border:1px solid {LINE}"), "знак · світлий", "mark-light.svg", 150)
                 + cellb(tile(mark(56, "dark"), NAVY, 150, "width:100%"), "знак · темний", "mark-dark.svg", 150)
                 + cellb(tile(mark(56, "mono"), PAPER, 150, "width:100%"), "одноколірний", "штампи, водяні знаки", 150)
                 + cellb(tile(app_icon(72), "#fff", 150, f"width:100%;border:1px solid {LINE}"), "іконка застосунку", "r 14 · знак 64 %", 150), 6, 14, "start")
    # clear space: one small leaf = a third of the mark on every side
    cs = (f'<div style="position:relative;width:180px;height:180px;margin:0 auto">'
          f'<div style="position:absolute;inset:0;border:1.5px dashed {BC};border-radius:4px;background:repeating-linear-gradient(45deg,#F4F5F7 0 6px,#fff 6px 12px)"></div>'
          f'<div style="position:absolute;inset:36px;background:#fff;display:flex;align-items:center;justify-content:center">{mark(108)}</div>'
          f'<span style="position:absolute;top:8px;left:50%;transform:translateX(-50%);font-size:11px;color:{MUT}">⅓</span><span style="position:absolute;left:10px;top:50%;transform:translateY(-50%);font-size:11px;color:{MUT}">⅓</span></div>')
    sizes = (f'<div style="display:grid;gap:18px">'
             + "".join(f'<div style="display:grid;grid-template-columns:270px 1fr;align-items:center;gap:16px"><div>{l}</div><div style="font-size:13px;color:#3B4048">{t}</div></div>'
                       for l, t in [(logo_h(48, 32), "вхід · знак 48, назва 32/40"), (logo_h(26, 20), "шапка застосунку · знак 26, назва 20"),
                                    (logo_h(24, 16), "мінімальний логотип · знак 24, ширина 96"), (f'<span style="display:inline-flex;gap:14px;align-items:center">{mark(16)}{mark(16, "dark", "background:"+NAVY+";border-radius:4px;padding:3px;box-sizing:content-box")}</span>', "мінімальний знак · 16 px на екрані, 6 мм у друці; менше логотипа — лише знак")])
             + '</div>')
    def dont(inner, t, bg="#fff"):
        return (f'<div><div style="position:relative;height:110px;border-radius:14px;background:{bg};border:1px solid {LINE};display:flex;align-items:center;justify-content:center;overflow:hidden">{inner}'
                f'<span style="position:absolute;top:8px;right:8px;width:20px;height:20px;border-radius:50%;background:#FBECEC;color:{LOSS};display:inline-flex;align-items:center;justify-content:center">{ic("x",12,2.6)}</span></div>{lab(t)}</div>')
    donts = G(dont(mark(52, extra="transform:scaleX(1.5)"), "не розтягувати")
              + dont(f'<svg width="52" height="52" viewBox="0 0 64 64">' + "".join(f'<path d="{d}" fill="{c}"/>' for d, c in zip(LEAF, ("#13A37F", "#7BC8A4", "#E5484D"))) + '</svg>', "не перефарбовувати")
              + dont(mark(52, extra="transform:rotate(-25deg)"), "не обертати")
              + dont(mark(52, extra="filter:drop-shadow(0 6px 6px rgba(0,0,0,.35))"), "без тіней")
              + dont(f'<svg width="52" height="52" viewBox="0 0 64 64">' + "".join(f'<path d="{d}" fill="none" stroke="#0B2545" stroke-width="2"/>' for d in LEAF) + '</svg>', "не обводити контуром")
              + dont(mark(52, "light"), "не на тлі з низьким контрастом", "#24456F"), 6, 14, "start")
    return (sect("Бренд", "DS-02", card(hero), "Знак — три вкладені листки, що ростуть від малого до великого: перше заощадження, звичка, багатство.")
            + sect("Бренд · варіанти", "DS-02", card(variants), "Знак для світлої теми на світлій, для темної — на темній, автоматично з темою.")
            + two(sect("Бренд · охоронне поле", "DS-02", card(cs + lab("З кожного боку — розмір малого листка, третина ширини знака; у поле нічого не заходить").replace("margin-top:8px", "margin-top:16px;text-align:center"))),
                  sect("Бренд · розміри", "DS-02", card(sizes)), "1fr 1.6fr")
            + sect("Бренд · не можна", "DS-02", card(donts)))

def ds11():
    groups = [
        ("Бренд і дія", "DS-06 · DS-14 · чинні значення", [("brand", ACC, "основна кнопка, логотип"), ("brand-hover", BR_H, "наведення"), ("brand-pressed", BR_P, "натискання"), ("on-brand", ON_BR, "текст на brand", True),
                       ("brand-tint", ACC_BG, "тонова кнопка, плитки"), ("link", LINK, "посилання, тиха кнопка"), ("focus", FOCUS, "кільце 3 px, відступ 2"), ("accent", GOLD, "лише ціль")]),
        ("Поверхні й текст", "DS-06", [("surface-100", "#FAFAFA", "тло сторінки", True), ("surface-200", "#FFFFFF", "картки, поля", True), ("surface-300", S3, "наведення, заглиблення"), ("track", "#F1F1EF", "доріжка смуги"),
                       ("ink", INK, "текст, суми"), ("ink-muted", MUT, "підписи, 4,8 : 1"), ("line", LINE, "рамки карток"), ("border-control", BC, "рамка керування, 3 : 1")]),
        ("Зміна, стан, заблоковане", "DS-07 · CMP-08 · DS-14", [("gain", GAIN, "краще, понад 10 %"), ("gain-soft", GAIN_S, "краще, до 10 %"), ("loss", LOSS, "гірше, понад 10 %"), ("loss-soft", LOSS_S, "гірше, до 10 %"),
                       ("ok-dot", "#12B76A", "активно, застраховано"), ("warn-dot", "#F79009", "спливає, без поліса"), ("disabled-bg", DIS_BG, "заблоковане поле"), ("disabled-ink", DIS_INK, "його текст")]),
    ]
    g = "".join(sect(t, r, G("".join(swatch2(*it) for it in items), 8, 14, "start")) for t, r, items in groups)
    goal = (card(f'<div class="k">Прогрес цілі · goal-0 … goal-100</div><div style="height:14px;border-radius:7px;margin-top:12px;background:linear-gradient(90deg,{",".join(f"{c} {p}%" for p, c in GOAL_STOPS)})"></div>'
                 f'<div style="display:flex;justify-content:space-between;font-size:12px;color:{MUT};margin-top:8px">{"".join(f"<span>{p} %</span>" for p, _ in GOAL_STOPS)}</div>'
                 f'<div style="display:flex;gap:16px;align-items:center;margin-top:14px;font-size:12.5px;color:{MUT}"><span style="width:40px;height:8px;border-radius:4px;background:#C5CAD1"></span>goal-paused · на паузі <span style="width:14px;height:14px;border-radius:4px;background:{GOLD};margin-left:12px"></span>accent · іконка цілі</div>'))
    usage = [("0 %", "#0E7A3B"), ("30 %", "#34A853"), ("55 %", "#7CC242"), ("75 %", "#C9C21A"), ("95–100 %", "#FBBC05")]
    over = [("<5 %", "#E3A39B"), ("5–10", "#D98579"), ("10–20", "#CC6455"), ("20–50", "#BD4636"), ("50–100", "#A93222"), ("100–200", "#952416"), ("200–500", "#86190D"), ("≥500 %", "#7A0F08")]
    lim = (card(f'<div class="k">Використання ліміту · usage</div><div style="height:14px;border-radius:7px;margin-top:12px;background:linear-gradient(90deg,#0E7A3B 0%,#34A853 30%,#7CC242 55%,#C9C21A 75%,#FBBC05 95%,#FBBC05 100%)"></div><div style="display:flex;justify-content:space-between;font-size:12px;color:{MUT};margin-top:8px">{"".join(f"<span>{p}</span>" for p,_ in usage)}</div>'
                f'<div class="k" style="margin-top:18px">Перевищення · over-1 … over-8</div><div style="display:grid;grid-template-columns:repeat(8,1fr);gap:4px;margin-top:10px">{"".join(f"<div><div style=\"height:12px;border-radius:4px;background:{h}\"></div><div style=\"font-size:11px;color:{MUT};margin-top:5px\">{p}</div></div>" for p,h in over)}</div>'))
    chart = (card(f'<div class="k">Палітра графіків · chart-cat-1 … 8</div><div style="display:grid;grid-template-columns:repeat(8,1fr);gap:8px;margin-top:12px">{"".join(f"<div><div style=\"height:40px;border-radius:10px;background:{c}\"></div><div style=\"font-size:11.5px;color:{MUT};margin-top:6px\">{i+1} · {c}</div></div>" for i,c in enumerate(CAT))}</div>'
                  f'<div style="display:flex;gap:22px;margin-top:16px;font-size:12.5px;color:{MUT};align-items:center"><span style="display:inline-flex;gap:8px;align-items:center"><svg width="28" height="6"><line x1="0" x2="28" y1="3" y2="3" stroke="{BLUE}" stroke-width="2.5"/></svg>лінія даних = chart-cat-1</span>'
                  f'<span style="display:inline-flex;gap:8px;align-items:center"><svg width="28" height="6"><line x1="0" x2="28" y1="3" y2="3" stroke="{REF}" stroke-width="1.5" stroke-dasharray="4 4"/></svg>chart-reference · план, ліміт, ціль</span>'
                  f'<span style="display:inline-flex;gap:8px;align-items:center"><span style="width:28px;height:12px;border-radius:3px;background:linear-gradient(180deg,rgba(88,114,210,.18),rgba(88,114,210,.02))"></span>заливка 18 % → 2 %</span></div>'))
    cats = [("Нерухомість", "home", "#3F6FD8", "#EEF1F6"), ("Інвестиції", "chart", "#13A37F", "#E8F5F0"), ("Гроші", "wallet", "#7A8699", "#F0F2F4"), ("Авто", "car", "#C76E18", "#FBF0E4"), ("Колекції", "gem", "#9446AE", "#F5EAF8"), ("Крипто", "coin", "#A88507", "#FBF5DC")]
    catrow = "".join(f'<div class="c" style="padding:14px;display:flex;gap:12px;align-items:center;box-shadow:none">{tile(i,c,t)}<div><div style="font-size:14px;font-weight:600">{n}</div><div style="font-size:11.5px;color:{MUT}">{c} · {t}</div></div></div>' for n, i, c, t in cats)
    type_rows = [("display", "50 / 300 · −0,02em", f'<span class="num" style="font-size:50px;font-weight:300;letter-spacing:-.02em;line-height:1">{money(412380, .55)}</span>', "сума в банері"),
                 ("amount-l", "32 / 300", f'<span class="num" style="font-size:32px;font-weight:300">{eur(262000)}</span>', "головна сума картки"),
                 ("title-1", "26 / 600", '<span style="font-size:26px;font-weight:600;letter-spacing:-.01em">Головна</span>', "заголовок сторінки"),
                 ("title-2", "20 / 600", '<span style="font-size:20px;font-weight:600">Колекція активів</span>', "секція, діалог"),
                 ("amount-m", "20 / 500", f'<span class="num" style="font-size:20px;font-weight:500">{eur(96400)}</span>', "плитки, показники"),
                 ("title-3", "18 / 600", '<span style="font-size:18px;font-weight:600">Квартира на Подолі</span>', "назва об’єкта"),
                 ("body-l", "15 / 400–600", '<span style="font-size:15px">Кафе і ресторани</span>', "меню, рядок"),
                 ("body", "14 / 400", '<span style="font-size:14px">можна витратити до 31 груд. 2026 р.</span>', "основний текст, поля"),
                 ("caption", "13 / 400", f'<span style="font-size:13px;color:{MUT}">2 об’єкти · Київ · 74 м²</span>', "підписи"),
                 ("axis", "12 / 400 · табличні", f'<span class="num" style="font-size:12px;color:{MUT}">400 тис. · черв. · 1 груд.</span>', "осі й легенди графіків (DS-16)"),
                 ("kicker", "11 / 500 · ВЕЛИКІ +0,14em", '<span class="k">Чистий капітал</span>', "мітка над сумою")]
    typo_tbl = "".join(f'<div style="display:grid;grid-template-columns:110px 170px 1fr 220px;align-items:center;gap:16px;padding:11px 0;border-top:{"0" if i==0 else "1px solid #F0F0F3"}"><b style="font-size:13px">{n}</b><span style="font-size:12.5px;color:{MUT}">{s}</span><div>{ex}</div><span style="font-size:12.5px;color:{MUT}">{u}</span></div>' for i, (n, s, ex, u) in enumerate(type_rows))
    space = "".join(f'<div style="display:flex;flex-direction:column;align-items:center;gap:6px"><div style="width:{v}px;height:{v}px;background:{ACC_BG};border:1px solid #C8D3E3;border-radius:3px"></div><span style="font-size:12px;color:{MUT}">{v}</span></div>' for v in [4, 8, 12, 16, 20, 24, 32, 40])
    radii = "".join(f'<div style="text-align:center"><div style="width:70px;height:54px;border:1.5px solid {INK};border-radius:{r}px;margin:0 auto"></div><div style="font-size:12.5px;font-weight:600;margin-top:8px">{n} · {r if r<99 else "∞"}</div><div style="font-size:11.5px;color:{MUT}">{u}</div></div>' for n, r, u in [("r-sm", 8, "тег, чекбокс 6"), ("r-md", 12, "кнопка, поле"), ("r-lg", 16, "плитка, панель"), ("r-xl", 20, "картка"), ("r-2xl", 24, "банер"), ("r-full", 999, "смуга, чип")])
    shadows = "".join(f'<div style="text-align:center"><div style="width:130px;height:74px;background:#fff;border-radius:16px;margin:0 auto;box-shadow:{s};{b}"></div><div style="font-size:12.5px;font-weight:600;margin-top:12px">{n}</div><div style="font-size:11.5px;color:{MUT};max-width:160px;margin:2px auto 0">{u}</div></div>' for n, s, b, u in [
        ("elev-0", "none", f"border:1px solid {LINE}", "вкладені картки"), ("elev-1", SH, f"border:1px solid {LINE}", "картки, банер"), ("elev-2", SH2, "", "меню, підказки, тости"), ("elev-3", "0 24px 64px rgba(20,24,30,.22)", "", "діалог над затемненням")])
    layers = [("0", "вміст"), ("1–4", "шари всередині графіка чи мапи"), ("10", "липка верхня панель"), ("30", "підказка"), ("40", "рейка, нижня панель"), ("45–50", "затемнення і висувне меню"), ("60", "тости, не більше двох"), ("верх", "діалоги й нижні аркуші")]
    lay = "".join(f'<div style="display:flex;gap:12px;font-size:13.5px;padding:7px 0;border-top:{"0" if i==0 else "1px solid #F0F0F3"}"><b class="num" style="width:52px">{a}</b><span style="color:#3B4048">{b}</span></div>' for i, (a, b) in enumerate(layers))
    motion = [("120 мс", "наведення, натискання, перемикач"), ("200 мс", "меню, підказка, вкладка"), ("320 мс", "діалог, аркуш, тост"), ("600 мс", "лічильник суми, заповнення смуги")]
    mot = "".join(f'<div style="display:flex;gap:12px;font-size:13.5px;padding:7px 0;border-top:{"0" if i==0 else "1px solid #F0F0F3"}"><b class="num" style="width:62px">{a}</b><span style="color:#3B4048">{b}</span></div>' for i, (a, b) in enumerate(motion))
    mot += f'<div style="font-size:12.5px;color:{MUT};margin-top:10px">крива cubic-bezier(.2, .7, .2, 1); зі «зменшеним рухом» — миттєво. Живі приклади — дошка «Рух».</div>'
    photo = (f'<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px">'
             f'<div>{card(f"<div style=\"height:110px;border-radius:12px;overflow:hidden;position:relative\"><img src=\"{COVER}\" alt=\"\" style=\"position:absolute;right:0;top:0;height:100%;width:70%;object-fit:cover;{FADE}\"></div>",12)}{lab("<b style=color:" + INK + ">Розчинення</b> · маска від прозорого до 30 %; текст лише на білому")}</div>'
             f'<div>{card(f"<div style=\"height:110px;border-radius:12px;overflow:hidden;position:relative\"><img src=\"{G_MT}\" alt=\"\" style=\"position:absolute;inset:0;width:100%;height:100%;object-fit:cover;filter:grayscale(1) brightness(1.08) contrast(.9)\"><img src=\"{G_MT}\" alt=\"\" style=\"position:absolute;inset:0;width:100%;height:100%;object-fit:cover;clip-path:inset(0 38% 0 0)\"></div>",12)}{lab("<b style=color:" + INK + ">Сіре — ще не зібране</b> · кольорова частка = прогрес цілі")}</div>'
             f'<div>{card(f"<div style=\"height:110px;border-radius:12px;overflow:hidden;position:relative\"><img src=\"{COVER}\" alt=\"\" style=\"position:absolute;inset:0;width:100%;height:100%;object-fit:cover\"><span style=\"position:absolute;left:8px;bottom:8px\">{pill("Нерухомість · 62 %")}</span></div>",12)}{lab("<b style=color:" + INK + ">Плашка на фото</b> · біла, r-sm, тінь plate; без затемнення фото")}</div>'
             f'<div>{card(f"<div style=\"height:110px;border-radius:12px;position:relative;background:rgba(21,24,28,.40);display:flex;align-items:center;justify-content:center\"><div style=\"background:#fff;border-radius:16px;padding:12px 16px;font-size:13px;box-shadow:0 16px 40px rgba(20,24,30,.18)\">Діалог</div></div>",12)}{lab("<b style=color:" + INK + ">Затемнення</b> · лише під діалогом: ink 40 % і розмиття 4 px")}</div></div>')
    icons = "".join(f'<div style="display:flex;flex-direction:column;align-items:center;gap:6px;font-size:11.5px;color:{MUT}"><span style="color:{INK}">{ic(n,20)}</span>{n}</div>' for n in ["home", "wallet", "chart", "gem", "car", "coin", "lock", "goal", "doc", "shield", "bank", "users", "search", "bell", "eye", "eyeoff", "plus", "edit", "trash", "upload", "cal", "filter", "sort", "check", "x", "info", "alert", "refresh", "link", "more"])
    # dark theme preview (DS-11, MVP values from DS-06)
    D = dict(bg="#0B2545", card="#12305A", s3="#1B3F6E", ink="#F6F1E8", mut="#9DB2C8", line="#24456F", brand="#EBDFC6", onb="#0B2545", link="#9DB2C8", focus=GOLD)
    dark = (f'<div style="display:grid;grid-template-columns:1fr 1fr;gap:0;border-radius:20px;overflow:hidden;border:1px solid {LINE}">'
            + "".join(f'<div style="background:{bg};padding:22px"><div style="background:{cd};border:1px solid {ln};border-radius:16px;padding:18px 20px;color:{ik}"><div class="k" style="color:{mu}">Чистий капітал</div><div class="num" style="font-size:34px;font-weight:300;margin-top:6px">{money(NW,.55)}</div>'
                      f'<div style="font-size:13px;color:{mu};margin-top:2px">активи {eur(ASSETS)}</div><div style="display:flex;gap:10px;margin-top:16px">{B("Додати", br, ob, h=36)}{B("Усі цілі ›", "transparent", lk, h=36)}{B("Фокус", br, ob, f"box-shadow:0 0 0 2px {cd},0 0 0 5px {fc}", h=36)}</div></div>'
                      f'<div style="font-size:12px;color:{mu};margin-top:10px">{nm}</div></div>'
                      for bg, cd, ln, ik, mu, br, ob, lk, fc, nm in [("#FAFAFA", "#fff", LINE, INK, MUT, ACC, ON_BR, LINK, FOCUS, "світла · PoC"), (D["bg"], D["card"], D["line"], D["ink"], D["mut"], D["brand"], D["onb"], D["link"], D["focus"], "темна · MVP, значення з DS-06")]) + '</div>')
    body = (brand_section() + g + two(sect("Ціль", "DS-06 goal", goal), sect("Ліміти", "DS-07 · без змін", lim))
            + sect("Графіки", "DS-06 chart · DS-16", chart)
            + sect("Категорії активів", "DS-07", G(catrow, 6, 14, "stretch"), "Колір — для іконки, складу й крапки; тон — для плитки без фото. Окремі від chart-cat-1…8 — рішення власника 2026-12-17.")
            + sect("Типографіка · Onest", "DS-08", card(typo_tbl), "Цифри табличні. Сума: нерозривні пробіли в розрядах, «−», «€» після числа (DS-04).")
            + two(sect("Відступи", "DS-09", card(f'<div style="display:flex;align-items:flex-end;gap:20px">{space}</div><div style="font-size:12.5px;color:{MUT};margin-top:16px;line-height:1.6">крок 4 · сітка карток 16 · між секціями 32 · поля картки 24 · поля сторінки 40 · вміст до 1200 · шапка 68</div>')),
                  sect("Скруглення", "DS-09", card(G(radii, 6, 8, "start"))))
            + sect("Тіні й рівні", "DS-09", card(G(shadows, 4, 16, "start")))
            + two(sect("Шари", "DS-09 z-index", card(lay)), sect("Рух", "DS-13", card(mot)))
            + sect("Фото й затемнення", "DS-12", photo + f'<div class="c" style="padding:22px 24px;margin-top:16px"><div style="font-size:15px;font-weight:600">Як обрати підхід</div><div style="font-size:13.5px;color:{MUT};margin-top:2px">Обирає не смак, а роль фото в цьому місці. Головне правило: текст ніколи не лежить прямо на фото.</div>'
              + '<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:20px;margin-top:16px">'
              + "".join(f'<div style="border-top:2px solid {INK};padding-top:10px"><div style="font-size:12px;color:{MUT}">{n}</div><div style="font-size:14.5px;font-weight:600;margin-top:2px">{h}</div><div style="font-size:13px;color:#3B4048;line-height:1.55;margin-top:6px">{b}</div></div>'
                        for n, h, b in [("коли фото — тло блоку, а текст поруч", "Розчинення", "Шапка активу, обкладинка розділу. Фото тане в біле тло блоку; заголовок і цифри — на білому, поруч або під фото."),
                                         ("коли фото показує прогрес", "Сіре → кольорове", "Лише картка цілі: кольорова частка = зібрана частка. Більше ніде, щоб прийом не втратив значення."),
                                         ("коли на фото потрібна коротка мітка", "Біла плашка", "Плитка класу, бейдж стану. Плашка з тінню читається на будь-якому фото; саме фото не чіпаємо."),
                                         ("коли щось перекриває екран", "Затемнення", "Діалог, бічна панель: ink 40 % з розмиттям. Це прийом для накладок, не для фото. Темний градієнт під текстом на фото — не використовуємо.")])
              + f'</div><div style="font-size:13px;color:#3B4048;margin-top:16px;padding-top:12px;border-top:1px solid {LINE}"><b style="font-weight:600">Без фото</b> — для розчинення, прогресу й плашки — заглушка виду: тональне тло й іконка типу (CMP-67); підхід той самий. Фото буває лише власне, від користувача: стокових і згенерованих картинок немає.</div></div>', "Градієнтів три: шкала лімітів, шкала цілі й заливка під лінією графіка; плюс маска розчинення фото.")
            + sect("Іконки · весь набір", "DS-12 · CMP-33", card(ws_set()), f"Усі {sum(len(n) for t, n in WS_GROUPS if "попередній" not in t)} іконок DS-12 у стилі цієї дошки; назви — як у коді.")
            + sect("Теми", "DS-11", dark, "Темна — значення з DS-06 (MVP) без змін, щоб показати, як система в ній тримається."))
    return board("Основи · v2", "Колір дії — нічний синій #0B2545 зі станами з DS-14; графіки — лінія chart-cat-1 з легкою заливкою. Решта — як у v1, доповнено ціллю, графіками, шарами, рухом і темною темою.", body)

# ================================================================ DS12 · Дія і введення
def ds12():
    btn_rows = [("Основна · brand", [PRI("Додати актив"), PRI("Додати актив", f"background:{BR_H}"), PRI("Додати актив", f"background:{BR_P}"), PRI("Додати актив", FR), PRI("Додати актив", "opacity:.35"),
                 PRI(f'<svg width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" stroke="{ON_BR}" stroke-opacity=".35" stroke-width="2" fill="none"/><path d="M8 2a6 6 0 0 1 6 6" stroke="{ON_BR}" stroke-width="2" fill="none" stroke-linecap="round"/></svg>Додати актив')]),
                ("Другорядна", [SEC("Скасувати"), SEC("Скасувати", f"background:{S3}"), SEC("Скасувати", f"background:{LN2}"), SEC("Скасувати", FR), SEC("Скасувати", "opacity:.35"), ""]),
                ("Тонова · дія сторінки", [TON("Витрата", icon="plus"), TON("Витрата", "background:#D9E2EE", icon="plus"), TON("Витрата", "background:#CBD7E7", icon="plus"), TON("Витрата", FR, icon="plus"), TON("Витрата", "opacity:.35", icon="plus"), ""]),
                ("Тиха · посилання", [QUI("Усі цілі ›"), QUI("Усі цілі ›", f"background:{S3}"), QUI("Усі цілі ›", f"background:{LN2}"), QUI("Усі цілі ›", FR), QUI("Усі цілі ›", "opacity:.35"), ""]),
                ("Небезпечна", [DNG("Видалити"), DNG("Видалити", "background:#9A2F2F"), DNG("Видалити", "background:#7F2626"), DNG("Видалити", FR), DNG("Видалити", "opacity:.35"), ""])]
    heads = ["звичайна", "наведення", "натискання", "фокус", "заблокована", "завантаження"]
    tbl = (f'<div style="display:grid;grid-template-columns:170px repeat(6,minmax(0,1fr));gap:14px 12px;align-items:center">'
           + '<span></span>' + "".join(f'<span style="font-size:12px;color:{MUT}">{h}</span>' for h in heads)
           + "".join(f'<span style="font-size:13px;font-weight:600">{n}</span>' + "".join(f'<span>{b}</span>' for b in bs) for n, bs in btn_rows) + '</div>')
    sizes = G(cell(PRI("Зберегти", h=44, fs=15), "lg · 44", "діалог, онбординг") + cell(PRI("Зберегти"), "md · 40", "типова") + cell(PRI("Зберегти", h=32, fs=13), "sm · 32", "у таблиці, тості")
              + cell(iconbtn("search"), "кнопка-іконка", "40, рамка") + cell(iconbtn("more", border=False, bg=S3), "тиха іконка", "наведення surface-300") + cell(f'<span style="position:relative;display:inline-block">{iconbtn("bell")}<span class="num" style="position:absolute;top:-6px;right:-6px;min-width:20px;height:20px;padding:0 5px;box-sizing:border-box;border-radius:10px;background:#E5484D;color:#fff;font-size:11.5px;font-weight:600;display:flex;align-items:center;justify-content:center;border:2px solid #fff">3</span></span>', "з лічильником", "notify · 1–9, «9+»"), 6)
    links = G(cell(f'<span style="color:{LINK};text-decoration:underline;text-underline-offset:.15em;text-decoration-thickness:1px;font-size:14px;text-decoration:underline;text-underline-offset:3px">Умови використання</span>', "посилання в тексті", "link, підкреслене") + cell(f'<span style="color:{LINK};text-decoration:underline;text-underline-offset:.15em;text-decoration-thickness:1px;font-size:14px;font-weight:500">Усі активи {chev("right",13,2)}</span>', "перехід", "галочка") + cell(f'<span style="color:{LINK};text-decoration:underline;text-underline-offset:.15em;text-decoration-thickness:1px;font-size:14px;font-weight:500">monobank.ua {ic("link",13)}</span>', "зовнішнє", "іконка"), 3)
    fields = G(cell(field("Назва", "Квартира на Подолі"), "звичайне") + cell(field("Назва", "Квартира на Подолі", "hover"), "наведення", "рамка ink") + cell(field("Сума", "1 240,00", "focus", suffix="€"), "фокус", "кільце focus")
               + cell(field("Сума", "-12", "error", "Сума має бути більшою за нуль", suffix="€"), "помилка", "loss, текст під полем") + cell(field("Рахунок", "Monobank · картка", "disabled"), "заблоковане", "disabled-bg") + cell(field("Створено", "17 груд. 2026 р.", "readonly"), "лише читання"), 3, 22, "start")
    # owner 2026-12-17: amount field — currency fixed by the account vs chosen by the user
    def money_field(label, value, cur, hint="", en=False, open_=False):
        # owner 2026-12-17: the same symbol whether the currency can change or not; changeable adds only the arrow and its own zone
        if en:
            sel = (f'<span style="align-self:stretch;display:flex;align-items:center;gap:2px;padding:0 8px 0 0;margin-right:4px;border-right:1px solid {LINE};color:{MUT}">{cur}{chev("down",16,2)}</span>')
            body = (f'{sel}<span class="num">{value}</span>')
        else:
            sel = (f'<span style="margin-left:auto;align-self:stretch;display:flex;align-items:center;gap:2px;padding:0 6px 0 12px;border-left:1px solid {LINE};color:{MUT}">{cur}{chev("down",16,2)}</span>')
            body = (f'<span class="num">{value}</span>{sel}')
        hint_html = f'<div style="font-size:12.5px;color:{MUT};margin-top:6px">{hint}</div>' if hint else ""
        box = (f'<div style="width:100%"><div style="font-size:13px;font-weight:500;margin-bottom:6px">{label}</div>'
               f'<div style="height:40px;border-radius:12px;border:1px solid {INK if open_ else BC};background:#fff;display:flex;align-items:center;gap:8px;padding:0 0 0 12px;font-size:14px;color:{INK};{FR if open_ else ""}">{body}</div>{hint_html}')
        if open_:
            box += menu([("€ · EUR · євро", "", "on"), ("$ · USD · долар США"), ("₴ · UAH · гривня"), "-", ("Усі валюти…")], "Останні").replace('<div style="', '<div style="margin-top:6px;', 1)
        return box + '</div>'
    currency = G(cell(field("Сума", "1 240,00", suffix="€", hint="У валюті рахунку · Monobank EUR"), "валюта фіксована", "символ muted, пояснення під полем")
                 + cell(money_field("Сума", "1 240,00", "€"), "валюту можна змінити", "той самий символ + стрілка, окрема зона")
                 + cell(money_field("Сума", "1 240,00", "€", open_=True), "вибір валюти", "символ і код у списку; останні вгорі")
                 + cell(field("Amount", "1,240.00", prefix="€", hint="In account currency · Monobank EUR") + '<div style="height:14px"></div>' + money_field("Amount", "1,240.00", "€", en=True), "en-GB", "символ ліворуч; змінна — та сама зона зі стрілкою"), 4, 22, "start")
    more_fields = G(cell(field("Дата", "17 груд. 2026 р.", suffix=ic("cal", 16)), "дата", "календар праворуч") + cell(field("Категорія", "Продукти", suffix=ic("down",16,2)), "список вибору", "CMP-03")
                    + cell(field("Пошук", "Знайти транзакцію", prefix=ic("search", 16), ph=True), "пошук", "заповнювач muted") + cell(f'<div style="width:100%"><div style="font-size:13px;font-weight:500;margin-bottom:6px">Нотатка</div><div style="height:84px;border-radius:12px;border:1px solid {BC};padding:10px 12px;font-size:14px;color:{MUT}">Додайте нотатку…</div></div>', "багаторядкове"), 4, 22, "start")
    select_open = (f'<div style="display:flex;gap:24px;align-items:flex-start">{field("Категорія", "Продукти", "focus", suffix=ic("up",16,2), w="260px")}'
                   + menu([("Продукти", "cart", "on"), ("Кафе і ресторани", "cup", "hover"), ("Транспорт", "bus"), ("Дім", "home"), "-", ("Нова категорія", "plus")]) + '</div>')
    sel = (f'<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:20px;align-items:start">'
           + cell('<div style="display:flex;flex-direction:column;gap:12px">' + checkbox(True, "Спільний рахунок") + checkbox(False, "Приховати з бюджету") + checkbox(False, "Частина вибрана", ind=True) + checkbox(True, "Заблоковано", dis=True) + '</div>', "прапорець", "CMP-04 · 20, r 6")
           + cell('<div style="display:flex;flex-direction:column;gap:12px">' + radio(True, "Щомісяця") + radio(False, "Щотижня") + radio(False, "Один раз") + '</div>', "перемикач варіантів", "20, точка 8")
           + cell('<div style="display:flex;flex-direction:column;gap:12px">' + switch(True, "Приховати суми") + switch(False, "Сповіщення") + switch(True, "Заблоковано", dis=True) + '</div>', "перемикач", "CMP-05 · 40 × 24")
           + cell(f'<div style="display:flex;flex-direction:column;gap:10px"><span style="display:inline-flex;align-items:center;gap:10px;font-size:14px;{FR};border-radius:6px;width:max-content;padding-right:6px">{checkbox(True, "Фокус")}</span></div>', "фокус", "кільце навколо") + '</div>')
    nav = (G(cell(segmented(["Місяць", "Квартал", "Рік"]), "сегменти", "CMP-12 · 2–4 варіанти; від 5 — список вибору") + cell(pilltabs(["Усі", "Нерухомість", "Авто"]), "вкладки-пігулки", "CMP-65 · фільтр розділу; вузько, понад 6 — «Ще» після п’ятої"), 2, 24, "start")
           + '<div style="height:22px"></div>'
           + G(cell('<div style="display:flex;gap:8px;flex-wrap:wrap">' + chip("Грудень 2026 р.", True) + chip("Продукти", x=True) + chip("Спільні") + chip("Фільтр", plus=True) + '</div>', "чипи", "CMP-64 · вибраний — brand")
               + cell(f'<div style="display:flex;gap:26px;border-bottom:1px solid {LINE}">' + "".join(f'<span style="padding:0 0 10px;font-size:14.5px;{"font-weight:600;box-shadow:inset 0 -2px 0 " + INK if i==0 else "color:" + MUT}">{t}</span>' for i, t in enumerate(["Огляд", "Об’єкти", "Документи · 9", "Історія"])) + '</div>', "вкладки", "CMP-11 · риска 2 px ink"), 2, 24, "start")
           + '<div style="height:22px"></div>'
           + G(cell(f'<span style="display:inline-flex;gap:4px;padding:3px;border-radius:12px;border:1px solid {LINE};background:#fff">{iconbtn("grid", border=False, bg=S3, size=32)}{iconbtn("list", border=False, size=32, fg=MUT)}{iconbtn("pin", border=False, size=32, fg=MUT)}</span>', "перемикач вигляду", "CMP-58 · картки, список, мапа")
               + cell(f'<span style="display:inline-flex;align-items:center;gap:4px;height:40px;border:1px solid {BC};border-radius:12px;padding:0 4px">{iconbtn("x", border=False, size=30).replace(ic("x",18), "‹")}<span style="font-size:14px;font-weight:500;padding:0 8px">Грудень 2026 р.</span>{iconbtn("x", border=False, size=30).replace(ic("x",18), "›")}</span>', "період", "CMP-72")
               + cell(f'<div style="display:flex;align-items:center;gap:6px;font-size:14px">{iconbtn("x", border=True, size=36).replace(ic("x",18), "‹")}{"".join(f"<span style=\"width:36px;height:36px;border-radius:10px;display:inline-flex;align-items:center;justify-content:center;{s}\">{t}</span>" for t, s in [("1", ""), ("2", f"background:{INK};color:#fff;font-weight:600"), ("3", ""), ("…", f"color:{MUT}"), ("12", "")])}{iconbtn("x", border=True, size=36).replace(ic("x",18), "›")}</div>', "пагінація", "CMP-13"), 3, 24, "start"))
    drop = two(cell(f'<div style="height:150px;border:1.5px dashed {BC};border-radius:16px;background:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;font-size:14px"><span style="color:{ACC}">{ic("upload",26)}</span><b style="font-weight:500">Перетягніть файли або <span style="color:{LINK};text-decoration:underline;text-underline-offset:.15em;text-decoration-thickness:1px">виберіть</span></b><span style="font-size:12.5px;color:{MUT}">PDF, JPG, PNG · до 25 МБ</span></div>', "зона завантаження", "CMP-06 · спокій"),
               cell(f'<div style="height:150px;border:1.5px dashed {ACC};border-radius:16px;background:{ACC_BG};display:flex;flex-direction:column;justify-content:center;gap:10px;padding:0 22px;font-size:14px">'
                    f'<div style="display:flex;align-items:center;gap:10px">{tile("doc", ACC, "#fff", 36, 10, 18)}<div style="flex:1"><div>Поліс_авто_2027.pdf</div><div style="margin-top:6px">{plainbar(64, ACC, 4, "#fff")}</div></div><span class="num" style="font-size:12.5px;color:{MUT}">64 %</span></div>'
                    f'<div style="display:flex;align-items:center;gap:10px">{tile("doc", ACC, "#fff", 36, 10, 18)}<div style="flex:1">Паспорт_Олени.jpg<div style="font-size:12.5px;color:{LOSS}">Файл більший за 25 МБ</div></div>{iconbtn("x", border=False, size=28, bg="transparent")}</div></div>', "перетягування і стан файлів", "brand-tint, помилка — loss"))
    menus = (f'<div style="display:flex;gap:28px;align-items:flex-start">'
             + cell(menu([("Редагувати", "edit"), ("Перемістити", "folder", "hover"), ("Поділитися доступом", "users"), "-", ("Видалити", "trash", "danger")]), "меню дій", "CMP-61 · elev-2, r 14")
             + cell(menu([("Вартість", "", "on"), ("Назва"), ("Дата купівлі"), ("Зміна за рік")], "Сортувати"), "сортування", "CMP-62")
             + cell(f'<div style="width:240px;background:#fff;border:1px solid {LINE};border-radius:14px;box-shadow:{SH2};padding:6px"><div class="k" style="padding:6px 10px 4px">Колонки</div>' + "".join(f'<div style="display:flex;align-items:center;height:36px;padding:0 10px;border-radius:8px;{"background:"+S3+";" if i==1 else ""}">{checkbox(on, t)}</div>' for i, (t, on) in enumerate([("Назва", True), ("Вартість", True), ("Частка", True), ("Власники", False), ("Документи", False)])) + '</div>', "вибір колонок", "CMP-63 · прапорці: можна кілька")
             + cell(f'<div style="width:360px;background:#fff;border:1px solid {LINE};border-radius:16px;box-shadow:{SH2};overflow:hidden"><div style="display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid {LINE};font-size:15px">{ic("search",18)}<span>квар</span><span style="margin-left:auto;font-size:12px;color:{MUT};border:1px solid {LINE};border-radius:6px;padding:2px 6px">Esc</span></div>'
                    f'<div style="padding:6px"><div class="k" style="padding:8px 10px 4px">Активи</div>{menu([("Квартира на Подолі", "home", "hover")]).split("padding:6px\">")[1][:-6]}<div class="k" style="padding:8px 10px 4px">Дії</div><div style="display:flex;align-items:center;gap:10px;height:36px;padding:0 10px;font-size:14px">{ic("plus",16)}Додати квартиру<span style="margin-left:auto;font-size:12px;color:{MUT}">N</span></div></div></div>', "командна панель", "CMP-16 · ⌘K")
             + '</div>')
    body = (sect("Кнопки", "CMP-01 · DS-14", card(tbl), "Одна основна кнопка на екран — у шапці. Дія сторінки — тонова. Небезпечна — лише в діалозі підтвердження.")
            + two(sect("Розміри й кнопки-іконки", "CMP-01 · CMP-59 · DS-14", card(sizes)), sect("Посилання", "CMP-75", card(links)), "3fr 2fr")
            + sect("Поля", "CMP-02 · DS-14", card(fields + '<div style="height:24px"></div>' + more_fields + '<div style="height:28px"></div><div style="font-size:13px;font-weight:600;margin-bottom:12px">Сума і валюта</div>' + currency), "Рамка border-control 3 : 1; при наведенні — ink; підпис над полем, помилка — під ним словами, не лише кольором.")
            + sect("Список вибору", "CMP-03", card(select_open))
            + sect("Прапорці й перемикачі", "CMP-04 · CMP-05", card(sel))
            + sect("Навігація всередині сторінки", "CMP-11 · 12 · 13 · 58 · 64 · 65 · 72", card(nav))
            + sect("Файли", "CMP-06", drop)
            + sect("Меню й командна панель", "CMP-61 · 62 · 63 · 16", menus))
    return board("Дія і введення · v2", "Кнопки, поля, вибір, навігація всередині сторінки, файли й меню. Стани — за DS-14, кольори — за DS-06.", body)

# ================================================================ DS13 · Дані
# ================================================================ DS13 · Бейджі активу (owner 2026-12-17: «ок» to the type × badge table)
AB_KIND = {"Вибув": "neutral", "Замовлено": "info", "Позичено": "info", "На комісії": "info", "Оцінка застаріла": "warn",
           "Поліс спливає": "warn", "Без поліса": "warn", "Неповний запис": "neutral", "У заставі": "neutral", "Позичено · На комісії · Замовлено": "info"}
def asset_badges():
    rows = [("Нерухомість", "home", ["Вибув"], "12 міс.", True, True),
            ("Транспорт", "car", ["Замовлено", "Позичено", "Вибув"], "12 міс.", True, True),
            ("Мистецтво", "frame", ["Позичено", "На комісії", "Вибув"], "24 міс.", True, False),
            ("Прикраси, годинники", "gem", ["Позичено", "На комісії", "Вибув"], "12 міс.", True, False),
            ("Вино", "cup", ["Замовлено", "Вибув"], "12 міс.", False, False),
            ("Колекції", "star", ["На комісії", "Вибув"], "12 міс.", False, False),
            ("Особисте майно", "folder", ["Позичено", "Вибув"], "—", False, False),
            ("Приватні інвестиції", "chart", ["Вибув"], "2 квартали", False, True),
            ("Акції, крипта, рахунки", "coin", [], "не застаріває, поки працює фід", False, False)]
    W = [210, 300, 170, 130, 130, 110]
    head = ["Тип активу", "Стан · AST-04", "Оцінка застаріла · AST-14a", "Поліс · AST-01", "Неповний запис · AST-02", "У заставі · AST-12"]
    th = "".join(f'<th style="width:{w}px;text-align:left;font-size:12px;font-weight:500;color:{MUT};padding:10px 12px;border-bottom:1px solid {LINE}">{h}</th>' for w, h in zip(W, head))
    no = f'<span style="color:{MUT}">—</span>'
    def td(x): return f'<td style="padding:10px 12px;border-bottom:1px solid #F0F0F3;vertical-align:middle;font-size:13.5px">{x}</td>'
    trs = ""
    for n, icn, st, norm, pol, zas in rows:
        stc = '<span style="display:inline-flex;flex-wrap:wrap;gap:6px">' + "".join(badge(s, AB_KIND[s]) for s in st) + '</span>' if st else no
        normc = (f'{badge("Оцінка застаріла", "warn")}<div style="font-size:12px;color:{MUT};margin-top:4px">через {norm}</div>' if norm not in ("—",) and not norm.startswith("не ") else f'<span style="font-size:12.5px;color:{MUT}">{"норми немає" if norm=="—" else norm}</span>')
        trs += ("<tr>" + td(f'<span style="display:inline-flex;align-items:center;gap:8px;font-weight:500"><span style="color:{MUT};display:inline-flex">{ic(icn,16)}</span>{n}</span>') + td(stc) + td(normc)
                + td(f'<span style="display:inline-flex;flex-direction:column;gap:4px;align-items:flex-start">{badge("Поліс спливає","warn")}{badge("Без поліса","warn")}</span>' if pol else no)
                + td(badge("Неповний запис", "neutral")) + td(badge("У заставі", "neutral") if zas else no) + "</tr>")
    table = f'<table style="width:100%;border-collapse:collapse"><tr>{th}</tr>{trs}</table>'
    order = ["Вибув", "Позичено · На комісії · Замовлено", "Оцінка застаріла", "Поліс спливає", "Без поліса", "Неповний запис", "У заставі"]
    prio = ('<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:13px;color:' + MUT + '">'
            + f' <span style="color:{MUT}">›</span> '.join(badge(o, AB_KIND[o]) for o in order) + '</div>')
    def tile(name, sub, icn, tint_, col, b):
        return (f'<div style="border:1px solid {LINE};border-radius:16px;overflow:hidden;background:#fff"><div style="position:relative;height:112px;background:{tint_};color:{col};display:flex;align-items:center;justify-content:center">{ic(icn,34,1.3)}'
                f'<span style="position:absolute;left:10px;top:10px">{b}</span></div><div style="padding:12px 14px"><div style="font-size:14.5px;font-weight:600">{name}</div><div style="font-size:12.5px;color:{MUT};margin-top:2px">{sub}</div></div></div>')
    tiles = G(tile("Квартира на Подолі", "оцінка 14 міс. тому", "home", "#EEF1F6", "#3F6FD8", badge("Оцінка застаріла", "warn"))
              + tile("Toyota RAV4", "у брата до 1 лют. 2027 р.", "car", "#FBF0E4", "#C76E18", badge("Позичено", "info"))
              + tile("Годинник Omega", "поліс до 3 січ. 2027 р.", "gem", "#F5EAF8", "#9446AE", badge("Поліс спливає", "warn"))
              + tile("Картина, Примаченко", "повнота 45 %", "frame", "#FBF5DC", "#A88507", badge("Неповний запис", "neutral")), 4, 16, "start")
    note = (f'<div style="font-size:13.5px;color:#3B4048;line-height:1.6;margin-top:16px">'
            f'<b style="font-weight:600;color:{INK}">Один бейдж на плитку</b> — найвищий за пріоритетом вище; решту видно на сторінці активу. «У володінні» — звичайний стан, без бейджа. '
            f'«Вибув» видно лише в архіві. «У заставі» — інформація, не тривога, тому сірий. '
            f'<b style="font-weight:600;color:{INK}">Треба змінити у вимогах:</b> CMP-36 — додати поліс, заставу і стани AST-04 до бейджів плитки.</div>')
    return (sect("Бейджі активу · за типом", "CMP-36 · AST-04 · AST-14a · AST-02", card(table), "Які бейджі може мати плитка кожного типу активу.")
            + sect("Бейджі активу · пріоритет і плитки", "CMP-36", card(prio + '<div style="height:20px"></div>' + tiles + note)))

def ds13():
    amounts = G(cell(f'<div class="num" style="font-size:50px;font-weight:300;letter-spacing:-.02em;line-height:1">{money(412380,.55)}</div>', "display", "символ 55 %, лише в цьому розмірі") + cell(f'<div class="num" style="font-size:32px;font-weight:300">{eur(262000)}</div>', "amount-l")
                + cell(f'<div class="num" style="font-size:20px;font-weight:500">{eur(-79300)}</div>', "зі знаком «−»") + cell(f'<div class="num" style="font-size:20px;font-weight:500">1{NB}240,50{NB}$</div><div class="num" style="font-size:12.5px;color:{MUT}">≈ 1{NB}186{NB}€</div>', "інша валюта", "з перерахунком")
                + cell(f'<div class="num" style="font-size:20px;font-weight:500;display:inline-flex;align-items:center;gap:6px;height:24px"><span style="display:inline-flex;gap:4px">{''.join(f'<span style="width:5px;height:5px;border-radius:50%;background:{INK}"></span>' for _ in range(3))}</span><span style="line-height:1">€</span></div>', "приховано", "DS-18") + cell(f'<div class="num" style="font-size:20px;font-weight:500"><span style="border-bottom:1px dashed {MUT}">412,4 тис.{NB}€</span></div>', "скорочено", "підказка — повна сума"), 6).replace("repeat(6,minmax(0,1fr))", "2.2fr 1.4fr 1.1fr 1.1fr .8fr 1.1fr")
    # owner 2026-12-17: en-GB — currency symbol before the number (DS-04: «€128,450.00»)
    amounts += ('<div style="height:20px"></div>'
        + G(cell(f'<div class="num" style="font-size:50px;font-weight:300;letter-spacing:-.02em;line-height:1"><span style="font-size:.55em;margin-right:.18em">€</span>412,380</div>', "display · en-GB", "символ менший, на базовій лінії")
            + cell(f'<div class="num" style="font-size:32px;font-weight:300">€262,000</div>', "amount-l · en-GB")
            + cell(f'<div class="num" style="font-size:20px;font-weight:500">−€79,300</div>', "«−» перед символом")
            + cell(f'<div class="num" style="font-size:20px;font-weight:500">$1,240.50</div><div class="num" style="font-size:12.5px;color:{MUT}">≈ €1,186</div>', "інша валюта · en-GB")
            + cell(f'<div class="num" style="font-size:20px;font-weight:500;display:inline-flex;align-items:center;gap:4px;height:24px"><span style="line-height:1">€</span><span style="display:inline-flex;gap:4px">{''.join(f'<span style="width:5px;height:5px;border-radius:50%;background:{INK}"></span>' for _ in range(3))}</span></div>', "приховано · en-GB")
            + cell(f'<div class="num" style="font-size:20px;font-weight:500"><span style="border-bottom:1px dashed {MUT}">€412.4k</span></div>', "скорочено · en-GB", "k, M, bn"), 6).replace("repeat(6,minmax(0,1fr))", "2.2fr 1.4fr 1.1fr 1.1fr .8fr 1.1fr"))
    deltas = G(cell(delta_html("+", "0,8 %", size=14), "краще ≤ 10 %", "gain-soft") + cell(delta_html("+", "41,6 %", size=14), "краще > 10 %", "gain") + cell(delta_html("−", "2,0 %", size=14), "гірше ≤ 10 %", "loss-soft")
               + cell(delta_html("−", "14,0 %", size=14), "гірше > 10 %", "loss") + cell(delta_html("0", "0,0 %", size=14), "без змін", "тире, muted") + cell(delta_html("−", "640 €", " за місяць", size=14, good_when_up=False), "борг зменшився", "колір за змістом"), 6)
    badges = G(cell(badge("Застраховано", "ok"), "успіх") + cell(badge("Спливає", "warn"), "увага") + cell(badge("Прострочено", "err"), "помилка") + cell(badge("Синхронізація", "info"), "інфо") + cell(badge("На паузі", "neutral"), "нейтрально")
               + cell(f'<span style="display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:#E5484D;color:#fff;font-size:11.5px;font-weight:600">3</span>', "лічильник", "notify"), 6)
    ids = G(cellb(f'<div style="display:flex">{"".join(f"<span style=\"margin-left:{-8 if i else 0}px;border:2px solid #fff;border-radius:50%\">{avatar(t,c,30)}</span>" for i,(t,c) in enumerate([("В", ACC), ("О", "#9B5BB6"), ("М", "#097FCD")]))}<span style="margin-left:-8px;width:34px;height:34px;border-radius:50%;background:{S3};border:2px solid #fff;font-size:12px;display:inline-flex;align-items:center;justify-content:center;color:{MUT}">+2</span></div>', "аватари", "CMP-30 · −8, обвідка 2")
            + cellb(f'<span style="display:inline-flex;align-items:center;gap:10px">{avatar("В", ACC, 40)}<span><b style="font-size:14px;font-weight:600">Валентин</b><br><span style="font-size:12.5px;color:{MUT}">власник</span></span></span>', "учасник")
            + cellb(tile("cart", "#0E9161", "#E7F4EE"), "іконка категорії", "44, тон 10 %") + cellb(tile("lock", ACC, ACC_BG, 48, 14, 22), "іконка розділу", "brand-tint")
            + cellb(f'<span style="width:88px;height:64px;border-radius:12px;background:#FBF0E4;color:#C76E18;display:inline-flex;align-items:center;justify-content:center">{ic("car",26,1.5)}</span>', "заглушка фото", "CMP-34 · тон категорії")
            + cellb(f'<span style="width:88px;height:64px;border-radius:12px;background:{S3};color:{MUT};display:inline-flex;flex-direction:column;align-items:center;justify-content:center;font-size:12px;gap:2px">{ic("upload",18)}Фото</span>', "додати фото"), 6, 20, "start")
    kpi = lambda k, v, d, ex="": f'<div class="c" style="padding:18px 20px;box-shadow:none"><div class="k">{k}</div><div class="num" style="font-size:24px;font-weight:500;margin-top:8px">{v}</div><div style="margin-top:4px;font-size:13px">{d}</div>{ex}</div>'
    kpis = G(kpi("Активи", eur(ASSETS), delta_html("+", "1,2 %", " за місяць")) + kpi("Зобов’язання", eur(LIABS), delta_html("−", "0,7 %", " за місяць", good_when_up=False))
             + kpi("Дохід · грудень", eur(6440), f'<span style="color:{MUT}">план {eur(6200)}</span>') + kpi("Норма заощаджень", "24 %", f'<span style="color:{MUT}">мета 20 %</span>', f'<div style="margin-top:10px">{plainbar(100, GAIN_S, 4, "#EEEFF2")}</div>'), 4, 16, "stretch")
    progress = G(cell(f'{goalbar(62)}<div class="num" style="display:flex;justify-content:space-between;font-size:12.5px;color:{MUT};margin-top:6px"><span>{eur(1240)} з {eur(2000)}</span><span>62 %</span></div>', "ціль", "CMP-09 · колір шкали в точці")
                 + cell(f'{goalbar(100)}<div style="font-size:12.5px;color:{GAIN};margin-top:6px;font-weight:500">{ic("check",13,2.4)} Досягнуто</div>', "досягнуто", "goal-100")
                 + cell(f'{plainbar(40, "#C5CAD1", 6, "#EEEFF2")}<div style="font-size:12.5px;color:{MUT};margin-top:6px">На паузі з 1 лист. 2026 р.</div>', "на паузі", "goal-paused")
                 + cell(f'{goalbar(34)}<div style="font-size:12.5px;color:{MUT};margin-top:6px">сплачено 34 %</div>', "борг", "шкала цілі")
                 + cell(f'<div style="display:flex;align-items:center;gap:10px"><div style="flex:1">{plainbar(72, FOCUS, 4, "#EEEFF2")}</div><span class="num" style="font-size:12.5px;color:{MUT}">72 %</span></div><div style="font-size:12.5px;color:{MUT};margin-top:6px">Імпорт: 312 з 430 рядків</div>', "процес", "CMP-74 · link")
                 + cell(f'<div style="height:4px;border-radius:2px;background:#EEEFF2;overflow:hidden"><div style="width:35%;height:4px;background:{FOCUS};border-radius:2px;margin-left:30%"></div></div><div style="font-size:12.5px;color:{MUT};margin-top:6px">Синхронізація…</div>', "невизначений", "смужка рухається"), 6, 22, "start")
    limits = G("".join(f'<div>{bar(s,l,8,"#EEEFF2")}<div class="num" style="font-size:12.5px;color:{MUT};margin-top:6px">{eur(s)} з {eur(l)} · {round(s/l*100)} %</div></div>' for s, l in [(96, 320), (612, 800), (1180, 1300), (284, 250)]), 4, 20, "start") + lab("Смуга ліміту · 8 px, r-full, колір зі шкали DS-07")
    alloc = f'{seg_bar([(n, v, PAL[n]) for n, v, _ in ALLOC])}' + lab("Смуга розподілу · CMP-52 · 10 px, проміжок 3, легенда з частками під нею")
    # rows
    def row(left, mid, right, sub="", first=False):
        return f'<div style="display:grid;grid-template-columns:44px 1fr auto;gap:14px;align-items:center;padding:14px 20px;{"" if first else "border-top:1px solid #F0F0F3"}">{left}<div><div style="font-size:14.5px;font-weight:500">{mid}</div><div style="font-size:13px;color:{MUT}">{sub}</div></div>{right}</div>'
    lists = (f'<div class="c" style="overflow:hidden">'
             + row(tile("bank", ACC, ACC_BG), "Monobank · картка", f'<div style="text-align:right"><div class="num" style="font-weight:500">{eur(4210)}</div><div style="font-size:12.5px;color:{MUT}">оновлено сьогодні</div></div>', "рахунок · Валентин", True)
             + row(tile("cart", "#0E9161", "#E7F4EE"), "Сільпо", f'<div style="text-align:right"><div class="num" style="font-weight:500">{eur(-42)}</div><div style="font-size:12.5px;color:{MUT}">12 груд. 2026 р.</div></div>', f"Продукти · Monobank")
             + row(tile("receipt", "#9C7305", "#F7F0DE"), f'Зарплата <span style="margin-left:6px">{badge("Очікується", "info")}</span>', f'<div style="text-align:right"><div class="num" style="font-weight:500;color:{GAIN}">{eur(5800)}</div><div style="font-size:12.5px;color:{MUT}">25 груд. 2026 р.</div></div>', "Дохід від роботи")
             + row(tile("cup", "#C35047", "#FBECEA"), "Кафе і ресторани", f'<div style="width:280px;display:grid;grid-template-columns:1fr 70px;gap:12px;align-items:center"><div>{bar(284,250,8,"#EEEFF2")}</div><div class="num" style="text-align:right;color:{LOSS};font-weight:500">{eur(-34)}</div></div>', "необов’язкова · 114 %")
             + '</div>' + lab("Рядок списку CMP-27, транзакції CMP-28, бюджету CMP-55 · висота 72–76, поля 14 × 20, роздільник line-soft"))
    th = lambda t, al="left", s=False: f'<th style="text-align:{al};font-size:12.5px;font-weight:600;color:{MUT if not s else INK};padding:10px 14px;border-bottom:1px solid {LINE};white-space:nowrap">{t}{(" " + ic("down",12,2.2)) if s else ""}</th>'
    td = lambda t, al="left", st="": f'<td style="text-align:{al};padding:12px 14px;border-bottom:1px solid #F0F0F3;font-size:14px;white-space:nowrap;{st}">{t}</td>'
    trs = ""
    for i, (n, cat, v, ch, own, sel) in enumerate([("Квартира на Подолі", "Нерухомість", 262000, "+4,1 %", "В, О", True), ("Будинок у Ворзелі", "Нерухомість", 48000, "−2,0 %", "В", True), ("Škoda Octavia 2022", "Авто", 17280, "−8,5 %", "В", False), ("VWCE · IBKR", "Інвестиції", 64200, "+12,4 %", "В", False)]):
        trs += (f'<tr style="{"background:"+ACC_BG if sel else ""}">' + td(checkbox(sel, "")) + td(f'<b style="font-weight:500">{n}</b>') + td(cat, st=f"color:{MUT}") + td(eur(v), "right", "font-variant-numeric:tabular-nums")
                + td(delta(ch), "right") + td(own, st=f"color:{MUT}") + td(ic("more", 18), "right", f"color:{MUT}") + '</tr>')
    table = (f'<div class="c" style="overflow:hidden">'
             f'<div style="display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid {LINE}">{field("", "Пошук активів", prefix=ic("search",16), w="240px", ph=True).replace("margin-bottom:6px", "display:none;").replace("height:40px;border-radius:12px", "height:36px;border-radius:10px")}{SEC("Фільтри · 1", h=36, icon="filter")}<span style="margin-left:auto;display:flex;gap:4px"><span title="Сортувати" aria-label="Сортувати">{iconbtn("sort-list", size=36, border=False)}</span><span title="Колонки" aria-label="Колонки">{iconbtn("columns", size=36, border=False)}</span></span></div>'
             f'<div style="display:flex;gap:8px;padding:10px 14px;border-bottom:1px solid {LINE}">{chip("Нерухомість", x=True)}</div>'
             f'<div style="display:flex;align-items:center;gap:14px;padding:10px 14px;background:{ACC};color:{ON_BR};font-size:14px"><b style="font-weight:600">Вибрано 2</b><span style="opacity:.8">{eur(310000)}</span><span style="margin-left:auto;display:flex;gap:6px">{B("Перемістити", "rgba(255,255,255,.14)", ON_BR, h=32, fs=13)}{B("Видалити", "rgba(255,255,255,.14)", ON_BR, h=32, fs=13)}{B("Скасувати", "transparent", ON_BR, h=32, fs=13)}</span></div>'
             f'<table style="width:100%;border-collapse:collapse"><tr>{th("")}{th("Назва")}{th("Категорія")}{th("Вартість", "right", True)}{th("За рік", "right")}{th("Власники")}{th("")}</tr>{trs}'
             f'<tr>{td("")}{td("<b>Разом · 4</b>")}{td("")}{td("<b>" + eur(391480) + "</b>", "right")}{td("")}{td("")}{td("")}</tr></table></div>'
             + lab("Таблиця CMP-26 з панеллю інструментів CMP-60, фільтрами CMP-32, панеллю вибору CMP-73 і заголовком сортування CMP-77 · рядок 48, числа праворуч, табличні"))
    disc = (f'<div class="c" style="overflow:hidden"><div style="display:flex;align-items:center;gap:12px;padding:14px 20px;background:#FAFAFA;border-bottom:1px solid {LINE}">{ic("down",14,2.2)}{tile("home", "#3F6FD8", "#EEF1F6", 32, 10, 16)}<b style="font-weight:600">Нерухомість</b><span style="font-size:13px;color:{MUT}">2 об’єкти</span><span class="num" style="margin-left:auto;font-weight:500">{eur(310000)}</span></div>'
            + "".join(f'<div style="display:flex;align-items:center;gap:12px;padding:12px 20px 12px 64px;border-top:{"0" if i==0 else "1px solid #F0F0F3"};font-size:14px"><span style="color:{MUT}">{ic("drag",14)}</span>{n}<span class="num" style="margin-left:auto">{eur(v)}</span></div>' for i, (n, v) in enumerate([("Квартира на Подолі", 262000), ("Будинок у Ворзелі", 48000)]))
            + f'<div style="display:flex;align-items:center;gap:12px;padding:14px 20px;background:#FAFAFA;border-top:1px solid {LINE}">{ic("chev",14,2.2)}{tile("car", "#C76E18", "#FBF0E4", 32, 10, 16)}<b style="font-weight:600">Авто</b><span style="font-size:13px;color:{MUT}">1 об’єкт</span><span class="num" style="margin-left:auto;font-weight:500">{eur(17280)}</span></div></div>'
            + lab("Заголовок групи CMP-66 і розгортання CMP-76 · згорнуте — галочка вправо"))
    tree = (f'<div class="c" style="padding:12px 16px;font-size:14px">' + "".join(f'<div style="display:flex;align-items:center;gap:8px;height:34px;padding-left:{d*22}px;{"background:"+S3+";border-radius:8px;" if h else ""}">{ic("down" if o else "chev",13,2.2) if o is not None else "<span style=width:13px></span>"}{ic("folder",16)}<span>{n}</span><span style="margin-left:auto;font-size:12.5px;color:{MUT}">{c}</span></div>' for n, d, o, c, h in [("Документи", 0, True, "38", False), ("Нерухомість", 1, True, "12", False), ("Квартира на Подолі", 2, None, "9", True), ("Будинок у Ворзелі", 2, None, "3", False), ("Авто", 1, False, "6", False), ("Особисті", 1, False, "20", False)]) + '</div>'
            + lab("Дерево CMP-17 · відступ 22 на рівень"))
    def tl(d, t, s, icn, c, last=False):
        return f'<div style="display:grid;grid-template-columns:32px 1fr;gap:12px"><div style="display:flex;flex-direction:column;align-items:center">{tile(icn, c, "#fff", 32, 16, 15).replace("background:#fff", "background:#fff;border:1px solid " + LINE)}{"" if last else f"<span style=\"flex:1;width:1.5px;background:{LINE};margin:4px 0\"></span>"}</div><div style="padding-bottom:16px"><div style="font-size:14px;font-weight:500">{t}</div><div style="font-size:12.5px;color:{MUT}">{d} · {s}</div></div></div>'
    timeline = (f'<div class="c" style="padding:18px 20px">' + tl("12 бер. 2026 р.", f"Нова оцінка {eur(262000)}", "власна", "chart", BLUE) + tl("4 січ. 2026 р.", "Додано поліс страхування", "Сейф", "shield", "#0E9161") + tl("14 бер. 2019 р.", f"Купівля за {eur(185000)}", "з іпотекою", "home", ACC, True) + '</div>' + lab("Хронологія CMP-31"))
    cards = G('<div>' + f'<div class="c" style="padding:18px 20px;box-shadow:none"><div style="display:flex;gap:12px;align-items:flex-start">{tile("bank", "#0E7A3B", "#E7F4EE")}<div style="flex:1;min-width:0"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><b style="font-weight:600">Monobank</b>{badge("Активне", "ok")}</div><div style="font-size:12.5px;color:{MUT};margin-top:2px">3 рахунки · синхронізовано 10 хв тому</div></div></div><div style="display:flex;gap:8px;margin-top:14px">{SEC("Оновити", h=32, fs=13, icon="refresh")}{QUI("Налаштувати", h=32, fs=13)}</div></div>' + lab("Картка підключення CMP-56") + '</div>'
              + '<div>' + f'<div class="c" style="padding:18px 20px;box-shadow:none"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><b style="font-weight:600">Сім’я</b>{badge("Поточний", "info")}</div><div class="num" style="font-size:24px;font-weight:500;margin-top:8px">6{NB}€ <span style="font-size:13px;color:{MUT};font-weight:400">на місяць</span></div><div style="font-size:13px;color:{MUT};margin-top:6px">до 6 учасників · Сейф 15 ГБ</div></div>' + lab("Картка плану CMP-57") + '</div>'
              + '<div>' + f'<div class="c" style="padding:18px 20px;box-shadow:none;display:flex;gap:12px;align-items:center">{tile("folder", "#9C7305", "#F7F0DE")}<div><b style="font-weight:600">Нерухомість</b><div style="font-size:12.5px;color:{MUT}">12 документів · 240 МБ</div></div></div>' + lab("Картка папки CMP-67") + '</div>'
              + '<div>' + f'<div style="padding:18px 20px;border-radius:20px;border:2px solid {ACC};background:#fff"><div style="display:flex;align-items:center;gap:12px"><div style="flex:1;min-width:0"><b style="font-weight:600">Імпорт з файлу</b><div style="font-size:13px;color:{MUT};margin-top:6px">CSV чи виписка банку</div></div>{radio(True, "")}</div></div>' + lab("Картка вибору CMP-78 · вибрана — рамка 2 brand") + '</div>', 4, 16, "start")
    steps = (f'<div style="display:flex;align-items:center;gap:10px;font-size:14px">' + "".join(
                (f'<span style="display:inline-flex;align-items:center;gap:8px"><span style="width:26px;height:26px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:12.5px;font-weight:600;{st}">{ch}</span><span style="{tc}">{t}</span></span>'
                 + ("" if i == 3 else f'<span style="width:36px;height:1.5px;background:{GAIN_S if i < 1 else LINE}"></span>'))
                for i, (t, ch, st, tc) in enumerate([("Файли", ic("check",13,2.6), f"background:{GAIN_S};color:#fff", f"color:{MUT}"), ("Колонки", "2", f"background:{ACC};color:{ON_BR}", "font-weight:600"), ("Категорії", "3", f"border:1.5px solid {BC};color:{MUT}", f"color:{MUT}"), ("Перевірка", "4", f"border:1.5px solid {BC};color:{MUT}", f"color:{MUT}")])) + '</div>' + lab("Кроки CMP-14 · пройдений — галочка, поточний — brand"))
    check = (f'<div class="c" style="padding:18px 20px;box-shadow:none"><div style="display:flex;justify-content:space-between;align-items:center"><b style="font-weight:600">Перші кроки</b><span class="num" style="font-size:13px;color:{MUT}">2 з 4</span></div><div style="margin-top:10px">{plainbar(50, ACC, 4, "#EEEFF2")}</div>'
             + "".join(f'<div style="display:flex;align-items:center;gap:10px;padding:10px 0;border-top:1px solid #F0F0F3;margin-top:{10 if i==0 else 0}px;font-size:14px">{checkbox(d, "")}<span style="{"color:"+MUT+";text-decoration:line-through" if d else ""}">{t}</span>{"" if d else f"<span style=\"margin-left:auto;color:{LINK};text-decoration:underline;text-underline-offset:.15em;text-decoration-thickness:1px;font-weight:500;font-size:13px\">Почати ›</span>"}</div>' for i, (t, d) in enumerate([("Створити простір", True), ("Додати рахунок", True), ("Налаштувати бюджет", False), ("Запросити учасника", False)])) + '</div>' + lab("Список налаштування CMP-15"))
    body = (sect("Суми", "CMP-07 · DS-04 · DS-18", card(amounts)) + sect("Зміна", "CMP-08", card(deltas), "Трикутник ▲ чи ▼, без «+»; колір за змістом і щаблем 10 %.")
            + sect("Бейджі", "CMP-18 · DS-07", card(badges), "Крапка і слово, ніколи лише колір.")
            + asset_badges()
            + sect("Люди, іконки, заглушки", "CMP-30 · 33 · 34", card(ids))
            + sect("Плитки показників", "CMP-70", kpis)
            + sect("Прогрес", "CMP-09 · 52 · 74 · DS-07", card(progress + '<div style="height:24px"></div>' + limits + '<div style="height:20px"></div>' + alloc))
            + sect("Рядки", "CMP-27 · 28 · 55", lists)
            + sect("Таблиця", "CMP-26 · 32 · 60 · 73 · 77", table)
            + two(sect("Групи", "CMP-66 · 76", disc), sect("Дерево", "CMP-17", tree))
            + two(sect("Хронологія", "CMP-31", timeline), sect("Кроки і список налаштування", "CMP-14 · 15", card(steps) + '<div style="height:16px"></div>' + check))
            + sect("Картки-сутності", "CMP-56 · 57 · 67 · 78", cards))
    return board("Дані · v2", "Суми, зміни, бейджі, прогрес, рядки, таблиця, групи й картки-сутності — у кольорах екранів.", body)

# ================================================================ DS14 · Стани і вікна
def ds14():
    def banner_msg(kind, title, text, act):
        c = {"info": (FOCUS, "#EAF0F7", "info"), "warn": ("#8A4E06", "#FDF3E4", "alert"), "err": ("#9A2F2F", "#FBECEC", "alert"), "ok": ("#1F6B45", "#EAF6EF", "check")}[kind]
        return (f'<div style="display:flex;gap:12px;align-items:flex-start;padding:14px 12px 14px 16px;border-radius:14px;background:{c[1]}"><span style="color:{c[0]};align-self:center;display:inline-flex;width:20px;height:20px;align-items:center;justify-content:center;flex:0 0 20px">{ic(c[2],18,2)}</span>'
                f'<div style="flex:1;font-size:14px"><b style="font-weight:600">{title}</b><div style="color:#3B4048;margin-top:2px">{text}</div></div>'
                f'<div style="display:flex;align-items:center;gap:4px;align-self:center;flex:0 0 auto">{B(act, "#fff", INK, f"border:1px solid {BC}", h=32, fs=13) if act else ""}'
                f'<span style="width:32px;height:32px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;color:{MUT};{"" if kind!="err" else "visibility:hidden"}" aria-label="Закрити">{ic("x",16)}</span></div></div>')
    banners = ('<div style="display:grid;gap:10px">' + banner_msg("info", "Курси оновлено", "Суми в USD перераховано за курсом НБУ на 17 груд. 2026 р.", "")
               + banner_msg("warn", "Поліс авто спливає 28 груд. 2026 р.", "Додайте новий поліс, щоб авто лишалося застрахованим.", "Додати поліс")
               + banner_msg("err", "Не вдалося синхронізувати Monobank", "Банк не відповідає з 14:20. Дані на 12:05.", "Спробувати ще")
               + banner_msg("ok", "Імпорт завершено", "Додано 412 транзакцій, 18 пропущено як дублікати.", "Переглянути") + '</div>')
    def toast(icn, c, t, act=""):
        return f'<div style="display:flex;align-items:center;gap:12px;width:400px;padding:12px 14px 12px 16px;border-radius:14px;background:{INK};color:#fff;box-shadow:{SH2};font-size:14px"><span style="color:{c}">{ic(icn,18,2.2)}</span><span style="flex:1">{t}</span>{f"<span style=\"color:#AFC4E8;font-weight:500\">{act}</span>" if act else ""}{ic("x",15)}</div>'
    toasts = ('<div style="display:grid;gap:10px">' + toast("check", "#5FD39A", "Транзакцію збережено") + toast("trash", "#fff", "Актив видалено", "Повернути") + toast("alert", "#FF8E8E", "Не збережено: немає з’єднання", "Повторити") + '</div>' + lab("Тост CMP-20 · знизу по центру, 5 с, не більше двох · elev-2"))
    tip = (f'<div style="display:flex;gap:40px;align-items:flex-start;padding:8px 0"><div style="position:relative;padding-top:58px"><span class="num" style="font-size:20px;font-weight:500;border-bottom:1px dashed {MUT}">412,4 тис.{NB}€</span>'
           f'<div style="position:absolute;top:0;left:-8px;background:{INK};color:#fff;font-size:13px;padding:8px 10px;border-radius:8px;white-space:nowrap">412{NB}380,00{NB}€<span style="position:absolute;left:24px;bottom:-5px;width:10px;height:10px;background:{INK};transform:rotate(45deg)"></span></div></div>'
           f'<div style="position:relative;padding-top:74px">{PRI("Зберегти", "opacity:.35")}<div style="position:absolute;top:0;left:0;background:{INK};color:#fff;font-size:13px;padding:8px 10px;border-radius:8px;width:220px;line-height:1.4">Заповніть суму, щоб зберегти<span style="position:absolute;left:30px;bottom:-5px;width:10px;height:10px;background:{INK};transform:rotate(45deg)"></span></div></div></div>' + lab("Підказка CMP-25 · ink, r 8, 13 px; на наведення і фокус, Esc закриває; причина заблокованої кнопки — тут"))
    dialog = (f'<div style="position:relative;height:420px;border-radius:20px;overflow:hidden;background:#FAFAFA">'
              f'<div style="position:absolute;inset:0;padding:24px;display:grid;grid-template-columns:repeat(3,1fr);gap:14px;filter:blur(2px)">{"".join("<div class=c style=height:150px></div>" for _ in range(6))}</div>'
              f'<div style="position:absolute;inset:0;background:rgba(21,24,28,.40)"></div>'
              f'<div style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:440px;background:#fff;border-radius:20px;box-shadow:0 24px 64px rgba(20,24,30,.22);padding:24px">'
              f'<div style="display:flex;justify-content:space-between;align-items:flex-start"><h3 style="margin:0;font-size:20px;font-weight:600">Видалити «Будинок у Ворзелі»?</h3>{iconbtn("x", border=False, size=32, bg="transparent")}</div>'
              f'<p style="font-size:14px;color:#3B4048;margin:10px 0 0;line-height:1.5">Разом з ним зникнуть 3 документи й історія вартості. Ви зможете відновити актив протягом 30 днів у «Кошику».</p>'
              f'<div style="display:flex;justify-content:flex-end;gap:10px;margin-top:22px">{SEC("Скасувати")}{DNG("Видалити")}</div></div></div>' + lab("Діалог CMP-21 · 440–560, r 20, elev-3; затемнення ink 40 % і розмиття; фокус усередині, Esc закриває"))
    sheet = (f'<div style="position:relative;height:420px;border-radius:20px;overflow:hidden;background:#FAFAFA"><div style="position:absolute;inset:0;background:rgba(21,24,28,.40)"></div>'
             f'<div style="position:absolute;right:0;top:0;bottom:0;width:62%;background:#fff;box-shadow:0 24px 64px rgba(20,24,30,.22);padding:22px;display:flex;flex-direction:column">'
             f'<div style="display:flex;justify-content:space-between;align-items:center"><h3 style="margin:0;font-size:18px;font-weight:600">Нова витрата</h3>{iconbtn("x", border=False, size=32, bg="transparent")}</div>'
             f'<div style="display:grid;gap:14px;margin-top:18px">{field("Сума", "42,00", "focus", suffix="€")}{field("Категорія", "Продукти", suffix=ic("down",16,2))}{field("Дата", "17 груд. 2026 р.", suffix=ic("cal",16))}</div>'
             f'<div style="margin-top:auto;display:flex;gap:10px;justify-content:flex-end;padding-top:14px;border-top:1px solid {LINE}">{SEC("Скасувати")}{PRI("Зберегти")}</div></div></div>' + lab("Бічна панель для форм · 420–480, на вузькій ширині — нижній аркуш"))
    sk = lambda w, h=12, r=6: f'<div style="width:{w};height:{h}px;border-radius:{r}px;background:linear-gradient(90deg,#EEEFF2 0%,#F6F7F9 50%,#EEEFF2 100%)"></div>'
    skeleton = (f'<div class="c" style="padding:22px 24px"><div style="display:grid;gap:10px">{sk("90px", 10)}{sk("220px", 40, 10)}{sk("160px")}</div><div style="display:flex;gap:24px;margin-top:22px">{"".join("<div style=flex:1;display:grid;gap:8px>" + sk("60%", 10) + sk("80%", 18) + "</div>" for _ in range(4))}</div></div>'
                + '<div class="c" style="overflow:hidden;margin-top:12px">' + "".join(f'<div style="display:flex;gap:14px;align-items:center;padding:14px 20px;border-top:{"0" if i==0 else "1px solid #F0F0F3"}">{sk("44px", 44, 14)}<div style="flex:1;display:grid;gap:8px">{sk("40%")}{sk("25%", 10)}</div>{sk("70px", 14)}</div>' for i in range(3)) + '</div>'
                + lab("Скелетон CMP-22 · форма як у вмісту, повільне світіння 1,6 с; без нього — лише при очікуванні понад 300 мс"))
    empty = (f'<div class="c" style="padding:36px;text-align:center"><div style="width:120px;height:84px;margin:0 auto;border-radius:16px;background:{ACC_BG};position:relative;overflow:hidden"><span style="position:absolute;left:14px;top:16px;width:52px;height:52px;border-radius:12px;background:#fff;color:{ACC};display:flex;align-items:center;justify-content:center">{ic("goal",24)}</span><span style="position:absolute;right:14px;top:24px;width:36px;height:8px;border-radius:4px;background:#fff"></span><span style="position:absolute;right:14px;top:40px;width:26px;height:8px;border-radius:4px;background:#fff"></span></div>'
             f'<h3 style="margin:18px 0 0;font-size:18px;font-weight:600">Ще немає цілей</h3><p style="font-size:14px;color:{MUT};margin:6px auto 0;max-width:320px;line-height:1.5">Поставте ціль — відпустку, авто чи подушку безпеки — і Willowsum покаже, скільки відкладати щомісяця.</p>'
             f'<div style="display:flex;gap:10px;justify-content:center;margin-top:18px">{PRI("Створити ціль", icon="plus")}{SEC("Як це працює")}</div></div>' + lab("Порожній стан CMP-23 · ілюстрація з примітивів у brand-tint, одна дія"))
    error = (f'<div class="c" style="padding:36px;text-align:center"><div style="width:56px;height:56px;margin:0 auto;border-radius:16px;background:#FBECEC;color:{LOSS};display:flex;align-items:center;justify-content:center">{ic("alert",26)}</div>'
             f'<h3 style="margin:18px 0 0;font-size:18px;font-weight:600">Не вдалося завантажити транзакції</h3><p style="font-size:14px;color:{MUT};margin:6px auto 0;max-width:340px;line-height:1.5">Сервер не відповів. Ваші дані в безпеці — спробуйте ще раз за хвилину.</p>'
             f'<div style="display:flex;gap:10px;justify-content:center;margin-top:18px">{SEC("Спробувати ще", icon="refresh")}{QUI("Написати в підтримку")}</div><div style="font-size:12px;color:{MUT};margin-top:14px">Код помилки 503 · 17 груд. 2026 р., 14:22</div></div>' + lab("Стан помилки CMP-24 · що сталося, що робити, код"))
    notif = (f'<div class="c" style="overflow:hidden;width:440px">' + "".join(
                f'<div style="display:grid;grid-template-columns:40px 1fr 10px;gap:12px;padding:14px 18px;border-top:{"0" if i==0 else "1px solid #F0F0F3"};{"background:#F7F9FC" if u else ""}">{tile(icn, c, t, 40, 12, 18)}<div><div style="font-size:14px;{"font-weight:600" if u else ""}">{h}</div><div style="font-size:13px;color:{MUT}">{s}</div><div style="font-size:12px;color:{MUT};margin-top:4px">{d}</div></div>{"<span style=\"width:8px;height:8px;border-radius:50%;background:" + FOCUS + ";margin-top:6px\"></span>" if u else ""}</div>'
                for i, (icn, c, t, h, s, d, u) in enumerate([("shield", "#8A4E06", "#FDF3E4", "Поліс авто спливає за 11 днів", "Škoda Octavia · до 28 груд. 2026 р.", "сьогодні, 09:00", True), ("cup", LOSS, "#FBECEC", "Кафе і ресторани понад ліміт", f"{eur(284)} з {eur(250)}", "вчора, 21:14", True), ("users", ACC, ACC_BG, "Олена додала транзакцію", f"Сільпо · {eur(-42)}", "12 груд. 2026 р.", False)])) + '</div>' + lab("Сповіщення CMP-29 · нове — тло і крапка link"))
    # owner 2026-12-17: dots and symbol on one centre line; value row and bar row share the same rows
    def dots(n, d=7, gap=5): return '<span style="display:inline-flex;gap:%dpx">' % gap + "".join(f'<span style="width:{d}px;height:{d}px;border-radius:50%;background:{INK}"></span>' for _ in range(n)) + '</span>'
    hidden = (f'<div class="c" style="padding:22px 24px;display:grid;grid-template-columns:auto 1fr;grid-template-rows:auto 48px auto;column-gap:48px;row-gap:6px;align-items:center">'
              f'<div class="k">Чистий капітал</div><div class="k">Бюджет грудня</div>'
              f'<div style="display:flex;align-items:center;gap:14px">{dots(3)}{dots(3)}<span style="font-size:22px;font-weight:300;line-height:1">€</span></div>'
              f'<div>{bar(*SPEND_USED, 8, "#EEEFF2")}</div>'
              f'<div style="font-size:13px;color:{MUT};display:flex;align-items:center;gap:6px">{ic("eyeoff",14)} суми приховано</div>'
              f'<div style="font-size:12.5px;color:{MUT}">••• з ••• · 83 %</div></div>' + lab("«Приховати суми» DS-18 · крапки замість цифр; відсотки, смуги й графіки без осей лишаються"))
    body = (sect("Банери повідомлень", "CMP-19", card(banners), "Тло тону стану, іконка і текст словами; одна дія; закривається, якщо не помилка.")
            + two(sect("Тости", "CMP-20", card(toasts)), sect("Підказки", "CMP-25", card(tip)))
            + two(sect("Діалог", "CMP-21", dialog), sect("Бічна панель", "CMP-21 · DS-10", sheet))
            + two(sect("Скелетон", "CMP-22", skeleton), sect("Сповіщення", "CMP-29", notif))
            + two(sect("Порожній стан", "CMP-23", empty), sect("Помилка", "CMP-24", error))
            + sect("Приховані суми", "DS-18", hidden))
    return board("Стани і вікна · v2", "Повідомлення, тости, підказки, діалоги, завантаження, порожні стани й помилки.", body)

# ================================================================ DS15 · Графіки
def ds15():
    big = (f'<div class="c" style="padding:22px 24px"><div style="display:flex;justify-content:space-between;align-items:baseline"><span class="k">Чистий капітал · груд. 2025 р. — груд. 2026 р.</span>{segmented(["3 міс.", "Рік", "5 років", "Усе"], 1)}</div>'
           f'<div style="margin-top:16px">' + line_chart(HIST, LABELS_Y, 1110, 260, BLUE, True, n_ticks=5, axis_w=64, points=True, comp=PREV, area_op=AREA,
                tip=(8, "серп. 2026 р.", [("Чистий капітал", eur(398700), None), ("Торік", eur(368400), None), ("Більше, ніж торік", eur(30300), GAIN)]), aria="Чистий капітал по місяцях") + '</div>'
           + legend([("2026 р.", eur(412380), BLUE, 2.5, False), ("2025 р.", eur(371200), "#A9AFB8", 1.5, True)]) + '</div>')
    # forecast
    act = [3170, 3260, 3320, 3410, 3480, 3560, 3610]; fc = [3610, 3690, 3760, 3840, 3900, 3980]
    W, H = 520, 170; n = len(act) + len(fc) - 1; lo, hi = 3000, 4100
    X = lambda i: 8 + i / (n - 1) * (W - 70); Y = lambda v: 8 + (hi - v) / (hi - lo) * (H - 30)
    pa = " ".join(f"{X(i):.1f},{Y(v):.1f}" for i, v in enumerate(act)); pf = " ".join(f"{X(i+len(act)-1):.1f},{Y(v):.1f}" for i, v in enumerate(fc))
    band = f'{X(len(act)-1):.1f},{Y(3610):.1f} ' + " ".join(f"{X(i+len(act)-1):.1f},{Y(v + i*28):.1f}" for i, v in enumerate(fc)) + " " + " ".join(f"{X(i+len(act)-1):.1f},{Y(v - i*28):.1f}" for i, v in reversed(list(enumerate(fc))))
    grid = "".join(f'<line x1="0" x2="{W-62}" y1="{Y(t):.1f}" y2="{Y(t):.1f}" stroke="{LINE}"/><text x="{W}" y="{Y(t)+4:.1f}" font-size="12" fill="{MUT}" text-anchor="end">{abbr(t)}</text>' for t in (3200, 3600, 4000))
    xl = "".join(f'<text x="{X(i):.1f}" y="{H-4}" font-size="12" fill="{MUT}" text-anchor="{"start" if i==0 else "middle"}">{t}</text>' for i, t in [(0, "лип."), (3, "жовт."), (6, "січ."), (9, "квіт."), (12, "лип.")])
    forecast = (f'<div class="c" style="padding:22px 24px"><span class="k">Подушка безпеки · прогноз</span><svg viewBox="0 0 {W} {H}" width="100%" style="display:block;margin-top:14px" role="img" aria-label="Фактичні дані й прогноз">{grid}{xl}'
                f'<polygon points="{band}" fill="{BLUE}" opacity=".10"/><polyline points="{pa}" fill="none" stroke="{BLUE}" stroke-width="2.5" stroke-linejoin="round"/><polyline points="{pf}" fill="none" stroke="{BLUE}" stroke-width="2" stroke-dasharray="6 5"/>'
                f'<line x1="{X(6):.1f}" x2="{X(6):.1f}" y1="4" y2="{H-22}" stroke="{INK}" stroke-opacity=".35"/><text x="{X(6)+6:.1f}" y="16" font-size="12" fill="{INK}" font-weight="500">Сьогодні</text><circle cx="{X(6):.1f}" cy="{Y(3610):.1f}" r="5" fill="{BLUE}" stroke="#fff" stroke-width="2"/></svg>'
                + legend([("факт", eur(3610), BLUE, 2.5, False), ("прогноз на лип. 2027 р.", eur(3980), BLUE, 2, True)]) + f'<div style="font-size:12.5px;color:{MUT};margin-top:6px">тло навколо пунктиру — діапазон прогнозу</div></div>')
    # bars: budget vs plan by category
    cats = [("Дім", 1180, 1300), ("Продукти", 612, 800), ("Діти", 310, 400), ("Кафе", 284, 250), ("Транспорт", 96, 150), ("Розваги", 92, 150)]
    BW, BH = 520, 190; mx = 1400; bw = 40; gap = (BW - 70 - bw * len(cats)) / (len(cats) - 1)
    Yb = lambda v: 10 + (mx - v) / mx * (BH - 40)
    rects = ""
    for i, (nme, s, l) in enumerate(cats):
        x = i * (bw + gap); c = usage_color(min(100, s / l * 100)) if s <= l else OVER[over_level(s - l) - 1]
        rects += (f'<rect x="{x:.1f}" y="{Yb(s):.1f}" width="{bw}" height="{BH-30-Yb(s):.1f}" rx="4" fill="{c}"/>'
                  f'<line x1="{x-4:.1f}" x2="{x+bw+4:.1f}" y1="{Yb(l):.1f}" y2="{Yb(l):.1f}" stroke="{REF}" stroke-width="2" stroke-dasharray="4 3"/>'
                  f'<text x="{x+bw/2:.1f}" y="{min(Yb(s),Yb(l))-7:.1f}" font-size="11.5" fill="{INK}" text-anchor="middle" font-weight="500">{f'{s:,}'.replace(',', NB)}</text><text x="{x+bw/2:.1f}" y="{BH-12}" font-size="12" fill="{MUT}" text-anchor="middle">{nme}</text>')
    grid_b = "".join(f'<line x1="0" x2="{BW-62}" y1="{Yb(t):.1f}" y2="{Yb(t):.1f}" stroke="{LINE}"/><text x="{BW}" y="{Yb(t)+4:.1f}" font-size="12" fill="{MUT}" text-anchor="end">{abbr(t) if t>=1000 else t}</text>' for t in (0, 500, 1000))
    bars = (f'<div class="c" style="padding:22px 24px"><span class="k">Витрати проти лімітів · грудень</span><svg viewBox="0 0 {BW} {BH}" width="100%" style="display:block;margin-top:14px" role="img" aria-label="Витрати за категоріями проти лімітів">{grid_b}{rects}</svg>'
            + legend([("витрачено · колір зі шкали ліміту", "", "#7CC242", 8, False), ("ліміт", "", REF, 2, True)]) + '</div>')
    # donut
    tot = sum(v for _, v, _ in ALLOC); R, r0 = 70, 48; a0 = -math.pi / 2; segs = ""
    for nme, v, _ in ALLOC:
        a1 = a0 + v / tot * 2 * math.pi - .025
        large = 1 if a1 - a0 > math.pi else 0
        p = lambda a, rr: f"{90 + rr*math.cos(a):.2f},{90 + rr*math.sin(a):.2f}"
        segs += f'<path d="M{p(a0,R)} A{R},{R} 0 {large} 1 {p(a1,R)} L{p(a1,r0)} A{r0},{r0} 0 {large} 0 {p(a0,r0)} Z" fill="{PAL[nme]}"/>'
        a0 = a1 + .025
    donut = (f'<div class="c" style="padding:22px 24px;display:flex;gap:22px;align-items:center"><svg viewBox="0 0 180 180" width="170" role="img" aria-label="Склад активів">{segs}<text x="90" y="86" text-anchor="middle" font-size="12" fill="{MUT}">активи</text><text x="90" y="106" text-anchor="middle" font-size="17" font-weight="500" fill="{INK}">498,9 тис.</text></svg>'
             f'<div style="flex:1;display:grid;gap:7px">{"".join(f"<div style=\"display:flex;align-items:center;gap:8px;font-size:13.5px\"><span style=\"width:9px;height:9px;border-radius:3px;background:{PAL[n]}\"></span>{n}<span class=num style=\"margin-left:auto;color:{MUT}\">{pct(v,tot)} %</span></div>" for n,v,_ in ALLOC)}</div></div>')
    # treemap
    tm = (f'<div class="c" style="padding:22px 24px"><span class="k">Мозаїка часток</span><div style="display:grid;grid-template-columns:62fr 38fr;grid-template-rows:1fr 1fr;gap:2px;height:170px;margin-top:14px">'
          f'<div style="grid-row:1 / 3;background:{PAL["Нерухомість"]};border-radius:4px;color:#fff;padding:8px 10px;font-size:13px"><b>Нерухомість</b><br>62 %</div>'
          f'<div style="background:{PAL["Інвестиції"]};border-radius:4px;color:#fff;padding:8px 10px;font-size:13px"><b>Інвестиції</b><br>19 %</div>'
          f'<div style="display:grid;grid-template-columns:44fr 28fr 28fr;gap:2px"><div style="background:{PAL["Гроші"]};border-radius:4px;color:#fff;padding:6px 8px;font-size:12px">Гроші 8 %</div><div style="background:{PAL["Авто"]};border-radius:4px"></div><div style="display:grid;gap:2px"><div style="background:{PAL["Колекції"]};border-radius:4px"></div><div style="background:{PAL["Крипто"]};border-radius:4px"></div></div></div></div></div>')
    ring = lambda p, lbl, col: (f'<div style="text-align:center"><svg viewBox="0 0 80 80" width="88"><circle cx="40" cy="40" r="32" fill="none" stroke="{S3}" stroke-width="8"/><circle cx="40" cy="40" r="32" fill="none" stroke="{col}" stroke-width="8" stroke-linecap="round" stroke-dasharray="{p/100*201:.1f} 201" transform="rotate(-90 40 40)"/>'
                                f'<text x="40" y="45" text-anchor="middle" font-size="15" font-weight="500" fill="{INK}">{p} %</text></svg><div style="font-size:12.5px;color:{MUT};margin-top:4px">{lbl}</div></div>')
    rings = f'<div class="c" style="padding:22px 24px"><span class="k">Кільце прогресу</span><div style="display:flex;justify-content:space-around;margin-top:14px">{ring(62, "Карпати", goal_color(62))}{ring(40, "Ноутбук", goal_color(40))}{ring(100, "Подушка", goal_color(100))}</div></div>'
    # sparkline + small multiples
    sp = lambda vals, col: line_chart(vals, [""] * len(vals), 140, 40, col, True, n_ticks=2, axis_w=0, points=False, area_op=.14, aria="тренд").replace('font-size="12" fill="#6E7480" text-anchor="end"', 'font-size="0"')
    sparks = (f'<div class="c" style="padding:22px 24px"><span class="k">Спарклайни · малі множини</span><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-top:14px">'
              + "".join(f'<div><div style="font-size:13px;color:{MUT}">{n}</div><div class="num" style="font-size:17px;font-weight:500">{eur(v)}</div><div style="margin-top:4px">{sp(vals, BLUE)}</div></div>' for n, v, vals in [("Нерухомість", 310000, [280, 284, 290, 292, 297, 301, 305, 310]), ("Інвестиції", 96400, [80, 84, 82, 88, 91, 89, 94, 96]), ("Гроші", 41800, [38, 40, 39, 43, 41, 44, 40, 42])])
              + '</div></div>')
    # waterfall
    wf = [("1 груд.", 409240, 0, "base"), ("Дохід", 6440, 1, "up"), ("Витрати", -3170, 1, "down"), ("Переоцінка", 1230, 1, "up"), ("Курс", -1360, 1, "down"), ("17 груд.", 412380, 0, "base")]
    WW, WH = 520, 180; lo2, hi2 = 404000, 417000; Yw = lambda v: 10 + (hi2 - v) / (hi2 - lo2) * (WH - 40); bw2 = 52; g2 = (WW - 40 - bw2 * 6) / 5; run = 0; wr = ""
    for i, (nme, v, rel, k) in enumerate(wf):
        x = 14 + i * (bw2 + g2)
        if k == "base": y0, y1, c = lo2, v, ACC; run = v
        else: y0, y1 = run, run + v; c = GAIN_S if v > 0 else LOSS_S; run = y1
        top, bot = max(y0, y1), min(y0, y1)
        wr += f'<rect x="{x:.1f}" y="{Yw(top):.1f}" width="{bw2}" height="{max(Yw(bot)-Yw(top),2):.1f}" rx="{min(2,(Yw(bot)-Yw(top))/2):.1f}" fill="{c}"/><text x="{x+bw2/2:.1f}" y="{WH-12}" font-size="12" fill="{MUT}" text-anchor="middle">{nme}</text>'
        wr += f'<text x="{x+bw2/2:.1f}" y="{Yw(top)-6:.1f}" font-size="11.5" fill="{INK}" text-anchor="middle" font-weight="500">{abbr(v) if k=="base" else (("+" if v>0 else "−") + abbr(abs(v)))}</text>'
    waterfall = f'<div class="c" style="padding:22px 24px"><span class="k">Що змінило капітал · каскад</span><svg viewBox="0 0 {WW} {WH}" width="100%" style="display:block;margin-top:14px" role="img" aria-label="Каскад змін капіталу">{wr}</svg></div>'
    # heatmap
    hm_vals = [[3, 1, 0, 2, 4, 6, 2], [1, 2, 3, 1, 5, 7, 3], [2, 0, 1, 3, 4, 8, 1], [1, 3, 2, 2, 6, 5, 2]]
    shades = ["#F1F3FA", "#DCE2F5", "#C2CCEE", "#A3B2E6", "#8598DD", "#6A80D6", BLUE, "#4459B0", "#34468F"]
    heat = (f'<div class="c" style="padding:22px 24px"><span class="k">Теплова карта · витрати за днями тижня</span><div style="display:grid;grid-template-columns:40px repeat(7,1fr);gap:2px;margin-top:14px;font-size:12px;color:{MUT};align-items:center"><span></span>'
            + "".join(f'<span style="text-align:center">{d}</span>' for d in ["пн", "вт", "ср", "чт", "пт", "сб", "нд"])
            + "".join(f'<span>{w}</span>' + "".join(f'<span style="height:26px;border-radius:3px;background:{shades[v]}"></span>' for v in row) for w, row in zip(["1 тиж.", "2 тиж.", "3 тиж.", "4 тиж."], hm_vals)) + '</div></div>')
    rules = [("Лінія", "chart-cat-1 2,5 px; заливка під нею 18 % → 2 %; точки — справжні кола; остання — маркер 5,5 з білою обвідкою"),
             ("Осі", "шкала праворуч, скорочення «тис.»; сітка 1 px line на рівнях шкали; підписи часу під своїми точками"),
             ("Опорні", "план, ліміт, ціль — chart-reference пунктир 4 / 4 з підписом; минулий період — сірий пунктир"),
             ("Прогноз", "пунктир після вертикалі «Сьогодні»; діапазон — тло лінії 10 %"),
             ("Легенда", "для 1–3 серій — назва і останнє значення; стиль лінії в легенді такий самий, як на графіку"),
             ("Доступність", "кожен графік має опис і таблицю-альтернативу; колір ніколи не єдина ознака (DS-19)")]
    rr = "".join(f'<div style="display:grid;grid-template-columns:110px 1fr;gap:12px;padding:9px 0;border-top:{"0" if i==0 else "1px solid #F0F0F3"};font-size:14px"><b>{a}</b><span style="color:#3B4048">{b}</span></div>' for i, (a, b) in enumerate(rules))
    body = (sect("Лінійний графік · В1", "CMP-42 · DS-16", big) + sect("Правила", "DS-15 · 16 · 17 · 19", card(rr))
            + two(sect("Прогноз", "DS-17 · CMP-46", forecast), sect("Стовпчики проти плану", "CMP-47 · CHT-02", bars))
            + two(sect("Склад", "CMP-48 · CHT-03", donut), sect("Мозаїка", "CMP-45", tm))
            + two(sect("Кільце цілі", "CMP-49", rings), sect("Спарклайни", "CMP-43 · 44", sparks))
            + two(sect("Каскад", "CMP-50", waterfall), sect("Теплова карта", "CMP-51", heat)))
    return board("Графіки · v2", "Усі типи графіків одною мовою: синя лінія з легкою заливкою, сітка й шкала праворуч, опорні лінії пунктиром. Кольори категорій і шкал — з DS-07.", body)

# ================================================================ DS16 · Шапка (owner 2026-12-17: «приділити більше уваги і деталей»)
MARK_SVG = ('<svg width="26" height="26" viewBox="0 0 64 64" aria-hidden="true"><path d="M8 56 V32 A24 24 0 0 1 32 8 H56 V32 A24 24 0 0 1 32 56 Z" fill="#0B2545"/>'
            '<path d="M8 56 V40 A16 16 0 0 1 24 24 H40 V40 A16 16 0 0 1 24 56 Z" fill="#1D4E89"/><path d="M8 56 V48 A8 8 0 0 1 16 40 H24 V48 A8 8 0 0 1 16 56 Z" fill="#E3A33B"/></svg>')
def h_logo(name=True):
    return (f'<span style="display:flex;align-items:center;gap:10px">{MARK_SVG}'
            + (f'<span style="font-family:\'Inter Tight\',\'Onest\',sans-serif;font-weight:600;font-size:20px;letter-spacing:-.02em;color:{INK}">Willowsum</span>' if name else "") + '</span>')
def h_btn(icon, state="", badge="", extra=""):
    bg, brd, col = "#fff", LINE, INK
    if state == "hover": bg = S3
    if state == "on": bg = ACC_BG; brd = ACC_BG; col = ACC
    if state == "focus": extra += FR
    b = ""
    if badge == "dot": b = f'<span style="position:absolute;top:8px;right:9px;width:8px;height:8px;border-radius:50%;background:#E5484D;border:2px solid #fff"></span>'
    elif badge: b = f'<span class="num" style="position:absolute;top:-6px;right:-6px;min-width:20px;height:20px;padding:0 5px;box-sizing:border-box;border-radius:10px;background:#E5484D;color:#fff;font-size:11.5px;font-weight:600;display:flex;align-items:center;justify-content:center;border:2px solid #fff">{badge}</span>'
    return f'<span style="position:relative;display:inline-flex"><span style="width:40px;height:40px;border-radius:12px;border:1px solid {brd};background:{bg};color:{col};display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;{extra}">{ic(icon,18)}</span>{b}</span>'
def h_item(t, state=""):
    col, fw, bar = MUT, 400, ""
    if state in ("active", "active-focus"): col, fw, bar = INK, 600, f'<span style="position:absolute;left:0;right:0;bottom:-1px;height:2px;border-radius:2px;background:{INK}"></span>'
    if state == "hover": col, bar = INK, f'<span style="position:absolute;left:0;right:0;bottom:-1px;height:2px;border-radius:2px;background:{BC}"></span>'
    ring = f"outline:3px solid {FOCUS};outline-offset:2px;border-radius:6px;" if state.endswith("focus") else ""
    return f'<span style="position:relative;display:inline-flex;align-items:center;height:68px;padding:0 2px;font-size:15px;font-weight:{fw};color:{col}"><span style="{ring}padding:2px 4px">{t}</span>{bar}</span>'
def h_search(expanded=False):
    if not expanded: return h_btn("search")
    return (f'<span style="display:inline-flex;align-items:center;gap:8px;width:300px;height:40px;padding:0 10px 0 12px;box-sizing:border-box;border-radius:12px;border:1px solid {INK};background:#fff;{FR}">'
            f'<span style="color:{MUT};display:inline-flex">{ic("search",16)}</span><span style="flex:1;font-size:14px;color:{MUT}">Пошук і команди</span>'
            f'<span style="font-size:11.5px;color:{MUT};border:1px solid {LINE};border-radius:6px;padding:1px 6px">/</span></span>')
def h_add(state="", icon_only=False):
    bg = {"": ACC, "hover": "#163A63", "pressed": "#06182E"}[state]
    if icon_only: return f'<span style="width:40px;height:40px;border-radius:12px;background:{bg};color:{ON_BR};display:inline-flex;align-items:center;justify-content:center">{ic("plus",18,2.2)}</span>'
    return f'<span style="display:inline-flex;align-items:center;gap:8px;height:40px;padding:0 16px;border-radius:12px;background:{bg};color:{ON_BR};font-size:14px;font-weight:500;white-space:nowrap">{ic("plus",16,2.2)}Додати</span>'
def h_space(state="", compact=False):
    bg = S3 if state in ("hover", "open") else "transparent"
    av = f'<span style="width:32px;height:32px;border-radius:10px;background:#E6ECF4;color:{ACC};font-size:13px;font-weight:600;display:inline-flex;align-items:center;justify-content:center">Д</span>'
    if compact: return f'<span style="display:inline-flex;align-items:center;gap:4px;padding:4px;border-radius:12px;background:{bg}">{av}<span style="color:{MUT};display:inline-flex">{chev("down",16,2)}</span></span>'
    return (f'<span style="display:inline-flex;align-items:center;gap:10px;height:40px;padding:0 8px 0 4px;border-radius:12px;background:{bg}">{av}'
            f'<span style="line-height:1.2;text-align:left;white-space:nowrap"><span style="display:block;font-size:14px;font-weight:600;color:{INK}">Дім</span><span style="font-size:12px;color:{MUT}">Валентин · власник</span></span>'
            f'<span style="color:{MUT};display:inline-flex;{"transform:rotate(180deg);" if state=="open" else ""}">{chev("down",16,2)}</span></span>')
NAV = ["Головна", "Гроші", "Активи", "Планування", "Ще"]
def h_bar(active="Головна", width="100%", mode="full", pins=False, shadow=False):
    pin = lambda n: (f'<span style="position:absolute;z-index:3;top:-12px;left:50%;transform:translateX(-50%);width:18px;height:18px;border-radius:50%;background:#E3A33B;color:{INK};font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center">{n}</span>') if pins else ""
    wrap = lambda n, html: f'<span style="position:relative;display:inline-flex;align-items:center">{pin(n)}{html}</span>'
    nav = "".join(h_item(t, "active" if t == active else "") for t in NAV)
    if mode == "full":
        right = (wrap(3, h_search()) + wrap(4, h_btn("eye")) + wrap(5, h_btn("bell", badge="3")) + wrap(6, h_add())
                 + f'<span style="width:1px;height:28px;background:{LINE};margin:0 2px"></span>' + wrap(7, h_space()))
        left = wrap(1, h_logo()) + f'<nav style="position:relative;display:flex;gap:26px;height:68px;align-items:center">{pin(2)}{nav}</nav>'
    else:  # 1024–1279
        right = h_btn("search") + h_btn("eye") + h_btn("bell", badge="3") + h_add(icon_only=True) + h_space(compact=True)
        left = h_logo(False) + f'<nav style="display:flex;gap:22px;height:68px;align-items:center">{nav}</nav>'
    sh = f"box-shadow:0 1px 0 {LINE},0 6px 16px rgba(11,37,69,.08);" if shadow else f"border-bottom:1px solid {LINE};"
    return (f'<div style="width:{width};height:68px;box-sizing:border-box;display:flex;align-items:center;gap:{32 if mode=="full" else 24}px;padding:0 {32 if mode=="full" else 20}px;background:#fff;{sh}border-radius:14px 14px 0 0">'
            f'{left}<div style="margin-left:auto;display:flex;align-items:center;gap:8px">{right}</div></div>')
def h_sub(items, active, width="100%"):
    it = "".join(f'<span style="display:inline-flex;align-items:center;height:32px;padding:0 12px;border-radius:8px;font-size:14px;{"background:"+S3+";color:"+INK+";font-weight:600" if t==active else "color:"+MUT}">{t}</span>' for t in items)
    return f'<div style="width:{width};height:48px;box-sizing:border-box;display:flex;align-items:center;gap:4px;padding:0 26px;background:#fff;border-bottom:1px solid {LINE}">{it}</div>'

# ---- DS16 · Шапка · сповіщення (owner 2026-12-17: «так» — counter on the bell and the open panel, CMP-29)
def n_item(title, sub, when, unread=False, action="", done=False, expand=None):
    dot = f'<span style="width:8px;height:8px;border-radius:50%;background:{ACC};margin-top:6px;flex:none"></span>' if unread else '<span style="width:8px;flex:none"></span>'
    col = MUT if done else INK
    act = f'<div style="margin-top:10px"><span style="display:inline-flex;align-items:center;gap:4px;height:30px;padding:0 12px;border-radius:9px;background:{ACC_BG};color:{ACC};font-size:13px;font-weight:500">{action} ›</span></div>' if action and not done else ""
    dn = f'<div style="margin-top:8px;display:inline-flex;align-items:center;gap:5px;font-size:12.5px;color:#1F6B45">{ic("check",13,2.2)}Виконано</div>' if done else ""
    ex = ""
    if expand:
        ex = (f'<div style="margin-top:10px;border:1px solid {LINE};border-radius:10px;background:#fff">'
              + "".join(f'<div style="display:flex;justify-content:space-between;padding:7px 10px;font-size:12.5px;{"border-top:1px solid #F0F0F3" if i else ""}"><span>{a}</span><span class="num">{b}</span></div>' for i, (a, b) in enumerate(expand[0]))
              + f'<div style="padding:7px 10px;font-size:12.5px;color:{MUT};border-top:1px solid #F0F0F3">{expand[1]}</div></div>')
    chevb = f'<span style="color:{MUT};display:inline-flex;transform:rotate({180 if expand else 0}deg)">{chev("down",16,2)}</span>' if expand is not None else ""
    return (f'<div style="display:flex;gap:10px;padding:14px 16px;border-radius:12px;{"background:#F3F6FB;" if unread else ""}{"opacity:.72;" if done else ""}">{dot}<div style="flex:1;min-width:0">'
            f'<div style="display:flex;gap:8px;align-items:flex-start"><div style="flex:1;font-size:14px;line-height:1.4;font-weight:{600 if unread else 400};color:{col}">{title}</div>{chevb}</div>'
            f'<div style="font-size:12.5px;color:{MUT};margin-top:2px">{sub} · {when}</div>{ex}{act}{dn}</div></div>')
def n_panel(items, h=None):
    head = (f'<div style="display:flex;align-items:center;justify-content:space-between;padding:16px 16px 10px 20px"><b style="font-size:17px;font-weight:600">Сповіщення</b>'
            f'<span style="display:flex;align-items:center;gap:6px"><span style="font-size:13px;color:{LINK};text-decoration:underline;text-underline-offset:.15em">Позначити все прочитаним</span>'
            f'<span style="width:32px;height:32px;border-radius:10px;display:inline-flex;align-items:center;justify-content:center;color:{MUT}">{ic("x",16)}</span></span></div>')
    return (f'<div style="width:400px;{"height:"+str(h)+"px;" if h else ""}box-sizing:border-box;background:#fff;border-left:1px solid {LINE};box-shadow:-12px 0 32px rgba(11,37,69,.10);display:flex;flex-direction:column">{head}'
            f'<div style="padding:0 8px 12px;display:grid;gap:2px">{items}</div></div>')
def notif_section():
    items = (n_item("9 транзакцій чекають на розбір", "Monobank · імпорт", "10 хв тому", True, "Розібрати",
                    expand=([("Сільпо", "−84,30 €"), ("Uklon", "−12,40 €"), ("Netflix", "−15,99 €")], "і ще 6"))
             + n_item("Бюджет «Продукти» перевищено на 8 %", "Планування · Бюджет", "сьогодні, 09:12", True, "Відкрити бюджет")
             + n_item("Оцінка «Квартира на Подолі» застаріла", "Активи · оцінка 14 міс. тому", "вчора", True, "Оновити оцінку")
             + n_item("Ірина додала 3 документи до Сейфу", "Сейф", "15 груд.", False)
             + n_item("Поліс на Toyota RAV4 спливає за 14 днів", "Активи · страхування", "12 груд.", False, "Подовжити", done=True))
    page = (f'<div style="position:relative;height:800px;border:1px solid {LINE};border-radius:14px;overflow:hidden;background:#FBFBFA">'
            + h_bar().replace("border-radius:14px 14px 0 0", "border-radius:0")
            + f'<div style="padding:28px 32px;display:grid;gap:14px;opacity:.55"><div style="height:120px;border-radius:18px;background:#fff;border:1px solid {LINE}"></div>'
              f'<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:14px">{"".join(f"<div style=\"height:140px;border-radius:18px;background:#fff;border:1px solid {LINE}\"></div>" for _ in range(3))}</div></div>'
            + f'<div style="position:absolute;right:0;top:68px;bottom:0">{n_panel(items, 732)}</div></div>')
    empty = n_panel(f'<div style="padding:40px 20px 44px;text-align:center"><span style="width:48px;height:48px;border-radius:14px;background:{S3};color:{MUT};display:inline-flex;align-items:center;justify-content:center">{ic("bell",22)}</span>'
                    f'<div style="font-size:15px;font-weight:600;margin-top:12px">Нових сповіщень немає</div><div style="font-size:13px;color:{MUT};margin-top:4px;line-height:1.5">Тут з’являться розбір транзакцій,<br>бюджет, оцінки й документи.</div></div>')
    rules = (f'<div style="font-size:13.5px;color:#3B4048;line-height:1.6">'
             f'<b style="font-weight:600;color:{INK}">Відкриття</b><br>Дзвоник відкриває панель 400 праворуч під шапкою, поверх сторінки, без затемнення; сторінку видно й можна прокручувати. Закривають хрестик, Esc, повторний клік на дзвоник. На телефоні — окремий екран.<br><br>'
             f'<b style="font-weight:600;color:{INK}">Прочитано</b><br>Відкриття панелі нічого не позначає. Прочитаним стає сповіщення, на яке натиснули, або все — посиланням угорі. Лічильник на дзвонику рахує непрочитані: 1–9, далі «9+»; нуль — без лічильника.<br><br>'
             f'<b style="font-weight:600;color:{INK}">Вигляд</b><br>Непрочитане — тло brand-tint, крапка й напівжирний заголовок. Дія — тонова кнопка з дієсловом. «˅» розгортає подробиці. Виконане — блідне з «✓ Виконано». Інформаційне — без кнопки.</div>')
    return sect("Шапка · сповіщення", "UX-09 · CMP-29 · SCR-01", card(page + '<div style="height:24px"></div>' + f'<div style="display:grid;grid-template-columns:400px 1fr;gap:32px;align-items:start"><div style="border:1px solid {LINE};border-radius:14px;overflow:hidden">{empty}</div>{rules}</div>'),
                "Відкрита панель і порожній стан.")

def header_detail():
    anat = (f'<div style="border:1px solid {LINE};border-radius:14px;background:#FBFBFA;padding-top:14px;overflow:visible">{h_bar(pins=True)}'
            f'<div style="height:60px;background:#FBFBFA;border-radius:0 0 14px 14px;display:flex;align-items:center;padding:0 32px;font-size:13px;color:{MUT}">вміст сторінки · відступ 32 від шапки</div></div>')
    legend = [("1", "Знак і назва", "знак 26 + Willowsum, Inter Tight 600 / 20; веде на «Головну»"),
              ("2", "Розділи L1", "Головна · Гроші · Активи · Планування · Ще; 15 / 400 muted, активний — ink 600 і риска 2 по низу шапки; проміжок 26"),
              ("3", "Пошук", "кнопка 40; клавіша «/» або натискання — поле 300 «Пошук і команди», ширшає вліво, меню не зсуває"),
              ("4", "Приховати суми", "перемикач-око; увімкнено — тло brand-tint, іконка «око закрите», усі суми •••"),
              ("5", "Сповіщення", "дзвоник із лічильником непрочитаних (1–9, далі «9+»); відкриває панель праворуч 400"),
              ("6", "Додати", "єдина кнопка brand на екрані; меню створення, клавіші T і A"),
              ("7", "Простір і профіль", "аватар простору, назва, «ім'я · роль»; меню: профіль, простір, перемикач просторів, вихід")]
    leg = "".join(f'<div style="display:grid;grid-template-columns:22px 150px 1fr;gap:10px;align-items:baseline;padding:9px 0;border-top:{"0" if i==0 else "1px solid #F0F0F3"};font-size:13.5px">'
                  f'<span style="width:18px;height:18px;border-radius:50%;background:#E3A33B;color:{INK};font-size:11px;font-weight:700;display:inline-flex;align-items:center;justify-content:center">{n}</span><b style="font-weight:600">{a}</b><span style="color:#3B4048">{b}</span></div>'
                  for i, (n, a, b) in enumerate(legend))
    meas = [("Висота", "68 · біле тло · лінія 1 line знизу"), ("Поля", "32 ліворуч і праворуч; між групами 32"), ("Кнопки", "40 × 40, r 12, рамка line; проміжок 8"),
            ("Прилипання", "шапка прилипає вгорі; після прокручування лінія стає тінню elev-1"), ("Порядок фокуса", "знак → розділи → пошук → око → дзвоник → Додати → простір")]
    mh = "".join(f'<div style="display:grid;grid-template-columns:130px 1fr;gap:10px;padding:8px 0;border-top:{"0" if i==0 else "1px solid #F0F0F3"};font-size:13.5px"><b style="font-weight:600">{a}</b><span style="color:#3B4048">{b}</span></div>' for i, (a, b) in enumerate(meas))
    s1 = anat + '<div style="height:22px"></div>' + two(card(leg), card(mh), "1.35fr 1fr")

    items = G(cellb(h_item("Гроші"), "звичайний", "muted 400", 68) + cellb(h_item("Гроші", "hover"), "наведення", "ink, риска border-control", 68)
              + cellb(h_item("Гроші", "active"), "активний", "ink 600, риска ink 2", 68) + cellb(h_item("Гроші", "focus"), "фокус", "кільце focus 3", 68)
              + cellb(h_item("Гроші", "active-focus"), "активний у фокусі", "", 68), 5, 20, "start")
    acts = G(cellb(h_btn("search"), "пошук", "згорнутий") + cellb(h_search(True), "пошук відкрито", "«/» · Esc закриває")
             + cellb(h_btn("eye"), "суми видно") + cellb(h_btn("eyeoff", "on"), "суми приховано", "brand-tint"), 4, 20, "start")
    acts2 = G(cellb(h_btn("bell"), "без нових") + cellb(h_btn("bell", badge="3"), "3 нових", "лічильник 20, обвідка 2") + cellb(h_btn("bell", badge="9+"), "понад 9", "«9+»")
              + cellb(h_btn("bell", "hover"), "наведення", "тло surface-300") + cellb(h_btn("bell", "focus"), "фокус"), 5, 20, "start")
    acts3 = G(cellb(h_add(), "Додати") + cellb(h_add("hover"), "наведення") + cellb(h_add("pressed"), "натиснуто")
              + cellb(h_space(), "простір") + cellb(h_space("open"), "простір · меню відкрито", "стрілка вгору"), 5, 20, "start")
    s2 = card(items) + '<div style="height:16px"></div>' + card(acts + '<div style="height:18px"></div>' + acts2 + '<div style="height:18px"></div>' + acts3)

    sub_note = (f'<div style="font-size:13.5px;color:#3B4048;line-height:1.55;margin-top:14px">Сторінки розділу (L2) — другий рядок під шапкою, лише коли сторінок більше однієї. '
                f'Пігулки 32, активна — тло surface-300 і ink 600. Рядок не прилипає: прокручується разом зі сторінкою. Вкладки сторінки (L4) — інший вигляд: текст із рискою під заголовком.</div>')
    sub = (f'<div style="border:1px solid {LINE};border-radius:14px;overflow:hidden">{h_bar("Активи")}'
           + h_sub(["Активи", "Зобов’язання", "Портфель", "Локації", "Документи", "Страхування"], "Активи")
           + f'<div style="height:44px;background:#FBFBFA"></div></div>'
           + '<div style="height:12px"></div>'
           + f'<div style="border:1px solid {LINE};border-radius:14px;overflow:hidden">{h_bar("Планування")}'
           + h_sub(["Бюджет", "Цілі", "Регулярні платежі", "Чи можу я дозволити", "Борги", "Звіти"], "Цілі")
           + f'<div style="height:44px;background:#FBFBFA"></div></div>' + sub_note)

    add_menu = (f'<div style="width:280px;background:#fff;border:1px solid {LINE};border-radius:14px;box-shadow:{SH2};padding:6px">'
                + "".join(f'<div style="display:flex;align-items:center;gap:10px;height:38px;padding:0 10px;border-radius:8px;font-size:14px;{"background:"+S3 if i==0 else ""}">'
                          f'<span style="color:{MUT};display:inline-flex">{ic(icn,16)}</span><span style="flex:1">{t}</span>'
                          + (f'<span style="font-size:11.5px;color:{MUT};border:1px solid {LINE};border-radius:6px;padding:1px 6px">{k}</span>' if k else "") + '</div>'
                          for i, (icn, t, k) in enumerate([("tx", "Транзакція", "T"), ("receipt", "Чек", ""), ("gem", "Актив", "A"), ("debt", "Зобов’язання", ""), ("wallet", "Рахунок", ""), ("goal", "Ціль", ""), ("doc", "Документ", ""), ("lock", "Документ у Сейф", "")]))
                + '</div>')
    prof_menu = (f'<div style="width:300px;background:#fff;border:1px solid {LINE};border-radius:14px;box-shadow:{SH2};padding:6px">'
                 f'<div style="display:flex;align-items:center;gap:10px;padding:8px 10px 10px">{avatar("В", ACC, 36)}<div style="line-height:1.3"><b style="font-size:14px;font-weight:600">Валентин</b><div style="font-size:12.5px;color:{MUT}">власник простору «Дім»</div></div></div>'
                 f'<div style="height:1px;background:{LINE};margin:2px 0 6px"></div>'
                 f'<div class="k" style="padding:4px 10px">Особисте · лише для вас</div>'
                 + "".join(f'<div style="display:flex;align-items:center;gap:10px;height:36px;padding:0 10px;font-size:14px"><span style="color:{MUT};display:inline-flex">{ic(i,16)}</span>{t}</div>' for i, t in [("users", "Профіль"), ("shield", "Безпека"), ("globe", "Мова")])
                 + f'<div class="k" style="padding:10px 10px 4px">Простір «Дім» · для всіх учасників</div>'
                 + "".join(f'<div style="display:flex;align-items:center;gap:10px;height:36px;padding:0 10px;font-size:14px"><span style="color:{MUT};display:inline-flex">{ic(i,16)}</span>{t}</div>' for i, t in [("users", "Учасники"), ("coin", "Валюта"), ("key", "Доступ")])
                 + f'<div style="height:1px;background:{LINE};margin:6px 0"></div><div class="k" style="padding:4px 10px">Простори</div>'
                 + f'<div style="display:flex;align-items:center;gap:10px;height:40px;padding:0 10px;border-radius:8px;background:{S3};font-size:14px"><span style="width:24px;height:24px;border-radius:8px;background:#E6ECF4;color:{ACC};font-size:11px;font-weight:600;display:inline-flex;align-items:center;justify-content:center">Д</span><span style="flex:1">Дім</span>{ic("check",15,2.2)}</div>'
                 + f'<div style="display:flex;align-items:center;gap:10px;height:40px;padding:0 10px;font-size:14px"><span style="width:24px;height:24px;border-radius:8px;background:#EAF6EF;color:#1F6B45;font-size:11px;font-weight:600;display:inline-flex;align-items:center;justify-content:center">Б</span><span style="flex:1">Батьки</span></div>'
                 + f'<div style="height:1px;background:{LINE};margin:6px 0"></div>'
                 + "".join(f'<div style="display:flex;align-items:center;gap:10px;height:36px;padding:0 10px;font-size:14px"><span style="color:{MUT};display:inline-flex">{ic(i,16)}</span>{t}</div>' for i, t in [("info", "Довідка і підтримка"), ("logout", "Вийти")]) + '</div>')
    menus = (f'<div style="display:grid;grid-template-columns:1fr 1fr 1.2fr;gap:28px;align-items:start">'
             f'<div>{add_menu}{lab("Меню «Додати»", "UX-09 · пункти за роллю; у Viewer кнопки немає")}</div>'
             f'<div>{prof_menu}{lab("Меню простору і профілю", "UX-09 · дві групи налаштувань і перемикач")}</div>'
             f'<div style="font-size:13.5px;color:#3B4048;line-height:1.6">'
             f'<b style="font-weight:600;color:{INK}">Як відкриваються</b><br>Меню виростає з кнопки (рух 6 на дошці «Рух»), вирівняне за її правим краєм, відступ 8 від шапки. '
             f'Закривається на Esc, клік поза меню або вибір пункту; фокус повертається на кнопку.<br><br>'
             f'<b style="font-weight:600;color:{INK}">Клавіші</b><br>«/» — пошук; «T» — нова транзакція; «A» — новий актив (у меню і без нього, коли фокус не в полі).<br><br>'
             f'<b style="font-weight:600;color:{INK}">Тема</b><br>Перемикача теми в меню немає: тема — у «Профілі».</div></div>')

    phone = (f'<div style="width:300px;border:8px solid {INK};border-radius:28px;overflow:hidden;background:#FBFBFA">'
             f'<div style="height:56px;display:flex;align-items:center;gap:8px;padding:0 12px;background:#fff;border-bottom:1px solid {LINE}">{h_space(compact=True)}<span style="margin-left:auto;display:flex;gap:6px">{h_btn("search")}{h_btn("eye")}{h_btn("bell", badge="3")}</span></div>'
             f'<div style="height:200px;padding:14px;font-size:13px;color:{MUT}">вміст</div>'
             f'<div style="height:60px;display:flex;justify-content:space-around;align-items:center;background:#fff;border-top:1px solid {LINE}">'
             + "".join(f'<span style="display:flex;flex-direction:column;align-items:center;gap:3px;font-size:11px;color:{INK if i==0 else MUT};{"font-weight:600" if i==0 else ""}">{ic(n,22)}{t}</span>' for i, (n, t) in enumerate([("home", "Головна"), ("wallet", "Гроші"), ("gem", "Активи"), ("goal", "Планування"), ("more-nav", "Ще")]))
             + '</div></div>')
    widths = (f'<div style="border:1px solid {LINE};border-radius:14px;overflow:hidden">{h_bar()}</div>' + lab("від 1280 · усе з підписами") + '<div style="height:20px"></div>'
              + f'<div style="width:1024px;max-width:100%;border:1px solid {LINE};border-radius:14px;overflow:hidden">{h_bar(mode="mid")}</div>' + lab("1024–1279 · без назви поруч зі знаком; «Додати» — кнопка-іконка; простір — лише аватар; розділи з підписами лишаються")
              + '<div style="height:20px"></div>'
              + f'<div style="display:grid;grid-template-columns:auto 1fr;gap:28px;align-items:start">{phone}<div style="font-size:13.5px;color:#3B4048;line-height:1.6">'
              f'<b style="font-weight:600;color:{INK}">Телефон, менше 600</b><br>Угорі — простір, пошук, око і дзвоник; розділи — у нижній панелі з іконками 24 і підписами. «Додати» — у кожному розділі як дія сторінки, не в шапці.<br><br>'
              f'<b style="font-weight:600;color:{INK}">600–1023</b><br>Рейка з іконками 64 ліворуч, як у UX-09; верхній рядок — як на телефоні плюс «Додати» кнопкою-іконкою.<br><br>'
              f'<b style="font-weight:600;color:{INK}">Треба змінити у вимогах</b><br>UX-09, CMP-69, DS-10, GRID-00: від 1024 — меню вгорі замість бічної панелі; «Додати» і простір — у шапці.</div></div>')
    sticky = (f'<div><div style="border:1px solid {LINE};border-radius:14px;overflow:hidden">{h_bar()}<div style="height:40px;background:#FBFBFA"></div></div>{lab("на початку сторінки", "лінія line 1")}</div><div style="height:20px"></div>'
                 f'<div><div style="border:1px solid {LINE};border-radius:14px;overflow:hidden">{h_bar(shadow=True)}<div style="height:40px;background:#FBFBFA"></div></div>{lab("після прокручування", "замість лінії тінь elev-1, перехід 150 мс")}</div>')
    return (sect("Шапка · анатомія", "UX-09 · CMP-69", s1, "Сім частин зліва направо; номери — на зображенні і в переліку.")
            + sect("Шапка · стани елементів", "CMP-01 · CMP-59", s2, "Ті самі стани, що й у кнопок і посилань: наведення — тон, фокус — кільце 3 focus, активний — вага і риска.")
            + sect("Шапка · сторінки розділу", "UX-09 · L2", card(sub))
            + sect("Шапка · меню", "UX-09 · CMP-21", card(menus))
            + notif_section()
            + sect("Шапка · прокручування", "", card(sticky))
            + sect("Шапка · ширини", "DS-10", card(widths)))

# ================================================================ DS16 · Патерни
def ds16():
    def blk(t, h, bg="#fff", extra=""): return f'<div style="height:{h}px;border:1px dashed #C9CDD3;border-radius:12px;background:{bg};display:flex;align-items:center;justify-content:center;font-size:12.5px;color:{MUT};text-align:center;padding:0 8px;{extra}">{t}</div>'
    anatomy = (f'<div class="c" style="padding:16px;background:#FAFAFA">{blk("Шапка 68 · логотип · меню · пошук · приховати суми · сповіщення · Додати · простір", 44)}'
               f'<div style="padding:12px 40px 0">{blk("Заголовок 26 + керування праворуч", 40, "#FAFAFA")}<div style="height:10px"></div>{blk("Банер до 240 · сума, показники, графік; праворуч картинка", 110)}<div style="height:10px"></div>'
               f'{blk("Вкладки + тонова дія сторінки", 34, "#FAFAFA")}<div style="height:10px"></div><div style="display:grid;grid-template-columns:2fr 1fr;gap:10px">{blk("Основний вміст", 120)}{blk("Бічні картки 360", 120)}</div></div></div>')
    rb = [("Ліворуч", "kicker, сума display, дельта; поруч лінійний графік В1 або смуга; внизу рядок з 4 показників"),
          ("Праворуч, А", "мозаїка з фото: площа = частка; без фото — тонова плитка з іконкою; остання — «+»"),
          ("Праворуч, Б", "фото цілі: кольорове на зібрану частку, решта сіра; плашки «назва · %» і «ще N € · до дати»"),
          ("Читабельність", "інформація лише на білому; на фото — тільки білі плашки; керування над банером"),
          ("Дії", "одна основна кнопка brand — у шапці; дія сторінки — тонова біля вкладок")]
    rbh = "".join(f'<div style="display:grid;grid-template-columns:120px 1fr;gap:12px;padding:10px 0;border-top:{"0" if i==0 else "1px solid #F0F0F3"};font-size:14px"><b>{a}</b><span style="color:#3B4048">{b}</span></div>' for i, (a, b) in enumerate(rb))
    s = screens_8d()
    ban_a = re.search(r'<section class="c" style="position:relative;overflow:hidden;border-radius:24px.*?</section>', s[1][1], re.S).group(0)
    ban_b = re.search(r'<section class="c" style="position:relative;overflow:hidden;border-radius:24px.*?</section>', s[3][1], re.S).group(0)
    side = f'''<div class="c" style="padding:22px 24px"><div style="display:flex;justify-content:space-between"><span class="k">Бюджет · грудень 2026 р.</span><span style="color:{MUT}">{chev("right",16,2)}</span></div><div class="num" style="font-size:32px;font-weight:300;margin-top:12px">{eur(3802)}</div><div style="font-size:14px;color:{MUT}">можна витратити до 31 груд. 2026 р.</div><div style="margin-top:16px">{bar(*SPEND_USED, 8, "#EEEFF2")}</div></div>'''
    cards = (f'<div style="display:grid;grid-template-columns:190px 190px 1fr;gap:20px;align-items:start"><div>{shelf_card("Нерухомість", eur(230700), "2 об’єкти", "+4,1 %", COVER)}{lab("Полиця · фото 118 · r 18")}</div><div>{shelf_card("Авто", eur(17280), "Škoda Octavia", "−2,0 %", None, "car", "#FBF0E4", "#C76E18")}{lab("Без фото — тон категорії")}</div>'
             f'<div>{side}{lab("Бічна картка · kicker і галочка, сума amount-l, одна смуга")}</div></div>')
    # responsive
    def phone():
        return (f'<div style="width:220px;height:420px;border-radius:30px;border:8px solid {INK};background:#FAFAFA;overflow:hidden;display:flex;flex-direction:column">'
                f'<div style="padding:14px 12px 8px;font-size:15px;font-weight:600">Головна</div>'
                f'<div style="margin:0 10px;background:#fff;border:1px solid {LINE};border-radius:16px;padding:12px"><div class="k" style="font-size:9px">Чистий капітал</div><div class="num" style="font-size:24px;font-weight:300">412{NB}380{NB}€</div><div style="margin-top:6px">{re.sub(r"<text[^>]*>[^<]*</text>", "", line_chart(HIST, [""]*12, 170, 46, BLUE, True, n_ticks=2, axis_w=0, points=False, area_op=AREA, aria="тренд"))}</div></div>'
                f'<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:8px 10px">{"".join(f"<div style=\"height:56px;border-radius:12px;background:{t}\"></div>" for t in ["#EEF1F6", "#E8F5F0", "#F0F2F4", "#FBF0E4"])}</div>'
                f'<div style="margin-top:auto;height:56px;border-top:1px solid {LINE};background:#fff;display:flex;justify-content:space-around;align-items:center;color:{MUT}">{"".join(f"<span style=\"color:{ACC if i==0 else MUT}\">{ic(n,18)}</span>" for i,n in enumerate(["grid","wallet","gem","chart","more-nav"]))}</div></div>')
    def tablet():
        return (f'<div style="width:330px;height:420px;border-radius:22px;border:8px solid {INK};background:#FAFAFA;overflow:hidden;display:flex">'
                f'<div style="width:46px;background:#fff;border-right:1px solid {LINE};display:flex;flex-direction:column;align-items:center;gap:16px;padding-top:16px">{"".join(f"<span style=\"color:{ACC if i==0 else MUT}\">{ic(n,17)}</span>" for i,n in enumerate(["grid","wallet","gem","chart","more-nav"]))}</div>'
                f'<div style="flex:1;padding:12px"><div style="font-size:14px;font-weight:600">Головна</div><div style="margin-top:8px;height:90px;border-radius:14px;background:#fff;border:1px solid {LINE}"></div><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px">{"".join("<div style=\"height:74px;border-radius:12px;background:#fff;border:1px solid " + LINE + "\"></div>" for _ in range(4))}</div></div></div>')
    resp = (f'<div style="display:flex;gap:28px;align-items:flex-end">{cell(phone(), "вузька 360–599", "4 колонки · поля 16 · нижня панель 5 пунктів")}{cell(tablet(), "середня 600–1023", "8 колонок · поля 24 · рейка 64")}'
            f'<div style="flex:1">{card("".join(f"<div style=\"display:grid;grid-template-columns:120px 1fr;gap:12px;padding:9px 0;border-top:{chr(48) if i==0 else "1px solid #F0F0F3"};font-size:13.5px\"><b>{a}</b><span style=\"color:#3B4048\">{b}</span></div>" for i,(a,b) in enumerate([("Широка 1024+", "12 колонок · поля 32 · вміст до 1200"), ("Банер", "на вузькій — без картинки, графік під сумою"), ("Таблиця", "уже 520 px — стос карток"), ("Діалоги", "на вузькій — нижній аркуш"), ("Навігація", "від 1024 px — меню зверху (рішення власника; DS-10 і GRID-00 треба змінити)")])).replace("border-top:0", "border-top:0"))}</div></div>')
    dos = [("Так", "одна основна кнопка brand на екран; дія сторінки — тонова"), ("Так", "суми великі й тонкі (300), підписи дрібні ВЕЛИКИМИ"), ("Так", "фото — лише власні речі й цілі людини або тон категорії"),
           ("Так", "графіки — синя лінія з легкою заливкою, шкала й сітка за DS-16"), ("Так", "▲▼ у зміні; галочки — для переходу й розгортання"), ("Так", "стани словами, не лише кольором"),
           ("Ні", "текст і кнопки поверх фото без білої плашки"), ("Ні", "затемнення й кольорові градієнти на фото"), ("Ні", "стрілки ↗ →, галочки і знак «+» у зміні"),
           ("Ні", "блок «Потребує уваги» на Головній"), ("Ні", "бурштин поза ціллю; другий акцент поруч із brand"), ("Ні", "згладжені криві й графік без осей")]
    dd = "".join(f'<div style="display:flex;gap:10px;align-items:flex-start;font-size:14px;padding:8px 0"><span class="tag" style="background:{ACC_BG if a=="Так" else "#FBECEC"};color:{ACC if a=="Так" else LOSS};min-width:40px;justify-content:center">{a}</span><span>{b}</span></div>' for a, b in dos)
    body = (sect("Будова сторінки", "GRID-00 · CMP-10", two(anatomy, card(rbh), "1.1fr 1fr"))
            + header_detail()
            + sect("Банер розділу · А", "CMP-19", ban_a) + sect("Банер розділу · Б", "CMP-19", ban_b)
            + sect("Картки", "CMP-53 · 54 · 40 · 41", cards)
            + sect("Адаптивність", "DS-10", resp)
            + sect("Правила", "", card(f'<div style="display:grid;grid-template-columns:1fr 1fr;column-gap:40px">{dd}</div>')))
    return board("Патерни · v2", "Будова сторінки, банер А і Б, картки, адаптивність і правила екранів.", body)

if __name__ == "__main__":
    for k, fn in {"DS11": ds11, "DS12": ds12, "DS13": ds13, "DS14": ds14, "DS15": ds15, "DS16": ds16}.items():
        if len(sys.argv) > 2 and k not in sys.argv[2:]: continue
        open(os.path.join(OUTD, f"{k}.dc.html"), "w").write(remap(typo(page(f"Дизайн-система v2 · {k}", "Onest", fn(), css() + css8() + CTL))))
    print("ok")
