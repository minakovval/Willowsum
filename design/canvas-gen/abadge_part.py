# ================================================================ DS13 · Бейджі активу (owner 2026-12-17: «ок» to the type × badge table)
AB_KIND = {"Вибув": "neutral", "Замовлено": "info", "Позичено": "info", "На комісії": "info", "Оцінка застаріла": "warn",
           "Поліс спливає": "warn", "Без поліса": "warn", "Неповний запис": "neutral", "У заставі": "neutral"}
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
    order = ["Вибув", "Позичено", "Оцінка застаріла", "Поліс спливає", "Без поліса", "Неповний запис", "У заставі"]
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

