#!/usr/bin/env python3
# Owner 2026-12-17: «намалюй екран «Активи» з вкладеними рівнями, також планування, і цілі».
# Z44 Активи (Q7 «Б»: клас → окремі активи), Z45 Планування · Цілі (BUD-05, master-detail), Z46 Планування · Прогноз (PLN-01).
import os, sys, re
HERE = os.path.dirname(os.path.abspath(__file__))
OUTM = sys.argv[1]
_argv = sys.argv[:]
sys.argv = [sys.argv[0], OUTM, "--no-write"]
src = open(os.path.join(HERE, "gen12.py")).read()
exec(src[:src.index('if __name__ == "__main__"')])
sys.argv = _argv

I.update({"columns": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16"/>',
          "check": '<path d="m5 12.5 4.5 4.5L19 7.5"/>', "x": '<path d="M6 6l12 12M18 6 6 18"/>',
          "cal": '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
          "filter": '<path d="M4 5h16l-6 8v5l-4 2v-7Z"/>', "pause": '<path d="M9 5v14M15 5v14"/>',
          "flag": '<path d="M5 21V4h11l-2 4 2 4H5"/>', "info": '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
          "map": '<path d="m3 6 6-2 6 2 6-2v14l-6 2-6-2-6 2Z"/><path d="M9 4v14M15 6v14"/>',
          "gallery": '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
          "rows": '<path d="M4 6h16M4 12h16M4 18h16"/>'})

S3 = "#F1F1EF"
PAL2 = {"Нерухомість": "#3F6FD8", "Інвестиції": "#13A37F", "Гроші": "#7A8699", "Авто": "#E58A2E", "Колекції": "#B65FCF", "Крипто": "#E2B714"}
TINT = {"Нерухомість": ("#EEF1F6", "#3F6FD8", "home"), "Інвестиції": ("#E8F5F0", "#13A37F", "chart"), "Гроші": ("#F0F2F4", "#7A8699", "wallet"),
        "Авто": ("#FBF0E4", "#C76E18", "car"), "Колекції": ("#F5EAF8", "#9446AE", "gem"), "Крипто": ("#FBF5DC", "#A88507", "coin")}

def frame_l2(active, items, cur, main):
    sub = "".join(f'<a href="#" style="display:inline-flex;align-items:center;height:32px;padding:0 12px;border-radius:8px;font-size:14px;{"background:"+S3+";color:"+INK+";font-weight:600" if t == cur else "color:"+MUT}">{t}</a>' for t in items)
    return (f'<div class="app" style="background:#FAFAFA;color:{INK}">{header(active)}'
            f'<div style="height:48px;display:flex;align-items:center;gap:4px;padding:0 34px;background:#fff;border-bottom:1px solid {LINE}">{sub}</div>'
            f'<main style="max-width:1200px;margin:0 auto;padding:24px 40px 48px">{main}</main></div>')

def title_row(h1, ctl="", action=""):
    return (f'<div style="display:flex;align-items:center;gap:8px;margin-bottom:16px;min-height:40px"><h1 style="margin:0;font-size:26px;font-weight:600;letter-spacing:-.01em">{h1}</h1>'
            f'<span style="margin-left:auto;display:flex;gap:8px;align-items:center">{ctl}{action}</span></div>')
def ctl(t): return f'<span class="ctl">{t}</span>'
def tonal(t, ic=None): return f'<a href="#" class="btn" style="background:{ACC_BG};color:{ACC};height:38px">{svg(ic,16,2.2) if ic else ""}{t}</a>'
def ghost(t, ic=None): return f'<a href="#" class="btn" style="background:#fff;border:1px solid #CBD0D8;color:{INK};height:36px;padding:0 14px">{svg(ic,16,2) if ic else ""}{t}</a>'
def ibtn(ic, lab): return f'<span title="{lab}" aria-label="{lab}" style="width:36px;height:36px;border-radius:10px;display:inline-flex;align-items:center;justify-content:center;color:{INK}">{svg(ic,18)}</span>'
def stat_row(stats):
    return "".join(f'<div style="padding:0 22px;{"border-left:1px solid "+LINE if i else "padding-left:0"}"><div class="k">{a}</div><div class="num" style="font-size:19px;font-weight:500;margin-top:4px">{b}</div></div>' for i, (a, b) in enumerate(stats))
def badge(t, kind):
    c = {"ok": ("#E9F6EF", "#1F6B45", "#12B76A"), "warn": ("#FEF3E2", "#A15C07", "#F79009"), "info": ("#EEF1F6", "#2D4E86", "#5872D2"), "mute": ("#F1F1EF", "#566174", "#98A0AD"), "bad": ("#FBECEC", "#9A2F2F", "#E5484D")}[kind]
    return f'<span class="tag" style="background:{c[0]};color:{c[1]}"><span class="dot" style="background:{c[2]}"></span>{t}</span>'
def avatars(owners):
    return "".join(f'<span style="width:26px;height:26px;border-radius:50%;background:{c};color:#fff;font-size:11.5px;font-weight:600;display:flex;align-items:center;justify-content:center;border:2px solid #fff;margin-left:{-8 if i else 0}px">{t}</span>' for i, (t, c) in enumerate(owners))
V, O = ("В", ACC), ("О", "#9446AE")

