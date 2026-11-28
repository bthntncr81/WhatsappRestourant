#!/usr/bin/env python3
"""Senaryo dosyası denetimi (model yok, salt kural).

Kullanım: python3 -I scripts/senaryo/denetle.py <menu.json> <senaryo.json> [..] [--sessiz]

Denetler: biçim, id deseni / tekrar, ürün ve seçenek adları menüde mi, paket seçim
sayısı = zorunlu grup toplamı, seçenek o ürünün grubunda mı, sonDurum / teslimat
değerleri, oranlar (≥8 tur %60, ≥15 tur %20, fikir değişikliği %40, iptal %20, kolay ≤%10).
Çıkış kodu: hata varsa 1.
"""
import json
import re
import sys
import unicodedata
from collections import Counter, defaultdict


def fold(s):
    s = (s or "").replace("İ", "i").replace("I", "ı").lower()
    s = s.translate(str.maketrans("çğıöşüâî", "cgiosuai"))
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


DURUMLAR = {"ONAY_BEKLIYOR", "ONAYLANDI", "IPTAL", "SIPARIS_YOK", "INSANA_DEVIR"}
TESLIMAT = {None, "PAKET", "GEL_AL"}
IPTAL_RE = re.compile(r"\b(iptal|vazgec|vazgectim|istemiyorum|cikar|kaldir|sil|sifirla|bastan|cancel|forget|remove|drop|scratch|never ?mind|nevermind|dont want|do not want|start over|reset)\b")
# Fikir değişikliği: koşullu mesajlar (bot sorusuna «hayır» gibi) SAYILMAZ; tek başına «hayır» da sayılmaz.
DEGISIM_RE = re.compile(r"\b(degistir|degissin|yerine|aslinda|pardon|yok yok|olmasin|cevir|vazgectim|geri al|yanlis|\w+(i|u|yi|yu|ni|nu) \w+ yap|daha (az|fazla)|bir tane daha|bi tane daha|eksilt|azalt|artir|\d+ ?(li|lu) olsun|tam olsun|yarim olsun|cikar|degil (de|ya)|instead|actually|chang|switch|swap|make it|rather|wait|no no|oh no|sorry|updat|not that|scratch|one more|less|fewer|full one|half one|take back|undo|wrong)")


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    sessiz = "--sessiz" in sys.argv
    menu = json.load(open(args[0], encoding="utf-8"))
    groups = {g["id"]: g for g in menu["groups"]}
    opts = defaultdict(list)
    for o in menu["options"]:
        opts[o["groupId"]].append(o)
    item_groups = defaultdict(list)
    for x in menu["itemGroups"]:
        item_groups[x["itemId"]].append(groups[x["groupId"]])
    items = {fold(i["name"]): i for i in menu["items"]}

    hatalar, uyarilar = [], []
    senaryolar = []
    for f in args[1:]:
        data = json.load(open(f, encoding="utf-8"))
        if not isinstance(data, list):
            hatalar.append(f"{f}: kök bir dizi değil")
            continue
        senaryolar += data

    ids = Counter(s.get("id") for s in senaryolar)
    for k, n in ids.items():
        if n > 1:
            hatalar.append(f"{k}: id {n} kez")

    tur8 = tur15 = degisim = iptal = kolay = 0
    kat = Counter()
    for s in senaryolar:
        sid = s.get("id", "?")
        h = lambda m: hatalar.append(f"{sid}: {m}")
        if not re.fullmatch(r"OT-H?(TR|EN)-\d{3}", str(sid)):
            h("id deseni OT-TR-001 / OT-EN-001 değil")
        for alan in ("urun", "dil", "kategori", "zorluk", "baslik", "mesajlar", "beklenen", "testerNotu"):
            if alan not in s:
                h(f"alan eksik: {alan}")
        if s.get("urun") != "OTORDER":
            h("urun OTORDER değil")
        dil = s.get("dil")
        if dil not in ("tr", "en") or (str(sid).startswith("OT-TR") and dil != "tr") or (str(sid).startswith("OT-EN") and dil != "en"):
            h(f"dil uyumsuz: {dil}")
        if not isinstance(s.get("zorluk"), int) or not 1 <= s["zorluk"] <= 5:
            h("zorluk 1-5 tamsayı değil")
        kat[s.get("kategori")] += 1
        msgs = s.get("mesajlar") or []
        metinler = []
        for m in msgs:
            if isinstance(m, str):
                metinler.append(m)
            elif isinstance(m, dict) and isinstance(m.get("kosul"), str) and isinstance(m.get("mesaj"), str):
                metinler.append(m["mesaj"])
            else:
                h(f"geçersiz mesaj: {m!r}"[:120])
        n = len(metinler)
        tur8 += n >= 8
        tur15 += n >= 15
        katlanmis = " | ".join(fold(t) for t in metinler)
        kosulsuz = " | ".join(fold(m) for m in msgs if isinstance(m, str))
        has_iptal = bool(IPTAL_RE.search(kosulsuz))
        has_deg = bool(DEGISIM_RE.search(kosulsuz))
        iptal += has_iptal
        degisim += has_deg
        if n <= 4 and not has_iptal and not has_deg:
            kolay += 1

        b = s.get("beklenen") or {}
        if b.get("sonDurum") not in DURUMLAR:
            h(f"sonDurum geçersiz: {b.get('sonDurum')}")
        if b.get("teslimat") not in TESLIMAT:
            h(f"teslimat geçersiz: {b.get('teslimat')}")
        if b.get("sonDurum") == "ONAYLANDI" and not b.get("teslimat"):
            uyarilar.append(f"{sid}: ONAYLANDI ama teslimat boş")
        kal = b.get("kalemler")
        if not isinstance(kal, list):
            h("kalemler dizi değil")
            kal = []
        if b.get("sonDurum") in ("ONAY_BEKLIYOR", "ONAYLANDI") and not kal:
            h("sepetli durum ama kalem yok")
        if b.get("sonDurum") in ("SIPARIS_YOK",) and kal:
            h("SIPARIS_YOK ama kalem var")
        for k in kal:
            ad = k.get("ad")
            it = items.get(fold(ad))
            if not it:
                h(f"menüde olmayan ürün: {ad}")
                continue
            if not isinstance(k.get("adet"), int) or k["adet"] < 1:
                h(f"adet geçersiz: {ad}")
            sec = k.get("secimler") or []
            gs = item_groups[it["id"]]
            zorunlu = sum(g["minSelect"] for g in gs if g["required"])
            gecerli = {fold(o["name"]) for g in gs for o in opts[g["id"]]}
            for x in sec:
                if fold(x) not in gecerli:
                    h(f"{ad}: seçenek bu üründe yok: {x}")
            zorunlu_sec = [x for x in sec if fold(x) != "ekstra cheddar"]
            if zorunlu and len(zorunlu_sec) != zorunlu:
                h(f"{ad}: {zorunlu} zorunlu seçim bekleniyor, {len(zorunlu_sec)} yazılmış")
            if not zorunlu and len(zorunlu_sec) > 0:
                h(f"{ad}: zorunlu seçimi olmayan ürüne seçim yazılmış: {zorunlu_sec}")
            for alan in ("cikarilan",):
                if not isinstance(k.get(alan, []), list):
                    h(f"{ad}: {alan} dizi değil")

    toplam = len(senaryolar) or 1
    oran = lambda x: round(100 * x / toplam, 1)
    rapor = {
        "senaryo": len(senaryolar),
        "≥8 tur %": oran(tur8),
        "≥15 tur %": oran(tur15),
        "fikir değişikliği % (sezgisel)": oran(degisim),
        "iptal % (sezgisel)": oran(iptal),
        "kolay %": oran(kolay),
        "kategori": dict(kat.most_common()),
    }
    if oran(tur8) < 60: hatalar.append(f"ORAN: ≥8 tur %{oran(tur8)} < 60")
    if oran(tur15) < 20: hatalar.append(f"ORAN: ≥15 tur %{oran(tur15)} < 20")
    if oran(degisim) < 40: hatalar.append(f"ORAN: fikir değişikliği %{oran(degisim)} < 40")
    if oran(iptal) < 20: hatalar.append(f"ORAN: iptal %{oran(iptal)} < 20")
    if oran(kolay) > 10: hatalar.append(f"ORAN: kolay %{oran(kolay)} > 10")
    print(json.dumps(rapor, ensure_ascii=False, indent=1))
    if not sessiz:
        for u in uyarilar[:30]:
            print("UYARI", u)
    for e in hatalar[:200]:
        print("HATA", e)
    print(f"HATA SAYISI {len(hatalar)} · UYARI {len(uyarilar)}")
    sys.exit(1 if hatalar else 0)


if __name__ == "__main__":
    main()
