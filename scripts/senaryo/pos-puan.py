#!/usr/bin/env python3
"""Eldeki koşu çıktılarını «POS'a giden sipariş» ölçütüyle yeniden puanlar. LLM yok, ağ yok.

  python3 -I scripts/senaryo/pos-puan.py <menu-kopya.json> <sonuc.json>...

Satırlar (hepsi aynı senaryolar; POS ölçütü yalnız ONAYLANAN siparişte uygulanır):
  sepet        koşucunun kararı (botun kendi sepeti)
  pos_eski     + ölçülen kod (opt.name okur → modifiers []) + bugünkü OtOrder (taban fiyat)
  pos_yeni     + düzeltilmiş yük (seçim adları gider)        + bugünkü OtOrder (taban fiyat)
  pos_yeni_srv + düzeltilmiş yük + OtOrder dalı (ücretli ekstra adla fiyatlanır, aynı ad BİR kez)
  soz_kayit    sabit özet mesajındaki son toplam ≠ botun kayıt toplamı olan onaylı sipariş sayısı
Paket satırının POS'ta kabul edilip edilmediği (paket kimliği ürün uçunda aranıyor) burada ÖLÇÜLMEZ.
"""
import json, re, sys

menu = {m['ad']: m for m in json.load(open(sys.argv[1], encoding='utf-8'))}
OZET = re.compile(r'(?:Ara Toplam|Genel Toplam|Toplam|Yeni toplam|Güncel toplam|Sipariş tutarı|Subtotal|Grand total|Grand Total|Total|New total|Current total|Order amount)\s*:\s*\*?\s*([\d.,]+)\s*TL')


def sayi(s):
    s = s.rstrip('.,')
    return float(s.replace(',', '') if re.search(r',\d{3}', s) else s.replace(',', '.'))


def ucret(ad, secim):
    for g in (menu.get(ad) or {}).get('grup') or []:
        for o in g['o'] or []:
            if o['n'] == secim:
                return float(o['p']), g['g'].endswith('Seçenekleri')
    return 0.0, False


def pos_toplam(r, sunucu_yeni, secim_gider):
    g = r['gercek']
    indirim = sum(k['birimFiyat'] * k['adet'] for k in g['kalemler']) - g['toplam']
    t = 0.0
    for k in g['kalemler']:
        m = menu.get(k['ad'])
        if not m:
            return None
        birim = float(m['taban'])
        if sunucu_yeni and secim_gider:
            for s in set(k['secimler']):
                p, modifier = ucret(k['ad'], s)
                if modifier:
                    birim += p
        t += birim * k['adet']
    return round(t - indirim, 2)


for p in sys.argv[2:]:
    S = json.load(open(p, encoding='utf-8'))
    c = dict(senaryo=len(S), sepet=0, pos_eski=0, pos_yeni=0, pos_yeni_srv=0, onayli=0, onayli_secimli=0, onayli_paketli=0,
             toplam_fark_eski=0, toplam_fark_srv=0, soz_kayit=0, soz_okunamadi=0, not_celiski=0)
    soz, fark, notc = [], [], []
    for r in S:
        g, ok = r['gercek'], r['karar'] == 'GECTI'
        onayli = g['sonDurum'] == 'ONAYLANDI' and g['toplam'] is not None
        secimli = any(k['secimler'] for k in g['kalemler'])
        c['sepet'] += ok
        if not onayli:
            for k in ('pos_eski', 'pos_yeni', 'pos_yeni_srv'):
                c[k] += ok
            continue
        c['onayli'] += 1
        c['onayli_secimli'] += secimli
        c['onayli_paketli'] += any(re.match(r"\d'l", k['ad']) for k in g['kalemler'])
        t_eski, t_srv = pos_toplam(r, False, True), pos_toplam(r, True, True)
        f_eski, f_srv = t_eski != round(g['toplam'], 2), t_srv != round(g['toplam'], 2)
        c['toplam_fark_eski'] += f_eski
        c['toplam_fark_srv'] += f_srv
        if f_srv:
            fark.append((r['id'], g['toplam'], t_srv))
        c['pos_eski'] += ok and not secimli and not f_eski
        c['pos_yeni'] += ok and not f_eski
        c['pos_yeni_srv'] += ok and not f_srv
        son = None
        for t in r['turlar']:
            for x in OZET.findall(t.get('bot') or ''):
                son = sayi(x)
        if son is None:
            c['soz_okunamadi'] += 1
        elif abs(son - g['toplam']) > 0.005:
            c['soz_kayit'] += 1
            soz.append((r['id'], son, g['toplam']))
        # seçimli satırın notu başka bir seçim anlatıyor mu (mutfak notu seçimle çelişir)
        for k in g['kalemler']:
            if k['secimler'] and re.search(r'secil|seçil|belirtilm|secim|seçim|x\d|\d ?x', k['not'] or '', re.I):
                c['not_celiski'] += 1
                notc.append((r['id'], k['not']))
    print(p.split('/')[-2], json.dumps(c, ensure_ascii=False))
    print('   söz≠kayıt', soz[:20]); print('   sunucu dalında da toplam farkı', fark[:20]); print('   seçim anlatan not', notc[:12])
