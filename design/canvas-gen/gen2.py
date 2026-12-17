#!/usr/bin/env python3
# Six moodboards of the Willowsum budget screen.
import os
OUT = "/private/tmp/claude-501/s/781869695527/scratchpad/rd/project"
NB = " "; MI = "−"
W, H = 1280, 820

def eur(n, sign=""):
    s = f"{abs(n):,}".replace(",", NB) + NB + "€"
    return (MI if n < 0 else sign) + s

def wrap(title, fonts, css, body):
    return f'''<!doctype html>
<html lang="uk">
<head>
<meta charset="utf-8">
<title>{title}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?{fonts}&amp;display=swap">
<style>body{{margin:0}} *{{box-sizing:border-box}} .tn{{font-variant-numeric:lining-nums tabular-nums}} {css}</style>
</helmet>
<div style="width:{W}px;height:{H}px;position:relative;overflow:hidden">
{body}
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":{W},"height":{H}}}}}'>
class Component extends DCLogic {{
renderVals() {{ return {{}}; }}
}}
</script>
</body>
</html>
'''

def strip(bg, ink, muted, swatches, fonts_txt, mood):
    sw = "".join(f'<div style="display:flex;flex-direction:column;gap:6px;align-items:flex-start"><span style="width:44px;height:44px;border-radius:50%;background:{c};box-shadow:inset 0 0 0 1px rgba(127,127,127,.25)"></span><span style="font:500 11px/14px ui-monospace,monospace;color:{muted}">{c}</span></div>' for c in swatches)
    return f'''<div style="position:absolute;left:0;right:0;bottom:0;height:112px;background:{bg};color:{ink};display:flex;align-items:center;gap:40px;padding:0 48px;border-top:1px solid rgba(127,127,127,.2)">
<div style="display:flex;gap:14px">{sw}</div>
<div style="font:500 13px/18px system-ui,sans-serif;color:{muted};max-width:300px">{fonts_txt}</div>
<div style="font:600 15px/21px system-ui,sans-serif;max-width:420px;margin-left:auto">{mood}</div></div>'''

def topnav(items_color, active_style, active_idx=2, extra=""):
    labels = ["Огляд", "Транзакції", "Бюджет", "Цілі", "Рахунки"]
    out = []
    for i, l in enumerate(labels):
        st = active_style if i == active_idx else f"color:{items_color}"
        out.append(f'<a href="#" style="text-decoration:none;padding:8px 14px;border-radius:999px;{st}">{l}</a>')
    return "".join(out) + extra

