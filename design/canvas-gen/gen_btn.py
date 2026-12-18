#!/usr/bin/env python3
# Primary-button colour options on the same set of elements.
import os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen_ds.py")).read()
exec(src[:src.index("EMPTY_CTL =")])
OUTB = sys.argv[1]

def rgb(h): h = h.lstrip("#"); return [int(h[i:i+2], 16) for i in (0, 2, 4)]
def hx(c): return "#" + "".join(f"{max(0,min(255,round(v))):02X}" for v in c)
def mix(a, b, t): A, B = rgb(a), rgb(b); return hx([A[i] + (B[i] - A[i]) * t for i in range(3)])
def lum(h):
    def ch(v): v /= 255; return v / 12.92 if v <= .03928 else ((v + .055) / 1.055) ** 2.4
    r, g, b = rgb(h); return .2126 * ch(r) + .7152 * ch(g) + .0722 * ch(b)
def contrast(a, b): x, y = sorted([lum(a), lum(b)], reverse=True); return (x + .05) / (y + .05)
def ratio(v): return f"{v:.1f}".replace(".", ",") + f"{NB}:{NB}1"

OPTS = [
    ("1 · Верба", "#2E6B57", "зараз у дизайн-системі; спокійний темно-зелений"),
    ("2 · Нічний синій", "#0B2545", "бренд з DS-06 у поточних вимогах"),
    ("3 · Чорнило", "#15181C", "майже чорний, як у багатьох застосунків-референсів; колір — лише в даних"),
    ("4 · Кобальт", "#2F55D4", "яскравий синій, сучасний, близький до chart-cat-1"),
    ("5 · Глибока бірюза", "#0F6470", "між зеленим і синім, свіжіший за вербу"),
    ("6 · Теракота", "#B4502A", "теплий, характерний, далекий від банківських кольорів"),
]

def btn(t, bg, fg="#fff", extra=""):
    return f'<span style="display:inline-flex;align-items:center;height:40px;padding:0 18px;border-radius:12px;font-size:14px;font-weight:500;white-space:nowrap;background:{bg};color:{fg};{extra}">{t}</span>'

def cap(t): return f'<div style="font-size:12px;color:{MUT};margin-top:6px;text-align:center">{t}</div>'

def option(name, c, desc):
    hov, prs = mix(c, "#000000", .12), mix(c, "#000000", .25)
    tint, tint2 = mix(c, "#FFFFFF", .92), mix(c, "#FFFFFF", .84)
    if c == "#15181C": hov, prs, tint, tint2 = "#2A2E35", "#000000", "#F0F1F3", "#E4E6EA"
    cw = contrast(c, "#FFFFFF"); ct = contrast(c, tint); cp = contrast(c, "#FAFAFA")
    ok = lambda v: f'<b style="color:{GAIN if v >= 4.5 else LOSS};font-weight:500">{ratio(v)}</b>'
    head = (f'<div style="display:flex;align-items:center;gap:14px"><span style="width:44px;height:44px;border-radius:12px;background:{c}"></span>'
            f'<div><div style="font-size:18px;font-weight:600">{name}</div><div style="font-size:13px;color:{MUT}">{c} · {desc}</div></div></div>')
    states = ('<div style="display:flex;gap:14px;margin-top:20px;align-items:flex-start">'
              + "".join(f'<div>{b}{cap(l)}</div>' for b, l in [
                  (btn("Додати", c), "спокій"), (btn("Додати", hov), "наведення"), (btn("Додати", prs), "натискання"),
                  (btn("Додати", c, extra=f"box-shadow:0 0 0 2px #fff,0 0 0 4px {c}"), "фокус"),
                  (btn("Скасувати", "#fff", INK, f"border:1px solid {LINE}"), "друга")]) + '</div>')
    tabs = (f'<div style="display:flex;gap:22px;font-size:14px;border-bottom:1px solid {LINE};margin-top:22px">'
            + "".join(f'<span style="padding:0 0 10px;{"color:"+INK+";font-weight:600;box-shadow:inset 0 -2px 0 "+c if i==0 else "color:"+MUT}">{t}</span>' for i, t in enumerate(["Огляд", "Об’єкти", "Історія", "Документи"])) + '</div>')
    ctrls = (f'<div style="display:flex;align-items:center;gap:16px;margin-top:18px;font-size:14px">'
             f'<span style="width:40px;height:24px;border-radius:12px;background:{c};position:relative;display:inline-block"><span style="position:absolute;right:3px;top:3px;width:18px;height:18px;border-radius:50%;background:#fff"></span></span><span>Приховати суми</span>'
             f'<span style="width:20px;height:20px;border-radius:6px;background:{c};display:inline-flex;align-items:center;justify-content:center"><svg width="12" height="12" viewBox="0 0 12 12"><path d="M2.5 6.2l2.3 2.3 4.7-5" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></span><span>Спільний</span>'
             f'<span style="height:30px;padding:0 12px;border-radius:999px;background:{tint};color:{c};display:inline-flex;align-items:center;font-weight:500">Нерухомість</span>'
             f'<span style="color:{c};font-weight:500">Усі цілі ›</span></div>')
    goal = (f'<div style="display:flex;align-items:center;gap:14px;margin-top:20px;padding:16px;border-radius:16px;background:#fff;border:1px solid {LINE}">'
            f'<span style="width:44px;height:44px;border-radius:12px;background:{tint};display:inline-flex;align-items:center;justify-content:center;color:{c};font-size:20px">✈</span>'
            f'<div style="flex:1"><div style="font-size:15px;font-weight:500">Відпустка в Італії</div><div style="font-size:13px;color:{MUT}">2{NB}400{NB}€ з 3{NB}000{NB}€ · до 1 черв. 2027 р.</div></div>'
            f'{btn("Внести", c)}</div>')
    contr = (f'<div style="display:flex;gap:14px;margin-top:16px;font-size:12px;white-space:nowrap;color:{MUT}">'
             f'<span>білий текст на кнопці {ok(cw)}</span><span>колір на світлому тлі {ok(cp)}</span><span>текст на плитці {ok(ct)}</span></div>')
    return card(head + states + tabs + ctrls + goal + contr, 28)

body = sect("Колір основної дії", "DS-06 brand · CMP-01 кнопка",
            '<div style="display:grid;grid-template-columns:1fr 1fr;gap:20px">' + "".join(option(*o) for o in OPTS) + '</div>',
            "Той самий набір елементів у шести кольорах: кнопка в чотирьох станах, вкладки, перемикач, позначка, тег, посилання, картка цілі. "
            "Внизу — контраст за WCAG: зелене ≥ 4,5 : 1, червоне — менше. Кольори змін (зелений / червоний), смуги лімітів і категорій не змінюються.")
open(os.path.join(OUTB, "BTN01.dc.html"), "w").write(typo(page("Колір кнопки · варіанти", "Onest", board("Колір основної кнопки · шість варіантів",
     "Зараз у дизайн-системі «верба» #2E6B57 — колір, який я вибрав сам без опори на референси чи вимоги. Тут — альтернативи на тих самих елементах.", body), css() + css8() + CTL)))
print("ok")
