#!/usr/bin/env python3
# Motion board v2: MOT01 recoloured to DS v2 (navy brand, DS-06 neutrals, goal scale, ▲▼) plus line-chart and toast examples.
import sys, re
SRC, OUT = sys.argv[1], sys.argv[2]
s = open(SRC).read()
NB = " "

# --- colours: brand, tints, neutrals
REPL = [
    ("rgba(46,107,87,.45)", "rgba(46,125,50,.45)"), ("rgba(46,107,87,0)", "rgba(46,125,50,0)"),
    ("#9CC3B2", "#B9C7DA"), ("#EAF2EE", "#E6ECF4"),
    ("#15181C", "#1B2230"), ("#6E7480", "#566174"), ("#E8E8EC", "#E5E5E2"), ("#FAFAFA", "#FBFBFA"),
    ("#EEEFF2", "#F1F1EF"), ("#F7F7F9", "#F6F6F4"), ("#F4F5F7", "#F1F1EF"), ("#8A909B", "#7B8494"), ("#D5D8DD", "#C9CDD3"),
]
for a, b in REPL:
    s = s.replace(a, b)
# goal example: amber flag before, goal-100 badge after, bar on the goal scale
s = s.replace('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#2E6B57"', '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#B9822A"')
s = s.replace("background:${s.goal >= 2000 ? '#2E6B57' : '#E6ECF4'}", "background:${s.goal >= 2000 ? '#2E7D32' : '#FBF1E0'}")
s = s.replace("width:${Math.min(100, goalPct)}%;background:#2E6B57;transition:width .6s ${ease}",
              "width:${Math.min(100, goalPct)}%;background:${this.goalColor(Math.min(100, goalPct))};transition:width .6s ${ease},background .6s ${ease}")
s = s.replace("  reduced() {", """  goalColor(p) {
    const st = [[0, '#FFD000'], [25, '#E6CF1A'], [55, '#9ACD32'], [80, '#4CAF50'], [100, '#2E7D32']];
    for (let i = 1; i < st.length; i++) if (p <= st[i][0]) {
      const [p0, a] = st[i - 1], [p1, b] = st[i], t = (p - p0) / (p1 - p0);
      const h = (c, k) => parseInt(c.slice(1 + 2 * k, 3 + 2 * k), 16);
      return '#' + [0, 1, 2].map((k) => Math.round(h(a, k) + (h(b, k) - h(a, k)) * t).toString(16).padStart(2, '0')).join('');
    }
    return '#2E7D32';
  }
  reduced() {""", 1)
# undo link: link colour; brand buttons: on-brand text
s = s.replace('style="border:0;background:none;color:#2E6B57;font-weight:600;padding:0">Повернути', 'style="border:0;background:none;color:#1D4E89;font-weight:600;padding:0">Повернути')
s = s.replace("background:#2E6B57;color:#fff;font-weight:500;font-size:14px", "background:#0B2545;color:#F6F1E8;font-weight:500;font-size:14px")
s = s.replace("color:${s.syncing ? '#1B2230' : (syncDone ? '#2E6B57' : '#fff')}", "color:${s.syncing ? '#1B2230' : (syncDone ? '#0B2545' : '#F6F1E8')}")
s = s.replace("background:#E6ECF4;color:#2E6B57;font-weight:500\">{{ goalBtn }}", "background:#E6ECF4;color:#0B2545;font-weight:500\">{{ goalBtn }}")
s = s.replace("#2E6B57", "#0B2545")
# currency chips: selected = brand (CMP-64)
s = s.replace("border:1px solid ${c === s.cur ? '#1B2230' : '#E5E5E2'};background:${c === s.cur ? '#1B2230' : '#fff'};color:${c === s.cur ? '#fff' : '#1B2230'}",
              "border:1px solid ${c === s.cur ? '#0B2545' : '#7B8494'};background:${c === s.cur ? '#0B2545' : '#fff'};color:${c === s.cur ? '#F6F1E8' : '#1B2230'}")
assert "#2E6B57" not in s

# --- header
s = s.replace("<title>Дизайн-система · Рух</title>", "<title>Дизайн-система v2 · Рух</title>")
s = s.replace(">Рух · живі приклади</h1>", ">Рух · v2</h1>")
s = s.replace("Willowsum · дизайн-система · Пропозиція", "Willowsum · дизайн-система")
s = s.replace("Тривалості: 120 мс наведення, 200 мс стан, 320 мс поява, 600 мс числа; крива cubic-bezier(.2,.7,.2,1). Із «зменшеним рухом» усе стає миттєвим (DS-13).",
              "Кольори v2: нічний синій, шкала цілі, теплі нейтралі DS-06. Тривалості й криві — у таблиці внизу. Із «зменшеним рухом» усе стає миттєвим (DS-13).")

# --- number count example: change sign ▲ appears after the number settles
s = s.replace('<div style="font-size:50px;font-weight:300;letter-spacing:-.02em;margin-top:8px">{{ countValue }}</div>',
              '<div style="display:flex;align-items:baseline;gap:16px;margin-top:8px"><div style="font-size:50px;font-weight:300;letter-spacing:-.02em">{{ countValue }}</div><span style="{{ deltaStyle }}"><span style="font-size:.74em;vertical-align:2px">▲</span> 0,8' + NB + '% за грудень</span></div>')
s = s.replace("600 мс, цифри табличні — ширина не тремтить.", "600 мс, цифри табличні — ширина не тремтить; зміна ▲▼ з’являється після цифр.")
s = s.replace("countValue: this.fmt(this.state.shown, s.cur),",
              "countValue: this.fmt(this.state.shown, s.cur),\n      deltaStyle: `color:#2F7A4F;font-size:16px;font-weight:500;white-space:nowrap;transition:opacity .2s ${ease};opacity:${this.raf && Math.abs(this.state.shown - this.target) > 1 ? 0 : 1}`,")
s = s.replace("countTo(target) {\n    cancelAnimationFrame(this.raf);", "countTo(target) {\n    this.target = target;\n    cancelAnimationFrame(this.raf);")

