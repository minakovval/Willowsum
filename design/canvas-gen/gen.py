#!/usr/bin/env python3
# Generates redesign-direction boards for the Willowsum canvas.
import json, os, datetime

OUT = "/private/tmp/claude-501/s/781869695527/scratchpad/rd/project"
NB = " "   # no-break space
MI = "−"   # minus

def money(v, cur="€", dec=True, sign=False):
    neg = v < 0
    a = abs(v)
    whole = int(round(a * 100)) // 100
    cents = int(round(a * 100)) % 100
    s = f"{whole:,}".replace(",", NB)
    if dec:
        s += f",{cents:02d}"
    s = s + NB + cur
    if neg:
        return MI + s
    if sign and v > 0:
        return "+" + s
    return s

ICONS = {
 "cart": '<circle cx="8" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/><path d="M2.5 3h2.2l2.4 11.2a1.8 1.8 0 0 0 1.8 1.4h8.6a1.8 1.8 0 0 0 1.8-1.4L21 7H5.6"/>',
 "cup": '<path d="M17 8h1a3.5 3.5 0 0 1 0 7h-1"/><path d="M3 8h14v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z"/><path d="M7 2v3M11 2v3"/>',
 "bus": '<rect x="4" y="3" width="16" height="14" rx="3"/><path d="M4 11h16"/><circle cx="8" cy="20" r="1.4"/><circle cx="16" cy="20" r="1.4"/>',
 "home": '<path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9v12h13V9"/><path d="M10 21v-6h4v6"/>',
 "kid": '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5s1.3 1.8 3.5 1.8 3.5-1.8 3.5-1.8"/><path d="M9 9.5h.01M15 9.5h.01"/>',
 "heart": '<path d="M19.5 13.5c1.5-1.5 2.5-3 2.5-5A5 5 0 0 0 17 3.5c-1.8 0-3.2.8-5 2.6C10.2 4.3 8.8 3.5 7 3.5a5 5 0 0 0-5 5c0 2 1 3.5 2.5 5L12 21Z"/>',
 "star": '<path d="m12 3 2.8 5.8 6.2.9-4.5 4.3 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.7l6.2-.9Z"/>',
 "in": '<path d="M17 7 7 17"/><path d="M16 17H7V8"/>',
 "swap": '<path d="M7 4 3 8l4 4"/><path d="M3 8h14"/><path d="m17 20 4-4-4-4"/><path d="M21 16H7"/>',
 "q": '<circle cx="12" cy="12" r="9" stroke-dasharray="3 3"/><path d="M9.6 9.5a2.5 2.5 0 0 1 4.8 1c0 1.6-2.4 2.2-2.4 2.2"/><path d="M12 16.5h.01"/>',
 "wifi": '<path d="M5 12.5a10 10 0 0 1 14 0"/><path d="M8.5 16a5 5 0 0 1 7 0"/><path d="M2 9a14.5 14.5 0 0 1 20 0"/><path d="M12 19.5h.01"/>',
 "dumb": '<path d="M6.5 6.5v11M17.5 6.5v11M3 9.5v5M21 9.5v5M6.5 12h11"/>',
 "car": '<path d="M5 16V11l2-5h10l2 5v5"/><path d="M3 16h18v3H3z"/><path d="M5 11h14"/>',
 "work": '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
 "pen": '<path d="M4 20h4L19 9l-4-4L4 16Z"/>',
}
NAV_ICONS = {
 "tx": '<path d="M7 4 3 8l4 4"/><path d="M3 8h14"/><path d="m17 20 4-4-4-4"/><path d="M21 16H7"/>',
 "acc": '<path d="M3 10h18L12 4Z"/><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18"/>',
 "bud": '<rect x="3" y="6" width="18" height="14" rx="3"/><path d="M16 13h.01M3 10h18"/><path d="M6 6V4.5h12V6"/>',
 "goal": '<path d="M5 21V4"/><path d="M5 4h12l-2 4 2 4H5"/>',
 "rec": '<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12"/><path d="m7 22-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/>',
 "debt": '<circle cx="12" cy="12" r="9"/><path d="M9 15 15 9M9.5 9.5h.01M14.5 14.5h.01"/>',
}

def svg(path, size=18, sw=1.8):
    return (f'<svg width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
            f'stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{path}</svg>')

# ---------- data ----------
CATS = [  # name, icon, color key, spent, limit
 ("Продукти", "cart", 1, 612, 800),
 ("Дім", "home", 2, 1180, 1300),
 ("Діти", "kid", 3, 310, 400),
 ("Кафе і ресторани", "cup", 4, 284, 250),
 ("Транспорт", "bus", 5, 96, 150),
 ("Розваги", "star", 6, 92, 150),
 ("Здоров'я", "heart", 7, 64, 120),
]
REC = [("Інтернет", "wifi", 25, "20 груд. 2026 р."), ("Спортзал", "dumb", 45, "22 груд. 2026 р."),
       ("Страхування авто", "car", 130, "28 груд. 2026 р.")]
