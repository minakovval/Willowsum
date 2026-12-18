#!/usr/bin/env python3
# Open colour questions of DS v2, each shown as options side by side on the same elements.
import os, sys, re, math
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen_ds2.py")).read()
exec(src[:src.rindex('if __name__ == "__main__"')])
OUTQ = sys.argv[1]

def opt(letter, title, sub, inner, rec=False):
    tag = f'<span style="margin-left:8px">{badge("моя порада", "info")}</span>' if rec else ""
    return (f'<div class="c" style="padding:20px 22px;box-shadow:none"><div style="display:flex;align-items:center;gap:10px"><span style="width:30px;height:30px;border-radius:9px;background:{INK};color:#fff;font-weight:600;display:inline-flex;align-items:center;justify-content:center">{letter}</span>'
            f'<div><div style="font-size:16px;font-weight:600">{title}{tag}</div><div style="font-size:12.5px;color:{MUT}">{sub}</div></div></div><div style="margin-top:16px">{inner}</div></div>')
CHOSEN = {1: "А", 2: "Б", 3: "Б", 4: "Б", 5: "Б", 6: "А", 7: "АБ"}
def q(n, title, why, opts, cols=None):
    cols = cols or len(opts)
    L = CHOSEN.get(n)
    def mark(o):
        if not L or not any(f'justify-content:center">{x}</span>' in o[:900] for x in L): return o
        o = o.replace('class="c" style="padding:20px 22px;box-shadow:none"', f'class="c" style="padding:20px 22px;box-shadow:none;outline:2.5px solid {ACC};outline-offset:-1px"', 1)
        return o.replace('</div><div style="font-size:12.5px;color:', f'<span style="margin-left:8px;display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 9px;border-radius:999px;background:{ACC};color:{ON_BR};font-size:12px;font-weight:600;vertical-align:2px">{ic("check",12,2.4)} обрано</span></div><div style="font-size:12.5px;color:', 1)
    opts = [mark(o) for o in opts]
    return (f'<section style="margin-top:44px"><div style="display:flex;align-items:baseline;gap:14px"><h2 style="margin:0;font-size:22px;font-weight:600">{n} · {title}</h2></div>'
            f'<p style="margin:6px 0 0;font-size:14px;color:{MUT};max-width:980px">{why}</p>'
            f'<div style="display:grid;grid-template-columns:repeat({cols},minmax(0,1fr));gap:18px;margin-top:16px;align-items:start">{"".join(opts)}</div></section>')

# ---- 1 · categories
MINE = {"Нерухомість": ("#3F6FD8", "#EEF1F6", "home"), "Інвестиції": ("#13A37F", "#E8F5F0", "chart"), "Гроші": ("#7A8699", "#F0F2F4", "wallet"), "Авто": ("#C76E18", "#FBF0E4", "car"), "Колекції": ("#9446AE", "#F5EAF8", "gem"), "Крипто": ("#A88507", "#FBF5DC", "coin")}
def tint(c, t=.9): return _mix(c, "#FFFFFF", t)
DSC = {n: (CAT[i], tint(CAT[i]), MINE[n][2]) for i, n in enumerate(MINE)}
REMAP = {"Нерухомість": 0, "Інвестиції": 1, "Гроші": 7, "Авто": 6, "Колекції": 5, "Крипто": 2}
DSR = {n: (CAT[i], tint(CAT[i]), MINE[n][2]) for n, i in REMAP.items()}
def cat_demo(P):
    tot = sum(v for _, v, _ in ALLOC)
    barh = '<div style="display:flex;gap:3px;border-radius:10px;overflow:hidden">' + "".join(f'<span style="flex:{v/tot:.4f};height:10px;background:{P[n][0]}"></span>' for n, v, _ in ALLOC) + '</div>'
    leg = '<div style="display:flex;flex-wrap:wrap;gap:8px 16px;margin-top:10px">' + "".join(f'<span style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px"><span style="width:8px;height:8px;border-radius:3px;background:{P[n][0]}"></span>{n} <span style="color:{MUT}">{pct(v,tot)} %</span></span>' for n, v, _ in ALLOC) + '</div>'
    tiles = '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:16px">' + "".join(
        f'<div style="border:1px solid {LINE};border-radius:14px;overflow:hidden;background:#fff"><div style="height:56px;background:{P[n][1]};color:{P[n][0]};display:flex;align-items:center;justify-content:center">{ic(P[n][2],22,1.5)}</div><div style="padding:8px 10px;font-size:12.5px">{n}</div></div>' for n in ["Авто", "Колекції", "Крипто"]) + '</div>'
    return barh + leg + tiles