# ================================================================ Z44 · Активи
CLASSES = [
    ("Нерухомість", "+4,1 %", [("Квартира на Подолі", "Київ · 74 м²", 262000, "+4,8 %", [V, O], badge("Застраховано", "ok") + badge("Під заставою", "info"), COVER),
                               ("Будинок у Ворзелі", "Київська обл. · 120 м²", 48000, "−0,8 %", [V], badge("Без поліса", "warn"), None)]),
    ("Інвестиції", "+2,6 %", [("Портфель IBKR", "42 позиції · USD", 71400, "+3,1 %", [V], badge("Ціни на 17 груд. 2026 р.", "mute"), None),
                              ("ОВДП 2027", "4 випуски · UAH", 25000, "+1,2 %", [V, O], "", None)]),
    ("Гроші", "+1,2 %", [("Monobank EUR", "картка і конверти цілей", 18600, "", [V], "", None), ("ПриватБанк UAH", "поточний", 12400, "", [O], "", None),
                         ("Revolut", "мультивалютний", 8300, "", [V], "", None), ("Готівка", "сейф удома", 2500, "", [V, O], "", None)]),
    ("Авто", "−2,0 %", [("Škoda Octavia", "2021 р. · 64 000 км", 24500, "−2,0 %", [V], badge("Поліс до 28 груд. 2026 р.", "warn") + badge("Під заставою", "info"), None)]),
    ("Колекції", "0,0 %", [("Картина «Поділ узимку»", "олія, 2009 р.", 11400, "0,0 %", [O], badge("Оцінка 2023 р.", "warn"), None),
                           ("Годинник 1968 р.", "механічний, з документами", 6800, "0,0 %", [V], badge("Застраховано", "ok"), None)]),
    ("Крипто", "+6,4 %", [("Bitcoin", "апаратний гаманець", 6100, "+7,2 %", [V], "", None), ("Ethereum", "біржовий рахунок", 1900, "+3,9 %", [V], "", None)]),
]
CTOT = {n: sum(a[2] for a in items) for n, _, items in CLASSES}
TOTAL = sum(CTOT.values())
assert TOTAL == 498900, TOTAL
NOBJ = sum(len(items) for _, _, items in CLASSES)