TX_DAYS = [
 ("Вівторок, 16 груд. 2026 р.", [
   ("Сільпо", "Продукти", "cart", 1, "Mono Black", "18:42", -64.30, None),
   ("Bolt", "Транспорт", "bus", 5, "Revolut EUR", "09:15", -8.90, None)]),
 ("Понеділок, 15 груд. 2026 р.", [
   ("ТОВ «Світанок»", "Зарплата", "work", 0, "Mono Black", "10:02", 3900.00, None),
   ("Переказ на Revolut EUR", "Переказ", "swap", 9, "Mono Black", "12:10", -500.00, None),
   ("Аптека «Доброго дня»", "Здоров'я", "heart", 7, "Mono Black", "19:30", -23.40, None)]),
 ("Неділя, 14 груд. 2026 р.", [
   ("Нова пошта", None, "q", 8, "Mono Black", "16:05", -9.95, -436.20),
   ("Пузата хата", "Кафе і ресторани", "cup", 4, "Revolut EUR", "13:20", -31.20, None),
   ("Rozetka", "Дім", "home", 2, "Mono Black", "11:48", -62.84, -2754.30)]),
]

# ---------- themes ----------
# cat colors: index -> (bg tint, fg)
THEMES = {
"A": dict(
  key="A", name="А · Світлі картки", font_link="Onest:wght@400;500;600;700",
  cat={0:("#E3F4EA","#13794A"),1:("#E6F4EC","#1F7A4D"),2:("#E8EEFC","#3557C7"),3:("#FCEFE3","#B3591A"),4:("#FBE9EC","#B83A55"),
       5:("#E5F3F7","#11768E"),6:("#F1EAFB","#7347B8"),7:("#FCE9E7","#B8413A"),8:("#EEEFF2","#5B6170"),9:("#EEEFF2","#4A5160")},
  css="""
body{margin:0;background:#F2F3F5}
.app{font-family:Onest,system-ui,sans-serif;color:#0F1115;background:#F2F3F5;display:flex;flex-wrap:wrap;min-height:100%;font-variant-numeric:tabular-nums}
.side{flex:0 0 232px;box-sizing:border-box;padding:20px 14px;display:flex;flex-direction:column;gap:4px}
.logo{display:flex;align-items:center;gap:10px;font-weight:700;font-size:19px;letter-spacing:-.02em;padding:4px 10px 18px}
.mark{width:28px;height:28px;border-radius:9px;background:#0E7C66;color:#fff;display:flex;align-items:center;justify-content:center;font-size:15px;font-weight:700}
.add{display:flex;align-items:center;justify-content:center;gap:8px;height:44px;border-radius:999px;background:#0F1115;color:#fff;font:600 15px Onest,sans-serif;border:0;margin-bottom:18px}
.grp{font-size:12px;font-weight:500;color:#6B7180;padding:14px 12px 6px}
.nav{display:flex;align-items:center;gap:12px;height:42px;padding:0 12px;border-radius:12px;color:#3B4150;font-size:15px;font-weight:500;text-decoration:none}
.nav.on{background:#fff;color:#0F1115;box-shadow:0 1px 2px rgba(16,24,40,.06),0 2px 8px rgba(16,24,40,.05)}
.nav .cnt{margin-left:auto;font-size:12px;background:#0E7C66;color:#fff;border-radius:999px;padding:1px 7px}
.user{margin-top:auto;display:flex;gap:10px;align-items:center;padding:10px}
.ava{width:36px;height:36px;border-radius:50%;background:#DDE9E5;color:#0E5C4C;display:flex;align-items:center;justify-content:center;font-weight:600}
.main{flex:999 1 560px;min-width:0;box-sizing:border-box;padding:28px 32px 40px;display:flex;flex-direction:column;gap:20px}
.ph{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
h1{margin:0;font-size:34px;line-height:40px;font-weight:700;letter-spacing:-.03em}
.tabs{display:inline-flex;gap:2px;background:#E6E8EC;border-radius:999px;padding:4px}
.tab{height:34px;padding:0 16px;border-radius:999px;display:flex;align-items:center;font-size:14px;font-weight:500;color:#4A5160;text-decoration:none}
.tab.on{background:#fff;color:#0F1115;box-shadow:0 1px 3px rgba(16,24,40,.12)}
.badge{margin-left:6px;font-size:12px;background:#0E7C66;color:#fff;border-radius:999px;padding:0 7px}
.period{display:flex;align-items:center;gap:6px}
.ib{width:40px;height:40px;border-radius:999px;border:0;background:#fff;color:#0F1115;display:flex;align-items:center;justify-content:center;box-shadow:0 1px 2px rgba(16,24,40,.08)}
.pill{height:40px;padding:0 18px;border-radius:999px;border:0;background:#fff;font:600 14px Onest,sans-serif;color:#0F1115;display:flex;align-items:center;gap:8px;box-shadow:0 1px 2px rgba(16,24,40,.08)}
.pill.dark{background:#0F1115;color:#fff;box-shadow:none}
.cards{display:grid;grid-template-columns:1.35fr 1fr 1fr;gap:16px}
.card{background:#fff;border-radius:24px;padding:24px;box-shadow:0 1px 2px rgba(16,24,40,.04),0 4px 16px rgba(16,24,40,.04);display:flex;flex-direction:column;gap:14px;min-width:0}
.hero{background:#0E7C66;color:#fff}
.hero .muted{color:rgba(255,255,255,.78)}
.ct{display:flex;justify-content:space-between;align-items:center;font-size:15px;font-weight:600}
.muted{color:#6B7180}
.big{font-size:52px;line-height:56px;font-weight:700;letter-spacing:-.035em}
.mid{font-size:30px;line-height:36px;font-weight:700;letter-spacing:-.03em}
.bar{height:8px;border-radius:999px;background:#EDEFF2;overflow:hidden;display:flex}
.hero .bar{background:rgba(255,255,255,.22)}
.fill{height:100%;border-radius:999px;background:#0E7C66}
.hero .fill{background:#fff}
.fill.over{background:#D9423C}
.trio{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.chip3{background:rgba(255,255,255,.14);border-radius:14px;padding:10px 12px;font-size:13px}
.chip3 b{display:block;font-size:16px;margin-top:2px}
.li{display:flex;align-items:center;gap:12px;font-size:14px}
.li .r{margin-left:auto;text-align:right;font-weight:600}
.ic{width:36px;height:36px;border-radius:50%;display:flex;align-items:center;justify-content:center;flex:0 0 36px}
.sub{font-size:12.5px;color:#6B7180;font-weight:400}
.tool{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.search{flex:1 1 260px;height:44px;border-radius:999px;background:#F2F3F5;display:flex;align-items:center;gap:10px;padding:0 16px;color:#6B7180;font-size:14px}
.fchip{height:36px;padding:0 14px;border-radius:999px;background:#F2F3F5;display:flex;align-items:center;gap:6px;font-size:14px;font-weight:500;color:#3B4150}
.t{width:100%;border-collapse:separate;border-spacing:0;overflow:clip;font-size:14.5px}
.t th{font-size:12.5px;font-weight:500;color:#6B7180;text-align:left;padding:8px 12px}
.t td{padding:12px;border-top:1px solid #F0F1F3;vertical-align:middle}
.t tfoot td{font-weight:700;border-top:1px solid #E3E5E9}
.num{text-align:right !important;white-space:nowrap}
.pos{color:#13794A}.neg{color:#D9423C}
.cell{display:flex;align-items:center;gap:12px}
.cchip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 12px;border-radius:999px;font-size:13px;font-weight:500}
.cchip.none{background:#FFF4E5;color:#8A4B00}
.stats{display:flex;gap:12px;flex-wrap:wrap}
.stat{background:#fff;border-radius:20px;padding:16px 20px;min-width:180px;box-shadow:0 1px 2px rgba(16,24,40,.04)}
.stat b{display:block;font-size:22px;letter-spacing:-.02em;margin-top:4px}
.day{display:flex;justify-content:space-between;font-size:13.5px;font-weight:600;color:#4A5160;padding:16px 12px 4px}
.cb{width:18px;height:18px;border-radius:6px;border:1.5px solid #C5C9D1;display:block}
""",
  struct=dict(hero_dark=True, cards=True)),
"B": dict(
  key="B", name="Б · Тихий монохром", font_link="Geist:wght@400;500;600;700",
  cat={0:("#F1F1F1","#1A1A1A"),1:("#F1F1F1","#1A1A1A"),2:("#F1F1F1","#1A1A1A"),3:("#F1F1F1","#1A1A1A"),4:("#F1F1F1","#1A1A1A"),
       5:("#F1F1F1","#1A1A1A"),6:("#F1F1F1","#1A1A1A"),7:("#F1F1F1","#1A1A1A"),8:("#FFF1E0","#9A4D00"),9:("#F1F1F1","#1A1A1A")},
  css="""
body{margin:0;background:#fff}
.app{font-family:Geist,system-ui,sans-serif;color:#111;background:#fff;display:flex;flex-wrap:wrap;min-height:100%;font-variant-numeric:tabular-nums}
.side{flex:0 0 224px;box-sizing:border-box;padding:18px 12px;display:flex;flex-direction:column;gap:2px;background:#FAFAFA;border-right:1px solid #EBEBEB}
.logo{display:flex;align-items:center;gap:10px;font-weight:600;font-size:16px;letter-spacing:-.01em;padding:4px 8px 16px}
.mark{width:22px;height:22px;border-radius:6px;background:#111;color:#fff;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700}
.add{display:flex;align-items:center;justify-content:center;gap:8px;height:36px;border-radius:8px;background:#111;color:#fff;font:500 14px Geist,sans-serif;border:0;margin-bottom:14px}
.grp{font-size:12px;font-weight:500;color:#8F8F8F;padding:14px 8px 4px}
.nav{display:flex;align-items:center;gap:10px;height:34px;padding:0 8px;border-radius:8px;color:#4D4D4D;font-size:14px;text-decoration:none}
.nav.on{background:#EDEDED;color:#111;font-weight:500}
.nav .cnt{margin-left:auto;font-size:12px;color:#8F8F8F}
.user{margin-top:auto;display:flex;gap:10px;align-items:center;padding:8px;font-size:14px}
.ava{width:28px;height:28px;border-radius:50%;background:#E5E5E5;display:flex;align-items:center;justify-content:center;font-weight:600;font-size:12px}
.main{flex:999 1 560px;min-width:0;box-sizing:border-box;padding:28px 40px 40px;display:flex;flex-direction:column;gap:28px}
.ph{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap;border-bottom:1px solid #EBEBEB}
h1{margin:0 0 12px;font-size:24px;line-height:32px;font-weight:600;letter-spacing:-.02em}
.tabs{display:flex;gap:20px}
.tab{height:36px;display:flex;align-items:center;font-size:14px;color:#6F6F6F;text-decoration:none;border-bottom:2px solid transparent;margin-bottom:-1px}
.tab.on{color:#111;border-bottom-color:#111;font-weight:500}
.badge{margin-left:6px;font-size:12px;color:#6F6F6F;background:#F0F0F0;border-radius:6px;padding:0 6px}
.period{display:flex;align-items:center;gap:4px;margin-bottom:12px}
.ib{width:32px;height:32px;border-radius:8px;border:1px solid #E5E5E5;background:#fff;color:#111;display:flex;align-items:center;justify-content:center}
.pill{height:32px;padding:0 12px;border-radius:8px;border:1px solid #E5E5E5;background:#fff;font:500 14px Geist,sans-serif;color:#111;display:flex;align-items:center;gap:8px}
.pill.dark{background:#111;color:#fff;border-color:#111}
.cards{display:grid;grid-template-columns:1.35fr 1fr 1fr;gap:0;border:1px solid #EBEBEB;border-radius:12px}
.card{padding:22px 24px;display:flex;flex-direction:column;gap:12px;min-width:0;border-left:1px solid #EBEBEB}
.card:first-child{border-left:0}
.cats{border:0;padding:0}
.ct{display:flex;justify-content:space-between;align-items:center;font-size:14px;font-weight:500;color:#6F6F6F}
.cats .ct{color:#111;font-size:16px;font-weight:600}
.muted{color:#6F6F6F}
.big{font-size:48px;line-height:52px;font-weight:600;letter-spacing:-.04em}
.mid{font-size:28px;line-height:34px;font-weight:600;letter-spacing:-.03em}
.bar{height:4px;border-radius:2px;background:#EDEDED;overflow:hidden;display:flex}
.fill{height:100%;background:#111}
.fill.over{background:#E5484D}
.trio{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0;border-top:1px solid #EBEBEB;padding-top:12px}
.chip3{font-size:13px;color:#6F6F6F}
.chip3 b{display:block;font-size:15px;color:#111;font-weight:500;margin-top:2px}
.li{display:flex;align-items:center;gap:10px;font-size:14px}
.li .r{margin-left:auto;text-align:right;font-weight:500}
.ic{width:28px;height:28px;border-radius:7px;display:flex;align-items:center;justify-content:center;flex:0 0 28px}
.sub{font-size:12.5px;color:#8F8F8F;font-weight:400}
.tool{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.search{flex:1 1 260px;height:32px;border-radius:8px;border:1px solid #E5E5E5;display:flex;align-items:center;gap:8px;padding:0 10px;color:#8F8F8F;font-size:14px}
.fchip{height:32px;padding:0 10px;border-radius:8px;border:1px dashed #D4D4D4;display:flex;align-items:center;gap:6px;font-size:13.5px;color:#4D4D4D}
.t{width:100%;border-collapse:separate;border-spacing:0;overflow:clip;font-size:14px}
.t th{font-size:12.5px;font-weight:500;color:#8F8F8F;text-align:left;padding:8px 10px;border-bottom:1px solid #EBEBEB}
.t td{padding:10px;border-bottom:1px solid #F2F2F2;vertical-align:middle}
.t tfoot td{font-weight:600;border-bottom:0;border-top:1px solid #EBEBEB}
.num{text-align:right !important;white-space:nowrap}
.pos{color:#18794E}.neg{color:#CD2B31}
.cell{display:flex;align-items:center;gap:10px}
.cchip{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 8px;border-radius:6px;font-size:13px;background:#F3F3F3;color:#333}
.cchip.none{background:#FFF1E0;color:#9A4D00}
.stats{display:flex;gap:40px;flex-wrap:wrap}
.stat{font-size:13px;color:#6F6F6F}
.stat b{display:block;font-size:22px;letter-spacing:-.02em;margin-top:2px;color:#111;font-weight:600}
.day{display:flex;justify-content:space-between;font-size:12.5px;font-weight:500;color:#8F8F8F;padding:18px 10px 6px;border-bottom:1px solid #EBEBEB}
.cb{width:16px;height:16px;border-radius:4px;border:1px solid #C7C7C7;display:block}
""",
  struct=dict(hero_dark=False, cards=False)),
"C": dict(
  key="C", name="В · Темний виразний", font_link="Unbounded:wght@500;600&family=Onest:wght@400;500;600",
  cat={0:("#1D3A2A","#5BE49B"),1:("#1E3527","#6EE7A0"),2:("#1F2A4A","#8AA8FF"),3:("#3A2A1C","#FFB46B"),4:("#3A1F2A","#FF8FAB"),
       5:("#17333A","#5CD3EA"),6:("#2C2348","#B79CFF"),7:("#3A2020","#FF8A80"),8:("#3A2E12","#FFC94D"),9:("#26272D","#A9ACB8")},
  css="""
body{margin:0;background:#0B0B0E}
.app{font-family:Onest,system-ui,sans-serif;color:#F4F4F6;background:#0B0B0E;display:flex;flex-wrap:wrap;min-height:100%;font-variant-numeric:tabular-nums}
.side{flex:0 0 232px;box-sizing:border-box;padding:20px 14px;display:flex;flex-direction:column;gap:4px}
.logo{display:flex;align-items:center;gap:10px;font:600 17px Unbounded,sans-serif;letter-spacing:-.02em;padding:4px 10px 18px}
.mark{width:28px;height:28px;border-radius:9px;background:#9B8CFF;color:#0B0B0E;display:flex;align-items:center;justify-content:center;font-size:14px}
.add{display:flex;align-items:center;justify-content:center;gap:8px;height:44px;border-radius:999px;background:#9B8CFF;color:#0B0B0E;font:600 15px Onest,sans-serif;border:0;margin-bottom:18px}
.grp{font-size:12px;font-weight:500;color:#7D7F8A;padding:14px 12px 6px}
.nav{display:flex;align-items:center;gap:12px;height:42px;padding:0 12px;border-radius:14px;color:#B4B6C0;font-size:15px;font-weight:500;text-decoration:none}
.nav.on{background:#1C1C22;color:#fff}
.nav .cnt{margin-left:auto;font-size:12px;background:#FFC94D;color:#0B0B0E;border-radius:999px;padding:1px 7px;font-weight:600}
.user{margin-top:auto;display:flex;gap:10px;align-items:center;padding:10px}
.ava{width:36px;height:36px;border-radius:50%;background:#2C2348;color:#B79CFF;display:flex;align-items:center;justify-content:center;font-weight:600}
.main{flex:999 1 560px;min-width:0;box-sizing:border-box;padding:28px 32px 40px;display:flex;flex-direction:column;gap:20px}
.ph{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
h1{margin:0;font:600 30px/38px Unbounded,sans-serif;letter-spacing:-.03em}
.tabs{display:inline-flex;gap:2px;background:#16161B;border-radius:999px;padding:4px}
.tab{height:34px;padding:0 16px;border-radius:999px;display:flex;align-items:center;font-size:14px;font-weight:500;color:#9C9EAA;text-decoration:none}
.tab.on{background:#2A2A33;color:#fff}
.badge{margin-left:6px;font-size:12px;background:#FFC94D;color:#0B0B0E;border-radius:999px;padding:0 7px;font-weight:600}
.period{display:flex;align-items:center;gap:6px}
.ib{width:40px;height:40px;border-radius:999px;border:0;background:#16161B;color:#fff;display:flex;align-items:center;justify-content:center}
.pill{height:40px;padding:0 18px;border-radius:999px;border:0;background:#1C1C22;font:600 14px Onest,sans-serif;color:#fff;display:flex;align-items:center;gap:8px}
.pill.dark{background:#9B8CFF;color:#0B0B0E}
.cards{display:grid;grid-template-columns:1.35fr 1fr 1fr;gap:16px}
.card{background:#141418;border-radius:28px;padding:24px;display:flex;flex-direction:column;gap:14px;min-width:0}
.hero{background:radial-gradient(120% 90% at 100% 0%,#3B2F8F 0%,#1B1840 45%,#141418 100%)}
.ct{display:flex;justify-content:space-between;align-items:center;font-size:15px;font-weight:600}
.muted{color:#9C9EAA}
.big{font:600 50px/58px Unbounded,sans-serif;letter-spacing:-.04em}
.mid{font:600 28px/36px Unbounded,sans-serif;letter-spacing:-.03em}
.bar{height:8px;border-radius:999px;background:#24242B;overflow:hidden;display:flex}
.fill{height:100%;border-radius:999px;background:#9B8CFF}
.fill.over{background:#FF6B6B}
.trio{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.chip3{background:rgba(255,255,255,.07);border-radius:16px;padding:10px 12px;font-size:13px;color:#B4B6C0}
.chip3 b{display:block;font-size:16px;margin-top:2px;color:#fff}
.li{display:flex;align-items:center;gap:12px;font-size:14px}
.li .r{margin-left:auto;text-align:right;font-weight:600}
.ic{width:38px;height:38px;border-radius:13px;display:flex;align-items:center;justify-content:center;flex:0 0 38px}
.sub{font-size:12.5px;color:#8E909C;font-weight:400}
.tool{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.search{flex:1 1 260px;height:44px;border-radius:999px;background:#1C1C22;display:flex;align-items:center;gap:10px;padding:0 16px;color:#8E909C;font-size:14px}
.fchip{height:36px;padding:0 14px;border-radius:999px;background:#1C1C22;display:flex;align-items:center;gap:6px;font-size:14px;font-weight:500;color:#C9CBD3}
.t{width:100%;border-collapse:separate;border-spacing:0;overflow:clip;font-size:14.5px}
.t th{font-size:12.5px;font-weight:500;color:#7D7F8A;text-align:left;padding:8px 12px}
.t td{padding:12px;border-top:1px solid #1E1E24;vertical-align:middle}
.t tfoot td{font-weight:700;border-top:1px solid #2A2A31}
.num{text-align:right !important;white-space:nowrap}
.pos{color:#5BE49B}.neg{color:#FF7A7A}
.cell{display:flex;align-items:center;gap:12px}
.cchip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 12px;border-radius:999px;font-size:13px;font-weight:500}
.cchip.none{background:#3A2E12;color:#FFC94D}
.stats{display:flex;gap:12px;flex-wrap:wrap}
.stat{background:#141418;border-radius:22px;padding:16px 20px;min-width:180px;color:#9C9EAA;font-size:13px}
.stat b{display:block;font:600 21px Unbounded,sans-serif;letter-spacing:-.03em;margin-top:6px;color:#fff}
.day{display:flex;justify-content:space-between;font-size:13.5px;font-weight:600;color:#9C9EAA;padding:16px 12px 4px}
.cb{width:18px;height:18px;border-radius:6px;border:1.5px solid #4A4B55;display:block}
""",
  struct=dict(hero_dark=True, cards=True)),
}