# --- 11: line chart draws in; tooltip follows the pointer
V = [371800, 375200, 379300, 377400, 384600, 389200, 394100, 391500, 398700, 402900, 408600, 412380]
M = ["груд.", "січ.", "лют.", "бер.", "квіт.", "трав.", "черв.", "лип.", "серп.", "вер.", "жовт.", "груд."]
W, H, PL, PR, PT, PB = 720, 210, 8, 64, 12, 26
lo, hi = 360000, 420000
X = lambda i: PL + i * (W - PL - PR) / (len(V) - 1)
Y = lambda v: PT + (hi - v) / (hi - lo) * (H - PT - PB)
pts = " ".join(f"{X(i):.1f},{Y(v):.1f}" for i, v in enumerate(V))
area = f"M{X(0):.1f},{H-PB} L" + " L".join(f"{X(i):.1f},{Y(v):.1f}" for i, v in enumerate(V)) + f" L{X(len(V)-1):.1f},{H-PB} Z"
grid = "".join(f'<line x1="{PL}" x2="{W-PR+8}" y1="{Y(t):.1f}" y2="{Y(t):.1f}" stroke="#E5E5E2"/><text x="{W-PR+14}" y="{Y(t)+4:.1f}" font-size="12" fill="#566174">{t//1000}{NB}тис.</text>' for t in (380000, 400000, 420000))
xl = "".join(f'<text x="{X(i):.1f}" y="{H-6}" font-size="12" fill="#566174" text-anchor="middle">{m}</text>' for i, m in enumerate(M) if i % 2 == 0 or i == len(M) - 1)
chart = f'''<section style="margin-top:20px;background:#fff;border:1px solid #E5E5E2;border-radius:20px;padding:24px;box-shadow:0 1px 2px rgba(20,24,30,.04),0 8px 24px rgba(20,24,30,.05);display:flex;gap:32px;align-items:flex-start">
<div style="width:260px;flex:0 0 260px"><div style="font-size:11px;letter-spacing:.14em;color:#566174;font-weight:500">11 · ЛІНІЯ МАЛЮЄТЬСЯ, ПІДКАЗКА ЙДЕ ЗА КУРСОРОМ</div>
<p style="font-size:13px;color:#566174;margin:12px 0 0">Лінія проходить зліва направо за 600 мс, заливка 18 % проявляється після неї. Наведіть курсор на графік — точка й підказка переходять до найближчого місяця за 120 мс. Де: банери розділів, «Темп місяця», зміна періоду.</p>
<button type="button" onClick="{{ redraw }}" style="margin-top:16px;height:36px;padding:0 14px;border-radius:12px;border:1px solid #7B8494;background:#fff;color:#1B2230">Перемалювати</button></div>
<div style="position:relative;flex:1" onPointerMove="{{ chartMove }}" onPointerLeave="{{ chartLeave }}">
<svg width="{W}" height="{H}" viewBox="0 0 {W} {H}" role="img" aria-label="Чистий капітал за 12 місяців" style="display:block;overflow:visible">
<defs><linearGradient id="m2fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5872D2" stop-opacity=".18"/><stop offset="1" stop-color="#5872D2" stop-opacity=".02"/></linearGradient></defs>
{grid}{xl}
<path d="{area}" fill="url(#m2fill)" style="{{{{ areaStyle }}}}"/>
<polyline points="{pts}" fill="none" stroke="#5872D2" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" pathLength="1" style="{{{{ lineStyle }}}}"/>
<line x1="0" x2="0" y1="{PT}" y2="{H-PB}" stroke="rgba(27,34,48,.35)" style="{{{{ cursorStyle }}}}"/>
<circle r="5.5" cx="0" cy="0" fill="#5872D2" stroke="#fff" stroke-width="2" style="{{{{ dotStyle }}}}"/>
</svg>
<div style="{{{{ tipStyle }}}}"><div style="font-size:12.5px;font-weight:600">{{{{ tipMonth }}}}</div><div style="display:flex;justify-content:space-between;gap:16px;font-size:12.5px;margin-top:4px"><span style="color:#566174">Чистий капітал</span><b style="font-weight:600">{{{{ tipValue }}}}</b></div></div>
</div></section>'''

# --- 12: toast enters and leaves
toast = '''<section style="margin-top:20px;display:grid;grid-template-columns:1fr 1fr;gap:20px">
<div style="background:#fff;border:1px solid #E5E5E2;border-radius:20px;padding:24px;box-shadow:0 1px 2px rgba(20,24,30,.04),0 8px 24px rgba(20,24,30,.05)">
<div style="font-size:11px;letter-spacing:.14em;color:#566174;font-weight:500">12 · ТОСТ ВИЇЖДЖАЄ ЗНИЗУ</div>
<div style="height:120px;position:relative;overflow:hidden;border-radius:14px;background:#F6F6F4;margin-top:12px">
<div style="{{ toastStyle }}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#7FD3A0" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg><span>Транзакцію збережено</span><span style="color:#B9C7DA;font-weight:600;margin-left:12px">Повернути</span></div>
</div>
<div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px"><p style="font-size:13px;color:#566174;margin:0;max-width:300px">Поява 320 мс знизу, зникає за 200 мс через 5 с або одразу після «Повернути».</p><button type="button" onClick="{{ showToast }}" style="height:36px;padding:0 14px;border-radius:12px;border:1px solid #7B8494;background:#fff;color:#1B2230">Зберегти</button></div>
</div>
<div style="background:#fff;border:1px solid #E5E5E2;border-radius:20px;padding:24px;box-shadow:0 1px 2px rgba(20,24,30,.04),0 8px 24px rgba(20,24,30,.05)">
<div style="font-size:11px;letter-spacing:.14em;color:#566174;font-weight:500">13 · ДІАЛОГ І ЗАТЕМНЕННЯ</div>
<div style="height:120px;position:relative;overflow:hidden;border-radius:14px;background:#F6F6F4;margin-top:12px">
<div style="{{ scrimStyle }}"></div>
<div style="{{ dialogStyle }}"><div style="font-size:14px;font-weight:600">Видалити «Будинок у Ворзелі»?</div><div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px"><span style="height:30px;padding:0 12px;border-radius:10px;border:1px solid #7B8494;display:inline-flex;align-items:center;font-size:13px">Скасувати</span><span style="height:30px;padding:0 12px;border-radius:10px;background:#B23A3A;color:#fff;display:inline-flex;align-items:center;font-size:13px;font-weight:600">Видалити</span></div></div>
</div>
<div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px"><p style="font-size:13px;color:#566174;margin:0;max-width:300px">Затемнення 200 мс; вікно росте з 96 % і проявляється за 240 мс; закривається вдвічі швидше.</p><button type="button" onClick="{{ toggleDialog }}" style="height:36px;padding:0 14px;border-radius:12px;border:1px solid #7B8494;background:#fff;color:#1B2230">{{ dialogBtn }}</button></div>
</div></section>'''

# --- tokens table
rows = [("motion-instant", "0 мс", "—", "«зменшений рух»: усе миттєво"), ("motion-fast", "120 мс", "standard", "наведення, натискання, підказка"),
        ("motion-base", "200 мс", "standard", "стани, вкладки, меню, перемикач"), ("motion-enter", "320 мс", "enter", "поява картки, тосту, пошуку"),
        ("motion-exit", "200 мс", "exit", "зникнення: швидше за появу"), ("motion-data", "600 мс", "enter", "числа, смуги, лінія графіка"),
        ("motion-spring", "500 мс", "spring", "лише для перетягування")]
