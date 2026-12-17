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
    chevb = f'<span style="color:{MUT};display:inline-flex;transform:rotate({180 if expand else 0}deg)">{chev("down",14,2)}</span>' if expand is not None else ""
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
                    expand=([("Сільпо", eur(-842.30)), ("Uklon", eur(-12.40)), ("Netflix", eur(-15.99))], "і ще 6"))
             + n_item("Бюджет «Продукти» перевищено на 8 %", "Планування · Бюджет", "сьогодні, 09:12", True, "Відкрити бюджет")
             + n_item("Оцінка «Квартира на Подолі» застаріла", "Активи · оцінка 14 міс. тому", "вчора", True, "Оновити оцінку")
             + n_item("Ірина додала 3 документи до Сейфу", "Сейф", "15 груд.", False)
             + n_item("Поліс на Toyota RAV4 спливає за 14 днів", "Активи · страхування", "12 груд.", False, "Подовжити", done=True))
    page = (f'<div style="position:relative;height:640px;border:1px solid {LINE};border-radius:14px;overflow:hidden;background:#FBFBFA">'
            + h_bar().replace("border-radius:14px 14px 0 0", "border-radius:0")
            + f'<div style="padding:28px 32px;display:grid;gap:14px;opacity:.55"><div style="height:120px;border-radius:18px;background:#fff;border:1px solid {LINE}"></div>'
              f'<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:14px">{"".join(f"<div style=\"height:140px;border-radius:18px;background:#fff;border:1px solid {LINE}\"></div>" for _ in range(3))}</div></div>'
            + f'<div style="position:absolute;right:0;top:68px;bottom:0">{n_panel(items, 572)}</div></div>')
    empty = n_panel(f'<div style="padding:40px 20px 44px;text-align:center"><span style="width:48px;height:48px;border-radius:14px;background:{S3};color:{MUT};display:inline-flex;align-items:center;justify-content:center">{ic("bell",22)}</span>'
                    f'<div style="font-size:15px;font-weight:600;margin-top:12px">Нових сповіщень немає</div><div style="font-size:13px;color:{MUT};margin-top:4px;line-height:1.5">Тут з’являться розбір транзакцій,<br>бюджет, оцінки й документи.</div></div>')
    rules = (f'<div style="font-size:13.5px;color:#3B4048;line-height:1.6">'
             f'<b style="font-weight:600;color:{INK}">Відкриття</b><br>Дзвоник відкриває панель 400 праворуч під шапкою, поверх сторінки, без затемнення; сторінку видно й можна прокручувати. Закривають хрестик, Esc, повторний клік на дзвоник. На телефоні — окремий екран.<br><br>'
             f'<b style="font-weight:600;color:{INK}">Прочитано</b><br>Відкриття панелі нічого не позначає. Прочитаним стає сповіщення, на яке натиснули, або все — посиланням угорі. Лічильник на дзвонику рахує непрочитані: 1–9, далі «9+»; нуль — без лічильника.<br><br>'
             f'<b style="font-weight:600;color:{INK}">Вигляд</b><br>Непрочитане — тло brand-tint, крапка й напівжирний заголовок. Дія — тонова кнопка з дієсловом. «˅» розгортає подробиці. Виконане — блідне з «✓ Виконано». Інформаційне — без кнопки.</div>')
    return sect("Шапка · сповіщення", "UX-09 · CMP-29 · SCR-01", card(page + '<div style="height:24px"></div>' + f'<div style="display:grid;grid-template-columns:400px 1fr;gap:32px;align-items:start"><div style="border:1px solid {LINE};border-radius:14px;overflow:hidden">{empty}</div>{rules}</div>'),
                "Відкрита панель і порожній стан.")

