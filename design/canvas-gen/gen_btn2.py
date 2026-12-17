import os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen_btn.py")).read()
exec(src[:src.index("body = sect(")])
B, BH, BP, ON, FOC, TINT = "#0B2545", "#173A66", "#061833", "#F6F1E8", "#1D4E89", "#E6ECF4"
BC, S3, LN, LINK = "#7B8494", "#F1F1EF", "#E5E5E2", "#1D4E89"
def b(t, bg, fg, extra=""): return btn(t, bg, fg, extra)
FR = f"box-shadow:0 0 0 2px #fff,0 0 0 5px {FOC}"
SPIN = f'<svg width="16" height="16" viewBox="0 0 16 16" style="margin:0 6px 0 -2px"><circle cx="8" cy="8" r="6" stroke="{ON}" stroke-opacity=".35" stroke-width="2" fill="none"/><path d="M8 2a6 6 0 0 1 6 6" stroke="{ON}" stroke-width="2" fill="none" stroke-linecap="round"/></svg>'
def row(title, ref, items):
    return (f'<div style="margin-top:26px"><div style="display:flex;gap:10px;align-items:baseline"><span style="font-size:15px;font-weight:600">{title}</span><span style="font-size:12px;color:{MUT}">{ref}</span></div>'
            '<div style="display:flex;gap:18px;margin-top:12px;align-items:flex-start;flex-wrap:wrap">' + "".join(f'<div>{x}{cap(l)}</div>' for x, l in items) + '</div></div>')
def tok(n, v): return f'<span style="white-space:nowrap">{code(n)} {v}</span>'
prim = row("Основна", "DS-14 п. 2 · brand / brand-hover / brand-pressed, текст on-brand", [
    (b("Додати актив", B, ON), "звичайна"), (b("Додати актив", BH, ON), "наведення"), (b("Додати актив", BP, ON), "натискання"),
    (b("Додати актив", B, ON, FR), "фокус"), (b("Додати актив", B, ON, "opacity:.35"), "заблокована"), (b(SPIN + "Додати актив", B, ON), "завантаження")])
sec = row("Другорядна", "біла, рамка 1 px border-control; наведення surface-300, натискання line", [
    (b("Скасувати", "#fff", INK, f"border:1px solid {BC}"), "звичайна"), (b("Скасувати", S3, INK, f"border:1px solid {BC}"), "наведення"),
    (b("Скасувати", LN, INK, f"border:1px solid {BC}"), "натискання"), (b("Скасувати", "#fff", INK, f"border:1px solid {BC};{FR}"), "фокус"),
    (b("Скасувати", "#fff", INK, f"border:1px solid {BC};opacity:.35"), "заблокована")])
ton = row("Тонова і тиха", "tonal — brand-tint, текст brand; тиха — текст link, наведення surface-300", [
    (b("Головна дія сторінки", TINT, B), "tonal"), (b("Головна дія сторінки", TINT, B, FR), "tonal · фокус"),
    (b("Усі цілі ›", "transparent", LINK), "тиха"), (b("Усі цілі ›", S3, LINK), "тиха · наведення")])
tokens = ('<div style="display:flex;flex-wrap:wrap;gap:10px 22px;margin-top:22px;font-size:13px;color:' + MUT + '">'
          + tok("brand", B) + tok("brand-hover", BH) + tok("brand-pressed", BP) + tok("on-brand", ON) + tok("brand-tint", TINT)
          + tok("focus", f"{FOC} · 3 px, відступ 2 px") + tok("border-control", BC) + tok("surface-300", S3) + tok("line", LN) + tok("link", LINK)
          + tok("заблокована", "непрозорість 35 %, причина в підказці") + '</div>')
cw = contrast(B, ON); cf = contrast(FOC, "#FBFBFA")
note = f'<div style="margin-top:14px;font-size:12.5px;color:{MUT}">Контраст: on-brand на brand {ratio(cw)}, кільце focus на тлі {ratio(cf)} (потрібно ≥ 3 : 1).</div>'
body = sect("Кнопки · колір 2, стани з чинних правил", "DS-06 · DS-14 · CMP-01", card(prim + sec + ton + tokens + note, 32),
            "Колір — нічний синій #0B2545 (варіант 2 з BTN01). Стани не вигадані: наведення, натискання, текст, фокус, заблокована і завантаження взято з DS-14 і токенів DS-06 без змін.")
open(os.path.join(sys.argv[1], "BTN02.dc.html"), "w").write(typo(page("Кнопки · нічний синій", "Onest",
     board("Кнопки · нічний синій, стани з правил", "Вибір власника 2026-12-17: колір 2, стани — з поточних правил DS-14 / DS-06.", body), css() + css8() + CTL)))
print("ok")
