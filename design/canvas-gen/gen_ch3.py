import os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen_ch2.py")).read()
exec(src[:src.index("def board2():")])
B = "#5872D2"
body = (variant("В1 · Синій, легка заливка", "градієнт chart-cat-1 18 % → 2 % до осі", B, True, .18)
        + variant("В2 · Синій, насичена заливка", "градієнт chart-cat-1 30 % → 2 % до осі", B, True, .30))
open(os.path.join(sys.argv[1], "CH03.dc.html"), "w").write(typo(page("Графік · синій із заливкою", "Onest",
     board("Графік · синій із градієнтом знизу", "Вибір власника — синій (В). Додано градієнт під лінією в двох силах; решта за DS-16 без змін.", body), css() + css8() + CTL)))
print("ok")