CHEV_L = '<path d="m15 18-6-6 6-6"/>'
CHEV_R = '<path d="m9 18 6-6-6-6"/>'
PLUS = '<path d="M12 5v14M5 12h14"/>'
SEARCH = '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'
CAL = '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>'
UP = '<path d="M12 15V3"/><path d="m7 8 5-5 5 5"/><path d="M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>'
DOWN = '<path d="m6 9 6 6 6-6"/>'
DOTS = '<path d="M5 12h.01M12 12h.01M19 12h.01"/>'

def side(th, active):
    items = [("ГРОШІ", None), ("Транзакції", "tx"), ("Рахунки", "acc"), ("ПЛАН", None),
             ("Бюджет", "bud"), ("Цілі", "goal"), ("Регулярні платежі", "rec"), ("Борги", "debt")]
    out = [f'<aside class="side"><div class="logo"><span class="mark">W</span>Willowsum</div>',
           f'<button class="add" type="button">{svg(PLUS,16,2.2)}Додати</button>']
    for label, ic in items:
        if ic is None:
            out.append(f'<div class="grp">{"Гроші" if label=="ГРОШІ" else "Планування"}</div>')
        else:
            on = " on" if label == active else ""
            cnt = '<span class="cnt">3</span>' if label == "Транзакції" else ""
            out.append(f'<a class="nav{on}" href="#">{svg(NAV_ICONS[ic],18)}{label}{cnt}</a>')
    out.append('<div class="user"><span class="ava">В</span><div><div style="font-weight:600">Власник</div><div class="sub">Дім</div></div></div></aside>')
    return "".join(out)