curves = [("standard", "cubic-bezier(.2,.7,.2,1)"), ("enter", "cubic-bezier(.2,.7,.2,1)"), ("exit", "cubic-bezier(.4,0,1,1)"), ("spring", "cubic-bezier(.3,1.6,.5,1)")]
tbl = ('<section style="margin-top:20px;background:#fff;border:1px solid #E5E5E2;border-radius:20px;padding:24px;box-shadow:0 1px 2px rgba(20,24,30,.04),0 8px 24px rgba(20,24,30,.05);display:grid;grid-template-columns:1.6fr 1fr;gap:40px">'
       '<div><div style="font-size:11px;letter-spacing:.14em;color:#566174;font-weight:500">ТОКЕНИ РУХУ · DS-13</div>'
       + "".join(f'<div style="display:grid;grid-template-columns:140px 70px 80px 1fr;gap:12px;font-size:13.5px;padding:9px 0;border-top:{"0" if i == 0 else "1px solid #EFEFEC"};margin-top:{"10px" if i == 0 else "0"}"><b style="font-weight:600">{a}</b><span>{b}</span><span style="color:#566174">{c}</span><span>{d}</span></div>' for i, (a, b, c, d) in enumerate(rows))
       + '</div><div><div style="font-size:11px;letter-spacing:.14em;color:#566174;font-weight:500">КРИВІ</div>'
       + "".join(f'<div style="display:flex;justify-content:space-between;font-size:13.5px;padding:9px 0;border-top:{"0" if i == 0 else "1px solid #EFEFEC"};margin-top:{"10px" if i == 0 else "0"}"><b style="font-weight:600">{a}</b><span style="color:#566174">{b}</span></div>' for i, (a, b) in enumerate(curves))
       + '<p style="font-size:13px;color:#566174;margin:14px 0 0">Рух показує зв’язок: звідки з’явилось і куди зникло. Без руху заради руху, без анімації сум під час введення.</p></div></section>')

s = s.replace("</section>\n</div>\n</x-dc>", "</section>\n" + chart + toast + tbl + "\n</div>\n</x-dc>", 1)

# --- logic for 11–13
s = s.replace("dx: 0, tilt: 0, dragging: false, goal: 1240, cur: 'EUR', shown: 412380 };",
              "dx: 0, tilt: 0, dragging: false, goal: 1240, cur: 'EUR', shown: 412380, draw: 1, hi: -1, toast: false, dialog: false };")
s = s.replace("componentWillUnmount() { clearTimeout(this.holdT);", "componentWillUnmount() { clearTimeout(this.toastT); clearTimeout(this.holdT);")
js_x = "[" + ",".join(f"{X(i):.1f}" for i in range(len(V))) + "]"
js_y = "[" + ",".join(f"{Y(v):.1f}" for v in V) + "]"
js_v = "[" + ",".join(str(v) for v in V) + "]"
js_m = "[" + ",".join(f"'{m} {2025 if i == 0 else 2026} р.'" for i, m in enumerate(M)) + "]"
s = s.replace("      countValue: this.fmt(this.state.shown, s.cur),", f"""      redraw: () => this.setState({{ draw: s.draw + 1 }}),
      lineStyle: `stroke-dasharray:1;stroke-dashoffset:0;animation:${{this.reduced() ? 'none' : (s.draw % 2 ? 'm2drawA' : 'm2drawB') + ' .6s ' + ease + ' both'}}`,
      areaStyle: `animation:${{this.reduced() ? 'none' : (s.draw % 2 ? 'm2fadeA' : 'm2fadeB') + ' .32s ' + ease + ' .45s both'}}`,
      chartMove: (e) => {{ const r = e.currentTarget.getBoundingClientRect(), x = e.clientX - r.left, xs = {js_x};
        let k = 0; for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - x) < Math.abs(xs[k] - x)) k = i;
        if (k !== this.state.hi) this.setState({{ hi: k }}); }},
      chartLeave: () => this.setState({{ hi: -1 }}),
      cursorStyle: `transform:translateX(${{s.hi < 0 ? 0 : {js_x}[s.hi]}}px);opacity:${{s.hi < 0 ? 0 : 1}};transition:transform .12s ${{ease}},opacity .12s`,
      dotStyle: `transform:translate(${{s.hi < 0 ? {X(len(V)-1):.1f} : {js_x}[s.hi]}}px,${{s.hi < 0 ? {Y(V[-1]):.1f} : {js_y}[s.hi]}}px);transition:transform .12s ${{ease}}`,
      tipStyle: `position:absolute;top:0;left:0;width:210px;padding:10px 12px;border-radius:12px;background:#fff;border:1px solid #E5E5E2;box-shadow:0 4px 8px rgba(20,24,30,.06),0 16px 40px rgba(20,24,30,.10);pointer-events:none;opacity:${{s.hi < 0 ? 0 : 1}};transform:translate(${{s.hi < 0 ? 0 : Math.min({W - 220}, Math.max(0, {js_x}[s.hi] - 105))}}px,${{s.hi < 0 ? 0 : {js_y}[s.hi] - 78}}px);transition:transform .12s ${{ease}},opacity .12s`,
      tipMonth: s.hi < 0 ? '' : {js_m}[s.hi],
      tipValue: s.hi < 0 ? '' : this.fmt({js_v}[s.hi]),
      showToast: () => {{ clearTimeout(this.toastT); this.setState({{ toast: true }}); this.toastT = setTimeout(() => this.setState({{ toast: false }}), 5000); }},
      toastStyle: `position:absolute;left:50%;bottom:14px;display:flex;align-items:center;gap:10px;height:42px;padding:0 16px;border-radius:12px;background:#1B2230;color:#fff;font-size:13.5px;white-space:nowrap;box-shadow:0 4px 8px rgba(20,24,30,.06),0 16px 40px rgba(20,24,30,.14);transform:translate(-50%,${{s.toast ? 0 : 70}}px);opacity:${{s.toast ? 1 : 0}};transition:transform ${{s.toast ? '.32s ' + ease : '.2s cubic-bezier(.4,0,1,1)'}},opacity ${{s.toast ? '.32s' : '.2s'}}`,
      toggleDialog: () => this.setState({{ dialog: !s.dialog }}),
      dialogBtn: s.dialog ? 'Закрити' : 'Відкрити',
      scrimStyle: `position:absolute;inset:0;background:rgba(27,34,48,.4);opacity:${{s.dialog ? 1 : 0}};transition:opacity .2s`,
      dialogStyle: `position:absolute;left:50%;top:50%;width:300px;padding:14px 16px;border-radius:16px;background:#fff;box-shadow:0 24px 60px rgba(20,24,30,.22);transform:translate(-50%,-50%) scale(${{s.dialog ? 1 : .96}});opacity:${{s.dialog ? 1 : 0}};transition:transform ${{s.dialog ? '.24s ' + ease : '.12s cubic-bezier(.4,0,1,1)'}},opacity ${{s.dialog ? '.24s' : '.12s'}}`,
      countValue: this.fmt(this.state.shown, s.cur),""", 1)
