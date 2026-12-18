# ================================================================ Willowsum icon set (owner 2026-12-17: redraw every DS-12 icon in this board's own style)
SH = lambda c: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6Z"/>' + c
WS = {
 # sections
 "home": I["home"], "accounts": I["bank"], "transactions": I["tx"],
 "budget": '<circle cx="12" cy="12" r="9"/><path d="M12 3v9l6.4 6.4"/>', "goals": I["goal"], "assets": I["gem"], "investments": I["chart"],
 "debts": I["debt"], "locations": I["pin"], "documents": I["doc"],
 "vault": '<rect x="3" y="4" width="18" height="15" rx="2"/><circle cx="12" cy="11.5" r="3.5"/><path d="M12 8v1M7 19v2M17 19v2"/>',
 "insurance": I["shield"], "reports": '<path d="M6 3h8l5 5v13H6Z"/><path d="M14 3v5h5"/><path d="M9.5 17v-3M12.5 17v-5M15.5 17v-2"/>',
 "notifications": I["bell"], "assistant": '<path d="M11 3q1 6 7 7q-6 1-7 7q-1-6-7-7q6-1 7-7Z"/><path d="M19 15.5v5M16.5 18h5"/>',
 "household": I["users"],
 "settings": '<circle cx="12" cy="12" r="5.5"/><circle cx="12" cy="12" r="2"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
 "plans": '<path d="M12 3 3 8l9 5 9-5Z"/><path d="m3 13 9 5 9-5"/>', "wishlist": I["heart"],
 "integrations": '<path d="M9 3v5M15 3v5"/><path d="M6 8h12v3a6 6 0 0 1-12 0Z"/><path d="M12 17v4"/>', "search": I["search"], "more": I["more"],
 # asset types
 "property": I["building"], "art": I["frame"], "wine": '<path d="M8 3h8l-.5 5a3.5 3.5 0 0 1-7 0Z"/><path d="M12 11.5V20M8.5 20h7"/>',
 "collectable": '<rect x="3" y="9" width="18" height="11" rx="2"/><path d="M3 13h18M12 9v11"/><path d="M12 9C10.5 6 7 5 7 7.2S10 9 12 9s5 0 5-1.8S13.5 6 12 9Z"/>',
 "watch": '<circle cx="12" cy="12" r="5.5"/><path d="M12 9.8V12l1.5 1.5"/><path d="M9 6.8 9.5 3h5l.5 3.8M9 17.2l.5 3.8h5l.5-3.8"/>',
 "vehicle": I["car"], "boat": '<path d="M3 15h18l-2.5 5h-13Z"/><path d="M12 3v12M12 4l6 8h-6"/>',
 "company": '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18"/>',
 "cash": '<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
 "crypto": '<path d="M12 2.5 20.5 7.5v9L12 21.5 3.5 16.5v-9Z"/><path d="M10 8v8M10 8h2.8a2 2 0 0 1 0 4H10h3.2a2 2 0 0 1 0 4H10"/>',
 "pension": '<path d="M7 3h10M7 21h10M8 3v3l4 6-4 6v3M16 3v3l-4 6 4 6v3"/>',
 "metals": '<path d="M2.5 20l2-5.5h6.5l2 5.5Z"/><path d="M11 20l2-5.5h6.5l2 5.5"/><path d="M6.8 14.5 8.8 9h6.5l2 5.5"/>',
 # money and cover
 "card": '<rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M2.5 10h19M6 15h4"/>',
 "mortgage": '<path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9v12h13V9"/><path d="m9.5 17.5 5-5M10 13h.01M14 17h.01"/>',
 "investment-public": '<path d="m3 17 6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
 "investment-private": '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5h6v2"/><path d="m7 16.5 3-3 2 2 5-5"/>',
 "insurance-health": SH('<path d="M12 9v6M9 12h6"/>'),
 "insurance-life": SH('<path d="M12 15.5s-3.5-2.1-3.5-4.3a1.8 1.8 0 0 1 3.5-.9 1.8 1.8 0 0 1 3.5.9c0 2.2-3.5 4.3-3.5 4.3Z"/>'),
 "insurance-home": SH('<path d="M9 15v-3.5l3-2.5 3 2.5V15Z"/>'),
 "insurance-vehicle": SH('<path d="M8.5 14.5v-2l1.2-2.7h4.6l1.2 2.7v2Z"/>'),
 "insurance-travel": SH('<path d="M8.5 12.5h7M13 10l2.5 2.5L13 15"/>'),
 # actions
 "plus": I["plus"], "minus": '<path d="M5 12h14"/>', "close": I["x"], "check": I["check"], "calendar": I["cal"],
 "chevron-left": '<path d="m15 18-6-6 6-6"/>', "chevron-right": I["chev"], "chevron-up": I["up"], "chevron-down": I["down"],
 "chevrons-up-down": '<path d="m7 9 5-5 5 5M7 15l5 5 5-5"/>', "eye": I["eye"], "eye-off": I["eyeoff"], "edit": I["edit"],
 "tag": '<path d="M3 3h8l10 10-8 8L3 11Z"/><path d="M7.5 7.5h.01"/>',
 "note": '<path d="M5 3h14v13l-5 5H5Z"/><path d="M14 21v-5h5M8.5 8h7M8.5 12h4"/>', "trash": I["trash"], "upload": I["upload"],
 "download": '<path d="M12 4v12M7 11l5 5 5-5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
 "camera": '<path d="M3 8a2 2 0 0 1 2-2h2.5L9 4h6l1.5 2H19a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><circle cx="12" cy="13" r="3.5"/>',
 "image": '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="9.5" r="1.5"/><path d="m21 15-5-5L5 20"/>',
 "filter": I["filter"], "sort": I["sort-list"],
 "share": '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="5.5" r="2.5"/><circle cx="18" cy="18.5" r="2.5"/><path d="m8.2 10.8 7.6-4M8.2 13.2l7.6 4"/>',
 "external": '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
 "expand": '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>', "play": '<path d="M7 4.5v15l12-7.5Z"/>', "grid": I["grid"], "list": I["list"], "pie": I["pie"],
 "bars": '<path d="M3 21h18"/><path d="M6 17v-5M10.5 17V5M15 17v-8M19.5 17v-3"/>', "chart-view": I["chart"],
 "chart-stacked": '<path d="M3 21h18"/><rect x="5" y="10" width="5" height="8" rx="1"/><rect x="14" y="5" width="5" height="13" rx="1"/><path d="M5 14h5M14 11h5"/>',
 "chart-waterfall": '<path d="M3 21h18"/><path d="M5 8h3.5v10H5ZM10.5 5H14v5h-3.5ZM16 10h3.5v8H16Z"/>',
 "table": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 10v10"/>', "trend": '<path d="m3 17 6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
 "map": '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2Z"/><path d="M9 4v14M15 6v14"/>', "lock": I["lock"], "star": I["star"],
 "target": '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12h.01"/>',
 "plane": '<path d="M21 15.5 13.5 11V5.5a1.5 1.5 0 0 0-3 0V11L3 15.5V17l7.5-2.5v4L8.5 20v1l3.5-1 3.5 1v-1l-2-1.5v-4L21 17Z"/>',
 "bag": '<path d="M5 8h14l-1 13H6Z"/><path d="M9 10V6a3 3 0 0 1 6 0v4"/>', "laptop": '<rect x="4.5" y="5" width="15" height="10" rx="1.5"/><path d="M2.5 19h19"/>',
 "shield": I["shield"], "collapse": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15.5 10l-2 2 2 2"/>', "options": I["sliders"],
 "columns": I["columns"], "sign-out": I["logout"],
 # navigation and status
 "money": I["coin"], "planning": '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="m9 15 2 2 4-4"/>',
 "recurring": I["rec"], "afford": '<path d="M12 4v17M8 21h8M5 7h14"/><path d="M2 13l3-6 3 6a3 3 0 0 1-6 0ZM16 13l3-6 3 6a3 3 0 0 1-6 0Z"/>',
 "warning": I["alert"], "info": I["info"],
}
WS_GROUPS = [("Розділи", ["home", "accounts", "transactions", "budget", "goals", "assets", "investments", "debts", "locations", "documents", "vault", "insurance", "reports", "notifications", "assistant", "household", "settings", "plans", "wishlist", "integrations", "search", "more"]),
             ("Типи активів", ["property", "art", "wine", "collectable", "watch", "vehicle", "boat", "company", "cash", "crypto", "pension", "metals"]),
             ("Гроші й страхування", ["card", "mortgage", "investment-public", "investment-private", "insurance-health", "insurance-life", "insurance-home", "insurance-vehicle", "insurance-travel"]),
             ("Дії й вигляди", ["plus", "minus", "close", "check", "calendar", "chevron-left", "chevron-right", "chevron-up", "chevron-down", "chevrons-up-down", "eye", "eye-off", "edit", "tag", "note", "trash", "upload", "download", "camera", "image", "filter", "sort", "share", "external", "expand", "play", "grid", "list", "pie", "bars", "chart-view", "chart-stacked", "chart-waterfall", "table", "trend", "map", "lock", "star", "target", "plane", "bag", "laptop", "shield", "collapse", "options", "columns", "sign-out"]),
             ("Навігація і стан", ["money", "planning", "recurring", "afford", "warning", "info"])]