def icbox(th, icon, ck, size=18):
    bg, fg = th["cat"][ck]
    return f'<span class="ic" style="background:{bg};color:{fg}">{svg(ICONS[icon], size)}</span>'

def page(th, title, body, fh):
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
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family={th["font_link"]}&amp;display=swap">
<style>{th["css"]}</style>
</helmet>
{body}
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":1280,"height":{fh}}}}}'>
class Component extends DCLogic {{
renderVals() {{ return {{}}; }}
}}
</script>
</body>
</html>
'''

def budget(th):
    spent = sum(c[3] for c in CATS); lim = sum(c[4] for c in CATS)
    rec = sum(r[2] for r in REC)
    income_plan, income_got = 6640, 3900
    avail = income_plan - spent - rec
    hero_cls = "card hero"
    tabs = "".join(f'<a class="tab{" on" if i==0 else ""}" href="#">{t}</a>' for i, t in enumerate(["Бюджет","План","Порівняння","Тренд","Грошовий потік"]))
    used = round(spent / (income_plan - rec) * 100)
    hero = f'''<article class="{hero_cls}">
<div class="ct"><span>Можна витратити</span><span class="muted" style="font-weight:500;font-size:13px">до кінця грудня</span></div>
<div><div class="big">{money(avail,dec=False)}</div><div class="muted" style="font-size:15px;margin-top:6px"><b style="color:inherit;font-weight:600">190{NB}€ на день</b> · ще 20 днів, з сьогоднішнім</div></div>
<div class="bar" role="img" aria-label="Витрачено {used}% доступного"><div class="fill" style="width:{used}%"></div></div>
<div class="trio">
<div class="chip3">Дохід<b>{money(income_plan,dec=False)}</b></div>
<div class="chip3">Витрачено<b>{money(-spent,dec=False)}</b></div>
<div class="chip3">Регулярні<b>{money(-rec,dec=False)}</b></div>
</div></article>'''
    inc = f'''<article class="card">
