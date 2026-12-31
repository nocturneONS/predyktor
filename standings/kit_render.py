"""Rysuje koszulki drużyn z tabeli standings/kits.py (właściciel, 31.12.2026). Uruchom: python -m standings.kit_render <predyktor-www>/assets/kits

Szablony w kit_templates: <dyscyplina>-shade.png to światło i fałdy białej koszulki z kanałem przezroczystości, <dyscyplina>-zones.png to strefy
(czerwony = korpus, zielony = drugi kolor, niebieski = wykończenia, reszta = wnętrze przy szyi). Ikony neutralne (tenis, CS2, Formuła 1) są gotowymi obrazami.
Wynik: <sport>/<klucz>.webp, <sport>-away/<klucz>.webp (strój wyjazdowy, standings/kit_away.py) i default/<sport>.webp, 168 × 168 px, oraz xl/<sport>/<klucz>.webp, 384 × 384 px, do grafik newsów. Przezroczyste tło.
Na końcu wypisuje wersję: wpisz ją jako KITS w src/platform-v3.js i uruchom node tools/build-i18n.mjs (pilnuje tego test w predyktor-www).
"""
from __future__ import annotations

import hashlib
import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

from standings.kit_away import away, clashes
from standings.kits import KITS

HERE = Path(__file__).parent / "kit_templates"
TEMPLATE = {"football": "football", "nba": "basketball", "euroleague": "basketball", "nhl": "hockey", "nfl": "nfl"}
NEUTRAL = {"c": ["#a9b3b9", "#8b979e", "#dfe5e8"]}
SIZE, XL = 168, 384  # XL: tylko grafiki newsów w Redakcji


def rgb(v: str) -> np.ndarray: return np.array([int(v[i:i + 2], 16) for i in (1, 3, 5)], float)
def luma(c: np.ndarray) -> np.ndarray: return c @ [.299, .587, .114]


@lru_cache(None)
def template(name: str):
    shade = np.asarray(Image.open(HERE / f"{name}-shade.png").convert("LA"), float); z = np.asarray(Image.open(HERE / f"{name}-zones.png").convert("RGB"), float) / 255
    zones = np.dstack([z, np.clip(1 - z.sum(-1), 0, 1)]); body = (zones[..., 0] > .5) & (shade[..., 1] > 128)
    ys, _ = np.where(body); mid = np.where(body[int(np.median(ys))])[0]
    if name == "hockey": mid = np.where(body[int(ys.min() + .9 * (ys.max() - ys.min()))])[0]  # wyżej do korpusu należą też rękawy
    return shade[..., 0] / 200, shade[..., 1] / 255, zones / zones.sum(-1, keepdims=True), (mid.min(), mid.max(), ys.min(), ys.max())


def pattern(kind: str, n: int, box) -> np.ndarray:
    """Udział koloru wzoru w korpusie, 0–1, z gładką krawędzią."""
    x0, x1, y0, y1 = box; y, x = np.mgrid[0:512, 0:512].astype(float); u, v = (x - x0) / (x1 - x0), (y - y0) / (y1 - y0); e = 1.2 / (x1 - x0)
    edge = lambda d: np.clip(d / e + .5, 0, 1)  # d > 0: wewnątrz wzoru
    if kind == "s": return edge((.5 - np.abs((u * n) % 2 - 1.5)) / n)
    if kind == "h": return edge((.5 - np.abs((v * n) % 2 - 1.5)) / n)
    if kind == "v": return edge(u - .5)
    if kind == "g": return edge((u - .5) + (v - .5) * .75)
    if kind == "d": return edge(.13 - np.abs((u - .5) + (.47 - v) * 1.15))
    if kind == "b": return edge(.11 - np.abs(v - .42) * 1.5)
    if kind == "c": return edge(.17 - np.abs(u - .5))
    if kind == "x": return np.maximum(edge(.085 - np.abs(u - .5)), edge(.085 - np.abs(v - .38) * 1.5))
    raise ValueError(kind)