s = s.replace("@keyframes fadeUp", "@keyframes m2drawA{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}\n@keyframes m2drawB{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}\n@keyframes m2fadeA{from{opacity:0}to{opacity:1}}\n@keyframes m2fadeB{from{opacity:0}to{opacity:1}}\n@keyframes fadeUp", 1)
# deltaStyle reads this.raf: keep a flag instead
s = s.replace("opacity:${this.raf && Math.abs(this.state.shown - this.target) > 1 ? 0 : 1}", "opacity:${this.target !== undefined && Math.abs(this.state.shown - this.target) > 1 ? 0 : 1}")
s = s.replace('"height":1180', '"height":HEIGHT')
# tabs: centre each label in its cell and size the underline from the cell, so it lines up whatever the font metrics
for x, y in [("this.tabW = [104, 72, 118, 82];", "this.tabW = [108, 72, 124, 84];"),
             ("font-size:15px;text-align:left;padding:0;", "font-size:15px;text-align:center;padding:0;"),
             ("left:${left}px;width:${this.tabW[s.tab] - 24}px", "left:${left + 8}px;width:${this.tabW[s.tab] - 16}px")]:
    assert x in s, x; s = s.replace(x, y)

open(OUT, "w").write(s)
print("ok")

# ===== 14 · progress without percent; 15 · background processes by how much they block =====
s = open(OUT).read()
CARD = 'background:#fff;border:1px solid #E5E5E2;border-radius:20px;padding:24px;box-shadow:0 1px 2px rgba(20,24,30,.04),0 8px 24px rgba(20,24,30,.05)'
K = 'font-size:11px;letter-spacing:.14em;color:#566174;font-weight:500'
P = 'font-size:13px;color:#566174;margin:12px 0 0'
SPIN = '<span style="width:14px;height:14px;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;display:inline-block;animation:m2spin .8s linear infinite;flex:0 0 14px"></span>'
GHOST = 'height:34px;padding:0 12px;border-radius:10px;border:1px solid #7B8494;background:#fff;color:#1B2230;font-size:13px'
def _icon(kind):
    base = "width:16px;height:16px;flex:0 0 16px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;line-height:1;box-sizing:border-box;"
    return base + {"wait": "border:1.5px solid #C9CDD3;color:transparent",
                   "run": "border:2px solid #0B2545;border-right-color:transparent;color:transparent;animation:m2spin .8s linear infinite",
                   "done": "background:#2F7A4F;color:#fff",
                   "err": "background:#B23A3A;color:#fff"}[kind]
LEG = "".join(f'<span style="display:inline-flex;align-items:center;gap:6px"><span style="{_icon(k)}">{t}</span>{n}</span>' for k, t, n in [("wait", "", "очікує"), ("run", "", "триває"), ("done", "✓", "готово"), ("err", "!", "помилка")])
sec14 = f'''<section style="margin-top:20px;{CARD}">
<div style="{K}">14 · ПРОГРЕС БЕЗ ВІДСОТКІВ</div>
<p style="{P};max-width:900px">Коли тривалість невідома, не показуємо смугу й не вигадуємо відсотки. Три способи — від найтихішого до найдокладнішого.</p>
<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px;margin-top:16px">
<div style="border:1px solid #EFEFEC;border-radius:16px;padding:18px"><div style="font-size:14px;font-weight:600">А · Кнопка з кільцем</div>
<div style="height:96px;display:flex;align-items:center;justify-content:center"><button type="button" onClick="{{{{ indStart }}}}" aria-live="polite" style="{{{{ indStyle }}}}"><span style="{{{{ indSpin }}}}">{SPIN}</span><span>{{{{ indLabel }}}}</span></button></div>
<p style="{P}">Кнопка лишає ширину, текст змінюється на «Імпортуємо…», кільце крутиться. Потім — результат словами. Де: імпорт, збереження, вхід.</p></div>
<div style="border:1px solid #EFEFEC;border-radius:16px;padding:18px"><div style="font-size:14px;font-weight:600">Б · Етапи словами</div>
<div style="height:96px;display:flex;flex-direction:column;justify-content:center;gap:6px">
<sc-for list="{{{{ steps }}}}" as="st" hint-placeholder-count="3"><div style="{{{{ st.style }}}}"><span style="{{{{ st.iconStyle }}}}">{{{{ st.icon }}}}</span>{{{{ st.label }}}}{{{{ st.label2 }}}}</div></sc-for></div>
<div style="display:flex;gap:14px;margin-top:12px;font-size:12px;color:#566174;flex-wrap:wrap">{LEG}</div>
<div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;gap:8px"><p style="font-size:13px;color:#566174;margin:0;flex:1;min-width:0">Де: імпорт файлу, підключення банку.</p><button type="button" onClick="{{{{ stepsStart }}}}" style="{GHOST}">Запустити</button><button type="button" onClick="{{{{ stepsFail }}}}" style="{GHOST}">З помилкою</button></div></div>
<div style="border:1px solid #EFEFEC;border-radius:16px;padding:18px"><div style="font-size:14px;font-weight:600">В · Три крапки</div>
<div style="height:96px;display:flex;align-items:center;justify-content:center;gap:10px;font-size:14px;color:#566174"><span style="display:inline-flex;gap:4px"><span style="width:6px;height:6px;border-radius:3px;background:#0B2545;animation:m2dot 1.2s infinite"></span><span style="width:6px;height:6px;border-radius:3px;background:#0B2545;animation:m2dot 1.2s .2s infinite"></span><span style="width:6px;height:6px;border-radius:3px;background:#0B2545;animation:m2dot 1.2s .4s infinite"></span></span>AI готує відповідь</div>
<p style="{P}">Для коротких очікувань у тексті: відповідь AI, пошук, перевірка поля. Без кнопки й без блокування.</p></div>
</div></section>'''

def mini(level):
    return f'''<div style="position:relative;height:178px;border-radius:14px;background:#FBFBFA;border:1px solid #EFEFEC;overflow:hidden">
<div style="height:30px;display:flex;align-items:center;justify-content:space-between;padding:0 10px;border-bottom:1px solid #EFEFEC;background:#fff;font-size:11.5px"><b style="font-weight:600">Willowsum</b><span style="{{{{ bgHeader{level} }}}}"><span style="width:6px;height:6px;border-radius:3px;background:#1D4E89;animation:m2pulse 1.4s infinite"></span>Синхронізація банку</span></div>
<div style="padding:10px"><div style="position:relative;background:#fff;border:1px solid #EFEFEC;border-radius:10px;padding:10px 12px;overflow:hidden">
<div style="{{{{ bgLine{level} }}}}"></div>
<div style="font-size:10px;letter-spacing:.12em;color:#566174;font-weight:500">МОЖНА ВИТРАТИТИ</div><div style="{{{{ bgAmount{level} }}}}">3{NB}802{NB}€</div><div style="{{{{ bgNote{level} }}}}">перераховуємо за новим курсом…</div></div>
<div style="display:flex;gap:6px;margin-top:10px"><span style="height:28px;padding:0 10px;border-radius:8px;background:#E6ECF4;color:#0B2545;font-size:12px;display:inline-flex;align-items:center;white-space:nowrap">+ Витрата</span><span style="{{{{ bgImport{level} }}}}"><span style="{{{{ bgImportSpin{level} }}}}">{SPIN}</span>{{{{ bgImportLabel{level} }}}}</span></div></div>
<div style="{{{{ bgScrim{level} }}}}"><span style="color:#0B2545">{SPIN}</span><div style="font-size:13px;font-weight:600;margin-top:8px">Шифруємо документи…</div><div style="font-size:11.5px;color:#566174;margin-top:2px">не закривайте вкладку</div></div>
</div>'''
LV = [(1, "Блокує все", "Затемнення з кільцем і текстом поверх екрана; нічого не натискається. Лише коли дані можуть зіпсуватись: шифрування Сейфу, зміна ключа."),
      (2, "Блокує частину дій", "Заблоковано лише залежні кнопки: кільце й причина в підказці. Решта працює. Де: імпорт, поки йде інший імпорт."),
      (3, "Перераховує результат", "Старі цифри лишаються, але бліднуть; тонка біжуча риска зверху картки й підпис, що саме рахується. Де: зміна курсу, правил, періоду."),
      (4, "Тихий фон", "Лише тиха крапка й підпис у шапці; вміст не змінюється. Де: синхронізація банку, резервна копія, оновлення курсів.")]