<div class="ct"><span>Дохід</span>{svg(CHEV_R,18)}</div>
<div><div class="mid">{money(income_got,dec=False)}</div><div class="sub" style="margin-top:4px">отримано з {money(income_plan,dec=False)} плану · 59%</div></div>
<div class="bar"><div class="fill" style="width:59%"></div></div>
<div class="li">{icbox(th,"work",0)}<div>Зарплата<div class="sub">15 груд. 2026 р.</div></div><span class="r">{money(3900,dec=False)}</span></div>
<div class="li">{icbox(th,"pen",6)}<div>Консультації<div class="sub">очікується</div></div><span class="r muted">з {money(2740,dec=False)}</span></div>
</article>'''
    recs = "".join(f'<div class="li">{icbox(th,ic,9)}<div>{n}<div class="sub">{d}</div></div><span class="r">{money(-a,dec=False)}</span></div>' for n, ic, a, d in REC)
    recc = f'''<article class="card">
<div class="ct"><span>Регулярні платежі</span>{svg(CHEV_R,18)}</div>
<div><div class="mid">{money(rec,dec=False)}</div><div class="sub" style="margin-top:4px">ще до кінця місяця · 3 платежі</div></div>
{recs}</article>'''
    rows = []
    for name, ic, ck, s, l in CATS:
        left = l - s
        pct = min(100, round(s / l * 100))
        over = " over" if s > l else ""
        lc = "neg" if left < 0 else ""
        rows.append(f'''<tr><td><div class="cell">{icbox(th,ic,ck)}<span style="font-weight:500">{name}</span></div></td>