def z_assets():
    sel = "Нерухомість"
    # level 1: classes; selected class lifted, others dimmed a little
    segs = "".join(f'<span title="{n} · {pct(CTOT[n], TOTAL)} %" style="flex:{CTOT[n]/TOTAL:.4f};height:14px;background:{PAL2[n]};{"" if n == sel else "opacity:.45;"}border-radius:3px"></span>' for n, _, _ in CLASSES)
    leg = "".join(f'<a href="#" style="display:inline-flex;align-items:center;gap:8px;height:30px;padding:0 10px;border-radius:9px;font-size:13.5px;{"background:"+S3+";font-weight:600" if n == sel else ""}"><span style="width:9px;height:9px;border-radius:3px;background:{PAL2[n]}"></span>{n} <span class="num" style="color:{MUT};font-weight:400">{pct(CTOT[n], TOTAL)} %</span></a>' for n, _, _ in CLASSES)
    sel_items = next(items for n, _, items in CLASSES if n == sel)
    left = sum(CTOT[n] for n, _, _ in CLASSES[:[c[0] for c in CLASSES].index(sel)]) / TOTAL * 100
    w = CTOT[sel] / TOTAL * 100
    shades = ["#3F6FD8", "#8FA9E6", "#C5D3F2"]
    segs2 = "".join(f'<span style="flex:{a[2]/CTOT[sel]:.4f};height:14px;background:{shades[i]};border-radius:3px"></span>' for i, a in enumerate(sel_items))
    leg2 = "".join(f'<span style="display:inline-flex;align-items:center;gap:8px;font-size:13.5px"><span style="width:9px;height:9px;border-radius:3px;background:{shades[i]}"></span>{a[0]} <span class="num" style="color:{MUT}">{eur(a[2])} · {pct(a[2], CTOT[sel])} %</span></span>' for i, a in enumerate(sel_items))
    # connector: from the selected segment down to the full-width level 2
    conn = (f'<svg width="100%" height="26" viewBox="0 0 100 26" preserveAspectRatio="none" style="display:block" aria-hidden="true">'
            f'<path d="M{left:.2f} 0 L0 26 L100 26 L{left+w:.2f} 0 Z" fill="#3F6FD8" opacity=".08"/>'
            f'<path d="M{left:.2f} 0 L0 26 M{left+w:.2f} 0 L100 26" stroke="#3F6FD8" stroke-opacity=".35" stroke-width="1" vector-effect="non-scaling-stroke" fill="none"/></svg>')
    alloc = (f'<div class="c" style="padding:22px 24px">'
             f'<div style="display:flex;align-items:center;justify-content:space-between"><span class="k">Розподіл · рівень 1 — класи</span><span style="font-size:13px;color:{MUT}">Клік на клас розгортає його нижче</span></div>'
             f'<div style="display:flex;gap:3px;margin-top:14px">{segs}</div>{conn}'
             f'<div style="display:flex;gap:3px">{segs2}</div>'
             f'<div style="display:flex;align-items:center;justify-content:space-between;margin-top:14px"><span style="display:flex;flex-wrap:wrap;gap:8px 22px">{leg2}</span>'
             f'<span class="k" style="white-space:nowrap">рівень 2 — {sel.lower()}</span></div>'
             + f'<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-top:16px">'
             + "".join(f'<div style="padding:12px 14px;border-radius:12px;background:#F6F6F4"><div class="k">{k}</div><div class="num" style="font-size:17px;font-weight:500;margin-top:3px">{v}</div></div>' for k, v in [("Вартість", eur(310000)), ("Іпотека", eur(-79300)), ("Чиста вартість", eur(230700)), ("За рік", delta_html("+", "4,1 %", size=17))])
             + f'</div><div style="display:flex;justify-content:flex-end;margin-top:12px;font-size:13.5px;color:{LINK}">Відкрити «Нерухомість» {chev("right",14,2)}</div>'
             f'<div style="display:flex;flex-wrap:wrap;gap:4px 6px;margin-top:14px;padding-top:14px;border-top:1px solid #F1F1EF">{leg}</div></div>')

    attention = (f'<div class="c" style="padding:20px 22px"><div class="k">Потребує уваги · 3</div>'
                 + "".join(f'<div style="display:flex;gap:12px;align-items:flex-start;padding:12px 0;{"border-top:1px solid #F1F1EF" if i else "margin-top:6px"}"><span style="width:32px;height:32px;border-radius:10px;background:{bg};color:{fg};display:flex;align-items:center;justify-content:center;flex:none">{svg(ic,16,2)}</span>'
                           f'<div style="flex:1;min-width:0"><div style="font-size:14px;font-weight:500">{t}</div><div style="font-size:13px;color:{MUT};margin-top:2px">{s}</div></div><span style="color:{MUT}">{chev("right",16,2)}</span></div>'
                           for i, (ic, bg, fg, t, s) in enumerate([("shield", "#FEF3E2", "#A15C07", "Поліс авто спливає", "до 28 груд. 2026 р. · Škoda Octavia"),
                                                                   ("alert", "#FEF3E2", "#A15C07", "Будинок без поліса", "Будинок у Ворзелі · 48 000 €"),
                                                                   ("cal", "#F1F1EF", "#566174", "Оцінка старша за 2 роки", "Картина «Поділ узимку» · 2023 р.")]))
                 + '</div>')
    pins = [(40, 46, "Київ · 11"), (16, 70, "Ворзель · 1"), (74, 62, "Відень · 1")]
    mp = (f'<div class="c" style="padding:20px 22px"><div style="display:flex;justify-content:space-between"><span class="k">Локації · 3 місця</span><span style="color:{MUT}">{chev("right",16,2)}</span></div>'
          f'<div style="position:relative;height:112px;margin-top:12px;border-radius:12px;overflow:hidden;background:#EEF1F4">'
          f'<svg width="100%" height="100%" viewBox="0 0 100 56" preserveAspectRatio="none" aria-hidden="true"><path d="M0 34 C18 28 30 40 48 30 S78 22 100 30 V56 H0Z" fill="#E4E8EC"/><path d="M0 18 C22 14 40 22 62 14 S88 10 100 14" stroke="#fff" stroke-width="1.2" fill="none"/><path d="M30 0 C34 18 26 34 40 56" stroke="#fff" stroke-width="1" fill="none"/></svg>'
          + "".join(f'<span style="position:absolute;left:{x}%;top:{y}%;transform:translate(-50%,-100%);display:flex;flex-direction:column;align-items:center"><span style="background:#fff;border-radius:7px;padding:2px 7px;font-size:11.5px;box-shadow:0 1px 3px rgba(0,0,0,.15);white-space:nowrap">{t}</span><span style="width:8px;height:8px;border-radius:50%;background:{ACC};border:2px solid #fff;margin-top:3px"></span></span>' for x, y, t in pins)
          + '</div><div style="font-size:12.5px;color:' + MUT + ';margin-top:8px">Точні адреси видно лише власникам</div></div>')

    head = (f'<section class="c" style="padding:24px 28px;border-radius:24px">'
            f'<div style="display:flex;align-items:flex-end;gap:40px"><div><div class="k">Усі активи · 17 груд. 2026 р.</div>'
            f'<div class="num" style="font-size:50px;font-weight:300;letter-spacing:-.02em;line-height:1.05;margin-top:6px">{money(TOTAL, .55)}</div>'
            f'<div style="margin-top:6px;font-size:14px;color:{MUT}">{delta_html("+", "2 980 €")} <span style="color:{MUT}">·</span> {delta_html("+", "0,6 %", " за грудень")}</div></div>'
            f'<div style="margin-left:auto;display:flex">{stat_row([("Об’єктів", str(NOBJ)), ("Під заставою", "2 · " + eur(84500)), ("Застраховано", "9 з 11"), ("За рік", delta_html("+", "6,2 %", size=19))])}</div></div></section>')

    # level 2 also in the list: groups with subtotals; expanded — Нерухомість and Інвестиції
    COLS = "minmax(0,1fr) 92px 300px 110px 120px 96px"
    hdr = "".join(f'<span style="{"text-align:right" if i >= 3 else ""}">{t}</span>' for i, t in enumerate(["Назва", "Власники", "Стан", "Частка", "Вартість", "За рік"]))
    rows = ""
    open_ = {"Нерухомість", "Інвестиції"}
    for n, ch, items in CLASSES:
        tb, tc, ic = TINT[n]
        isopen = n in open_
        rows += (f'<div style="display:grid;grid-template-columns:{COLS};gap:12px;align-items:center;min-height:52px;padding:0 20px;background:{"#FAFAF9" if isopen else "#fff"};border-top:1px solid {LINE}">'
                 f'<span style="display:flex;align-items:center;gap:10px;font-weight:600;font-size:14.5px"><span style="color:{MUT};display:inline-flex">{chev("down" if isopen else "right",16,2)}</span><span style="width:9px;height:9px;border-radius:3px;background:{PAL2[n]}"></span>{n}<span style="font-weight:400;color:{MUT};font-size:13px">{len(items)}</span></span>'
                 f'<span></span><span></span>'
                 f'<span class="num" style="text-align:right;color:{MUT}">{pct(CTOT[n], TOTAL)} %</span><span class="num" style="text-align:right;font-weight:600">{eur(CTOT[n])}</span><span style="text-align:right">{delta(ch)}</span></div>')
        if not isopen: continue
        for name, sub, val, d, own, st, img in items:
            th = (f'<img src="{img}" alt="" style="width:36px;height:36px;border-radius:10px;object-fit:cover">' if img else
                  f'<span style="width:36px;height:36px;border-radius:10px;background:{tb};color:{tc};display:flex;align-items:center;justify-content:center">{svg(ic,18,1.6)}</span>')
            rows += (f'<div style="display:grid;grid-template-columns:{COLS};gap:12px;align-items:center;min-height:60px;padding:0 20px 0 46px;border-top:1px solid #F1F1EF">'
                     f'<span style="display:flex;align-items:center;gap:12px;min-width:0">{th}<span style="min-width:0"><span style="display:block;font-size:14px;font-weight:500">{name}</span><span style="display:block;font-size:12.5px;color:{MUT}">{sub}</span></span></span>'
                     f'<span style="display:flex">{avatars(own)}</span><span style="display:flex;gap:6px;flex-wrap:wrap">{st}</span>'
                     f'<span class="num" style="text-align:right;color:{MUT}">{pct(val, CTOT[n])} % класу</span><span class="num" style="text-align:right">{eur(val)}</span><span style="text-align:right">{delta(d) if d else ""}</span></div>')
    tool = (f'<div style="display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid {LINE}">'
            f'<span style="width:240px;height:36px;border-radius:10px;border:1px solid #7B8494;display:flex;align-items:center;gap:8px;padding:0 12px;font-size:14px;color:{MUT}">{svg("search",16)}Пошук активів</span>'
            f'{ghost("Фільтри", "filter")}{ghost("Групувати: клас", None).replace("</a>", chev("down",16,2) + "</a>")}'
            f'<span style="margin-left:auto;display:flex;align-items:center;gap:4px">{ibtn("sort", "Сортувати")}{ibtn("columns", "Колонки")}'
            f'<span style="display:inline-flex;margin-left:6px;padding:3px;border-radius:10px;background:{S3}"><span style="width:32px;height:30px;border-radius:8px;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.08);display:flex;align-items:center;justify-content:center" title="Список">{svg("rows",16,2)}</span><span style="width:32px;height:30px;display:flex;align-items:center;justify-content:center;color:{MUT}" title="Галерея">{svg("gallery",16,1.8)}</span></span></span></div>')
    table = (f'<div class="c" style="overflow:hidden;padding:0">{tool}'
             f'<div style="display:grid;grid-template-columns:{COLS};gap:12px;padding:10px 20px;font-size:12.5px;color:{MUT};font-weight:500">{hdr}</div>{rows}'
             f'<div style="display:grid;grid-template-columns:{COLS};gap:12px;align-items:center;min-height:52px;padding:0 20px;border-top:1px solid {LINE};background:#FAFAF9;font-weight:600">'
             f'<span>Разом · {NOBJ} об’єктів</span><span></span><span></span><span class="num" style="text-align:right">100 %</span><span class="num" style="text-align:right">{eur(TOTAL)}</span><span style="text-align:right">{delta("+6,2 %")}</span></div></div>')

    main = (title_row("Активи", ctl("Простір «Дім» ▾") + ctl("17 груд. 2026 р.") + ctl("EUR ▾"), tonal("Додати актив", "plus"))
            + head
            + f'<div style="display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:16px;margin-top:16px;align-items:start">{alloc}<div style="display:grid;gap:16px">{attention}{mp}</div></div>'
            + sec_head("Усі активи", f"Зобов’язання {eur(-LIABS)} {chev('right',14,2)}") + table)
    return frame_l2("Активи", ["Активи", "Зобов’язання", "Портфель", "Локації", "Документи", "Страхування"], "Активи", main)