q1 = q(1, "Кольори категорій активів", "Вони потрібні в складі капіталу, на плитках без фото, у мозаїці й кільцевій діаграмі. Свої кольори нічим не кращі за DS-07: у DS-07 рівніший контраст. Проблема DS-07 лише в порядку: якщо брати кольори підряд, Колекції стають червоними, а Авто — другим синім.",
       [opt("А", "Свої кольори", "контраст 3,2–5,6 : 1 — зелений і охра слабкі", cat_demo(MINE)),
        opt("Б", "DS-07 за порядком", "контраст 4,0–4,6 : 1; але Колекції червоні, як втрата, а Авто синє поруч з Нерухомістю", cat_demo(DSC)),
        opt("В", "DS-07, інший розподіл", "ті самі кольори DS-07; червоний не беремо, синій лише в Нерухомості", cat_demo(DSR), True)])

# ---- 2 · debt repayment
def loan(col, track="#E6E8EC", label="сплачено 34 %", grad=None):
    fill = f"background:{col}" if not grad else f"background:linear-gradient(90deg,{grad})"
    return (f'<div style="padding:14px 16px;border-radius:14px;background:#F7F7F9"><div style="display:flex;justify-content:space-between;font-size:13.5px"><span>{ic("building",14)} Іпотека · ПриватБанк</span><span class="num" style="font-weight:500">{eur(-79300)}</span></div>'
            f'<div style="margin-top:10px;height:6px;border-radius:6px;background:{track}"><div style="height:6px;border-radius:6px;width:34%;{fill}"></div></div>'
            f'<div class="num" style="display:flex;justify-content:space-between;font-size:12.5px;color:{MUT};margin-top:6px"><span>{label}</span><span>з {eur(120000)}</span></div></div>'
            f'<div style="margin-top:10px;padding:14px 16px;border-radius:14px;background:#F7F7F9"><div style="display:flex;justify-content:space-between;font-size:13.5px"><span>{ic("car",14)} Автокредит</span><span class="num" style="font-weight:500">{eur(-7220)}</span></div>'
            f'<div style="margin-top:10px;height:6px;border-radius:6px;background:{track}"><div style="height:6px;border-radius:6px;width:82%;{fill if not grad else "background:linear-gradient(90deg," + grad + ")"}"></div></div>'
            f'<div class="num" style="display:flex;justify-content:space-between;font-size:12.5px;color:{MUT};margin-top:6px"><span>сплачено 82 %</span><span>з {eur(40000)}</span></div></div>')
q2 = q(2, "Колір погашення боргу", "Смуга «сплачено N %» на картці зобов’язання. Окремого правила у вимогах я не знайшов; ціль уже має свою шкалу від жовтого до зеленого.",
       [opt("А", "Бренд", "нічний синій, нейтрально", loan(ACC)),
        opt("Б", "Як ціль", "жовтий → зелений за часткою; борг = ціль «закрити»", loan(goal_color(34)).replace(f"width:82%;background:{goal_color(34)}", f"width:82%;background:{goal_color(82)}")),
        opt("В", "Приріст", "зелений gain-soft: кожна виплата — плюс", loan(GAIN_S)),
        opt("Г", "Сірий графітовий", "тихий, щоб борг не тягнув увагу", loan("#4A515C"))], 4)

# ---- 3 · neutrals
def neutral_demo(bg, card_bg, ink, mut, line, s3):
    return (f'<div style="background:{bg};border-radius:16px;padding:16px">'
            f'<div style="background:{card_bg};border:1px solid {line};border-radius:16px;padding:18px 20px;color:{ink}"><div style="font-size:11px;letter-spacing:.14em;color:{mut};font-weight:500">БЮДЖЕТ · ГРУДЕНЬ 2026 Р.</div>'
            f'<div class="num" style="font-size:30px;font-weight:300;margin-top:8px">{eur(3802)}</div><div style="font-size:13.5px;color:{mut}">можна витратити до 31 груд. 2026 р.</div>'
            f'<div style="margin-top:14px">{bar(*SPEND_USED, 8, s3)}</div>'
            f'<div style="display:flex;justify-content:space-between;font-size:13.5px;padding:10px 0 0;margin-top:12px;border-top:1px solid {line}"><span style="color:{mut}">Кафе і ресторани</span><span class="num">{eur(284)}</span></div></div>'
            f'<div style="display:flex;gap:8px;margin-top:12px">{"".join(f"<div style=\"flex:1\"><div style=\"height:26px;border-radius:8px;background:{c};border:1px solid {line}\"></div><div style=\"font-size:11px;color:{MUT};margin-top:4px\">{n} {c}</div></div>" for n, c in [("тло", bg), ("текст", ink), ("підпис", mut), ("лінія", line), ("доріжка", s3)])}</div></div>')