sec15 = (f'<section style="margin-top:20px;{CARD}"><div style="{K}">15 · ФОНОВІ ПРОЦЕСИ: НАСКІЛЬКИ БЛОКУЮТЬ</div>'
         f'<p style="{P};max-width:900px">Один процес — один рівень. Що менше блокуємо, то тихіший сигнал. 1 — блокує все; 2 — лише залежні дії; 3 — нічого не блокує, але результат перераховується; 4 — фоновий процес, що ні на що не впливає. «Показати» вмикає стан на 3 с.</p>'
         '<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;margin-top:16px">'
         + "".join(f'<div><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;min-height:40px"><div style="font-size:14px;font-weight:600">{n} · {t}</div><button type="button" onClick="{{{{ bgRun{n} }}}}" style="{GHOST};flex:0 0 auto">Показати</button></div><div style="margin-top:10px">{mini(n)}</div><p style="{P}">{d}</p></div>' for n, t, d in LV)
         + '</div></section>')
s = s.replace('<section style="margin-top:20px;background:#fff;border:1px solid #E5E5E2;border-radius:20px;padding:24px;box-shadow:0 1px 2px rgba(20,24,30,.04),0 8px 24px rgba(20,24,30,.05);display:grid;grid-template-columns:1.6fr 1fr;gap:40px">',
              sec14 + sec15 + '<section style="margin-top:20px;background:#fff;border:1px solid #E5E5E2;border-radius:20px;padding:24px;box-shadow:0 1px 2px rgba(20,24,30,.04),0 8px 24px rgba(20,24,30,.05);display:grid;grid-template-columns:1.6fr 1fr;gap:40px">', 1)
s = s.replace("@keyframes fadeUp", "@keyframes m2spin{to{transform:rotate(360deg)}}\n@keyframes m2dot{0%,80%,100%{opacity:.25;transform:translateY(0)}40%{opacity:1;transform:translateY(-3px)}}\n@keyframes m2pulse{0%,100%{opacity:1}50%{opacity:.3}}\n@keyframes m2slide{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}\n@keyframes fadeUp", 1)
s = s.replace("toast: false, dialog: false };", "toast: false, dialog: false, ind: 0, step: -1, bg: 0 };", 1)
s = s.replace("componentWillUnmount() {", "componentWillUnmount() { clearTimeout(this.indT); clearInterval(this.stepI); clearTimeout(this.bgT);", 1)
STEPS = ["Читаємо файл", "Розпізнаємо операції", "Шукаємо дублікати"]
js = """      indStart: () => { if (s.ind === 1) return; this.setState({ ind: 1 }); clearTimeout(this.indT); this.indT = setTimeout(() => this.setState({ ind: 2 }), 2400); },
      indStyle: `display:inline-flex;align-items:center;justify-content:center;gap:8px;width:220px;height:44px;border-radius:12px;border:0;font-size:14px;font-weight:500;white-space:nowrap;transition:background .2s ${ease},color .2s;background:${s.ind === 2 ? '#E6ECF4' : '#0B2545'};color:${s.ind === 2 ? '#0B2545' : '#F6F1E8'};cursor:${s.ind === 1 ? 'progress' : 'pointer'}`,
      indSpin: `display:${s.ind === 1 ? 'inline-flex' : 'none'}`,
      indLabel: s.ind === 1 ? 'Імпортуємо…' : (s.ind === 2 ? '✓ 412 операцій додано' : 'Імпортувати файл'),
      stepsStart: () => { clearInterval(this.stepI); this.setState({ step: 0, errAt: -1 }); this.stepI = setInterval(() => { const n = this.state.step + 1; this.setState({ step: n }); if (n >= 3) clearInterval(this.stepI); }, 1200); },
      stepsFail: () => { clearInterval(this.stepI); this.setState({ step: 0, errAt: -1 }); this.stepI = setInterval(() => { if (this.state.step === 1) { clearInterval(this.stepI); this.setState({ errAt: 1 }); return; } this.setState({ step: this.state.step + 1 }); }, 1200); },
      steps: STEPS.map((l, i) => ({ label: l,
        style: `display:flex;align-items:center;gap:8px;font-size:13.5px;color:${s.errAt === i ? '#B23A3A' : (s.step === i ? '#1B2230' : (s.step > i ? '#566174' : '#8A909B'))};font-weight:${s.step === i ? 600 : 400};transition:color .2s`,
        iconStyle: this.stepIcon(s.errAt === i ? 'err' : (s.step > i ? 'done' : (s.step === i && s.errAt < 0 ? 'run' : 'wait'))),
        icon: s.errAt === i ? '!' : (s.step > i ? '✓' : ''),
        label2: s.errAt === i ? ' — файл пошкоджено' : '' })),
"""
for n in (1, 2, 3, 4):
    js += f"""      bgRun{n}: () => {{ clearTimeout(this.bgT); this.setState({{ bg: {n} }}); this.bgT = setTimeout(() => this.setState({{ bg: 0 }}), 3000); }},
      bgHeader{n}: `display:inline-flex;align-items:center;gap:6px;color:#566174;transition:opacity .2s;opacity:${{s.bg === {n} && {n} === 4 ? 1 : 0}}`,
      bgLine{n}: `position:absolute;left:0;top:0;height:2px;width:40%;background:#5872D2;opacity:${{s.bg === {n} && {n} === 3 ? 1 : 0}};animation:m2slide 1.2s ${{ease}} infinite`,
      bgAmount{n}: `font-size:22px;font-weight:300;margin-top:2px;transition:opacity .2s;opacity:${{s.bg === {n} && {n} === 3 ? .45 : 1}}`,
      bgNote{n}: `font-size:11px;color:#566174;height:14px;transition:opacity .2s;opacity:${{s.bg === {n} && {n} === 3 ? 1 : 0}}`,
      bgImport{n}: `white-space:nowrap;height:28px;padding:0 10px;border-radius:8px;border:1px solid #7B8494;font-size:12px;display:inline-flex;align-items:center;gap:6px;background:#fff;color:${{s.bg === {n} && {n} === 2 ? '#8A909B' : '#1B2230'}};${{s.bg === {n} && {n} === 2 ? 'background:#EEEFF2;border-color:transparent' : ''}}`,
      bgImportSpin{n}: `display:${{s.bg === {n} && {n} === 2 ? 'inline-flex' : 'none'}};transform:scale(.8)`,
      bgImportLabel{n}: s.bg === {n} && {n} === 2 ? 'Імпорт триває…' : 'Імпорт',
      bgScrim{n}: `position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;background:rgba(251,251,250,.86);backdrop-filter:blur(2px);text-align:center;transition:opacity .2s ${{ease}};opacity:${{s.bg === {n} && {n} === 1 ? 1 : 0}};pointer-events:${{s.bg === {n} && {n} === 1 ? 'auto' : 'none'}}`,
"""
js = js.replace("STEPS.map", "[" + ",".join(f"'{x}'" for x in STEPS) + "].map")
s = s.replace("      countValue: this.fmt(this.state.shown, s.cur),", js + "      countValue: this.fmt(this.state.shown, s.cur),", 1)
s = s.replace('"height":HEIGHT', '"height":HEIGHT')
open(OUT, "w").write(s)
print("ok2")