# ================================================================ Z45 · Планування · Цілі
GL = [("Відпустка в Карпатах", 1240, 2000, "1 черв. 2027 р.", G_MT, "Подорож", None),
      ("Новий ноутбук", 640, 1600, "1 бер. 2027 р.", G_LAP, "Покупка", ("Відстає", "warn")),
      ("Подушка безпеки", 5200, 9000, "без строку", G_SAV, "Подушка безпеки", None),
      ("Ремонт ванної", 300, 4500, "1 вер. 2027 р.", None, "Власна", ("На паузі", "mute"))]

def goal_item(name, a, t, d, img, kind, st, on=False):
    p = pct(a, t)
    th = (f'<img src="{img}" alt="" style="width:52px;height:52px;border-radius:14px;object-fit:cover;{"filter:grayscale(1);opacity:.7" if st and st[0] == "На паузі" else ""}">' if img else
          f'<span style="width:52px;height:52px;border-radius:14px;background:#DDF1E8;color:#0E9161;display:flex;align-items:center;justify-content:center;{"filter:grayscale(1);opacity:.7" if st and st[0] == "На паузі" else ""}">{svg("home",22,1.6)}</span>')
    return (f'<a href="#" style="display:flex;gap:14px;align-items:flex-start;padding:14px 16px;border-radius:16px;{"background:#fff;border:1.5px solid "+ACC+";box-shadow:"+SH if on else "border:1.5px solid transparent"}">{th}'
            f'<div style="flex:1;min-width:0"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:14.5px"><span style="display:flex;align-items:center;gap:8px;font-weight:600">{name}{badge(*st) if st else ""}</span><span class="num" style="color:{MUT}">{p} %</span></div>'
            f'<div style="margin-top:8px">{goalbar(p) if not (st and st[0] == "На паузі") else plainbar(p, "#B8BEC8", 6, "#F1F1EF")}</div>'
            f'<div class="num" style="display:flex;justify-content:space-between;align-items:center;font-size:12.5px;color:{MUT};margin-top:7px"><span>{eur(a)} з {eur(t)} · {d}</span></div></div></a>')