q3 = q(3, "Нейтральні кольори", "Тло, текст, підписи, лінії. На екранах були мої, трохи холодніші, у DS-06 — теплуваті, під нічний синій.",
       [opt("А", "Мої, холодні", "#FAFAFA · #15181C · #6E7480 · #E8E8EC", neutral_demo("#FAFAFA", "#FFFFFF", INK, MUT, LINE, "#EEEFF2")),
        opt("Б", "DS-06, теплуваті", "#FBFBFA · #1B2230 · #566174 · #E5E5E2", neutral_demo("#FBFBFA", "#FFFFFF", "#1B2230", "#566174", "#E5E5E2", "#F1F1EF"), True)])

# ---- 4 · disabled
def dis_demo(st_field, note):
    return (f'<div style="display:grid;gap:14px">{st_field}<div style="font-size:12.5px;color:{MUT}">{note}</div></div>')
def dfield(bg, col, extra=""):
    return (f'<div><div style="font-size:13px;font-weight:500;margin-bottom:6px;color:{col}">Рахунок</div><div style="height:40px;border-radius:12px;background:{bg};display:flex;align-items:center;padding:0 12px;font-size:14px;color:{col};{extra}">Monobank · картка</div>'
            f'<div style="font-size:12.5px;color:{MUT};margin-top:6px">{ic("lock",13)} рахунок змінює лише власник</div></div>'
            f'<div style="display:flex;gap:10px;align-items:center">{switch(True, "Сповіщення", dis=True)}{checkbox(True, "Спільний", dis=True)}</div>')
q4 = q(4, "Заблоковане поле", "DS-14: заблокований елемент керування має свою заливку disabled-bg і текст disabled-ink, поруч — причина. У DS-06 заливка бежева.",
       [opt("А", "DS-06, бежевий", "#E7E1D3 · #8A8F99", dis_demo(dfield("#E7E1D3", "#8A8F99"), "тепла пляма на холодному тлі")),
        opt("Б", "Холодний сірий", "#EEEFF2 · #8A909B", dis_demo(dfield("#EEEFF2", "#8A909B"), "тон доріжки смуги; потрібна зміна DS-06"), True),
        opt("В", "Як кнопка: 35 %", "звичайне поле з непрозорістю 35 %", dis_demo(dfield("#fff", INK, f"border:1px solid {BC};opacity:.35"), "одне правило для всіх; читати важче"))], 3)


# ---- 5 · direction of change
def delta_arrow(sign, num, rest="", good=True, big=False, size=14):
    col = (GAIN if big else GAIN_S) if good else (LOSS if big else LOSS_S)
    return f'<span class="num" style="color:{col};font-size:{size}px;font-weight:500;white-space:nowrap">{"▲" if sign=="+" else "▼"} {num}{rest}</span>'
def delta_demo(fn):
    rows = [("Нерухомість", eur(230700), fn("+", "4,1 %", "", True, False)), ("Авто", eur(17280), fn("−", "2,0 %", "", False, False)), ("Інвестиції", eur(96400), fn("+", "12,4 %", "", True, True)), ("Іпотека", eur(-79300), fn("−", "640 €", " за місяць", True, False))]
    return (f'<div class="num" style="font-size:34px;font-weight:300">{money(NW,.55)}</div><div style="margin-top:4px">{fn("+", "0,8 %", " за грудень", True, False)}</div>'
            + "".join(f'<div style="display:flex;justify-content:space-between;align-items:center;font-size:14px;padding:10px 0;border-top:1px solid #F0F0F3;margin-top:{12 if i==0 else 0}px"><span>{a}</span><span style="display:flex;gap:14px;align-items:center"><span class="num">{b}</span>{c}</span></div>' for i, (a, b, c) in enumerate(rows)))