# ===== 4 · usage bar fills from zero, colour walks the limit scale =====
s = open(OUT).read()
old = '<div style="height:8px;border-radius:4px;background:#F1F1EF;overflow:hidden"><div style="height:8px;width:83%;border-radius:4px;background:#D9C21A;transition:width .6s cubic-bezier(.2,.7,.2,1)"></div></div>'
assert old in s
s = s.replace(old, '<div style="display:flex;justify-content:space-between;font-size:12px;color:#566174;margin-top:2px"><span>використано лімітів</span><span style="font-feature-settings:\'tnum\' 1">{{ usagePct }}</span></div><div style="height:8px;border-radius:4px;background:#F1F1EF;overflow:hidden"><div style="{{ usageBar }}"></div></div>')
a = "Ті самі розміри, що й у даних, — нічого не стрибає."
assert a in s
s = s.replace(a, "Ті самі розміри, що й у даних. Смуга росте від нуля, колір іде шкалою ліміту.")
s = s.replace("toast: false, dialog: false,", "toast: false, dialog: false, usage: 83,", 1)
s = s.replace("componentWillUnmount() {", "componentDidMount() { this.mountT = setTimeout(() => this.fillUsage(83), 500); }\n  componentWillUnmount() { clearTimeout(this.mountT); cancelAnimationFrame(this.uRaf);", 1)
s = s.replace("  reduced() {", """  usageColor(p) {
    const st = [[0, '#0E7A3B'], [30, '#34A853'], [55, '#7CC242'], [75, '#C9C21A'], [95, '#FBBC05'], [100, '#FBBC05']];
    for (let i = 1; i < st.length; i++) if (p <= st[i][0]) {
      const [p0, a] = st[i - 1], [p1, b] = st[i], t = p1 === p0 ? 0 : (p - p0) / (p1 - p0);
      const h = (c, k) => parseInt(c.slice(1 + 2 * k, 3 + 2 * k), 16);
      return '#' + [0, 1, 2].map((k) => Math.round(h(a, k) + (h(b, k) - h(a, k)) * t).toString(16).padStart(2, '0')).join('');
    }
    return '#FBBC05';
  }
  fillUsage(target) {
    cancelAnimationFrame(this.uRaf);
    if (this.reduced()) { this.setState({ usage: target }); return; }
    const t0 = performance.now(), d = 900;
    const step = (t) => { const k = Math.min(1, (t - t0) / d), e = 1 - Math.pow(1 - k, 3);
      this.setState({ usage: target * e }); if (k < 1) this.uRaf = requestAnimationFrame(step); };
    this.setState({ usage: 0 }); this.uRaf = requestAnimationFrame(step);
  }
  reduced() {""", 1)
old = "this.loadT = setTimeout(() => this.setState({ loading: false }), 1200); },"
assert old in s
s = s.replace(old, "this.loadT = setTimeout(() => { this.setState({ loading: false }); this.fillUsage(83); }, 1200); },")
s = s.replace("      countValue: this.fmt(this.state.shown, s.cur),",
              "      usagePct: `${Math.round(s.usage)}\\u00A0%`,\n      usageBar: `height:8px;border-radius:4px;width:${s.usage}%;background:${this.usageColor(s.usage)}`,\n      countValue: this.fmt(this.state.shown, s.cur),", 1)
open(OUT, "w").write(s)
print("ok3")

# ===== CMP-01: labels never wrap, buttons never shrink; loading keeps the label and width =====
s = open(OUT).read()
s = s.replace("button{font:inherit;cursor:pointer}", "button{font:inherit;cursor:pointer;white-space:nowrap;flex-shrink:0}", 1)
s = s.replace('<p style="font-size:13px;color:#566174;margin:0;max-width:240px">Смуга доїжджає', '<p style="font-size:13px;color:#566174;margin:0;flex:1;min-width:0;padding-right:12px">Смуга доїжджає', 1)
s = s.replace('<p style="font-size:13px;color:#566174;margin:0;max-width:240px">Ті самі розміри', '<p style="font-size:13px;color:#566174;margin:0;flex:1;min-width:0;padding-right:12px">Ті самі розміри', 1)
old = "indLabel: s.ind === 1 ? 'Імпортуємо…' : (s.ind === 2 ? '✓ 412 операцій додано' : 'Імпортувати файл'),"
assert old in s
s = s.replace(old, "indLabel: 'Імпортувати файл',\n      indDone: `font-size:13px;color:#2F7A4F;margin-top:10px;height:18px;transition:opacity .2s;opacity:${s.ind === 2 ? 1 : 0}`,")
s = s.replace("background:${s.ind === 2 ? '#E6ECF4' : '#0B2545'};color:${s.ind === 2 ? '#0B2545' : '#F6F1E8'};cursor:${s.ind === 1 ? 'progress' : 'pointer'}",
              "background:#0B2545;color:#F6F1E8;cursor:${s.ind === 1 ? 'progress' : 'pointer'}")
old = '<div style="height:96px;display:flex;align-items:center;justify-content:center"><button type="button" onClick="{{ indStart }}" aria-live="polite" style="{{ indStyle }}"><span style="{{ indSpin }}">'
assert old in s
s = s.replace(old, '<div style="height:96px;display:flex;flex-direction:column;align-items:center;justify-content:center"><button type="button" onClick="{{ indStart }}" aria-busy="{{ indBusy }}" style="{{ indStyle }}"><span style="{{ indSpin }}">')
s = s.replace("<span>{{ indLabel }}</span></button></div>", "<span>{{ indLabel }}</span></button><div role=\"status\" style=\"{{ indDone }}\">✓ Додано 412 операцій</div></div>", 1)
s = s.replace("      indSpin:", "      indBusy: String(s.ind === 1),\n      indSpin:", 1)
s = s.replace("Кнопка лишає ширину, текст змінюється на «Імпортуємо…», кільце крутиться. Потім — результат словами.",
              "За CMP-01 підпис і ширина не змінюються, з’являється кільце, повторні натискання не діють. Результат — словами під кнопкою.")
