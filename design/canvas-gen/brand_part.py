# ================================================================ DS11 · Бренд (owner 2026-12-17: «так» — mark and logo, light and dark, per DS-02)
LEAF = ["M8 56 V32 A24 24 0 0 1 32 8 H56 V32 A24 24 0 0 1 32 56 Z", "M8 56 V40 A16 16 0 0 1 24 24 H40 V40 A16 16 0 0 1 24 56 Z", "M8 56 V48 A8 8 0 0 1 16 40 H24 V48 A8 8 0 0 1 16 56 Z"]
MARK_C = {"light": ("#0B2545", "#1D4E89", "#E3A33B"), "dark": ("#EBDFC6", "#9DB2C8", "#E3A33B"), "mono": ("#0B2545", "#F6F1E8", "#0B2545")}
def mark(s=48, kind="light", extra=""):
    c = MARK_C[kind]
    return f'<svg width="{s}" height="{s}" viewBox="0 0 64 64" role="img" aria-label="Willowsum" style="display:block;{extra}">' + "".join(f'<path d="{d}" fill="{col}"/>' for d, col in zip(LEAF, c)) + '</svg>'
def app_icon(s=64):
    c = MARK_C["dark"]
    return (f'<svg width="{s}" height="{s}" viewBox="0 0 64 64" style="display:block"><rect width="64" height="64" rx="14" fill="#0B2545"/><g transform="translate(11.5 11.5) scale(0.64)">'
            + "".join(f'<path d="{d}" fill="{col}"/>' for d, col in zip(LEAF, c)) + '</g></svg>')
WM = "font-family:'Inter Tight','Onest',sans-serif;font-weight:600;letter-spacing:-.02em"
def logo_h(ms=48, fs=32, kind="light"):
    col = "#0B2545" if kind == "light" else "#F6F1E8"
    return f'<span style="display:inline-flex;align-items:center;gap:{round(ms*.33)}px">{mark(ms, kind)}<span style="{WM};font-size:{fs}px;line-height:1;color:{col}">Willowsum</span></span>'
def logo_v(ms=56, fs=26, kind="light"):
    col = "#0B2545" if kind == "light" else "#F6F1E8"
    return f'<span style="display:inline-flex;flex-direction:column;align-items:center;gap:{round(ms*.3)}px">{mark(ms, kind)}<span style="{WM};font-size:{fs}px;line-height:1;color:{col}">Willowsum</span></span>'