# ---------- 1. Editorial ----------
def m1():
    bg, ink, mut, acc = "#F4EFE6", "#1C1915", "#6E665B", "#7B2D26"
    css = f".m1{{font-family:Manrope,sans-serif;color:{ink}}} .serif{{font-family:'Cormorant Garamond',serif}}"
    cats = [("Дім", 1180, 1300), ("Продукти", 612, 800), ("Діти", 310, 400), ("Кафе і ресторани", 284, 250)]
    rows = "".join(f'''<div style="display:grid;grid-template-columns:1fr 120px 70px;align-items:baseline;padding:14px 0;border-top:1px solid #D9D0C2">
<span class="serif" style="font-size:24px;font-weight:600">{n}</span><span class="tn" style="text-align:right;font-size:15px">{eur(s)}</span><span class="tn" style="text-align:right;font-size:13px;color:{acc if s>l else mut}">{round(s/l*100)}%</span></div>''' for n, s, l in cats)
    body = f'''<div class="m1" style="position:absolute;inset:0;background:{bg};padding:36px 64px">
<header style="display:flex;align-items:center;justify-content:space-between;font-size:14px">
<span class="serif" style="font-size:26px;font-weight:700;letter-spacing:.01em">Willowsum</span>
<nav style="display:flex;gap:4px;font-weight:500">{topnav(mut, f"color:{ink};box-shadow:inset 0 -1px 0 {ink};border-radius:0")}</nav>
<span style="color:{mut}">Грудень 2026 · Дім</span></header>
<div style="display:grid;grid-template-columns:1.25fr 1fr;gap:64px;margin-top:56px">
<section>
<p style="margin:0;font-size:14px;font-weight:600;color:{acc}">Бюджет на грудень</p>
<h1 class="serif" style="margin:14px 0 0;font-size:64px;line-height:64px;font-weight:600;letter-spacing:-.01em">До кінця місяця можна витратити</h1>
<div class="serif tn" style="font-size:150px;line-height:160px;font-weight:600;letter-spacing:-.03em;margin-top:6px">3{NB}802{NB}€</div>
<p style="margin:10px 0 0;font-size:17px;line-height:26px;color:{mut};max-width:520px">Це 190{NB}€ на день протягом 20 днів. Дохід цього місяця — 3{NB}900{NB}€ із запланованих 6{NB}640{NB}€; ще 200{NB}€ піде на регулярні платежі.</p>
<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:24px;margin-top:30px;border-top:1px solid #D9D0C2;padding-top:16px">
<div><div style="font-size:13px;color:{mut}">Дохід</div><div class="serif tn" style="font-size:32px;font-weight:600">{eur(3900)}</div></div>
<div><div style="font-size:13px;color:{mut}">Регулярні платежі</div><div class="serif tn" style="font-size:32px;font-weight:600">{eur(-200)}</div></div>
<div><div style="font-size:13px;color:{mut}">Відкладено на цілі</div><div class="serif tn" style="font-size:32px;font-weight:600">{eur(1240)}</div></div></div>
</section>
<section style="padding-top:28px">
<p style="margin:0 0 10px;font-size:14px;font-weight:600;color:{mut}">Найбільші статті</p>
{rows}
<div style="border-top:1px solid {ink};margin-top:0;padding-top:16px;display:flex;justify-content:space-between;font-size:15px"><span>Усього витрачено</span><span class="tn" style="font-weight:700">{eur(2638)} з {eur(3170)}</span></div>
<a href="#" style="display:inline-block;margin-top:28px;color:{acc};font-weight:600;font-size:15px;text-decoration:none;border-bottom:1px solid {acc}">Усі категорії →</a>
</section></div>
{strip("#EBE4D8", ink, mut, [bg, ink, acc, "#D9D0C2", "#B79B6B"], "Cormorant Garamond 600 для чисел і заголовків, Manrope для тексту", "Редакційний. Як річний звіт приватного банку: великий шрифт із засічками, лінії, багато повітря, жодних карток.")}
</div>'''
    return wrap("Мудборд 1 · Редакційний", "family=Cormorant+Garamond:wght@600;700&family=Manrope:wght@400;500;600;700", css, body)