def proj_chart():
    # months Jun 2026 … Jun 2027; actual to Dec, then projection at current pace 140 €/міс
    act = [0, 300, 480, 660, 820, 1020, 1240]               # черв. … груд.
    W, H, L, B = 640, 170, 56, 24
    n = 13; sx = lambda i: L + i * (W - L - 12) / (n - 1); sy = lambda v: 8 + (2200 - v) / 2200 * (H - B - 8)
    proj = [1240 + 140 * k for k in range(0, 6)]             # груд. … трав.
    pa = " ".join(f"{sx(i):.1f},{sy(v):.1f}" for i, v in enumerate(act))
    pp = " ".join(f"{sx(6+k):.1f},{sy(v):.1f}" for k, v in enumerate(proj))
    grid = "".join(f'<line x1="{L}" x2="{W}" y1="{sy(v):.1f}" y2="{sy(v):.1f}" stroke="#F1F1EF"/><text x="{L-8}" y="{sy(v)+4:.1f}" font-size="11" fill="{MUT}" text-anchor="end">{lab}</text>' for v, lab in [(0, "0 €"), (1000, "1 000 €"), (2000, "2 000 €")])
    xl = "".join(f'<text x="{sx(i):.1f}" y="{H-6}" font-size="11" fill="{MUT}" text-anchor="{a}">{t}</text>' for i, t, a in [(0, "черв. 2026 р.", "start"), (6, "груд. 2026 р.", "middle"), (12, "черв. 2027 р.", "end")])
    tgt = f'<line x1="{L}" x2="{W}" y1="{sy(2000):.1f}" y2="{sy(2000):.1f}" stroke="{GOLD}" stroke-dasharray="4 4" stroke-width="1.5"/><text x="{L+6}" y="{sy(2000)-6:.1f}" font-size="11" fill="#9A6A12">ціль 2 000 €</text>'
    hit = 6 + (2000 - 1240) / 140
    return (f'<svg viewBox="0 0 {W} {H}" width="100%" role="img" aria-label="Накопичено по місяцях і прогноз за поточним темпом">{grid}{tgt}'
            f'<polygon points="{sx(0):.1f},{sy(0):.1f} {pa} {sx(6):.1f},{sy(0):.1f}" fill="{BLUE}" opacity=".14"/>'
            f'<polyline points="{pa}" fill="none" stroke="{BLUE}" stroke-width="2.2"/>'
            f'<polyline points="{pp}" fill="none" stroke="{BLUE}" stroke-width="2.2" stroke-dasharray="5 5"/>'
            f'<circle cx="{sx(6):.1f}" cy="{sy(1240):.1f}" r="4" fill="{BLUE}" stroke="#fff" stroke-width="2"/>'
            f'<circle cx="{sx(hit):.1f}" cy="{sy(2000):.1f}" r="4" fill="#fff" stroke="{BLUE}" stroke-width="2"/>'
            f'<text x="{sx(hit)-4:.1f}" y="{sy(2000)+24:.1f}" font-size="11" fill="{INK}" text-anchor="end">≈ трав. 2027 р.</text>{xl}</svg>')