<td><div class="bar" role="img" aria-label="{round(s/l*100)}% ліміту"><div class="fill{over}" style="width:{pct}%"></div></div></td>
<td class="num">{money(s,dec=False)}</td><td class="num muted">{money(l,dec=False)}</td><td class="num {lc}" style="font-weight:600">{money(left,dec=False)}</td></tr>''')
    table = f'''<table class="t"><thead><tr><th scope="col" style="width:36%">Категорія</th><th scope="col" style="width:22%">Використано</th><th scope="col" class="num" style="width:14%">Витрачено</th><th scope="col" class="num" style="width:14%">Ліміт</th><th scope="col" class="num" style="width:14%">Залишок</th></tr></thead>
<tbody>{"".join(rows)}</tbody>
<tfoot><tr><td>Разом</td><td><br></td><td class="num">{money(spent,dec=False)}</td><td class="num">{money(lim,dec=False)}</td><td class="num">{money(lim-spent,dec=False)}</td></tr></tfoot></table>'''
    cats = f'''<section class="card cats">
<div class="ct"><span>Категорії <span class="sub" style="font-size:14px;margin-left:8px">{money(spent,dec=False)} з {money(lim,dec=False)} лімітів</span></span>
<div class="tool"><div class="search" style="flex:0 0 240px">{svg(SEARCH,16)}Пошук категорії</div><span class="fchip">Усі категорії {svg(DOWN,14)}</span></div></div>
{table}</section>'''
    body = f'''<div class="app">{side(th,"Бюджет")}<main class="main">
