#!/usr/bin/env python3
# Z42M: «Нерухомість» with the global «+ Додати» menu open (owner 2026-12-17: «візуалізуй»). New board next to Z42; Z42 stays as is.
import os, sys, re
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen_ds2.py")).read()
exec(src[:src.rindex('if __name__ == "__main__"')])
R = sys.argv[1]
t = open(os.path.join(R, "Z42.dc.html")).read()
t = t.replace("<title>Екрани · Нерухомість</title>", "<title>Екрани · Нерухомість · меню «Додати»</title>")
h = '<header style="height:68px;display:flex;align-items:center;gap:36px;padding:0 40px;border-bottom:1px solid #E5E5E2;background:#fff">'
assert t.count(h) == 1
t = t.replace(h, h.replace('background:#fff"', 'background:#fff;position:relative;z-index:20"'))
btn = '<a href="#" class="btn" style="background:#0B2545;color:#F6F1E8">'
assert t.count(btn) == 1
items = [("tx", "Транзакція", "T", "вручну або з файлів"), ("receipt", "Чек", "", "фото або файл чека"), ("gem", "Актив", "A", "нерухомість, авто, цінності…"),
         ("debt", "Зобов’язання", "", "іпотека, кредит, борг"), ("wallet", "Рахунок", "", "картка, готівка, брокер"), ("goal", "Ціль", "", ""), ("doc", "Документ", "", ""), ("lock", "Документ у Сейф", "", "зашифровано")]
rows = ""
for i, (icn, tt, k, sub) in enumerate(items):
    if i in (4, 6): rows += f'<div style="height:1px;background:{LINE};margin:6px 4px"></div>'
    rows += (f'<div style="display:flex;align-items:center;gap:12px;min-height:{44 if sub else 38}px;padding:4px 10px;border-radius:9px;{"background:"+S3 if i==2 else ""}">'
             f'<span style="width:30px;height:30px;border-radius:9px;background:#F1F3F6;color:{INK};display:inline-flex;align-items:center;justify-content:center;flex:none">{ic(icn,16)}</span>'
             f'<span style="flex:1;line-height:1.25"><span style="display:block;font-size:14px;font-weight:500;color:{INK}">{tt}</span>' + (f'<span style="font-size:12px;color:{MUT}">{sub}</span>' if sub else "") + '</span>'
             + (f'<span style="font-size:11.5px;color:{MUT};border:1px solid {LINE};border-radius:6px;padding:1px 6px">{k}</span>' if k else "") + '</div>')
menu = (f'<div style="position:absolute;right:0;top:48px;width:300px;background:#fff;border:1px solid {LINE};border-radius:14px;box-shadow:0 2px 4px rgba(11,37,69,.06),0 16px 40px rgba(11,37,69,.16);padding:6px;text-align:left;font-weight:400;z-index:30">'
        f'<div class="k" style="padding:8px 10px 6px">Створити</div>{rows}</div>')
# pressed button with the menu anchored to its right edge
t = t.replace(btn, f'<span style="position:relative;display:inline-flex">{btn.replace("background:#0B2545", "background:#06182E;box-shadow:0 0 0 3px rgba(29,78,137,.25)")}', 1)
i = t.index(btn.replace("background:#0B2545", "background:#06182E;box-shadow:0 0 0 3px rgba(29,78,137,.25)"))
j = t.index("</a>", i) + 4
t = t[:j] + menu + "</span>" + t[j:]
# page under an open menu: no dim, the menu floats over it
open(os.path.join(R, "Z42M.dc.html"), "w").write(t)
print("ok")