def brand_section():
    PAPER, NAVY = "#F6F1E8", "#0B2545"
    tile = lambda inner, bg, h=200, extra="": f'<div style="height:{h}px;border-radius:18px;background:{bg};display:flex;align-items:center;justify-content:center;{extra}">{inner}</div>'
    hero = (f'<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px">'
            f'<div>{tile(logo_h(), PAPER, 220, "flex-direction:column;gap:18px")}{lab("Горизонтальний · світлий", "основний: усюди, де є місце")}</div>'
            f'<div>{tile(logo_h(kind="dark"), NAVY, 220)}{lab("Горизонтальний · темний", "на темній темі й тлі brand")}</div></div>'
            f'<div style="text-align:center;margin-top:18px;{WM};font-size:22px;color:{NAVY}">Know your sum.</div>'
            + lab("Слоган — з крапкою; на обкладинці, у вітальних і рекламних матеріалах. Назва — одне слово, без перекладу й транслітерації").replace("margin-top:8px", "margin-top:4px;text-align:center"))
    variants = G(cellb(tile(logo_v(), PAPER, 150, "width:100%"), "вертикальний · світлий", "", 150)
                 + cellb(tile(logo_v(kind="dark"), NAVY, 150, "width:100%"), "вертикальний · темний", "", 150)
                 + cellb(tile(mark(56), "#fff", 150, f"width:100%;border:1px solid {LINE}"), "знак · світлий", "mark-light.svg", 150)
                 + cellb(tile(mark(56, "dark"), NAVY, 150, "width:100%"), "знак · темний", "mark-dark.svg", 150)
                 + cellb(tile(mark(56, "mono"), PAPER, 150, "width:100%"), "одноколірний", "штампи, водяні знаки", 150)
                 + cellb(tile(app_icon(72), "#fff", 150, f"width:100%;border:1px solid {LINE}"), "іконка застосунку", "r 14 · знак 64 %", 150), 6, 14, "start")
    # clear space: one small leaf = a third of the mark on every side
    cs = (f'<div style="position:relative;width:180px;height:180px;margin:0 auto">'
          f'<div style="position:absolute;inset:0;border:1.5px dashed {BC};border-radius:4px;background:repeating-linear-gradient(45deg,#F4F5F7 0 6px,#fff 6px 12px)"></div>'
          f'<div style="position:absolute;inset:36px;background:#fff;display:flex;align-items:center;justify-content:center">{mark(108)}</div>'
          f'<span style="position:absolute;top:8px;left:50%;transform:translateX(-50%);font-size:11px;color:{MUT}">⅓</span><span style="position:absolute;left:10px;top:50%;transform:translateY(-50%);font-size:11px;color:{MUT}">⅓</span></div>')
    sizes = (f'<div style="display:grid;gap:18px">'
             + "".join(f'<div style="display:grid;grid-template-columns:200px 1fr;align-items:center;gap:16px"><div>{l}</div><div style="font-size:13px;color:#3B4048">{t}</div></div>'
                       for l, t in [(logo_h(48, 32), "вхід · знак 48, назва 32/40"), (logo_h(26, 20), "шапка застосунку · знак 26, назва 20"),
                                    (logo_h(24, 16), "мінімальний логотип · знак 24, ширина 96"), (f'<span style="display:inline-flex;gap:14px;align-items:center">{mark(16)}{mark(16, "dark", "background:"+NAVY+";border-radius:4px;padding:3px;box-sizing:content-box")}</span>', "мінімальний знак · 16 px на екрані, 6 мм у друці; менше логотипа — лише знак")])
             + '</div>')
    def dont(inner, t, bg="#fff"):
        return (f'<div><div style="position:relative;height:110px;border-radius:14px;background:{bg};border:1px solid {LINE};display:flex;align-items:center;justify-content:center;overflow:hidden">{inner}'
                f'<span style="position:absolute;top:8px;right:8px;width:20px;height:20px;border-radius:50%;background:#FBECEC;color:{LOSS};display:inline-flex;align-items:center;justify-content:center">{ic("x",12,2.6)}</span></div>{lab(t)}</div>')
    donts = G(dont(mark(52, extra="transform:scaleX(1.5)"), "не розтягувати")
              + dont(f'<svg width="52" height="52" viewBox="0 0 64 64">' + "".join(f'<path d="{d}" fill="{c}"/>' for d, c in zip(LEAF, ("#13A37F", "#7BC8A4", "#E5484D"))) + '</svg>', "не перефарбовувати")
              + dont(mark(52, extra="transform:rotate(-25deg)"), "не обертати")
              + dont(mark(52, extra="filter:drop-shadow(0 6px 6px rgba(0,0,0,.35))"), "без тіней")
              + dont(f'<svg width="52" height="52" viewBox="0 0 64 64">' + "".join(f'<path d="{d}" fill="none" stroke="#0B2545" stroke-width="2"/>' for d in LEAF) + '</svg>', "не обводити контуром")
              + dont(mark(52, "light"), "не на темному тлі світлим знаком", "#24456F"), 6, 14, "start")
    return (sect("Бренд", "DS-02", card(hero), "Знак — три вкладені листки, що ростуть від малого до великого: перше заощадження, звичка, багатство.")
            + sect("Бренд · варіанти", "DS-02", card(variants), "Знак для світлої теми на світлій, для темної — на темній, автоматично з темою.")
            + two(sect("Бренд · охоронне поле", "DS-02", card(cs + lab("З кожного боку — розмір малого листка, третина ширини знака; у поле нічого не заходить").replace("margin-top:8px", "margin-top:16px;text-align:center"))),
                  sect("Бренд · розміри", "DS-02", card(sizes)), "1fr 1.6fr")
            + sect("Бренд · не можна", "DS-02", card(donts)))