def z_goals():
    lst = (f'<div style="display:flex;align-items:center;justify-content:space-between;padding:0 4px 8px"><span class="k">Активні · 4</span><span style="font-size:13px;color:{MUT}">Сортувати: дата {chev("down",16,2)}</span></div>'
           + "".join(goal_item(*g, on=(i == 0)) for i, g in enumerate(GL))
           + f'<div style="margin-top:10px;padding:14px 16px;border-top:1px solid {LINE};display:flex;justify-content:space-between;font-size:14px;color:{MUT}"><span>Досягнуті й архів · 3</span>{chev("right",16,2)}</div>'
           + f'<div style="margin-top:6px;padding:16px;border:1px dashed #CBD0D8;border-radius:16px"><div style="font-size:14px;font-weight:600">Нова ціль</div><div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px">'
           + "".join(f'<span style="display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;border-radius:9px;border:1px solid #CBD0D8;background:#fff;font-size:13px">{svg(ic,15,1.8)}{t}</span>' for ic, t in [("globe", "Подорож"), ("cart", "Покупка"), ("shield", "Подушка безпеки"), ("plus", "Власна")])
           + '</div></div>')
    n, a, t, d, img, kind, st = GL[0]
    p = pct(a, t)
    hero = (f'<div style="position:relative;height:200px;border-radius:20px 20px 0 0;overflow:hidden">'
            f'<img src="{img}" alt="Карпати" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;filter:grayscale(1) brightness(1.08) contrast(.9)">'
            f'<img src="{img}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;clip-path:inset(0 {100-p}% 0 0)">'
            f'<span style="position:absolute;top:0;bottom:0;left:{p}%;width:2px;background:#fff"></span>'
            f'<span style="position:absolute;left:18px;top:16px;display:flex;gap:6px"><span class="tag" style="background:rgba(255,255,255,.92);color:{INK}">{svg("globe",13,2)}{kind}</span><span class="tag" style="background:rgba(255,255,255,.92);color:{INK}">{svg("users",13,2)}Спільна</span></span></div>')
    acts = (f'<div style="display:flex;gap:8px"><a href="#" class="btn" style="background:{ACC_BG};color:{ACC};height:38px">{svg("plus",16,2.2)}Внести</a>{ghost("Списати з цілі")}'
            f'<span title="Ще" style="width:36px;height:36px;border-radius:10px;border:1px solid #CBD0D8;display:inline-flex;align-items:center;justify-content:center">{svg("dots",18)}</span></div>')
    facts = "".join(f'<div style="padding:14px 16px;border-radius:14px;background:#F6F6F4"><div class="k">{k}</div><div class="num" style="font-size:18px;font-weight:500;margin-top:4px">{v}</div><div style="font-size:12.5px;color:{MUT};margin-top:2px">{s}</div></div>'
                    for k, v, s in [("Потрібно щомісяця", "127 €", "6 внесків до 1 черв. 2027 р."), ("Ваш темп", "140 € на місяць", "за останні 3 міс."), ("Де лежать гроші", "Monobank EUR", "конверт 1 240 €")])
    contrib = "".join(f'<div style="display:flex;justify-content:space-between;align-items:center;padding:11px 0;border-top:1px solid #F1F1EF;font-size:14px"><span style="display:flex;align-items:center;gap:10px"><span style="width:30px;height:30px;border-radius:50%;background:{c};color:#fff;font-size:12px;font-weight:600;display:flex;align-items:center;justify-content:center">{who}</span><span><span style="display:block">{dt}</span><span style="font-size:12.5px;color:{MUT}">{how}</span></span></span><span class="num" style="font-weight:500;color:{GAIN_S}">+{eur(v)}</span></div>'
                      for who, c, dt, how, v in [("В", ACC, "1 груд. 2026 р.", "автопоповнення", 140), ("О", "#9446AE", "14 лист. 2026 р.", "вручну", 80), ("В", ACC, "1 лист. 2026 р.", "автопоповнення", 140), ("В", ACC, "1 жовт. 2026 р.", "автопоповнення", 140)])
    detail = (f'<article class="c" style="overflow:hidden;border-radius:20px">{hero}<div style="padding:22px 26px 24px">'
              f'<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px"><div><h2 style="margin:0;font-size:22px;font-weight:600;letter-spacing:-.01em">{n}</h2><div style="font-size:14px;color:{MUT};margin-top:2px">до {d} · створено 1 черв. 2026 р.</div></div>{acts}</div>'
              f'<div style="display:flex;align-items:baseline;gap:12px;margin-top:20px"><span class="num" style="font-size:40px;font-weight:300;letter-spacing:-.02em">{eur(a)}</span><span class="num" style="font-size:16px;color:{MUT}">з {eur(t)} · {p} %</span><span style="margin-left:auto;font-size:14px;color:{MUT}">ще <b class="num" style="color:{INK};font-weight:500">{eur(t-a)}</b></span></div>'
              f'<div style="margin-top:12px">{goalbar(p, 10)}</div>'
              f'<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:20px">{facts}</div>'
              f'<div style="margin-top:24px;display:flex;justify-content:space-between;align-items:baseline"><span class="k">Проєкція</span><span style="font-size:13px;color:{MUT}">за поточним темпом — у травні 2027 р., до строку</span></div>'
              f'<div style="margin-top:8px">{proj_chart()}</div>'
              f'<div style="margin-top:20px;display:flex;justify-content:space-between;align-items:baseline"><span class="k">Внески</span><span style="font-size:13px;color:{MUT}">Усі 9 {chev("right",14,2)}</span></div><div style="margin-top:6px">{contrib}</div></div></article>')
    totals = stat_row([("Зібрано на цілі", eur(7380)), ("Потрібно на місяць", eur(611)), ("Внесено в грудні", eur(220))])
    main = (title_row("Цілі", ctl("Простір «Дім» ▾"), tonal("Нова ціль", "plus"))
            + f'<div class="c" style="display:flex;align-items:center;padding:16px 24px;border-radius:18px;margin-bottom:18px">{totals}<span style="margin-left:auto;font-size:13.5px;color:{MUT};max-width:330px;text-align:right">Внесок — позначка в Willowsum; гроші лишаються на ваших рахунках</span></div>'
            + f'<div style="display:grid;grid-template-columns:380px minmax(0,1fr);gap:20px;align-items:start"><div style="display:grid;gap:6px">{lst}</div>{detail}</div>')
    return frame_l2("Планування", ["Бюджет", "Цілі", "Регулярні платежі", "Чи можу я дозволити", "Борги", "Прогноз", "Звіти"], "Цілі", main)