# ---------- 2. Photo hero ----------
def m2():
    ink = "#0F1A17"
    css = ".m2{font-family:Manrope,sans-serif;color:#0F1A17}"
    land = '''<svg width="1280" height="520" viewBox="0 0 1280 520" preserveAspectRatio="xMidYMid slice" style="position:absolute;inset:0" aria-hidden="true">
<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F6C98B"/><stop offset=".55" stop-color="#E9A07A"/><stop offset="1" stop-color="#7C8FA6"/></linearGradient>
<linearGradient id="lake" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6E8298"/><stop offset="1" stop-color="#2F4052"/></linearGradient></defs>
<rect width="1280" height="520" fill="url(#sky)"/><circle cx="930" cy="250" r="70" fill="#FCE3B0" opacity=".9"/>
<path d="M0 330 L180 230 L330 300 L520 190 L700 300 L860 240 L1040 310 L1280 220 L1280 380 L0 380Z" fill="#8E7F92" opacity=".7"/>
<path d="M0 360 L240 290 L420 340 L640 270 L880 350 L1100 300 L1280 340 L1280 400 L0 400Z" fill="#5E6478"/>
<rect y="390" width="1280" height="130" fill="url(#lake)"/>
</svg>'''
    goals = [("Відпустка в Карпатах", 1240, 2000, "#3E6B5A", "#CFE3D6"), ("Новий ноутбук", 640, 1600, "#3C4F7A", "#D5DDF0"), ("Подушка безпеки", 5200, 9000, "#7A5A2E", "#F0E2C9")]
    gt = "".join(f'''<div style="flex:1;background:#fff;border-radius:22px;overflow:hidden;box-shadow:0 6px 24px rgba(15,26,23,.08)">
<div data-picture-slot style="height:86px;background:linear-gradient(135deg,{c2},{c1});display:flex;align-items:flex-end;padding:10px 14px;color:#fff;font-size:12px;font-weight:600">Фото цілі</div>
<div style="padding:14px 16px"><div style="font-weight:600;font-size:15px">{n}</div><div class="tn" style="font-size:13px;color:#5E6A66;margin-top:2px">{eur(a)} з {eur(t)}</div>
<div style="height:6px;border-radius:9px;background:#EEF1F0;margin-top:10px"><div style="height:6px;border-radius:9px;width:{round(a/t*100)}%;background:{c1}"></div></div></div></div>''' for n, a, t, c1, c2 in goals)
    body = f'''<div class="m2" style="position:absolute;inset:0;background:#F3F4F1">
<div style="position:absolute;left:0;top:0;width:1280px;height:520px">{land}
<div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.25),rgba(0,0,0,0) 30%,rgba(0,0,0,.35))"></div></div>
<header style="position:absolute;left:40px;right:40px;top:24px;display:flex;align-items:center;justify-content:space-between;color:#fff;font-size:14px;font-weight:600">
<span style="font-size:20px;font-weight:800">Willowsum</span>
<nav style="display:flex;gap:2px;background:rgba(255,255,255,.16);backdrop-filter:blur(12px);border-radius:999px;padding:4px">{topnav("#fff", "background:#fff;color:#0F1A17")}</nav>
<span style="display:flex;align-items:center;gap:10px">Грудень 2026<span style="width:34px;height:34px;border-radius:50%;background:#fff;color:#0F1A17;display:flex;align-items:center;justify-content:center">В</span></span></header>
<div style="position:absolute;left:40px;top:150px;color:#fff">
<div style="font-size:15px;font-weight:600;opacity:.9">Можна витратити до кінця грудня</div>
<div class="tn" style="font-size:104px;line-height:110px;font-weight:800;letter-spacing:-.045em">3{NB}802{NB}€</div>
<div style="font-size:17px;font-weight:500;opacity:.92">190{NB}€ на день · ще 20 днів</div></div>
<div style="position:absolute;right:40px;top:170px;width:330px;background:rgba(255,255,255,.18);backdrop-filter:blur(18px);border:1px solid rgba(255,255,255,.35);border-radius:26px;padding:20px;color:#fff;display:flex;flex-direction:column;gap:12px;font-size:14px">
<div style="display:flex;justify-content:space-between"><span>Дохід</span><b class="tn">{eur(3900)} з {eur(6640)}</b></div>
<div style="display:flex;justify-content:space-between"><span>Витрачено</span><b class="tn">{eur(-2638)}</b></div>
<div style="display:flex;justify-content:space-between"><span>Регулярні платежі</span><b class="tn">{eur(-200)}</b></div></div>
<section style="position:absolute;left:40px;right:40px;top:440px;display:flex;gap:16px">{gt}</section>
{strip("#FFFFFF", ink, "#5E6A66", ["#0F1A17", "#F3F4F1", "#3E6B5A", "#E9A07A", "#F6C98B"], "Manrope 800 для чисел, Manrope для тексту; фото або ілюстрація на всю ширину", "Фото-герой. Як MyAssets: справжня картинка родини чи мети, скло поверх фото, цілі з обкладинками.")}
</div>'''
    return wrap("Мудборд 2 · Фото-герой", "family=Manrope:wght@400;500;600;700;800", css, body)