<header class="ph"><div style="display:flex;flex-direction:column;gap:14px"><h1>Бюджет</h1><nav class="tabs">{tabs}</nav></div>
<div class="period"><button class="ib" type="button" aria-label="Попередній місяць">{svg(CHEV_L,18)}</button><button class="pill" type="button">{svg(CAL,16)}Грудень 2026</button><button class="ib" type="button" aria-label="Наступний місяць">{svg(CHEV_R,18)}</button></div></header>
<section class="cards">{hero}{inc}{recc}</section>
{cats}</main></div>'''
    return body

def tx(th):
    tabs = [("Транзакції",""),("До розбору",'<span class="badge">3</span>'),("Пари",""),("Правила","")]
    tabs = "".join(f'<a class="tab{" on" if i==0 else ""}" href="#">{t}{b}</a>' for i,(t,b) in enumerate(tabs))
    inc = sum(r[6] for d in TX_DAYS for r in d[1] if r[6] > 0)
    out = sum(r[6] for d in TX_DAYS for r in d[1] if r[6] < 0 and r[1] != "Переказ")
    blocks = []
    for di, (day, rows) in enumerate(TX_DAYS):
        tot = sum(r[6] for r in rows if r[1] != "Переказ")
        trs = []
        for name, cat, ic, ck, acc, tm, amt, uah in rows:
            initials = "".join(w[0] for w in name.replace("«","").replace("»","").split()[:2]).upper()
            bg, fg = th["cat"][ck]
            av = f'<span class="ic" style="background:{bg};color:{fg};font-weight:600;font-size:13px">{initials}</span>'
            if cat is None:
                chip = f'<span class="cchip none">{svg(ICONS["q"],14)}Без категорії</span>'
            else:
                chip = f'<span class="cchip" style="background:{bg};color:{fg}">{svg(ICONS[ic],14)}{cat}</span>'
            cls = "pos" if amt > 0 else ""
            sub = f'<div class="sub">{money(uah,"₴")}</div>' if uah else ""
            if cat == "Переказ":
                sub = '<div class="sub">не рахується у витратах</div>'
            w = (' style="width:4%"', ' style="width:46%"', ' style="width:28%"', ' style="width:22%"') if not trs else ("", "", "", "")
            trs.append(f'''<tr><td{w[0]}><span class="cb" aria-hidden="true"></span></td><td{w[1]}><div class="cell">{av}<div><div style="font-weight:500">{name}</div><div class="sub">{acc} · {tm}</div></div></div></td>
<td{w[2]}>{chip}</td><td class="num"{w[3]}><div class="{cls}" style="font-weight:600">{money(amt,sign=True)}</div>{sub}</td></tr>''')
        blocks.append(f'<div class="day"><span>{day}</span><span>{money(tot,sign=True)}</span></div><table class="t"><tbody>{"".join(trs)}</tbody></table>')
    stats = f'''<div class="stats"><div class="stat">Надходження<b class="pos">{money(inc,sign=True)}</b></div><div class="stat">Списання<b>{money(out)}</b></div><div class="stat">Різниця<b>{money(inc+out,sign=True)}</b></div></div>'''
    body = f'''<div class="app">{side(th,"Транзакції")}<main class="main">