# „0” na korpusie (właściciel, 31.12.2026, 20:17): blokowa cyfra ze ściętymi rogami, własny rysunek bez fontu i bez krojów klubów. NBA, NHL, NFL i Euroliga.
# Środek x i y, szerokość, wysokość, grubość kreski i obwódka w pikselach szablonu 512 × 512.
NUMBER = {"nba": (256, 249, 80, 120, 24, 5.6), "nhl": (256, 242, 84.8, 115.2, 24.8, 5.6), "nfl": (256, 250, 84.8, 115.2, 24.8, 5.6), "euroleague": (256, 249, 80, 120, 24, 5.6)}


@lru_cache(None)
def number(sport: str) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Udział cyfry, cyfry razem z obwódką i gładkiego pola pod cyfrą w każdym pikselu, 0–1."""
    cx, cy, w, h, t, line = NUMBER[sport]; k = 4
    def octagon(w: float, h: float, c: float) -> list[tuple[float, float]]:
        x0, x1, y0, y1 = cx - w / 2, cx + w / 2, cy - h / 2, cy + h / 2
        return [(x * k, y * k) for x, y in ((x0 + c, y0), (x1 - c, y0), (x1, y0 + c), (x1, y1 - c), (x1 - c, y1), (x0 + c, y1), (x0, y1 - c), (x0, y0 + c))]
    def ring(grow: float, hole: bool = True) -> np.ndarray:
        im = Image.new("L", (512 * k, 512 * k), 0); d = ImageDraw.Draw(im)
        d.polygon(octagon(w + 2 * grow, h + 2 * grow, 20.8 + grow * .6), fill=255)
        if hole: d.polygon(octagon(w - 2 * t - 2 * grow, h - 2 * t - 2 * grow, 7.2), fill=0)
        return np.asarray(im.resize((512, 512), Image.Resampling.BOX), float) / 255
    return ring(0), ring(line), ring(11, False)


def number_colors(c: list[np.ndarray], stripe: np.ndarray | None = None) -> tuple[np.ndarray, np.ndarray | None, np.ndarray | None]:
    """Kolor cyfry, obwódki i pola pod cyfrą: biała cyfra, na jasnym korpusie najciemniejszy kontrast z barw drużyny. Bez obwódki, gdy żadna barwa nie odcina się od cyfry i korpusu."""
    far = lambda a, b: float(abs(luma(a) - luma(b)) + .35 * np.abs(a - b).mean()); white, black = rgb("#ffffff"), rgb("#121212")
    fill = white if luma(c[0]) <= 150 else max([*c[1:], black], key=lambda v: far(v, c[0]) - (100 if v is black else 0))
    if stripe is not None and min(far(fill, c[0]), far(fill, stripe)) < 120:  # pasy: cyfra w jaśniejszym kolorze na gładkim polu w ciemniejszym
        dark, light = sorted((c[0], stripe), key=luma); return light, None, dark
    lines = [v for v in c[1:] if far(v, fill) > 45 and far(v, c[0]) > 28]
    return fill, max(lines, key=lambda v: far(v, c[0])) if lines else None, None


def draw(sport: str, kit: dict, size: int = SIZE) -> Image.Image:
    shade, alpha, zones, box = template(TEMPLATE[sport]); c = [rgb(v) for v in kit["c"]]
    body = np.broadcast_to(c[0], (512, 512, 3))
    if "p" in kit: kind, col, n = kit["p"]; k = pattern(kind, n, box)[..., None]; body = body * (1 - k) + rgb(col) * k
    col = body * zones[..., :1] + c[1] * zones[..., 1:2] + c[2] * zones[..., 2:3] + c[2] * .62 * zones[..., 3:]
    if sport in NUMBER:  # przed cieniowaniem, więc fałdy przechodzą przez cyfrę
        inner, outer, field = number(sport); fill, line, plate = number_colors(c, rgb(kit["p"][1]) if "p" in kit else None)
        if plate is not None: col = col * (1 - field[..., None]) + plate * field[..., None]
        if line is not None: col = col * (1 - outer[..., None]) + line * outer[..., None]
        col = col * (1 - inner[..., None]) + fill * inner[..., None]
    t, light = shade[..., None], luma(col)[..., None] / 255
    out = col * np.minimum(t, 1) ** 1.15 + np.clip(t - .8, 0, .4) * np.clip(1 - light * 1.6, 0, 1) * 95 + np.clip(t - 1, 0, 1) * (255 - col) * .55  # ciemny strój: fałdy widać dzięki rozjaśnieniu
    # Wszystkie dyscypliny w takim samym kwadracie, koszulka na środku.
    ys, xs = np.where(alpha > .04); side = int(max(np.ptp(ys), np.ptp(xs)) * 1.06); top, left = (ys.min() + ys.max() - side) // 2, (xs.min() + xs.max() - side) // 2
    pre = np.dstack([np.clip(out, 0, 255) * alpha[..., None], alpha * 255])
    planes = [np.asarray(Image.fromarray(pre[..., i].astype(np.float32)).transform((side, side), Image.Transform.AFFINE, (1, 0, left, 0, 1, top)).resize((size, size), Image.Resampling.BOX)) for i in range(4)]
    a = planes[3] / 255; c = np.dstack(planes[:3]) / np.maximum(a, 1e-3)[..., None]
    # Cienka krawędź: ciemna na jasnym stroju, jasna na ciemnym, żeby koszulka nie zlewała się z tłem kafelka w żadnym motywie.
    inside = np.pad(a > .5, 1); near = np.zeros_like(a)
    for w in (.45, .8, 1):
        q = inside; inside = q & np.roll(q, 1, 0) & np.roll(q, -1, 0) & np.roll(q, 1, 1) & np.roll(q, -1, 1); near = np.maximum(near, (q & ~inside)[1:-1, 1:-1] * (1.45 - w))
    near = np.where((a > .02) & (a <= .5), 1, near)[..., None]; y = luma(c)[..., None]
    c = c + (np.where(y > 95, 30, 190) - c) * near * np.where(y > 200, .34, np.where(y > 95, .2, .34))
    return Image.fromarray(np.dstack([np.clip(c, 0, 255), a * 255]).round().astype(np.uint8), "RGBA")


def main(folder: str) -> None:
    from standings.logos import key
    out = Path(folder); keep = set()
    def save(im: Image.Image, name: str) -> None:
        path = out / name; path.parent.mkdir(parents=True, exist_ok=True); im.save(path, "WEBP", quality=88, method=4); keep.add(path)
    for sport, teams in KITS.items():
        near = clashes(sport)
        for team, kit in teams.items():
            for folder_, k in (sport, kit), *([(f"{sport}-away", away(sport, team))] if near[team] else []):
                save(draw(sport, k), f"{folder_}/{key(team)}.webp"); save(draw(sport, k, XL), f"xl/{folder_}/{key(team)}.webp")
        save(draw(sport, NEUTRAL), f"default/{sport}.webp")
    for name in ("tennis-men", "tennis-women", "cs2", "f1"): save(Image.open(HERE / f"{name}.png"), f"default/{name}.webp")
    for path in out.rglob("*.webp"):
        if path not in keep: path.unlink()
    digest = hashlib.sha256()
    for path in sorted(keep, key=lambda p: p.relative_to(out).as_posix()): digest.update(path.relative_to(out).as_posix().encode() + path.read_bytes())
    print(f"koszulki: {len(keep)}, razem {sum(p.stat().st_size for p in keep) // 1024} KB\nwersja: {digest.hexdigest()[:10]}")


if __name__ == "__main__": main(sys.argv[1])