# ---------- 3. Bold marketing contrast ----------
def m3():
    css = ".m3{font-family:Onest,sans-serif;color:#F5F5F2} .disp{font-family:Unbounded,sans-serif} .mono{font-family:'JetBrains Mono',monospace}"
    cats = [("Дім", 91), ("Продукти", 77), ("Діти", 78), ("Кафе", 114), ("Транспорт", 64)]
    bars = "".join(f'''<div style="display:flex;flex-direction:column;align-items:center;gap:8px;flex:1"><div style="height:200px;width:100%;display:flex;align-items:flex-end"><div style="width:100%;height:{min(p,100)*2}px;border-radius:14px 14px 4px 4px;background:{'#FF5A36' if p>100 else 'linear-gradient(180deg,#C6FF4A,#4AE3A7)'}"></div></div><span class="mono" style="font-size:11px;line-height:15px;color:#A3A39C;text-align:center">{n}<br>{p}%</span></div>''' for n, p in cats)
    body = f'''<div class="m3" style="position:absolute;inset:0;background:#050505">
<div style="position:absolute;width:760px;height:760px;right:-200px;top:-300px;border-radius:50%;background:radial-gradient(circle,#4AE3A7 0%,rgba(74,227,167,.25) 35%,rgba(5,5,5,0) 70%);filter:blur(10px)"></div>
<div style="position:absolute;width:520px;height:520px;right:220px;top:-140px;border-radius:50%;background:radial-gradient(circle,rgba(198,255,74,.55) 0%,rgba(5,5,5,0) 65%)"></div>
<header style="position:absolute;left:48px;right:48px;top:28px;display:flex;justify-content:space-between;align-items:center;font-size:14px;font-weight:500">
<span class="disp" style="font-size:18px;font-weight:700">willowsum</span>
<nav style="display:flex;gap:4px">{topnav("#A3A39C", "color:#050505;background:#C6FF4A;font-weight:600")}</nav>
<span class="mono" style="font-size:12px;color:#A3A39C">ГРУД 2026 ▾</span></header>
<div style="position:absolute;left:48px;top:120px;width:760px">
<div class="mono" style="font-size:13px;color:#C6FF4A">// бюджет · грудень 2026</div>
<h1 class="disp" style="margin:18px 0 0;font-size:68px;line-height:72px;font-weight:700;letter-spacing:-.04em">Ще <span style="color:#C6FF4A">3{NB}802{NB}€</span> на&nbsp;грудень.</h1>
<p style="margin:20px 0 0;font-size:19px;line-height:28px;color:#C9C9C2;max-width:600px">190{NB}€ на день, 20 днів. Кафе вже вийшли за ліміт на 34{NB}€ — решта в межах.</p>
<div style="display:flex;gap:12px;margin-top:28px"><a href="#" style="text-decoration:none;background:#F5F5F2;color:#050505;font-weight:600;padding:14px 22px;border-radius:999px;font-size:15px">Переглянути категорії</a><a href="#" style="text-decoration:none;border:1px solid #3A3A36;color:#F5F5F2;font-weight:500;padding:14px 22px;border-radius:999px;font-size:15px">Змінити ліміти</a></div></div>
<div style="position:absolute;right:48px;top:330px;width:400px;background:rgba(20,20,18,.85);border:1px solid #2A2A26;border-radius:24px;padding:22px">
<div class="mono" style="font-size:12px;color:#A3A39C;margin-bottom:10px">використано ліміту</div>
<div style="display:flex;gap:10px">{bars}</div></div>
{strip("#0E0E0D", "#F5F5F2", "#A3A39C", ["#050505", "#F5F5F2", "#C6FF4A", "#4AE3A7", "#FF5A36"], "Unbounded 700 для заголовків, Onest для тексту, JetBrains Mono для підписів", "Сміливий маркетинговий. Як Resend і Spaceship: чорне тло, неонове світіння, заголовок-речення замість таблиці.")}
</div>'''
    return wrap("Мудборд 3 · Сміливий контраст", "family=Unbounded:wght@600;700&family=Onest:wght@400;500;600&family=JetBrains+Mono:wght@500", css, body)