open(OUT, "w").write(s)
print("ok4")

# ===== 11 · redraw driven by JS frames (restarting CSS animations is not reliable in the runtime) =====
s = open(OUT).read()
for a, b in [
    ("redraw: () => this.setState({ draw: s.draw + 1 }),", "redraw: () => this.drawLine(),"),
    ("lineStyle: `stroke-dasharray:1;stroke-dashoffset:0;animation:${this.reduced() ? 'none' : (s.draw % 2 ? 'm2drawA' : 'm2drawB') + ' .6s ' + ease + ' both'}`,",
     "lineStyle: `stroke-dasharray:1 1;stroke-dashoffset:${(1 - s.lineP).toFixed(4)}`,"),
    ("areaStyle: `animation:${this.reduced() ? 'none' : (s.draw % 2 ? 'm2fadeA' : 'm2fadeB') + ' .32s ' + ease + ' .45s both'}`,",
     "areaStyle: `opacity:${Math.max(0, (s.lineP - .6) / .4).toFixed(3)}`,"),
    ("ind: 0, step: -1, bg: 0 };", "ind: 0, step: -1, errAt: -1, bg: 0, lineP: 1 };"),
    ("componentWillUnmount() {", "componentWillUnmount() { cancelAnimationFrame(this.lRaf);"),
    ("  reduced() {", """  stepIcon(kind) {
    const base = 'width:16px;height:16px;flex:0 0 16px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;line-height:1;box-sizing:border-box;';
    return base + ({ wait: 'border:1.5px solid #C9CDD3;color:transparent', run: 'border:2px solid #0B2545;border-right-color:transparent;color:transparent;animation:m2spin .8s linear infinite',
      done: 'background:#2F7A4F;color:#fff', err: 'background:#B23A3A;color:#fff' })[kind];
  }
  drawLine() {
    cancelAnimationFrame(this.lRaf);
    if (this.reduced()) { this.setState({ lineP: 1 }); return; }
    const t0 = performance.now(), d = 900;
    const step = (t) => { const k = Math.min(1, (t - t0) / d), e = 1 - Math.pow(1 - k, 3);
      this.setState({ lineP: e }); if (k < 1) this.lRaf = requestAnimationFrame(step); };
    this.setState({ lineP: 0 }); this.lRaf = requestAnimationFrame(step);
  }
  reduced() {"""),
    ("this.mountT = setTimeout(() => this.fillUsage(83), 500);", "this.mountT = setTimeout(() => { this.fillUsage(83); this.drawLine(); }, 500);"),
]:
    assert a in s, a[:60]; s = s.replace(a, b, 1)
s = s.replace("Лінія проходить зліва направо за 600 мс, заливка 18 % проявляється після неї.", "Лінія проходить зліва направо за 900 мс і сповільнюється в кінці, заливка 18 % проявляється наприкінці.")
open(OUT, "w").write(s)
print("ok5")

# ===== 8 · drag: always release, never leave a selection behind =====
s = open(OUT).read()
for a, b in [
    ('onPointerUp="{{ dragEnd }}" onPointerCancel="{{ dragEnd }}"', 'onPointerUp="{{ dragEnd }}" onPointerCancel="{{ dragEnd }}" onLostPointerCapture="{{ dragEnd }}"'),
    ("dragStart: (e) => { e.currentTarget.setPointerCapture && e.currentTarget.setPointerCapture(e.pointerId);",
     "dragStart: (e) => { e.preventDefault && e.preventDefault(); try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_) {}\n        const up = () => { window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); this.endDrag(); };\n        window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);"),
    ("dragEnd: () => this.setState({ dragging: false, dx: 0, tilt: 0 }),", "dragEnd: () => this.endDrag(),"),
    ("cursor:grab;user-select:none;touch-action:none;", "cursor:${s.dragging ? 'grabbing' : 'grab'};user-select:none;-webkit-user-select:none;touch-action:none;outline:none;"),
    ("  drawLine() {", """  endDrag() {
    if (typeof window !== 'undefined' && window.getSelection) { const sel = window.getSelection(); sel && sel.removeAllRanges && sel.removeAllRanges(); }
    if (typeof document !== 'undefined' && document.activeElement && document.activeElement.blur) document.activeElement.blur();
    if (this.state.dragging || this.state.dx || this.state.tilt) this.setState({ dragging: false, dx: 0, tilt: 0 });
  }
  drawLine() {"""),
    ("Нахил залежить від швидкості, після відпускання — пружиною на місце.", "Нахил залежить від швидкості. Відпустили де завгодно — картка пружиною повертається на місце, тінь і курсор стають звичайними."),
]:
    assert a in s, a[:60]; s = s.replace(a, b, 1)
open(OUT, "w").write(s)
print("ok6")

# ===== 7 · search: real field and explicit collapse rules =====
s = open(OUT).read()
for a, b in [
    ('<span style="{{ searchText }}">Знайти або запитати…</span>',
     '<input type="search" aria-label="Знайти або запитати" placeholder="Знайти або запитати…" value="{{ q }}" onInput="{{ qInput }}" onKeyDown="{{ qKey }}" onBlur="{{ qBlur }}" style="{{ searchText }}"><button type="button" aria-label="Очистити" onMouseDown="{{ qClearDown }}" onClick="{{ qClear }}" style="{{ clearStyle }}">×</button>'),
    ("toggleSearch: () => this.setState({ search: !s.search }),",
     """toggleSearch: (e) => { const box = e.currentTarget.parentElement;
        if (s.search && !s.q) { this.setState({ search: false }); return; }
        this.setState({ search: true }); setTimeout(() => { const i = box && box.querySelector('input'); i && i.focus(); }, 60); },
      q: s.q,
      qInput: (e) => this.setState({ q: e.target.value }),
      qKey: (e) => { if (e.key === 'Escape') { this.setState({ q: '', search: false }); e.target.blur(); } },
      qBlur: () => { clearTimeout(this.blurT); this.blurT = setTimeout(() => { if (!this.state.q && !this.keepOpen) this.setState({ search: false }); this.keepOpen = false; }, 150); },
      qClearDown: () => { this.keepOpen = true; },
      qClear: (e) => { this.setState({ q: '' }); const i = e.currentTarget.parentElement.querySelector('input'); i && i.focus(); },
      clearStyle: `width:28px;height:28px;flex:0 0 28px;border:0;background:none;color:#566174;font-size:18px;line-height:1;display:${s.search && s.q ? 'flex' : 'none'};align-items:center;justify-content:center`,"""),
    ("searchText: `font-size:14px;color:#566174;white-space:nowrap;", "searchText: `flex:1;min-width:0;border:0;outline:none;background:transparent;font:inherit;font-size:14px;color:#1B2230;white-space:nowrap;"),
    ("search: false,", "search: false, q: '',"),
    ("componentWillUnmount() {", "componentWillUnmount() { clearTimeout(this.blurT);"),
    ("Іконка в шапці розгортається в поле пошуку й питань до AI; Esc або клік — згортає.",
     "Згортається, коли: Esc; клік поза полем, якщо воно порожнє; клік на лупу при порожньому полі; вибрано результат. З текстом не згортається — спершу «×» очищає."),
]:
    assert a in s, a[:60]; s = s.replace(a, b, 1)
