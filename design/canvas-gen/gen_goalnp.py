#!/usr/bin/env python3
# Z43N: «Бюджет» with the goal card in its no-photo state (owner 2026-12-17: «так» — both states side by side). Z43 keeps the photo state.
import os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen_ds2.py")).read()
exec(src[:src.rindex('if __name__ == "__main__"')])
R = sys.argv[1]
t = open(os.path.join(R, "Z43.dc.html")).read()
t = t.replace("<title>Екрани · Бюджет</title>", "<title>Екрани · Бюджет · ціль без фото</title>")
a = t.index('<img src="/_blob/c6f6b0c83342ebe1a1e0d14f9841ecdd" alt="Карпати"')
b = t.index('</div>', a)
C, TINT = "#0E9161", "#DDF1E8"   # category «Подорожі»: tone + icon instead of a photo (CMP-67)
mount = '<svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 3 4 8 5-5 5 15H2L8 3z"/></svg>'
new = (f'<div style="position:absolute;inset:0;background:#EEF0F2"></div>'
       f'<div style="position:absolute;inset:0;background:{TINT};clip-path:inset(0 38% 0 0)"></div>'
       f'<div style="position:absolute;left:48%;top:46%;transform:translate(-50%,-50%);color:{C};opacity:.75">{mount}</div>'
       f'<span style="position:absolute;top:0;bottom:0;left:62%;width:2px;background:#fff"></span>'
       f'<span style="position:absolute;left:34%;top:18px;display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:8px;background:rgba(255,255,255,.85);font-size:12px;color:{MUT}">{ic("plus",12,2.2)}Додати фото</span>')
t = t[:a] + new + t[b:]
open(os.path.join(R, "Z43N.dc.html"), "w").write(t)
print("ok")