# ---------- 4. Illustrated family ----------
def m4():
    css = ".m4{font-family:Geologica,sans-serif;color:#2A1E17}"
    leaves = [("Дім", "#3D8B5F", 1180), ("Продукти", "#F2A93B", 612), ("Діти", "#5B8DEF", 310), ("Кафе", "#FF6B4A", 284), ("Транспорт", "#9B6BD8", 96), ("Розваги", "#E85D9B", 92), ("Здоров'я", "#2BB3A3", 64)]
    tree = '''<svg width="520" height="470" viewBox="0 0 520 470" aria-hidden="true" style="position:absolute;right:30px;top:70px">
<path d="M260 470 C255 380 250 300 262 220" stroke="#6B4A33" stroke-width="16" fill="none" stroke-linecap="round"/>
<g fill="none" stroke="#6B4A33" stroke-width="5" stroke-linecap="round">
<path d="M262 220 C200 160 120 170 70 260 C60 300 62 340 70 380"/><path d="M262 220 C330 150 420 170 460 260 C470 300 468 340 460 370"/>
<path d="M262 220 C230 170 180 120 150 60"/><path d="M262 220 C300 160 350 110 380 60"/><path d="M262 220 C262 160 262 100 262 40"/></g>'''
    pos = [(70, 330, 60), (460, 320, 46), (150, 90, 40), (380, 90, 38), (262, 60, 30), (110, 230, 28), (420, 220, 26)]
    for (n, c, s), (x, y, r) in zip(leaves, pos):
        tree += f'<ellipse cx="{x}" cy="{y}" rx="{r*0.62}" ry="{r}" fill="{c}" transform="rotate(-18 {x} {y})"/>'
    tree += '</svg>'
    legend = "".join(f'<div style="display:flex;align-items:center;gap:10px;font-size:15px"><span style="width:14px;height:20px;border-radius:50%;background:{c};transform:rotate(-18deg)"></span><span style="flex:1">{n}</span><b class="tn">{eur(s)}</b></div>' for n, c, s in leaves[:5])
    body = f'''<div class="m4" style="position:absolute;inset:0;background:#FFF4E6">
<div style="position:absolute;right:-80px;top:-60px;width:700px;height:700px;border-radius:50%;background:#FFE3BF"></div>
{tree}
<header style="position:absolute;left:48px;right:48px;top:26px;display:flex;justify-content:space-between;align-items:center;font-size:15px;font-weight:500">
<span style="font-size:22px;font-weight:800;color:#3D8B5F">willowsum</span>
<nav style="display:flex;gap:4px;background:#fff;border-radius:999px;padding:5px;box-shadow:0 4px 0 #F0DCC2">{topnav("#7A6555", "background:#2A1E17;color:#FFF4E6;font-weight:600")}</nav>
<span style="background:#fff;border-radius:999px;padding:9px 16px;box-shadow:0 4px 0 #F0DCC2;font-weight:600">Грудень 2026</span></header>
<div style="position:absolute;left:48px;top:130px;width:560px">
<div style="display:inline-block;background:#3D8B5F;color:#fff;font-weight:700;font-size:14px;padding:6px 14px;border-radius:999px;transform:rotate(-2deg)">Усе під контролем</div>
<div style="font-size:22px;font-weight:600;margin-top:22px">Можна витратити до кінця грудня</div>
<div class="tn" style="font-size:112px;line-height:112px;font-weight:800;letter-spacing:-.05em;color:#2A1E17">3{NB}802{NB}€</div>
<div style="display:flex;gap:10px;margin-top:14px">
<span style="background:#FFD66B;border-radius:18px;padding:12px 16px;font-weight:700;font-size:16px">190{NB}€ на день</span>
<span style="background:#fff;border-radius:18px;padding:12px 16px;font-weight:600;font-size:16px;box-shadow:0 4px 0 #F0DCC2">ще 20 днів</span></div>
<div style="margin-top:30px;background:#fff;border-radius:26px;padding:20px 22px;display:flex;flex-direction:column;gap:12px;box-shadow:0 6px 0 #F0DCC2;width:420px">
<div style="font-weight:700;font-size:16px">Куди пішли гроші · {eur(2638)}</div>{legend}</div></div>
{strip("#FFFFFF", "#2A1E17", "#7A6555", ["#FFF4E6", "#2A1E17", "#3D8B5F", "#F2A93B", "#FF6B4A", "#5B8DEF"], "Geologica 800 для чисел, Geologica для тексту; власні ілюстрації (дерево-верба, листки — категорії)", "Ілюстрований, сімейний. Як Monobank за духом: теплі кольори, «об'ємні» кнопки, свій персонаж — верба.")}
</div>'''
    return wrap("Мудборд 4 · Ілюстрований", "family=Geologica:wght@400;500;600;700;800", css, body)