open(OUT, "w").write(s)
print("ok7")

# ===== 11 · step the line with a timer: animation frames may be paused in the canvas frame =====
s = open(OUT).read()
old = """    const t0 = performance.now(), d = 900;
    const step = (t) => { const k = Math.min(1, (t - t0) / d), e = 1 - Math.pow(1 - k, 3);
      this.setState({ lineP: e }); if (k < 1) this.lRaf = requestAnimationFrame(step); };
    this.setState({ lineP: 0 }); this.lRaf = requestAnimationFrame(step);"""
assert old in s
s = s.replace(old, """    clearTimeout(this.lT); this.lGen = (this.lGen || 0) + 1; const gen = this.lGen;
    const t0 = Date.now(), d = 900;
    const step = () => { if (gen !== this.lGen) return; const k = Math.max(0, Math.min(1, (Date.now() - t0) / d)), e = 1 - Math.pow(1 - k, 3);
      this.setState({ lineP: e }); if (k < 1) this.lT = setTimeout(step, 16); };
    this.setState({ lineP: 0 }); this.lT = setTimeout(step, 16);""")
s = s.replace("cancelAnimationFrame(this.lRaf);", "clearTimeout(this.lT);")
open(OUT, "w").write(s)
print("ok8")

# ===== 14Б · draw ✓ and ! as centred SVG, not font glyphs =====
s = open(OUT).read()
CHK = '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:block"><path d="M2.4 5.2 4.2 7 7.6 3.2"/></svg>'
BANG = '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M5 2.4v3.4"/><path d="M5 7.7v.01"/></svg>'
old = '<span style="{{ st.iconStyle }}">{{ st.icon }}</span>'
assert old in s
s = s.replace(old, '<span style="{{ st.iconStyle }}"><span style="{{ st.chk }}">' + CHK + '</span><span style="{{ st.bang }}">' + BANG + '</span></span>')
old = "        icon: s.errAt === i ? '!' : (s.step > i ? '✓' : ''),"
assert old in s
s = s.replace(old, "        chk: `display:${s.errAt !== i && s.step > i ? 'block' : 'none'}`,\n        bang: `display:${s.errAt === i ? 'block' : 'none'}`,")
# static legend glyphs
s = s.replace('<span style="width:16px;height:16px;flex:0 0 16px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;line-height:1;box-sizing:border-box;background:#2F7A4F;color:#fff">✓</span>',
              '<span style="width:16px;height:16px;flex:0 0 16px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;background:#2F7A4F">' + CHK + '</span>')
s = s.replace('<span style="width:16px;height:16px;flex:0 0 16px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;line-height:1;box-sizing:border-box;background:#B23A3A;color:#fff">!</span>',
              '<span style="width:16px;height:16px;flex:0 0 16px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;background:#B23A3A">' + BANG + '</span>')
assert s.count(CHK) == 2 and s.count(BANG) == 2, (s.count(CHK), s.count(BANG))
open(OUT, "w").write(s)
print("ok9")

# ===== CMP-75: link-styled actions are underlined =====
s = open(OUT).read()
old = 'style="border:0;background:none;color:#1D4E89;font-weight:600;padding:0">Повернути<'
assert s.count(old) == 1, s.count(old)
s = s.replace(old, 'style="border:0;background:none;color:#1D4E89;font-weight:600;padding:0;text-decoration:underline;text-underline-offset:.15em;text-decoration-thickness:1px;cursor:pointer;font:inherit;font-weight:600">Повернути<')
open(OUT, "w").write(s)
print("ok10")

# ===== tabs: natural widths with one gap; underline measured from the real buttons =====
s = open(OUT).read()
rep = [
 ('<div style="position:relative;display:flex;gap:0;border-bottom:1px solid #E5E5E2;width:100%">\n<sc-for list="{{ tabs }}" as="t" hint-placeholder-count="4">\n<button type="button" onClick="{{ t.pick }}" style="{{ t.style }}">{{ t.label }}</button>',
  '<div style="position:relative;display:flex;gap:28px;border-bottom:1px solid #E5E5E2;width:100%">\n<sc-for list="{{ tabs }}" as="t" hint-placeholder-count="4">\n<button type="button" data-mtab="1" onClick="{{ t.pick }}" style="{{ t.style }}">{{ t.label }}</button>'),
 ("this.tabW = [108, 72, 124, 84];", "this.tabM = [[0, 74], [102, 36], [166, 92], [286, 46]];"),
 ("let left = 0; for (let i = 0; i < s.tab; i++) left += this.tabW[i];", "const tm = this.tabM[s.tab];"),
 ("style: `width:${this.tabW[i]}px;height:40px;border:0;background:none;font-size:15px;text-align:center;padding:0;",
  "style: `height:40px;border:0;background:none;font-size:15px;padding:0;white-space:nowrap;"),
 ("left:${left + 8}px;width:${this.tabW[s.tab] - 16}px;", "left:${tm[0]}px;width:${tm[1]}px;"),
 ("componentDidMount() { this.mountT = setTimeout(() => {",
  "componentDidMount() { this.measT = setTimeout(() => { try { const els = document.querySelectorAll('[data-mtab]'); if (els.length === 4) { const x0 = els[0].offsetLeft; this.tabM = [...els].map(e => [e.offsetLeft - x0, e.offsetWidth]); this.setState({ tabMeasured: (this.state.tabMeasured || 0) + 1 }); } } catch (e) {} }, 120); this.mountT = setTimeout(() => {"),
 ("clearTimeout(this.mountT);", "clearTimeout(this.mountT); clearTimeout(this.measT);"),
]
for a, b in rep:
    assert s.count(a) == 1, a[:60]
    s = s.replace(a, b)
open(OUT, "w").write(s)
print("ok11")

# ===== tabs: one weight for all tabs so widths do not jump; fallback positions from real metrics =====
s = open(OUT).read()
for a, b in [("font-weight:${i === s.tab ? 600 : 400};transition:color .2s`", "font-weight:500;transition:color .2s`"),
             ("this.tabM = [[0, 74], [102, 36], [166, 92], [286, 46]];", "this.tabM = [[0, 64], [92, 35], [155, 80], [263, 42]];")]:
    assert s.count(a) == 1, a[:50]
    s = s.replace(a, b)
open(OUT, "w").write(s)
print("ok12")
s = open(OUT).read()
a = "this.tabM = [[0, 64], [92, 35], [155, 80], [263, 42]];"; assert s.count(a) == 1
s = s.replace(a, "this.tabM = [[0, 65], [93, 36], [157, 83], [268, 43]];"); open(OUT, "w").write(s); print("ok13")