# ================================================================ Z46 · Планування · Прогноз (PLN-01)
def forecast():
    yrs = list(range(2026, 2077))
    base, house = [], []
    nb = nh = 412380.0
    for i, y in enumerate(yrs):
        if i:
            infl = 1.03 ** i
            save = 34800 * infl if y < 2053 else -42000 * infl
            nb = nb * 1.04 + save
            hs = save - (12000 * infl if 2030 <= y < 2055 else 0)
            nh = nh * 1.04 + hs - (30000 if y == 2030 else 0) + (6000 if y >= 2030 else 0)
        base.append(nb); house.append(nh)
    return yrs, base, house
YRS, BASE, HOUSE = forecast()
def mln(v):
    s = f"{v/1e6:.1f}".replace(".", ",")
    return f"{s}{NB}млн{NB}€"

def fc_chart():
    W, H, L, B = 1072, 300, 70, 26
    hi = 4e6
    sx = lambda y: L + (y - 2026) / 50 * (W - L - 10); sy = lambda v: 10 + (hi - v) / hi * (H - B - 10)
    grid = "".join(f'<line x1="{L}" x2="{W}" y1="{sy(v):.1f}" y2="{sy(v):.1f}" stroke="#F1F1EF"/><text x="{L-8}" y="{sy(v)+4:.1f}" font-size="11" fill="{MUT}" text-anchor="end">{"0 €" if v == 0 else mln(v)}</text>' for v in [0, 1e6, 2e6, 3e6, 4e6])
    xl = "".join(f'<text x="{sx(y):.1f}" y="{H-6}" font-size="11" fill="{MUT}" text-anchor="{'start' if y == 2026 else 'end' if y == 2076 else 'middle'}">{y} р.</text>' for y in [2026, 2036, 2046, 2056, 2066, 2076])
    pl = lambda vals: " ".join(f"{sx(y):.1f},{sy(v):.1f}" for y, v in zip(YRS, vals))
    ev = "".join(f'<line x1="{sx(y):.1f}" x2="{sx(y):.1f}" y1="10" y2="{H-B}" stroke="#CBD0D8" stroke-dasharray="3 4"/>'
                 f'<g transform="translate({sx(y):.1f},{14+dy})"><rect x="-4" y="-2" width="{w}" height="22" rx="7" fill="#fff" stroke="{LINE}"/><text x="{w/2-4:.1f}" y="13" font-size="11.5" fill="{INK}" text-anchor="middle">{t}</text></g>'
                 for y, t, w, dy in [(2030, "Купівля житла", 104, 0), (2053, "Пенсія · 67 років", 124, 0)])
    i_r = YRS.index(2053)
    return (f'<svg viewBox="0 0 {W} {H}" width="100%" role="img" aria-label="Чистий капітал за роками у двох сценаріях">{grid}{ev}'
            f'<polygon points="{sx(2026):.1f},{sy(0):.1f} {pl(BASE)} {sx(2076):.1f},{sy(0):.1f}" fill="{BLUE}" opacity=".10"/>'
            f'<polyline points="{pl(BASE)}" fill="none" stroke="{BLUE}" stroke-width="2.4"/>'
            f'<polyline points="{pl(HOUSE)}" fill="none" stroke="#E58A2E" stroke-width="2.4"/>'
            f'<circle cx="{sx(2026):.1f}" cy="{sy(BASE[0]):.1f}" r="4" fill="{INK}" stroke="#fff" stroke-width="2"/><text x="{sx(2026)+10:.1f}" y="{sy(BASE[0])+18:.1f}" font-size="11" fill="{INK}">сьогодні · {mln(BASE[0])}</text>'
            f'<circle cx="{sx(2053):.1f}" cy="{sy(BASE[i_r]):.1f}" r="4" fill="{BLUE}" stroke="#fff" stroke-width="2"/>{xl}</svg>')