# ---------- 5. Bento ----------
def m5():
    css = ".m5{font-family:Onest,sans-serif;color:#111318} .t{border-radius:28px;padding:22px;position:relative;overflow:hidden}"
    days = "".join(f'<span style="width:22px;height:22px;border-radius:7px;background:{c}"></span>' for c in (["#111318"]*11 + ["#FF6B3D"] + ["#D9DCE3"]*18))
    body = f'''<div class="m5" style="position:absolute;inset:0;background:#E9EBEF;padding:24px 32px">
<header style="display:flex;justify-content:space-between;align-items:center;font-size:14px;font-weight:500">
<span style="font-size:20px;font-weight:700;display:flex;gap:8px;align-items:center"><span style="width:26px;height:26px;border-radius:8px;background:#111318"></span>Willowsum</span>
<nav style="display:flex;gap:2px;background:#fff;border-radius:999px;padding:4px">{topnav("#5A606D", "background:#111318;color:#fff")}</nav>
<span style="font-weight:600">Грудень 2026 ▾</span></header>
<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));grid-template-rows:280px 300px;gap:14px;margin-top:20px">
<div class="t" style="grid-column:span 2;background:#111318;color:#fff">
<div style="font-size:15px;color:#A9AEBA">Можна витратити до кінця грудня</div>
<div class="tn" style="font-size:96px;line-height:104px;font-weight:700;letter-spacing:-.05em;margin-top:18px">3{NB}802{NB}€</div>
<div style="font-size:16px;color:#C9CDD6;margin-top:8px">190{NB}€ на день · ще 20 днів</div>
<div style="position:absolute;right:-40px;bottom:-60px;width:220px;height:220px;border-radius:50%;background:#D7FF5C"></div>
<div style="position:absolute;right:60px;bottom:40px;width:90px;height:90px;border-radius:50%;background:#7C5CFF"></div></div>
<div class="t" style="background:#D7FF5C"><div style="font-size:15px;font-weight:600">Дохід</div>
<div class="tn" style="font-size:44px;font-weight:700;letter-spacing:-.04em;margin-top:30px">{eur(3900)}</div><div style="font-size:14px;margin-top:6px">з {eur(6640)} плану</div>
<div style="height:10px;background:rgba(17,19,24,.15);border-radius:9px;margin-top:22px"><div style="width:59%;height:10px;border-radius:9px;background:#111318"></div></div></div>
<div class="t" style="background:#fff"><div style="font-size:15px;font-weight:600">Грудень по днях</div><div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:22px;width:200px">{days}</div><div style="font-size:13px;color:#5A606D;margin-top:14px">Сьогодні 16 груд. 2026 р.</div></div>
<div class="t" style="background:#7C5CFF;color:#fff"><div style="font-size:15px;font-weight:600">Найбільша стаття</div><div style="font-size:30px;font-weight:700;margin-top:60px">Дім</div><div class="tn" style="font-size:16px;margin-top:4px;opacity:.9">{eur(1180)} з {eur(1300)}</div></div>
<div class="t" style="background:#fff;grid-column:span 2;display:flex;gap:18px">
<div data-picture-slot style="width:230px;height:100%;border-radius:20px;background:linear-gradient(160deg,#BFD8C9,#6E9C85);display:flex;align-items:flex-end;padding:12px;color:#fff;font-size:12px;font-weight:600">Фото цілі</div>
<div style="flex:1;display:flex;flex-direction:column"><div style="font-size:15px;font-weight:600;color:#5A606D">Ціль</div><div style="font-size:30px;font-weight:700;letter-spacing:-.03em;margin-top:8px">Відпустка в Карпатах</div>
<div class="tn" style="font-size:16px;margin-top:6px">{eur(1240)} з {eur(2000)} · до 1 черв. 2027 р.</div>
<div style="height:12px;background:#EEF0F3;border-radius:9px;margin-top:auto"><div style="width:62%;height:12px;border-radius:9px;background:#FF6B3D"></div></div></div></div>
<div class="t" style="background:#FF6B3D;color:#fff"><div style="font-size:15px;font-weight:600">Увага</div><div style="font-size:26px;font-weight:700;line-height:30px;margin-top:40px">Кафе понад ліміт на 34{NB}€</div></div></div>
{strip("#FFFFFF", "#111318", "#5A606D", ["#E9EBEF", "#111318", "#D7FF5C", "#7C5CFF", "#FF6B3D"], "Onest 700 для чисел і заголовків, Onest для тексту", "Бенто. Як промо-сторінки Apple і Revolut: плитки різного розміру й кольору, кожна — одна думка, екран читається за 3 секунди.")}
</div>'''
    return wrap("Мудборд 5 · Бенто", "family=Onest:wght@400;500;600;700", css, body)

