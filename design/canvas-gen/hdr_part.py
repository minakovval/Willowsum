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
    if compact: return f'<span style="display:inline-flex;align-items:center;gap:4px;padding:4px;border-radius:12px;background:{bg}">{av}<span style="color:{MUT};display:inline-flex">{chev("down",14,2)}</span></span>'
    return (f'<span style="display:inline-flex;align-items:center;gap:10px;height:40px;padding:0 8px 0 4px;border-radius:12px;background:{bg}">{av}'
            f'<span style="line-height:1.2;text-align:left"><span style="display:block;font-size:14px;font-weight:600;color:{INK}">Дім</span><span style="font-size:12px;color:{MUT}">Валентин · власник</span></span>'
            f'<span style="color:{MUT};display:inline-flex;{"transform:rotate(180deg);" if state=="open" else ""}">{chev("down",14,2)}</span></span>')
NAV = ["Головна", "Гроші", "Активи", "Планування", "Ще"]
def h_bar(active="Головна", width="100%", mode="full", pins=False, shadow=False):
    pin = lambda n: (f'<span style="position:absolute;top:-10px;left:50%;transform:translateX(-50%);width:18px;height:18px;border-radius:50%;background:#E3A33B;color:{INK};font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center">{n}</span>') if pins else ""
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
                 + "".join(f'<div style="display:flex;align-items:center;gap:10px;height:36px;padding:0 10px;font-size:14px"><span style="color:{MUT};display:inline-flex">{ic(i,16)}</span>{t}</div>' for i, t in [("info", "Довідка і підтримка"), ("move", "Вийти")]) + '</div>')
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
    widths = (h_bar() + lab("від 1280 · усе з підписами") + '<div style="height:20px"></div>'
              + f'<div style="width:1024px;max-width:100%">{h_bar(mode="mid")}</div>' + lab("1024–1279 · без назви поруч зі знаком; «Додати» — кнопка-іконка; простір — лише аватар; розділи з підписами лишаються")
              + '<div style="height:20px"></div>'
              + f'<div style="display:grid;grid-template-columns:auto 1fr;gap:28px;align-items:start">{phone}<div style="font-size:13.5px;color:#3B4048;line-height:1.6">'
              f'<b style="font-weight:600;color:{INK}">Телефон, менше 600</b><br>Угорі — простір, пошук, око і дзвоник; розділи — у нижній панелі з іконками 24 і підписами. «Додати» — у кожному розділі як дія сторінки, не в шапці.<br><br>'
              f'<b style="font-weight:600;color:{INK}">600–1023</b><br>Рейка з іконками 64 ліворуч, як у UX-09; верхній рядок — як на телефоні плюс «Додати» кнопкою-іконкою.<br><br>'
              f'<b style="font-weight:600;color:{INK}">Треба змінити у вимогах</b><br>UX-09, CMP-69, DS-10, GRID-00: від 1024 — меню вгорі замість бічної панелі; «Додати» і простір — у шапці.</div></div>')
    sticky = two(f'<div><div style="border:1px solid {LINE};border-radius:14px;overflow:hidden">{h_bar()}<div style="height:40px;background:#FBFBFA"></div></div>{lab("на початку сторінки", "лінія line 1")}</div>',
                 f'<div><div style="border:1px solid {LINE};border-radius:14px;overflow:hidden">{h_bar(shadow=True)}<div style="height:40px;background:#FBFBFA"></div></div>{lab("після прокручування", "замість лінії тінь elev-1, перехід 150 мс")}</div>')
    return (sect("Шапка · анатомія", "UX-09 · CMP-69", s1, "Сім частин зліва направо; номери — на зображенні і в переліку.")
            + sect("Шапка · стани елементів", "CMP-01 · CMP-59", s2, "Ті самі стани, що й у кнопок і посилань: наведення — тон, фокус — кільце 3 focus, активний — вага і риска.")
            + sect("Шапка · сторінки розділу", "UX-09 · L2", card(sub))
            + sect("Шапка · меню", "UX-09 · CMP-21", card(menus))
            + sect("Шапка · прокручування", "", card(sticky))
            + sect("Шапка · ширини", "DS-10", card(widths)))