<header class="ph"><div style="display:flex;flex-direction:column;gap:14px"><h1>Транзакції</h1><nav class="tabs">{tabs}</nav></div>
<div class="tool"><button class="pill" type="button">{svg(UP,16)}Додати дані з файлів</button><button class="pill dark" type="button">{svg(PLUS,16,2.2)}Нова транзакція</button><button class="ib" type="button" aria-label="Ще дії">{svg(DOTS,18,2.6)}</button></div></header>
{stats}
<section class="card cats" style="gap:4px">
<div class="tool" style="margin-bottom:6px"><div class="search">{svg(SEARCH,16)}Пошук за отримувачем, описом, сумою</div><span class="fchip">{svg(CAL,14)}Грудень 2026 {svg(DOWN,14)}</span><span class="fchip">Усі рахунки {svg(DOWN,14)}</span><span class="fchip">Категорія {svg(DOWN,14)}</span></div>
{"".join(blocks)}
</section></main></div>'''
    return body

def now(img, title, h):
    return f'''<!doctype html>
<html lang="uk">
<head>
<meta charset="utf-8">
<title>{title}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet><style>body{{margin:0}}</style></helmet>
<div style="width:1280px;height:{h}px;background:#fff"><img src="{img}" alt="{title}: скріншот поточного застосунку" style="width:1280px;height:{h}px;display:block"></div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":1280,"height":{h}}}}}'>
class Component extends DCLogic {{
renderVals() {{ return {{}}; }}
}}
</script>
</body>
</html>
'''

HS = {"A": (1100, 1010), "B": (960, 910), "C": (1120, 1020)}
NOTES = {
 "now": "Що старить зараз:\n• кожен блок — коробка з сірою рамкою, поля й таблиці теж у рамках\n• ЗАГОЛОВКИ КАПСОМ із розрядкою\n• головне число (3 802 €) майже як звичайний текст\n• палітра «старий банк»: темно-синій + золото + кремовий\n• сірі монограми замість кольорових міток\n• великі порожні площі в картках",
 "A": "Токени А:\n• фон #F2F3F5, картки білі, радіус 24, м'яка тінь без рамок\n• бренд — зелений «верба» #0E7C66, головна кнопка чорна\n• шрифт Onest (кирилиця, сучасний гротеск), цифри табличні\n• таби й кнопки — «пігулки»\n• кольорові кружки категорій\nРеференси: MyAssets, Revolut (світлий)",
 "B": "Токени Б:\n• білий фон, лінії 1px #EBEBEB лише там, де ділять дані\n• чорний як єдиний акцент, червоний лише для перевищення\n• шрифт Geist, радіус 8–12, щільні рядки\n• таби з підкресленням, іконки монохромні\nРеференси: Resend, Linear. Найменше зусиль для переходу: майже ті самі компоненти, інша типографіка",
 "C": "Токени В:\n• темна тема як основна: фон #0B0B0E, картки #141418, радіус 28\n• акцент лавандовий #9B8CFF, жовтий — для «до розбору»\n• заголовки й суми Unbounded, текст Onest\n• головна картка зі світінням\nРеференси: Monobank, Spaceship, Revolut (темний). Світлу тему треба малювати окремо",
}
files = {}
files["Main.dc.html"] = now("/_blob/21eb3c858eb9f7e4cc9a9446b60f374a", "Зараз · Бюджет", 1042)
files["NowTx.dc.html"] = now("/_blob/8817c0c618ebf0a9d48d5a9e4d47bf00", "Зараз · Транзакції", 900)
for k, th in THEMES.items():
    files[f"Dir{k}Budget.dc.html"] = page(th, f"Напрям {th['name']} · Бюджет", budget(th), HS[k][0])
    files[f"Dir{k}Tx.dc.html"] = page(th, f"Напрям {th['name']} · Транзакції", tx(th), HS[k][1])
for n, c in files.items():
    open(os.path.join(OUT, n), "w").write(c)

rows = [("now", "Зараз (свіжі скріншоти)", "Main.dc.html", "NowTx.dc.html", 1042, 900, "Зараз · Бюджет", "Зараз · Транзакції")]
for k, th in THEMES.items():
    rows.append((k, f"Напрям {th['name']}", f"Dir{k}Budget.dc.html", f"Dir{k}Tx.dc.html", HS[k][0], HS[k][1],
                 f"{th['name']} · Бюджет · Пропозиція", f"{th['name']} · Транзакції · Пропозиція"))
boards, order, notes = {}, [], {}
y = 0
for rk, rtitle, b1, b2, h1, h2, t1, t2 in rows:
    notes[f"title-{rk}"] = {"x": 0, "y": y - 240, "text": rtitle, "kind": "title1", "maxW": 2640}
    boards[b1] = {"x": 0, "y": y, "w": 1280, "h": h1, "title": t1}
    boards[b2] = {"x": 1360, "y": y, "w": 1280, "h": h2, "title": t2}
    if rk != "now":
        for b in (b1, b2):
            boards[b]["expand"] = "fill"
    order += [b1, b2]
    notes[f"note-{rk}"] = {"x": 2720, "y": y, "w": 380, "text": NOTES[rk], "fill": "orange" if rk == "now" else "blue", "size": "m"}
    y += max(h1, h2) + 120 + 260
idx = {"v": 3, "createdOnFiles": {"v": 1, "at": datetime.datetime.now(datetime.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")},
       "title": "Willowsum · Редизайн: напрями", "launch": {"view": "canvas"}, "pages": [],
       "boards": boards, "order": order, "notes": notes, "designSystems": []}
json.dump(idx, open(os.path.join(OUT, "canvas.json"), "w"), ensure_ascii=False, indent=1)
print({n: len(c) for n, c in files.items()})