def ws_svg(n, s=20, sw=1.8):
    return f'<svg width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{WS[n]}</svg>'
def ws_set():
    out = ""
    for title, names in WS_GROUPS:
        cells = "".join(f'<div style="display:flex;flex-direction:column;align-items:center;gap:7px;padding:12px 2px 10px;border-radius:10px;font-size:10.5px;color:{MUT};text-align:center;word-break:break-word"><span style="color:{INK};display:inline-flex">{ws_svg(n)}</span>{n}</div>' for n in names)
        out += (f'<div style="margin-top:{0 if not out else 18}px"><div style="display:flex;align-items:baseline;gap:10px"><span style="font-size:14px;font-weight:600">{title}</span><span style="font-size:12px;color:{MUT}">{len(names)}</span></div>'
                f'<div style="display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:4px;margin-top:6px">{cells}</div></div>')
    sizes = "".join(f'<span style="display:inline-flex;flex-direction:column;align-items:center;gap:6px;font-size:11.5px;color:{MUT}"><span style="color:{INK};display:inline-flex;gap:10px">{ws_svg("home",s,sw)}{ws_svg("wallet" if False else "budget",s,sw)}{ws_svg("assets",s,sw)}</span>{s} · лінія {str(sw).replace(".",",")}</span>' for s, sw in [(16, 2), (18, 1.8), (20, 1.8), (24, 1.6)])
    return (out + f'<div style="display:flex;gap:36px;align-items:flex-end;margin-top:22px;padding-top:16px;border-top:1px solid {LINE}">{sizes}'
            f'<span style="font-size:12.5px;color:{MUT};margin-left:auto;max-width:440px;line-height:1.5">Власний набір: сітка 24, контур, кінці й з’єднання округлі, мінімум деталей. На малих розмірах лінія товща, щоб вага трималась.</span></div>')