# ---------- 6. Night premium ----------
def m6():
    gold = "#C9A96E"
    css = f".m6{{font-family:Manrope,sans-serif;color:#EDE6D6}} .pf{{font-family:'Playfair Display',serif}}"
    rows = "".join(f'<div style="display:flex;justify-content:space-between;padding:12px 0;border-top:1px solid rgba(201,169,110,.22);font-size:15px"><span>{n}</span><span class="tn">{v}</span></div>' for n, v in [("Дохід", f"{eur(3900)} з {eur(6640)}"), ("Витрачено", eur(-2638)), ("Регулярні платежі", eur(-200)), ("Цілі", f"{eur(1240)} відкладено")])
    body = f'''<div class="m6" style="position:absolute;inset:0;background:radial-gradient(120% 80% at 80% 10%,#1C2B24 0%,#0C1210 60%)">
<header style="position:absolute;left:56px;right:56px;top:30px;display:flex;justify-content:space-between;align-items:center;font-size:14px">
<span class="pf" style="font-size:24px;font-style:italic;color:{gold}">Willowsum</span>
<nav style="display:flex;gap:6px">{topnav("#9C9585", f"color:{gold};box-shadow:inset 0 0 0 1px {gold}")}</nav>
<span style="color:#9C9585">Простір «Дім»</span></header>
<div style="position:absolute;left:56px;top:140px;width:600px">
<div style="font-size:13px;letter-spacing:.02em;color:{gold}">Грудень 2026 · вільний залишок</div>
<div class="pf tn" style="font-size:128px;line-height:132px;font-weight:500;margin-top:12px;letter-spacing:-.02em">3{NB}802<span style="color:{gold}">{NB}€</span></div>
<div style="font-size:17px;color:#B9B2A2;margin-top:8px">190{NB}€ на день, до кінця місяця 20 днів</div>
<div style="margin-top:34px;width:460px">{rows}</div></div>
<div style="position:absolute;right:70px;top:170px;width:420px;height:262px;border-radius:22px;background:linear-gradient(135deg,#2A3A32 0%,#121A16 45%,#33463C 100%);box-shadow:0 30px 60px rgba(0,0,0,.5),inset 0 1px 0 rgba(255,255,255,.12);transform:rotate(-6deg);padding:26px;display:flex;flex-direction:column;justify-content:space-between">
<div style="display:flex;justify-content:space-between;align-items:center"><span class="pf" style="font-style:italic;font-size:22px;color:{gold}">Willowsum</span><span style="width:46px;height:34px;border-radius:7px;background:linear-gradient(135deg,#E8D3A2,#A9874C)"></span></div>
<div><div style="font-size:12px;color:#9C9585">Сімейний бюджет</div><div class="pf tn" style="font-size:30px;margin-top:4px">{eur(6640)}</div></div></div>
<div style="position:absolute;right:120px;top:500px;width:330px;font-size:14px;line-height:21px;color:#9C9585">Найбільше цього місяця — Дім, {eur(1180)}. Кафе і ресторани перевищили ліміт на {eur(34)}.</div>
{strip("#0A0F0D", "#EDE6D6", "#9C9585", ["#0C1210", "#1C2B24", "#EDE6D6", gold, "#A9874C"], "Playfair Display 500 для чисел, Manrope для тексту; золоті лінії замість рамок", "Нічна розкіш. Приватний банк: глибокий зелено-чорний, золото, «металева» картка родини, мінімум елементів.")}
</div>'''
    return wrap("Мудборд 6 · Нічна розкіш", "family=Playfair+Display:ital,wght@0,500;1,500&family=Manrope:wght@400;500;600", css, body)

boards = {"Mood1Editorial.dc.html": m1(), "Mood2Photo.dc.html": m2(), "Mood3Bold.dc.html": m3(),
          "Mood4Illustrated.dc.html": m4(), "Mood5Bento.dc.html": m5(), "Mood6Night.dc.html": m6()}
for n, c in boards.items():
    open(os.path.join(OUT, n), "w").write(c)
print({n: len(c) for n, c in boards.items()})