chev_fn = lambda sign, num, rest, good, big: delta_html(sign, num, rest, 14, good_when_up=(good if sign=="+" else not good)).replace("0,8 %", "0,8 %")
q5 = q(5, "Знак зміни", "CMP-08 зараз: трикутник ▲▼ без «+». На екранах була галочка. Колір в обох однаковий: за змістом і за щаблем 10 %.",
       [opt("А", "Галочка", "як було на екранах; легша, не кричить", delta_demo(lambda s, n, r, g, b: _dh(s, n, r, 14, good_when_up=(g if s == "+" else not g)) if not b else _dh(s, "12,4 %", "", 14))),
        opt("Б", "Трикутник ▲▼ (CMP-08)", "як у чинних вимогах; помітніший", delta_demo(delta_arrow))])

# ---- 6 · navigation
def mini_page(nav):
    content = (f'<div style="display:grid;gap:8px"><div style="height:58px;border-radius:12px;background:#fff;border:1px solid {LINE}"></div>'
               f'<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">{"".join(f"<div style=\"height:44px;border-radius:10px;background:#fff;border:1px solid {LINE}\"></div>" for _ in range(6))}</div></div>')
    if nav == "top":
        return (f'<div style="border:1px solid {LINE};border-radius:14px;overflow:hidden;background:#FAFAFA">'
                f'<div style="height:40px;background:#fff;border-bottom:1px solid {LINE};display:flex;align-items:center;gap:16px;padding:0 14px;font-size:12px"><b style="font-size:13px">Willowsum</b>{"".join(f"<span style=\"{'font-weight:600' if i==0 else 'color:'+MUT}\">{n}</span>" for i, n in enumerate(["Головна", "Гроші", "Активи", "Планування", "Ще"]))}<span style="margin-left:auto;height:24px;padding:0 10px;border-radius:8px;background:{ACC};color:{ON_BR};display:inline-flex;align-items:center">+ Додати</span></div>'
                f'<div style="padding:12px 40px">{content}</div></div>')
    return (f'<div style="border:1px solid {LINE};border-radius:14px;overflow:hidden;background:#FAFAFA;display:flex">'
            f'<div style="width:150px;background:#fff;border-right:1px solid {LINE};padding:12px 10px;font-size:12px;display:grid;gap:4px;align-content:start"><b style="font-size:13px;margin-bottom:6px">Willowsum</b>'
            + "".join(f'<span style="display:flex;gap:6px;align-items:center;padding:5px 6px;border-radius:7px;{"background:"+S3+";font-weight:600" if i==0 else "color:"+MUT}">{ic(icn,13)}{n}</span>' for i, (n, icn) in enumerate([("Головна", "grid"), ("Гроші", "wallet"), ("Активи", "gem"), ("Планування", "chart"), ("Ще", "more")]))
            + f'<span style="margin-top:8px;height:26px;border-radius:8px;background:{ACC};color:{ON_BR};display:inline-flex;align-items:center;justify-content:center">+ Додати</span></div><div style="flex:1;padding:12px 14px">{content}</div></div>')
q6 = q(6, "Навігація на широкому екрані", "На екранах меню зверху. DS-10 і GRID-00 кажуть: від 1280 px бічна панель 212 px з підписами, до 1279 px — рейка з іконками.",
       [opt("А", "Меню зверху", "як на екранах; більше ширини вмісту; підрозділи — вкладками", mini_page("top")),
        opt("Б", "Бічна панель (DS-10)", "як у чинних вимогах; видно всі підрозділи одразу", mini_page("side"))])

# ---- 7 · assets and debts on the allocation widget (owner 2026-12-17: «так», draw А and Б)
A7 = [("Нерухомість", 309300, CAT[0]), ("Інвестиції", 94800, CAT[1]), ("Гроші", 39900, CAT[7]), ("Авто", 29900, CAT[6]), ("Колекції", 14900, CAT[5]), ("Крипто", 10100, CAT[2])]
D7 = [("Іпотека", 69620, LOSS), ("Автокредит", 11200, _mix(LOSS, "#FFFFFF", .35)), ("Картки", 5700, _mix(LOSS, "#FFFFFF", .6))]
TA7 = sum(v for _, v, _ in A7); TD7 = sum(v for _, v, _ in D7)
def bar7(items, total, scale, h=22):
    segs = "".join(f'<span title="{n}" style="width:{v/total*100:.2f}%;background:{c}"></span>' for n, v, c in items)
    return f'<div style="width:{total/scale*100:.2f}%;height:{h}px;border-radius:6px;overflow:hidden;display:flex;gap:2px">{segs}</div>'
