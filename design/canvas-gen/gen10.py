#!/usr/bin/env python3
# 8c: what the banner picture could show — three ideas on «Головна».
import os, sys, re
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen9.py")).read()
exec(src[:src.index("# delta colour inside banner")])
OUT10 = sys.argv[1]
IMG_RE = re.compile(r'<img src="[^"]+" alt="Вітальня" style="position:absolute;right:0;top:0;height:100%;width:40%;[^"]*">')

def pill(t, extra=""):
    return f'<span style="display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:9px;background:#fff;color:{INK};font-size:12.5px;font-weight:500;box-shadow:0 1px 3px rgba(0,0,0,.12);white-space:nowrap;{extra}">{t}</span>'

FADE = "-webkit-mask-image:linear-gradient(90deg,transparent 0,#000 30%);mask-image:linear-gradient(90deg,transparent 0,#000 30%)"

# A · капітал фотографіями: мозаїка, площа плитки = частка
def right_a():
    def tile(area, img, label, val, tint=None, ic=None, icol=None, small=False):
        inner = (f'<img src="{img}" alt="{label}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover">' if img else
                 f'<div style="position:absolute;inset:0;background:{tint};color:{icol};display:flex;align-items:center;justify-content:center">{svg(ic,22 if small else 28,1.5)}</div>')
        lab = "" if small else f'<span style="position:absolute;left:8px;bottom:8px">{pill(f"{label} · {val}")}</span>'
        return f'<div style="grid-area:{area};position:relative;border-radius:12px;overflow:hidden" title="{label} {val}">{inner}{lab}</div>'
    return (f'<div style="position:absolute;right:12px;top:12px;bottom:12px;width:44%;display:grid;gap:6px;grid-template-columns:62fr 19fr 19fr;grid-template-rows:1fr 1fr 1fr;'
            f'grid-template-areas:\'a b b\' \'a b b\' \'a c d\'">'
            + tile("a", COVER, "Нерухомість", "62 %") + tile("b", None, "Інвестиції", "19 %", "#E8F5F0", "chart", "#13A37F") + tile("c", None, "Гроші", "8 %", "#F0F2F4", "wallet", "#7A8699", small=True)
            + f'<div style="grid-area:d;display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:4px">'
            + "".join(f'<div style="border-radius:8px;background:{t};color:{c};display:flex;align-items:center;justify-content:center" title="{n}">{svg(i,14,1.6)}</div>' for n,t,c,i in [("Авто","#FBF0E4","#C76E18","car"),("Колекції","#F5EAF8","#9446AE","gem"),("Крипто","#FBF5DC","#A88507","coin"),("Додати","#F2F3F5",MUT,"plus")])
            + '</div></div>')

# B · найближча ціль: фото кольорове на частку зібраного, решта — сіра
def right_b():
    p = 62
    return (f'<div style="position:absolute;right:0;top:0;bottom:0;width:44%;{FADE}"><img src="{G_MT}" alt="Карпати" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;filter:grayscale(1) brightness(1.08) contrast(.9)">'
            f'<img src="{G_MT}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;clip-path:inset(0 {100-p}% 0 0)">'
            f'<span style="position:absolute;top:0;bottom:0;left:{p}%;width:2px;background:#fff"></span></div>'
            f'<span style="position:absolute;right:20px;bottom:18px;display:flex;flex-direction:column;align-items:flex-end;gap:6px">{pill("Відпустка в Карпатах · 62 %")}{pill(f"ще {eur(760)} · до 1 черв. 2027 р.", "font-weight:400;color:"+MUT)}</span>')

# C · подія місяця: фото активу, що найбільше змінився
def right_c():
    return (f'<img src="{COVER}" alt="Квартира на Подолі" style="position:absolute;right:0;top:0;height:100%;width:44%;object-fit:cover;{FADE}">'
            f'<span style="position:absolute;right:20px;bottom:18px;display:flex;flex-direction:column;align-items:flex-end;gap:6px"><span class="k" style="background:#fff;padding:4px 8px;border-radius:6px">Найбільша зміна грудня</span>{pill("Квартира на Подолі")}{pill(f"<span style=color:#137A4B>↗ +12{NB}000{NB}€ · +4,8 %</span> нова оцінка")}</span>')

V = {1: ("Капітал фотографіями", right_a), 2: ("Найближча ціль", right_b), 3: ("Подія місяця", right_c)}
for k, (t, fn) in V.items():
    font, body = z1()
    body = body.replace("color:#9BE3BC", "color:#137A4B")
    assert IMG_RE.search(body)
    body = IMG_RE.sub(lambda m: fn(), body, count=1).replace('max-width:66%', 'max-width:56%')
    open(os.path.join(OUT10, f"Z2{k}.dc.html"), "w").write(typo(page(f"Спроба 8в · {t}", font, body, css() + css8() +
        f".ctl{{display:inline-flex;align-items:center;gap:6px;height:38px;padding:0 14px;border-radius:12px;font-size:14px;background:#fff;border:1px solid {LINE};color:{INK}}}")))
print("ok")