def z_forecast():
    scen = (f'<span style="display:inline-flex;padding:3px;border-radius:11px;background:{S3};gap:2px">'
            + "".join(f'<span style="display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 12px;border-radius:9px;font-size:13.5px;{"background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.08);font-weight:600" if on else "color:"+MUT}"><span style="width:12px;height:3px;border-radius:2px;background:{c}"></span>{t}</span>'
                      for t, c, on in [("Базовий", BLUE, True), ("Будинок 2030", "#E58A2E", True), ("Без змін витрат", "#B8BEC8", False)])
            + f'</span>{ghost("Додати сценарій", "plus")}')
    sw = (f'<span style="display:inline-flex;align-items:center;gap:10px;font-size:14px"><span style="width:40px;height:24px;border-radius:12px;background:#D0D5DD;position:relative;display:inline-block"><span style="position:absolute;left:3px;top:3px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.2)"></span></span>Сьогоднішні гроші</span>')
    iy = lambda y: YRS.index(y)
    big = (f'<div class="c" style="padding:22px 24px">'
           f'<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">{scen}<span style="margin-left:auto">{sw}</span></div>'
           f'<div style="display:flex;gap:40px;margin-top:20px">'
           + "".join(f'<div><div class="k" style="display:flex;align-items:center;gap:8px"><span style="width:12px;height:3px;border-radius:2px;background:{c}"></span>{t} · у 2053 р.</div><div class="num" style="font-size:32px;font-weight:300;letter-spacing:-.01em;margin-top:4px">{mln(v)}</div><div style="font-size:13px;color:{MUT}">{s}</div></div>'
                     for t, c, v, s in [("Базовий", BLUE, BASE[iy(2053)], "на початок пенсії, у майбутніх грошах"), ("Будинок 2030", "#E58A2E", HOUSE[iy(2053)], f"на {mln(BASE[iy(2053)]-HOUSE[iy(2053)]).replace(NB+'млн', NB+'млн')} менше, зате власне житло")])
           + f'</div><div style="margin-top:16px">{fc_chart()}</div>'
           f'<div style="display:flex;gap:8px;align-items:center;margin-top:10px;font-size:12.5px;color:{MUT}">{svg("info",14,2)}Модель на основі ваших припущень, не прогноз ринку і не порада.</div></div>')
    def arow(k, v, src):
        return (f'<div style="display:flex;justify-content:space-between;align-items:center;padding:11px 0;border-top:1px solid #F1F1EF"><span><span style="display:block;font-size:14px">{k}</span><span style="font-size:12px;color:{MUT}">{src}</span></span>'
                f'<span class="num" style="height:32px;display:inline-flex;align-items:center;padding:0 10px;border-radius:9px;border:1px solid #CBD0D8;font-size:14px;background:#fff">{v}</span></div>')
    assum = (f'<div class="c" style="padding:20px 22px"><div style="display:flex;justify-content:space-between"><span class="k">Припущення · Базовий</span><span style="font-size:13px;color:{LINK}">Скинути</span></div><div style="margin-top:8px">'
             + arow("Дохід", "96 000 € на рік", "за останні 12 міс.") + arow("Витрати", "61 200 € на рік", "за останні 12 міс.")
             + arow("Інфляція", "3 %", "значення за замовчуванням") + arow("Зростання інвестицій", "5 % на рік", "значення за замовчуванням")
             + arow("Зростання нерухомості", "2 % на рік", "значення за замовчуванням") + arow("Горизонт", "до 2076 р.", "90 років наймолодшого дорослого")
             + '</div></div>')
    events = (f'<div class="c" style="padding:20px 22px"><div class="k">Життєві події · Будинок 2030</div>'
              f'<div style="display:flex;gap:12px;align-items:center;padding:12px 0;margin-top:6px"><span style="width:34px;height:34px;border-radius:10px;background:#FBF0E4;color:#C76E18;display:flex;align-items:center;justify-content:center">{svg("home",17,1.8)}</span>'
              f'<div style="flex:1"><div style="font-size:14px;font-weight:500">Купівля житла · 2030 р.</div><div class="num" style="font-size:12.5px;color:{MUT}">600 000 €, внесок 120 000 €, іпотека 25 років</div></div><span style="color:{MUT}">{svg("dots",18)}</span></div>'
              f'<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:6px;padding-top:12px;border-top:1px solid #F1F1EF">'
              + "".join(f'<span style="display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;border-radius:9px;border:1px solid #CBD0D8;background:#fff;font-size:13px">{svg(ic,15,1.8)}{t}</span>' for ic, t in [("home", "Купівля житла"), ("kid", "Дитина"), ("pause", "Перерва в кар’єрі"), ("key", "Спадок")])
              + '</div></div>')
    trow = lambda cells, bold=False, head=False: (f'<div style="display:grid;grid-template-columns:120px repeat(3,minmax(0,1fr));gap:12px;align-items:center;min-height:{40 if head else 46}px;padding:0 20px;border-top:1px solid {"#F1F1EF" if not head else LINE};{"font-size:12.5px;color:"+MUT+";font-weight:500" if head else "font-size:14px"}">'
                                                  + "".join(f'<span class="num" style="{"text-align:right;" if i else ""}{"font-weight:600" if bold and i else ""}">{c}</span>' for i, c in enumerate(cells)) + '</div>')
    tbl = (f'<div class="c" style="padding:0;overflow:hidden"><div style="display:flex;justify-content:space-between;align-items:center;padding:16px 20px"><span class="k">За роками</span><span style="font-size:13px;color:{MUT}">Усі 50 років {chev("right",14,2)}</span></div>'
           + trow(["Рік", "Базовий", "Будинок 2030", "Різниця"], head=True)
           + "".join(trow([f"{y} р.", eur(int(round(BASE[iy(y)], -2))), eur(int(round(HOUSE[iy(y)], -2))), eur(int(round(HOUSE[iy(y)] - BASE[iy(y)], -2)))]) for y in [2030, 2035, 2040, 2045, 2050, 2053, 2060, 2066, 2076]) + '</div>')
    main = (title_row("Прогноз", ctl("Простір «Дім» ▾") + ctl("EUR ▾"), tonal("Порівняти сценарії"))
            + big
            + f'<div style="display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:16px;margin-top:16px;align-items:start">{tbl}<div style="display:grid;gap:16px">{assum}{events}</div></div>')
    return frame_l2("Планування", ["Бюджет", "Цілі", "Регулярні платежі", "Чи можу я дозволити", "Борги", "Прогноз", "Звіти"], "Прогноз", main)

def fin(body):
    body = body.replace(f'class="btn" style="background:{ACC};color:#fff"', f'class="btn" style="background:{ACC};color:{ON_BR}"')
    return body

for code, t, fn in [("Z44", "Активи", z_assets), ("Z45", "Планування · Цілі", z_goals), ("Z46", "Планування · Прогноз", z_forecast)]:
    open(os.path.join(OUTM, f"{code}.dc.html"), "w").write(remap(typo(page(f"Екрани · {t}", "Onest", fin(fn()), css() + css8() + CTL))))
print("ok")