def leg7(items, total):
    return ('<div style="display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:8px;font-size:12.5px">'
            + "".join(f'<span style="display:inline-flex;align-items:center;gap:6px"><span style="width:8px;height:8px;border-radius:2px;background:{c}"></span>{n}<span class="num" style="color:{MUT}">{round(v/total*100)} %</span></span>' for n, v, c in items) + '</div>')
def row7(label, val, bar, leg):
    return (f'<div style="margin-top:14px"><div style="display:flex;justify-content:space-between;font-size:13.5px;margin-bottom:6px"><span style="font-weight:500">{label}</span><span class="num">{val}</span></div>{bar}{leg}</div>')
optA7 = (f'<div style="font-size:12.5px;color:{MUT}">Розподіл · активи і борги</div>'
         + row7("Активи", eur(TA7), bar7(A7, TA7, TA7), leg7(A7, TA7))
         + row7("Борги", eur(-TD7), f'<div style="position:relative">{bar7(D7, TD7, TA7)}<div style="position:absolute;left:{TD7/TA7*100:.2f}%;right:0;top:0;height:22px;border:1.5px dashed {BC};border-left:0;border-radius:0 6px 6px 0;box-sizing:border-box;display:flex;align-items:center;justify-content:center;font-size:12px;color:{MUT}">чистий капітал {eur(TA7-TD7)}</div></div>', leg7(D7, TD7))
         + f'<div style="margin-top:14px;padding-top:12px;border-top:1px solid {LINE};font-size:12.5px;color:{MUT}">Обидві смуги в одному масштабі від нуля: різниця довжин — чистий капітал. Клік на сегмент веде у клас або вид боргу.</div>')
SUB7 = [("Квартира, Київ", 215300), ("Дача", 61000), ("Гараж", 33000)]
optB7 = (f'<div style="display:flex;justify-content:space-between;align-items:center"><span style="font-size:12.5px;color:{MUT}">Розподіл</span>'
         f'<span style="display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 10px;border-radius:8px;border:1px solid {LINE};font-size:12.5px">Активи {chev("down",16,2)}</span></div>'
         + row7("Активи", eur(TA7), bar7(A7, TA7, TA7), "")
         + f'<div style="margin-top:10px;border:1px solid {LINE};border-radius:12px;padding:10px 12px;background:#FAFAFA">'
         f'<div style="display:flex;justify-content:space-between;font-size:13px"><span style="display:inline-flex;align-items:center;gap:6px;font-weight:500"><span style="width:8px;height:8px;border-radius:2px;background:{CAT[0]}"></span>Нерухомість · 62 %</span><span class="num">{eur(309300)}</span></div>'
         + "".join(f'<div style="display:grid;grid-template-columns:1fr 110px 80px;gap:10px;align-items:center;margin-top:8px;font-size:12.5px"><span>{n}</span>'
                   f'<span style="height:6px;border-radius:3px;background:{tint(CAT[0], .8)}"><span style="display:block;height:6px;border-radius:3px;width:{v/309300*100:.1f}%;background:{CAT[0]}"></span></span><span class="num" style="text-align:right">{eur(v)}</span></div>' for n, v in SUB7)
         + '</div>'
         + f'<div style="margin-top:14px;padding-top:12px;border-top:1px solid {LINE};font-size:12.5px;color:{MUT}">Як у WGT-00: одна сторона за раз, перемикач «Активи ˅ / Зобов’язання ˅». Клік на клас розгортає його другий рівень під смугою.</div>')
q7 = q(7, "Активи і борги в розподілі", "Зараз на Головній видно лише склад активів. WGT-00 показує активи й борги по черзі; дві смуги разом — нова ідея, її треба внести у WGT-00.",
       [opt("А", "Дві смуги в одному масштабі", "на Головній: скільки маю, скільки винен, що лишається · обрано для Головної", optA7, rec=True),
        opt("Б", "Вкладені рівні", "на сторінці «Активи»: клас → окремі активи · обрано для «Активів»", optB7)])

body = q1 + q2 + q3 + q4 + q5 + q6 + q7
html = board("Питання до дизайну", "Рішення дизайн-системи v2. Вибір власника 17 груд. 2026 р. — у синій рамці; усі вже внесені в дизайн-систему v2 і екрани.", body)
open(os.path.join(OUTQ, "QC01.dc.html"), "w").write(typo(page("Питання до дизайну", "Onest", html, css() + css8() + CTL)))
print("ok")
