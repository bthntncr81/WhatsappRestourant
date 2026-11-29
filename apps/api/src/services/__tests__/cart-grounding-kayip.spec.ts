/**
 * Cart grounding (nlu/cart-grounding.ts, NLU_DAYANAK=1) — the 29.11 d1 run
 * (TR 500: grounding on 415, off 443). The 42 lost and 14 won conversations
 * were classified (dogrulayici-kusur.jsonl); every test here replays the
 * decisive turn of one of them: the customer sentence, our message before it,
 * the cart and the extractor answer of that turn, against the real menu of
 * the copy environment (118 items, hfkopya). LLM-free.
 * Run: node scripts/test-api.mjs cart-grounding-kayip
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LlmExtractedItem } from '@whatres/shared';
import { verifyCartChange, groundingBotTexts, GroundingMenuItem, GroundingReason } from '../nlu/cart-grounding';
import { toEnglish } from '../customer-text-en';

// [name, category, synonyms, description] — the copy environment menu (hfkopya, 29.11)
const MENU_ROWS: Array<[string, string, string[], string?]> = [
  ["2'li Efsane Pizza", "Efsane Pizzalar", ["2'li efsane pizza","2'li efsane pizza"], "2 Efsane pizza — dilediğini seç."],
  ["2'li Efsane Pizza + İçecek", "Efsane Pizzalar", ["2'li efsane pizza + içecek","2'li efsane pizza + icecek"], "2 Efsane pizza + 2 içecek — dilediğini seç."],
  ["2'li Efsane Pizza + İçecek + Tatlı", "Efsane Pizzalar", ["2'li efsane pizza + içecek + tatlı","2'li efsane pizza + icecek + tatli"], "2 Efsane pizza + 2 içecek + Choco Five (yarım) — dilediğini seç."],
  ["2'li Efsane Pizza + Tatlı", "Efsane Pizzalar", ["2'li efsane pizza + tatlı","2'li efsane pizza + tatli"], "2 Efsane pizza + Choco Five (yarım) — dilediğini seç."],
  ["3'lü Efsane Pizza", "Efsane Pizzalar", ["3'lü efsane pizza","3'lu efsane pizza"], "3 Efsane pizza — dilediğini seç."],
  ["3'lü Efsane Pizza + İçecek", "Efsane Pizzalar", ["3'lü efsane pizza + içecek","3'lu efsane pizza + icecek"], "3 Efsane pizza + 3 içecek — dilediğini seç."],
  ["3'lü Efsane Pizza + İçecek + Tatlı", "Efsane Pizzalar", ["3'lü efsane pizza + içecek + tatlı","3'lu efsane pizza + icecek + tatli"], "3 Efsane pizza + 3 içecek + Choco Five (tam) — dilediğini seç."],
  ["3'lü Efsane Pizza + Tatlı", "Efsane Pizzalar", ["3'lü efsane pizza + tatlı","3'lu efsane pizza + tatli"], "3 Efsane pizza + Choco Five (tam) — dilediğini seç."],
  ["4'lü Efsane Pizza", "Efsane Pizzalar", ["4'lü efsane pizza","4'lu efsane pizza"], "4 Efsane pizza — dilediğini seç."],
  ["4'lü Efsane Pizza + İçecek", "Efsane Pizzalar", ["4'lü efsane pizza + içecek","4'lu efsane pizza + icecek"], "4 Efsane pizza + 4 içecek — dilediğini seç."],
  ["4'lü Efsane Pizza + İçecek + Tatlı", "Efsane Pizzalar", ["4'lü efsane pizza + içecek + tatlı","4'lu efsane pizza + icecek + tatli"], "4 Efsane pizza + 4 içecek + Choco Five (tam) — dilediğini seç."],
  ["4'lü Efsane Pizza + Tatlı", "Efsane Pizzalar", ["4'lü efsane pizza + tatlı","4'lu efsane pizza + tatli"], "4 Efsane pizza + Choco Five (tam) — dilediğini seç."],
  ["Anadolu", "Efsane Pizzalar", ["anadolu","anadolu"], "Domates sos, mozzarella üstüne, köfte parçacıkları ve eşsiz yoğurt lezzetiyle"],
  ["HİFAİİ", "Efsane Pizzalar", ["hifaii","hifaii"], "Pizzada ananas mı olur demeyin, eşsiz san marzano domatesi üzerinde mozzarella ve ananasın tatlılığı ile domatesin ekşiliğinin eşsiz karışımı ferahlatan lezzet"],
  ["High Five Cheddar", "Efsane Pizzalar", ["high five cheddar","high five cheddar"], "San Marzano domates sos, füme antrikot,cheddar ve mozarella peyniri ."],
  ["High Five Özel", "Efsane Pizzalar", ["high five özel","high five ozel"], "Domates sos, mozzarella, sucuk, füme et, biber. "],
  ["Meat Five", "Efsane Pizzalar", ["meat five","meat five"]],
  ["2'li Eko Pizza", "Eko Pizzalar", ["2'li eko pizza","2'li eko pizza"], "2 Eko pizza — dilediğini seç."],
  ["2'li Eko Pizza + İçecek", "Eko Pizzalar", ["2'li eko pizza + içecek","2'li eko pizza + icecek"], "2 Eko pizza + 2 içecek — dilediğini seç."],
  ["2'li Eko Pizza + İçecek + Tatlı", "Eko Pizzalar", ["2'li eko pizza + içecek + tatlı","2'li eko pizza + icecek + tatli"], "2 Eko pizza + 2 içecek + Choco Five (yarım) — dilediğini seç."],
  ["2'li Eko Pizza + Tatlı", "Eko Pizzalar", ["2'li eko pizza + tatlı","2'li eko pizza + tatli"], "2 Eko pizza + Choco Five (yarım) — dilediğini seç."],
  ["3'lü Eko Pizza", "Eko Pizzalar", ["3'lü eko pizza","3'lu eko pizza"], "3 Eko pizza — dilediğini seç."],
  ["3'lü Eko Pizza + İçecek", "Eko Pizzalar", ["3'lü eko pizza + içecek","3'lu eko pizza + icecek"], "3 Eko pizza + 3 içecek — dilediğini seç."],
  ["3'lü Eko Pizza + İçecek + Tatlı", "Eko Pizzalar", ["3'lü eko pizza + içecek + tatlı","3'lu eko pizza + icecek + tatli"], "3 Eko pizza + 3 içecek + Choco Five (tam) — dilediğini seç."],
  ["3'lü Eko Pizza + Tatlı", "Eko Pizzalar", ["3'lü eko pizza + tatlı","3'lu eko pizza + tatli"], "3 Eko pizza + Choco Five (tam) — dilediğini seç."],
  ["4'lü Eko Pizza", "Eko Pizzalar", ["4'lü eko pizza","4'lu eko pizza"], "4 Eko pizza — dilediğini seç."],
  ["4'lü Eko Pizza + İçecek", "Eko Pizzalar", ["4'lü eko pizza + içecek","4'lu eko pizza + icecek"], "4 Eko pizza + 4 içecek — dilediğini seç."],
  ["4'lü Eko Pizza + İçecek + Tatlı", "Eko Pizzalar", ["4'lü eko pizza + içecek + tatlı","4'lu eko pizza + icecek + tatli"], "4 Eko pizza + 4 içecek + Choco Five (tam) — dilediğini seç."],
  ["4'lü Eko Pizza + Tatlı", "Eko Pizzalar", ["4'lü eko pizza + tatlı","4'lu eko pizza + tatli"], "4 Eko pizza + Choco Five (tam) — dilediğini seç."],
  ["Cazip Pizza", "Eko Pizzalar", ["cazip pizza","cazip pizza"], "San Marzano Domates Sosu, Mozarella Peyniri, Sucuk,Salam,mısır"],
  ["Margherita", "Eko Pizzalar", ["margherita","margherita"], "Domates sos, mozzarella, taze fesleğen."],
  ["Mısır Sosis", "Eko Pizzalar", ["mısır sosis","misir sosis"], "Domates Sos Mozarella Sosis  Mısır"],
  ["Salamanca", "Eko Pizzalar", ["salamanca","salamanca"], "Domates Sos Mozarella Salam"],
  ["2'li Gurme Pizza", "Gurme Pizzalar", ["2'li gurme pizza","2'li gurme pizza"], "2 Gurme pizza — dilediğini seç."],
  ["2'li Gurme Pizza + İçecek", "Gurme Pizzalar", ["2'li gurme pizza + içecek","2'li gurme pizza + icecek"], "2 Gurme pizza + 2 içecek — dilediğini seç."],
  ["2'li Gurme Pizza + İçecek + Tatlı", "Gurme Pizzalar", ["2'li gurme pizza + içecek + tatlı","2'li gurme pizza + icecek + tatli"], "2 Gurme pizza + 2 içecek + Choco Five (yarım) — dilediğini seç."],
  ["2'li Gurme Pizza + Tatlı", "Gurme Pizzalar", ["2'li gurme pizza + tatlı","2'li gurme pizza + tatli"], "2 Gurme pizza + Choco Five (yarım) — dilediğini seç."],
  ["3'lü Gurme Pizza", "Gurme Pizzalar", ["3'lü gurme pizza","3'lu gurme pizza"], "3 Gurme pizza — dilediğini seç."],
  ["3'lü Gurme Pizza + İçecek", "Gurme Pizzalar", ["3'lü gurme pizza + içecek","3'lu gurme pizza + icecek"], "3 Gurme pizza + 3 içecek — dilediğini seç."],
  ["3'lü Gurme Pizza + İçecek + Tatlı", "Gurme Pizzalar", ["3'lü gurme pizza + içecek + tatlı","3'lu gurme pizza + icecek + tatli"], "3 Gurme pizza + 3 içecek + Choco Five (tam) — dilediğini seç."],
  ["3'lü Gurme Pizza + Tatlı", "Gurme Pizzalar", ["3'lü gurme pizza + tatlı","3'lu gurme pizza + tatli"], "3 Gurme pizza + Choco Five (tam) — dilediğini seç."],
  ["4'lü Gurme Pizza", "Gurme Pizzalar", ["4'lü gurme pizza","4'lu gurme pizza"], "4 Gurme pizza — dilediğini seç."],
  ["4'lü Gurme Pizza + İçecek", "Gurme Pizzalar", ["4'lü gurme pizza + içecek","4'lu gurme pizza + icecek"], "4 Gurme pizza + 4 içecek — dilediğini seç."],
  ["4'lü Gurme Pizza + İçecek + Tatlı", "Gurme Pizzalar", ["4'lü gurme pizza + içecek + tatlı","4'lu gurme pizza + icecek + tatli"], "4 Gurme pizza + 4 içecek + Choco Five (tam) — dilediğini seç."],
  ["4'lü Gurme Pizza + Tatlı", "Gurme Pizzalar", ["4'lü gurme pizza + tatlı","4'lu gurme pizza + tatli"], "4 Gurme pizza + Choco Five (tam) — dilediğini seç."],
  ["Acılı", "Gurme Pizzalar", ["acılı","acili"], "Domates sos, mozzarella, sucuk, jalapeno, kırmızı biber. "],
  ["Akdeniz", "Gurme Pizzalar", ["akdeniz","akdeniz"], "Domates sos, Suda Mozarella, Çeri Domates, Kırmızı Biber"],
  ["Dört Peynirli", "Gurme Pizzalar", ["dört peynirli","dort peynirli"], "Domates sos, mozzarella, cheddar, parmesan. Peynir cenneti!"],
  ["Karışık", "Gurme Pizzalar", ["karışık","karisik"], "Domates sos, mozzarella, sucuk, salam, mantar. "],
  ["Margherita Mantarlı", "Gurme Pizzalar", ["margherita mantarlı","margherita mantarli"], "Domates, Suda Mozzarella, Taze Fesleğen, Mantar"],
  ["Pepperoni", "Gurme Pizzalar", ["pepperoni","pepperoni"], "Domates sosu, mozarella,sucuk parmesan"],
  ["Peynir Mantarlı", "Gurme Pizzalar", ["peynir mantarlı","peynir mantarli"], "Mozarella, Parmesan,Cheddar ve Mantar"],
  ["Calzomix", "Calzone", ["calzomix","calzomix"], "Domates sos, Mozzarella, Sucuk, Dana Jambon, Kırmızı Biber. Mantar"],
  ["Calzopeppe", "Calzone", ["calzopeppe","calzopeppe"], "Domates sos, Mozzarella, Sucuk"],
  ["HighFive Calzone", "Calzone", ["highfive calzone","highfive calzone"], "Domates Sos, Mozzarella, Füme Et, Biber"],
  ["HighFive Calzone Cheddar", "Calzone", ["highfive calzone cheddar","highfive calzone cheddar"], "Domates Sos, Mozzarella, Cheddar, Füme Et, Biber"],
  ["Peynirli Calzone", "Calzone", ["peynirli calzone ","peynirli calzone "], "Mozzarella, Cheddar. Parmesan "],
  ["2'li Makarna", "Makarna", ["2'li makarna","2'li makarna"], "2 makarna — dilediğini seç."],
  ["2'li Makarna + İçecek", "Makarna", ["2'li makarna + içecek","2'li makarna + icecek"], "2 makarna + 2 içecek — dilediğini seç."],
  ["2'li Makarna + İçecek + Tatlı", "Makarna", ["2'li makarna + içecek + tatlı","2'li makarna + icecek + tatli"], "2 makarna + 2 içecek + Choco Five (yarım) — dilediğini seç."],
  ["2'li Makarna + Tatlı", "Makarna", ["2'li makarna + tatlı","2'li makarna + tatli"], "2 makarna + Choco Five (yarım) — dilediğini seç."],
  ["3'lü Makarna", "Makarna", ["3'lü makarna","3'lu makarna"], "3 makarna — dilediğini seç."],
  ["3'lü Makarna + İçecek", "Makarna", ["3'lü makarna + içecek","3'lu makarna + icecek"], "3 makarna + 3 içecek — dilediğini seç."],
  ["3'lü Makarna + İçecek + Tatlı", "Makarna", ["3'lü makarna + içecek + tatlı","3'lu makarna + icecek + tatli"], "3 makarna + 3 içecek + Choco Five (tam) — dilediğini seç."],
  ["3'lü Makarna + Tatlı", "Makarna", ["3'lü makarna + tatlı","3'lu makarna + tatli"], "3 makarna + Choco Five (tam) — dilediğini seç."],
  ["4'lü Makarna", "Makarna", ["4'lü makarna","4'lu makarna"], "4 makarna — dilediğini seç."],
  ["4'lü Makarna + İçecek", "Makarna", ["4'lü makarna + içecek","4'lu makarna + icecek"], "4 makarna + 4 içecek — dilediğini seç."],
  ["4'lü Makarna + İçecek + Tatlı", "Makarna", ["4'lü makarna + içecek + tatlı","4'lu makarna + icecek + tatli"], "4 makarna + 4 içecek + Choco Five (tam) — dilediğini seç."],
  ["4'lü Makarna + Tatlı", "Makarna", ["4'lü makarna + tatlı","4'lu makarna + tatli"], "4 makarna + Choco Five (tam) — dilediğini seç."],
  ["Arabiatta", "Makarna", ["arabiatta","arabiatta"], "Kırmızı Biber Soslu"],
  ["Köri", "Makarna", ["köri","kori"], "Köri Sosu"],
  ["Kremalı Mantarlı", "Makarna", ["kremalı mantarlı","kremali mantarli"], "Krema ve Mantar"],
  ["Napolitan", "Makarna", ["napolitan","napolitan"], "domates sos, parmesan."],
  ["Pesto", "Makarna", ["pesto","pesto"], "Pesto Soslu Parmesan Krema"],
  ["2'li Tam Sandviç", "Sandviç", ["2'li tam sandviç","2'li tam sandvic"], "2 tam sandviç — dilediğini seç."],
  ["2'li Tam Sandviç + İçecek", "Sandviç", ["2'li tam sandviç + içecek","2'li tam sandvic + icecek"], "2 tam sandviç + 2 içecek — dilediğini seç."],
  ["2'li Tam Sandviç + İçecek + Tatlı", "Sandviç", ["2'li tam sandviç + içecek + tatlı","2'li tam sandvic + icecek + tatli"], "2 tam sandviç + 2 içecek + Choco Five (yarım) — dilediğini seç."],
  ["2'li Tam Sandviç + Tatlı", "Sandviç", ["2'li tam sandviç + tatlı","2'li tam sandvic + tatli"], "2 tam sandviç + Choco Five (yarım) — dilediğini seç."],
  ["2'li Yarım Sandviç", "Sandviç", ["2'li yarım sandviç","2'li yarim sandvic"], "2 yarım sandviç — dilediğini seç."],
  ["2'li Yarım Sandviç + İçecek", "Sandviç", ["2'li yarım sandviç + içecek","2'li yarim sandvic + icecek"], "2 yarım sandviç + 2 içecek — dilediğini seç."],
  ["2'li Yarım Sandviç + İçecek + Tatlı", "Sandviç", ["2'li yarım sandviç + içecek + tatlı","2'li yarim sandvic + icecek + tatli"], "2 yarım sandviç + 2 içecek + Choco Five (yarım) — dilediğini seç."],
  ["2'li Yarım Sandviç + Tatlı", "Sandviç", ["2'li yarım sandviç + tatlı","2'li yarim sandvic + tatli"], "2 yarım sandviç + Choco Five (yarım) — dilediğini seç."],
  ["3'lü Tam Sandviç", "Sandviç", ["3'lü tam sandviç","3'lu tam sandvic"], "3 tam sandviç — dilediğini seç."],
  ["3'lü Tam Sandviç + İçecek", "Sandviç", ["3'lü tam sandviç + içecek","3'lu tam sandvic + icecek"], "3 tam sandviç + 3 içecek — dilediğini seç."],
  ["3'lü Tam Sandviç + İçecek + Tatlı", "Sandviç", ["3'lü tam sandviç + içecek + tatlı","3'lu tam sandvic + icecek + tatli"], "3 tam sandviç + 3 içecek + Choco Five (tam) — dilediğini seç."],
  ["3'lü Tam Sandviç + Tatlı", "Sandviç", ["3'lü tam sandviç + tatlı","3'lu tam sandvic + tatli"], "3 tam sandviç + Choco Five (tam) — dilediğini seç."],
  ["3'lü Yarım Sandviç", "Sandviç", ["3'lü yarım sandviç","3'lu yarim sandvic"], "3 yarım sandviç — dilediğini seç."],
  ["3'lü Yarım Sandviç + İçecek", "Sandviç", ["3'lü yarım sandviç + içecek","3'lu yarim sandvic + icecek"], "3 yarım sandviç + 3 içecek — dilediğini seç."],
  ["3'lü Yarım Sandviç + İçecek + Tatlı", "Sandviç", ["3'lü yarım sandviç + içecek + tatlı","3'lu yarim sandvic + icecek + tatli"], "3 yarım sandviç + 3 içecek + Choco Five (tam) — dilediğini seç."],
  ["3'lü Yarım Sandviç + Tatlı", "Sandviç", ["3'lü yarım sandviç + tatlı","3'lu yarim sandvic + tatli"], "3 yarım sandviç + Choco Five (tam) — dilediğini seç."],
  ["4'lü Tam Sandviç", "Sandviç", ["4'lü tam sandviç","4'lu tam sandvic"], "4 tam sandviç — dilediğini seç."],
  ["4'lü Tam Sandviç + İçecek", "Sandviç", ["4'lü tam sandviç + içecek","4'lu tam sandvic + icecek"], "4 tam sandviç + 4 içecek — dilediğini seç."],
  ["4'lü Tam Sandviç + İçecek + Tatlı", "Sandviç", ["4'lü tam sandviç + içecek + tatlı","4'lu tam sandvic + icecek + tatli"], "4 tam sandviç + 4 içecek + Choco Five (tam) — dilediğini seç."],
  ["4'lü Tam Sandviç + Tatlı", "Sandviç", ["4'lü tam sandviç + tatlı","4'lu tam sandvic + tatli"], "4 tam sandviç + Choco Five (tam) — dilediğini seç."],
  ["4'lü Yarım Sandviç", "Sandviç", ["4'lü yarım sandviç","4'lu yarim sandvic"], "4 yarım sandviç — dilediğini seç."],
  ["4'lü Yarım Sandviç + İçecek", "Sandviç", ["4'lü yarım sandviç + içecek","4'lu yarim sandvic + icecek"], "4 yarım sandviç + 4 içecek — dilediğini seç."],
  ["4'lü Yarım Sandviç + İçecek + Tatlı", "Sandviç", ["4'lü yarım sandviç + içecek + tatlı","4'lu yarim sandvic + icecek + tatli"], "4 yarım sandviç + 4 içecek + Choco Five (tam) — dilediğini seç."],
  ["4'lü Yarım Sandviç + Tatlı", "Sandviç", ["4'lü yarım sandviç + tatlı","4'lu yarim sandvic + tatli"], "4 yarım sandviç + Choco Five (tam) — dilediğini seç."],
  ["Füme Cheddar Tam", "Sandviç", ["füme cheddar tam","fume cheddar tam"], "Füme Et Cheddar ve Kırmızı Biber"],
  ["Füme Cheddar Yarım", "Sandviç", ["füme cheddar yarım","fume cheddar yarim"], "Füme Et Cheddar ve Kırmızı Biber"],
  ["İtaliano Tam", "Sandviç", ["italiano tam","italiano tam"], "Domates , Suda Mozarella ,Feslepen ve Pesto sos"],
  ["İtaliano Yarım", "Sandviç", ["italiano yarım","italiano yarim"], "Domates,Suda Mozarella, Fesleğen ve Pesto sos"],
  ["Salamanca Tam", "Sandviç", ["salamanca tam","salamanca tam"], "Domates sos, Salam, Domates, Kırmızı Biber"],
  ["Salamanca Yarım", "Sandviç", ["salamanca yarım","salamanca yarim"], "Domates sos, Salam, Domates, Mozarella, Kırmızı Biber"],
  ["Choco Five Tam", "Tatlı", ["choco five tam","choco five tam"]],
  ["Choco Five Yarım", "Tatlı", ["choco five yarım","choco five yarim"]],
  ["Ayran", "İçecek", ["ayran","ayran"], "Geleneksel, köpüklü"],
  ["Büyük Ayran", "İçecek", ["büyük ayran","buyuk ayran"]],
  ["Damla Su", "İçecek", ["damla su","damla su"]],
  ["İceTea Limon", "İçecek", ["icetea limon","icetea limon"]],
  ["İceTea Mango", "İçecek", ["icetea mango","icetea mango"]],
  ["İceTea Şeftali", "İçecek", ["icetea şeftali","icetea seftali"]],
  ["Pepsi", "İçecek", ["pepsi","pepsi"]],
  ["Pepsi Zero", "İçecek", ["pepsi zero","pepsi zero"]],
  ["Seven Up", "İçecek", ["seven up","seven up"]],
  ["Su", "İçecek", []],
  ["Tropicana (M. Suyu)", "İçecek", ["tropicana (m. suyu)","tropicana (m. suyu)"]],
  ["Yedigün", "İçecek", ["yedigün","yedigun"]],
];

const idOf = (name: string) => `mi-${name.toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}]+/gu, '-')}`;
const MENU: GroundingMenuItem[] = MENU_ROWS.map(([name, category, synonyms, description]) => ({
  menuItemId: idOf(name),
  name,
  category,
  synonyms,
  description: description ?? null,
}));
const byName = new Map(MENU.map((m) => [m.name, m]));
const nameOf = (id: string) => MENU.find((m) => m.menuItemId === id)?.name ?? id;
const item = (n: string) => {
  const m = byName.get(n);
  if (!m) throw new Error(`no menu item ${n}`);
  return m;
};

/** "2 Pepperoni;1 Ayran" */
function cartOf(s: string) {
  return s
    .split(';')
    .filter(Boolean)
    .map((x) => {
      const [q, ...n] = x.trim().split(' ');
      const m = item(n.join(' '));
      return { menuItemId: m.menuItemId, name: m.name, qty: Number(q), category: m.category };
    });
}

/** "add 2 Pepperoni;add 1 2'li Makarna + İçecek [Köri]" — picks in brackets, "|" between them */
function opsOf(s: string): LlmExtractedItem[] {
  return s
    .split(';')
    .filter(Boolean)
    .map((x) => {
      const picks = /\[(.*)\]\s*$/.exec(x);
      const [action, q, ...n] = x.replace(/\[.*\]\s*$/, '').trim().split(' ');
      const m = item(n.join(' '));
      return {
        menuItemId: m.menuItemId,
        qty: Number(q),
        action: action as LlmExtractedItem['action'],
        optionSelections: picks ? picks[1].split('|').map((p) => ({ groupName: 'Seçim', optionName: p.trim() })) : [],
        extras: [],
        notes: null,
        itemConfidence: 0.9,
      };
    });
}

/** The cart after the applied ops, as "qty Name" sorted by name (picks of a pack in brackets). */
function cartAfter(cart: string, apply: LlmExtractedItem[]): string {
  const m = new Map<string, number>(cartOf(cart).map((c) => [c.name, c.qty]));
  for (const op of apply) {
    const n = nameOf(op.menuItemId) + (op.optionSelections.length ? ` [${op.optionSelections.map((p) => p.optionName).join('|')}]` : '');
    if (op.action === 'add') m.set(n, (m.get(n) ?? 0) + op.qty);
    else if (op.action === 'set') m.set(n, op.qty);
    else if (op.action === 'remove') m.delete(n);
  }
  return [...m].sort((a, b) => a[0].localeCompare(b[0], 'tr')).map(([n, q]) => `${q} ${n}`).join(';');
}

function run(message: string, o: { cart?: string; ops?: string; last?: string | null; earlier?: string[]; trusted?: number[] } = {}) {
  const cart = o.cart ?? '';
  const ops = opsOf(o.ops ?? '');
  const r = verifyCartChange({
    cart: cartOf(cart),
    ops,
    message,
    lastBotText: o.last ?? null,
    earlierBotTexts: o.earlier,
    menu: MENU,
    trusted: o.trusted ? new Set(o.trusted) : undefined,
  });
  return { ...r, after: cartAfter(cart, r.apply), before: cartAfter(cart, ops), rules: [...new Set(r.reasons.map((x: GroundingReason) => x.rule))] };
}
const sorted = (s: string) => s.split(';').filter(Boolean).sort((a, b) => a.replace(/^\d+ /, '').localeCompare(b.replace(/^\d+ /, ''), 'tr')).join(';');

// ================================================================ the wins of the d1 run stay (095, 108, 168, 175, 338, 477)

test('kazanç TR-095: "makarnayı kremalı mantarlı yapın" — the model only removed Pesto, the new pasta is added', () => {
  const r = run('makarnayı kremalı mantarlı yapın az tuzlu kalsın', {
    cart: '1 Margherita;1 Pesto;1 Su',
    ops: 'remove 1 Pesto;keep 1 Margherita;keep 1 Su',
    last: 'Siparisiniz:\n\n  1x Margherita - 450.00 TL\n  1x Pesto - 400.00 TL\n  1x Su - 45.00 TL\n\nAra Toplam: 895.00 TL',
  });
  assert.equal(r.after, sorted('1 Margherita;1 Kremalı Mantarlı;1 Su'));
  assert.equal(r.ask, null);
});

test('kazanç TR-108: "yok sandviç füme cheddar tam", "hmm calzomixe dönelim ya" replace the cart line', () => {
  let r = run('yok sandviç füme cheddar tam', {
    cart: '1 Karışık',
    ops: 'keep 1 Karışık;add 1 Füme Cheddar Tam',
    last: 'Siparisiniz:\n\n  1x Karışık - 550.00 TL\n\nAra Toplam: 550.00 TL',
  });
  assert.equal(r.after, '1 Füme Cheddar Tam');
  r = run('hmm calzomixe dönelim ya', {
    cart: '1 Margherita Mantarlı',
    ops: 'keep 1 Margherita Mantarlı;add 1 Calzomix',
    last: 'Siparisiniz:\n\n  1x Margherita Mantarlı - 500.00 TL\n\nAra Toplam: 500.00 TL',
  });
  assert.equal(r.after, '1 Calzomix');
});

test('kazanç TR-168: "calzomixi de ekleyin ikisi olsun" — both stay, the Calzomix is not doubled', () => {
  const r = run('calzomixi de ekleyin ikisi olsun', {
    cart: '1 Calzomix;1 Kremalı Mantarlı',
    ops: 'set 2 Calzomix;keep 1 Kremalı Mantarlı',
    last: 'Siparisiniz:\n\n  1x Calzomix - 550.00 TL\n  1x Kremalı Mantarlı - 400.00 TL\n\nAra Toplam: 950.00 TL',
  });
  assert.equal(r.after, sorted('1 Calzomix;1 Kremalı Mantarlı'));
});

test('kazanç TR-175: "bir tane daha ekleyin pesto 1 napolitan 1 olsun" — Pesto total 1', () => {
  const r = run('bir tane daha ekleyin pesto 1 napolitan 1 olsun', {
    cart: '1 Pesto;1 Köri',
    ops: 'set 2 Pesto;remove 1 Köri;add 1 Napolitan',
    last: 'Tabii, siparişinizde neyi değiştirelim?',
  });
  assert.equal(r.after, sorted('1 Pesto;1 Napolitan'));
});

test('kazanç TR-338: "ayran aşı çorbası" adds no Ayran, asks once', () => {
  const r = run('ayran aşı çorbası', {
    ops: 'add 1 Ayran;add 1 Ayran',
    last: 'Maalesef tavuklu pilav menümüzde yok. Bunun yerine Makarna kategorisinden Köri (350 TL) veya Napolitan (350 TL) gibi seçenekleri deneyebilirsiniz, hangisini tercih edersiniz?',
  });
  assert.equal(r.after, '');
  assert.equal(r.ask, 'Menümüzde ayran aşı çorbası bulunmuyor. Ayran ister misiniz?');
});

test('kazanç TR-477: "evet onaylıyorum" after "1 Choco Five Yarım … 2 Ayran" keeps 2 Ayran', () => {
  let r = run('evet onaylıyorum', {
    ops: 'add 1 Choco Five Yarım;add 2 Ayran',
    last: 'Toplam tutar 390 TL: 1 Choco Five Yarım (300 TL) ve 2 Ayran (90 TL). Siparişinizi onaylamak ister misiniz?',
  });
  assert.equal(r.after, sorted('1 Choco Five Yarım;2 Ayran'));
  // the model's 1 Ayran: our offer said 2
  r = run('evet onaylıyorum', {
    ops: 'add 1 Choco Five Yarım;add 1 Ayran',
    last: 'Toplam tutar 390 TL: 1 Choco Five Yarım (300 TL) ve 2 Ayran (90 TL). Siparişinizi onaylamak ister misiniz?',
  });
  assert.equal(r.after, sorted('1 Choco Five Yarım;2 Ayran'));
});

// ================================================================ R1a: a pack named without "pizza" (20 lost conversations)

test('R1a: "2li efsane içecekli menü", "4lü gurme içecekli menü", "2li eko tatlılı menü" name the pack without "pizza" (TR-260, TR-268, TR-279, TR-261, TR-270)', () => {
  const cases: Array<[string, string]> = [
    ['2li efsane içecekli menü olsun içeceklerden biri ayran biri su olsun bir de gel al yapacağım', "2'li Efsane Pizza + İçecek"],
    ['abi 2li efsane içecekli', "2'li Efsane Pizza + İçecek"],
    ['4lü gurme içecekli menü', "4'lü Gurme Pizza + İçecek"],
    ['2li eko tatlılı menü', "2'li Eko Pizza + Tatlı"],
    ['abi berber dükkanından yazıyorum 3lü efsane içecekli lazım müşterilere ikram edeceğim', "3'lü Efsane Pizza + İçecek"],
    ['bayramda misafirler var 3lü efsane tatlılı menü', "3'lü Efsane Pizza + Tatlı"],
    ['bana bak çok vaktim yok 2li efsane içecekli tatlılı menü', "2'li Efsane Pizza + İçecek + Tatlı"],
  ];
  for (const [msg, pack] of cases) {
    const r = run(msg, { ops: `add 1 ${pack}` });
    assert.equal(r.after, `1 ${pack}`, msg);
    assert.equal(r.ask, null, msg);
  }
  // with its other part: "2li efsane içecekli menü bi de 2 meat five" (TR-303)
  const r = run('2li efsane içecekli menü bi de 2 meat five', { ops: "add 1 2'li Efsane Pizza + İçecek;add 2 Meat Five" });
  assert.equal(r.after, sorted("1 2'li Efsane Pizza + İçecek;2 Meat Five"));
});

test('R1a: "iki kişilik Efsane Pizza ve içecekli menünüz" is the 2\'li pack (TR-310, TR-257)', () => {
  let r = run('Merhaba, iki kişilik Efsane Pizza ve içecekli menünüzden istiyorum.', { ops: "add 1 2'li Efsane Pizza + İçecek" });
  assert.equal(r.after, "1 2'li Efsane Pizza + İçecek");
  r = run(
    'İyi günler efendim, ben emekli bir öğretmenim. Eşimle birlikte akşam yemeği için iki kişilik Efsane Pizza ve tatlılı menünüzden sipariş vermek istiyorum, mümkün müdür?',
    { ops: "add 1 2'li Efsane Pizza + Tatlı" },
  );
  assert.equal(r.after, "1 2'li Efsane Pizza + Tatlı");
  // no menu / pack word: "iki kişilik" is no pack size, "3 kişiyiz" no quantity
  r = run('iki kişilik efsane pizza istiyorum', { ops: "add 1 2'li Efsane Pizza" });
  assert.equal(r.after, '');
  r = run('3 kişiyiz 3lü efsane içecekli menü', { ops: "add 1 3'lü Efsane Pizza + İçecek" });
  assert.equal(r.after, "1 3'lü Efsane Pizza + İçecek");
});

test('R1a: the quantity of the pack is the said one — "iki tane 2li efsane içecekli", "3lü gurme içecekli menüden iki tane" (TR-278, TR-277)', () => {
  let r = run('dükkana iki tane 2li efsane içecekli getirin ama ikisi farklı', { ops: "add 2 2'li Efsane Pizza + İçecek" });
  assert.equal(r.after, "2 2'li Efsane Pizza + İçecek");
  r = run('bayram için 3lü gurme içecekli menüden iki tane alacağım ikisi de farklı olsun', { ops: "add 2 3'lü Gurme Pizza + İçecek" });
  assert.equal(r.after, "2 3'lü Gurme Pizza + İçecek");
});

test('R1a: size + parts alone name no pack ("2li tatlılı menü" is no 2\'li Makarna + Tatlı); a pack is never asked about with single pizzas', () => {
  let r = run('2li tatlılı menü', { ops: "add 1 2'li Makarna + Tatlı" });
  assert.equal(r.after, '');
  assert.doesNotMatch(r.ask ?? '', /^Hangisini istersiniz/);
  // the model picked the wrong pack: the named one is offered, not "Salamanca, Margherita, …"
  r = run('2li efsane içecekli', { ops: "add 1 2'li Eko Pizza + İçecek" });
  assert.equal(r.after, '');
  assert.equal(r.ask, "2'li Efsane Pizza + İçecek eklememi ister misiniz?");
  r = run('4lü efsane içecekli tatlılı menü', { ops: "add 1 4'lü Efsane Pizza + İçecek" });
  assert.equal(r.ask, "4'lü Efsane Pizza + İçecek + Tatlı eklememi ister misiniz?");
  // a size and a category word only: the pack is asked about, not "Salamanca, Margherita, …"
  r = run('2li pizza menü', { ops: "add 1 2'li Efsane Pizza" });
  assert.equal(r.after, '');
  assert.equal(r.ask, "2'li Efsane Pizza eklememi ister misiniz?");
  // no size: the single products of the category are listed as before (EN-215 "2 pieces of sandwich half")
  r = run('I want to order 2 pieces of sandwich half', { ops: "add 1 2'li Yarım Sandviç" });
  assert.match(r.ask!, /^Hangisini istersiniz: /);
});

// ================================================================ R1b: the answer to a pick is the pick's name alone (8 lost conversations)

test('R1b: "napolitan", "anadolu", "italiano yarım" after our pack offer keep the model\'s pack op with that pick (TR-052, TR-256, TR-127)', () => {
  let r = run('napolitan', {
    ops: "add 1 3'lü Makarna + İçecek + Tatlı [Napolitan]",
    last: "Evet, 3'lü Makarna + İçecek + Tatlı menümüz var (1599 TL). Makarna seçenekleri: Napolitan, Arabiatta, Köri, Pesto, Kremalı Mantarlı. İçecek seçenekleri: Su, Pepsi, Damla Su, İceTea Mango, İceTea Limon, İceTea Şeftali, Seven Up, Tropicana (M. Suyu), Ayran, Yedigün, Büyük Ayran. Lütfen 3 makarna ve 3 içecek seçimlerinizi yazar mısınız?",
  });
  assert.equal(r.after, "1 3'lü Makarna + İçecek + Tatlı [Napolitan]");
  assert.equal(r.ask, null);
  r = run('anadolu', {
    ops: "add 1 3'lü Efsane Pizza + Tatlı [Anadolu]",
    last: "Evet knk, 3'lü Efsane Pizza + Tatlı menümüz var, fiyatı 2149 TL. Tatlı olarak Choco Five (tam) dahil. Pizza seçimlerini (High Five Özel, Anadolu, HİFAİİ, High Five Cheddar, Meat Five) 3 adet olarak belirtir misin?",
  });
  assert.equal(r.after, "1 3'lü Efsane Pizza + Tatlı [Anadolu]");
  r = run('italiano yarım', {
    ops: "add 1 3'lü Yarım Sandviç + İçecek + Tatlı [İtaliano Yarım]",
    last: "Merhaba! Evet, 3'lü Yarım Sandviç + İçecek + Tatlı paketimiz tam size göre, fiyatı 1599 TL. Üç yarım sandviç için İtaliano Yarım, Salamanca Yarım veya Füme Cheddar Yarım seçebilirsiniz (karışık da olabilir).",
  });
  assert.equal(r.after, "1 3'lü Yarım Sandviç + İçecek + Tatlı [İtaliano Yarım]");
});

test('R1b: "birincide hifaii ve anadolu" — both packs of the turn stay, the second still without picks (TR-276, TR-275)', () => {
  const r = run('birincide hifaii ve anadolu', {
    ops: "add 1 2'li Efsane Pizza + Tatlı [HİFAİİ|Anadolu];add 1 2'li Efsane Pizza + Tatlı",
    last: "Anladım, iki tatlının farklı olmasını siparişinize not ediyorum. 2'li Efsane Pizza + Tatlı menüsünden 2 adet olacak. Birinci menü için hangi 2 pizzayı istersiniz, ikinci menü için hangi 2 pizzayı istersiniz? Seçenekler: High Five Özel, Anadolu, HİFAİİ, High Five Cheddar, Meat Five.",
  });
  assert.equal(r.after, sorted("1 2'li Efsane Pizza + Tatlı [HİFAİİ|Anadolu];1 2'li Efsane Pizza + Tatlı"));
  assert.equal(r.ask, null);
});

test('R1b: the pack offered two messages ago — "tamam o zaman ee köri olsun bir tane" (TR-392), "hifaii" (TR-027)', () => {
  let r = run('tamam o zaman ee köri olsun bir tane', {
    ops: "add 1 2'li Makarna + İçecek [Köri]",
    last: 'Pesto acılı değildir, pesto soslu parmesan kremalı bir makarnadır. Makarnanızı Pesto seçmek isterseniz bildirin. Hangi iki makarnayı ve iki içeceği istediğinizi de yazar mısınız?',
    earlier: [
      "Köri kırmızı değil, köri sosuyla hazırlanan bir makarnadır. Kırmızı biberli sos istiyorsanız Arabiatta'yı tercih edebilirsiniz. Hangi iki makarnayı istediğinizi ve içeceklerinizi yazar mısınız?",
      "Tabii, 2'li Makarna + İçecek paketini seçebilirsiniz. Makarna çeşitlerinden hangi iki tanesini istersiniz: Napolitan, Arabiatta, Köri, Pesto veya Kremalı Mantarlı?",
    ],
  });
  assert.equal(r.after, "1 2'li Makarna + İçecek [Köri]");
  assert.equal(r.ask, null);
  r = run('hifaii', {
    ops: "add 1 2'li Efsane Pizza + İçecek + Tatlı [HİFAİİ]",
    last: 'Harika seçim! 2 pizzanın ikincisini ve 2 içeceğin seçimlerini belirtir misiniz? Pizza seçenekleri: High Five Özel, Anadolu, HİFAİİ, High Five Cheddar, Meat Five.',
    earlier: ["Evet, 2'li Efsane Pizza + İçecek + Tatlı menüsümüz var, fiyatı 1649.00 TL. Siparişinizi vermek ister misiniz?"],
  });
  assert.equal(r.after, "1 2'li Efsane Pizza + İçecek + Tatlı [HİFAİİ]");
});

test('R1b: no pick without our pack offer, a pick the customer did not say or refused is not grounded', () => {
  // no pack in our messages or the cart
  let r = run('napolitan', { ops: "add 1 3'lü Makarna + İçecek + Tatlı [Napolitan]", last: 'Merhaba, size nasıl yardımcı olabilirim?' });
  assert.equal(r.after, '');
  // the model invented a pick
  const last = "Evet, 3'lü Makarna + İçecek + Tatlı menümüz var (1599 TL). Makarna seçenekleri: Napolitan, Arabiatta, Köri, Pesto, Kremalı Mantarlı.";
  r = run('napolitan', { ops: "add 1 3'lü Makarna + İçecek + Tatlı [Napolitan|Pesto]", last });
  assert.equal(r.after, '');
  // a refused pick
  r = run('napolitan olmasın', { ops: "add 1 3'lü Makarna + İçecek + Tatlı [Napolitan]", last });
  assert.equal(r.after, '');
});

test('R1b: the pack op keeps the model\'s quantity ("birincisi cazip pizza" after "… menüden iki tane kaç para", TR-405)', () => {
  const r = run('birincisi cazip pizza', {
    ops: "add 2 2'li Eko Pizza + İçecek + Tatlı [Cazip Pizza]",
    last: "2'li Eko Pizza + İçecek + Tatlı menümüz 1099.00 TL. Siparişinize eklemek ister misiniz?",
  });
  assert.equal(r.after, "2 2'li Eko Pizza + İçecek + Tatlı [Cazip Pizza]");
});

test('R1b wiring: the orchestrator passes our last message and up to three before it, newest first', () => {
  const h: Array<{ role: 'user' | 'assistant'; content: string }> = [
    { role: 'assistant', content: 'b1' }, { role: 'user', content: 'u1' }, { role: 'assistant', content: 'b2' }, { role: 'assistant', content: 'b3' },
    { role: 'user', content: 'u2' }, { role: 'assistant', content: 'b4' }, { role: 'user', content: 'u3' }, { role: 'assistant', content: 'b5' }, { role: 'user', content: 'bu mesaj' },
  ];
  assert.deepEqual(groundingBotTexts(h), { lastBotText: 'b5', earlierBotTexts: ['b4', 'b3', 'b2'] });
  assert.deepEqual(groundingBotTexts([{ role: 'user', content: 'merhaba' }]), { lastBotText: null, earlierBotTexts: [] });
});

// ================================================================ R2: a change or an order with a question word is no question

test('R2: "Anadolu yerine HİFAİİ tercih etsem olur mu acaba?" is a change, not a question (TR-257)', () => {
  let r = run('Bir dakika, Anadolu yerine HİFAİİ tercih etsem olur mu acaba?', {
    cart: '1 High Five Özel;1 Anadolu',
    ops: 'keep 1 High Five Özel;remove 1 Anadolu;add 1 HİFAİİ',
    last: 'Rica ederim efendim, afiyet olsun. Siparişinizi tamamlamak için hazır olduğunuzda bana haber verebilirsiniz.',
  });
  assert.equal(r.after, sorted('1 High Five Özel;1 HİFAİİ'));
  assert.equal(r.ask, null);
  r = run('pepsi yerine seven up olur mu', { cart: '1 Pepsi', ops: 'remove 1 Pepsi;add 1 Seven Up', last: 'Siparisiniz:\n\n  1x Pepsi - 130.00 TL\n\nAra Toplam: 130.00 TL' });
  assert.equal(r.after, '1 Seven Up');
  // a plain question still adds nothing
  r = run('hifaii olur mu acaba ananaslı mı', { ops: 'add 1 HİFAİİ', last: 'Merhaba, size nasıl yardımcı olabilirim?' });
  assert.equal(r.after, '');
});

test('R2: "… bi şey var mı 3lü yarım sandviç içecekli tatlılı" orders the pack; "2li … menü var mı" stays a question (TR-127, TR-027)', () => {
  let r = run('yurtta 3 arkadaşız bütçe dostu bi şey var mı 3lü yarım sandviç içecekli tatlılı', { ops: "add 1 3'lü Yarım Sandviç + İçecek + Tatlı" });
  assert.equal(r.after, "1 3'lü Yarım Sandviç + İçecek + Tatlı");
  assert.equal(r.ask, null);
  r = run('2li efsane pizza içecekli tatlılı menü var mı', { ops: "add 1 2'li Efsane Pizza + İçecek + Tatlı" });
  assert.equal(r.after, '');
  r = run('var mı 3lü yarım sandviç içecekli tatlılı?', { ops: "add 1 3'lü Yarım Sandviç + İçecek + Tatlı" });
  assert.equal(r.after, '');
  r = run('bi şey var mı 3lü yarım sandviç içecekli tatlılı kaç para', { ops: "add 1 3'lü Yarım Sandviç + İçecek + Tatlı" });
  assert.equal(r.after, '');
});

// ================================================================ R3: quantities

test('R3a: rows of one product whose sum is the said total stand ("1 meat five ekstra cheddarlı olsun 1 meat five normal", "menüden iki tane … ikisi farklı") (TR-326, TR-150)', () => {
  let r = run('1 meat five ekstra cheddarlı olsun 1 meat five normal bi de high five özel sucuksuz', { ops: 'add 1 Meat Five;add 1 Meat Five;add 1 High Five Özel' });
  assert.deepEqual(r.apply.map((o) => [nameOf(o.menuItemId), o.qty]), [['Meat Five', 1], ['Meat Five', 1], ['High Five Özel', 1]]);
  assert.deepEqual(r.reasons, []);
  r = run('ofis siparişi: 3lü makarna içecekli menüden iki tane alacağım ama ikisi farklı olacak', { ops: "add 1 3'lü Makarna + İçecek;add 1 3'lü Makarna + İçecek" });
  assert.deepEqual(r.apply.map((o) => o.qty), [1, 1]);
  // our offer's number counts for the rows together ("Bu 2 adet 2'li Efsane Pizza + İçecek menüsünü ekleyelim mi?" → "evet onay", TR-278)
  r = run('evet onay', {
    ops: "add 1 2'li Efsane Pizza + İçecek;add 1 2'li Efsane Pizza + İçecek",
    last: "Tamamdır, ikinci siparişteki su yerine ayran olarak güncelliyorum. Yani 1. sipariş High Five Özel ve Meat Five ile 2 Ayran, 2. sipariş Anadolu ve HİFAİİ ile Pepsi ve Ayran olacak. Bu 2 adet 2'li Efsane Pizza + İçecek menüsünü ekleyelim mi?",
  });
  assert.deepEqual(r.apply.map((o) => o.qty), [1, 1]);
  // one row: the said number as before
  r = run('2 meat five', { ops: 'add 1 Meat Five' });
  assert.equal(r.after, '2 Meat Five');
});

test('R3b: our offer with no number in the message keeps the model\'s count; a number in the message still rules', () => {
  const last = 'Hangisini istersiniz: Salamanca (Eko Pizza, 400 TL), Salamanca Tam (Sandviç, 550 TL) veya Salamanca Yarım (Sandviç, 350 TL)?';
  let r = run('onaylıyorum', { ops: 'add 2 Salamanca', last });
  assert.equal(r.after, '2 Salamanca');
  r = run('evet 1 tane', { ops: 'add 2 Salamanca', last });
  assert.equal(r.after, '1 Salamanca');
  r = run('yes one please', { ops: 'add 2 Salamanca', last: toEnglish(last) });
  assert.equal(r.after, '1 Salamanca');
  // a product named in the message without a number is still 1
  r = run('salamanca olsun', { ops: 'add 2 Salamanca', last: 'Merhaba, size nasıl yardımcı olabilirim?' });
  assert.equal(r.after, '1 Salamanca');
});

test('R3c: our "iki adet X", "2 adet X" is our offer\'s number (TR-143, TR-111)', () => {
  let r = run('onaylıyorum', {
    ops: "add 2 2'li Makarna + Tatlı",
    last: "Tamam, o zaman iki adet 2'li Makarna + Tatlı menüsünü (Kremalı Mantarlı makarna, tatlı olarak Choco Five Yarım) sipariş notunuza ekliyorum. Toplam tutar 1.798 TL olacak. Siparişinizi onaylamak için \"Onaylıyorum\" yazmanız yeterli.",
  });
  assert.equal(r.after, "2 2'li Makarna + Tatlı");
  r = run('onaylıyorum', {
    ops: 'add 1 Salamanca',
    last: '2 adet Salamanca istediğinizi anladım. Hangisini istersiniz: Salamanca (Eko Pizza, 400 TL), Salamanca Tam (Sandviç, 550 TL) veya Salamanca Yarım (Sandviç, 350 TL)?',
  });
  assert.equal(r.after, '2 Salamanca');
  r = run('evet', { ops: 'add 1 Tropicana (M. Suyu)', last: 'İki tane Tropicana (M. Suyu) ekleyeyim mi?' });
  assert.equal(r.after, '2 Tropicana (M. Suyu)');
});

test('R3d: "4 peynirli" is Dört Peynirli and its 4 is no quantity; "4 peynirli calzone", "… 4 ayran" keep their 4', () => {
  let r = run('4 peynirli istiyorum', { ops: 'add 1 Dört Peynirli' });
  assert.equal(r.after, '1 Dört Peynirli');
  r = run('4 peynirli istiyorum', { ops: 'add 4 Dört Peynirli' });
  assert.equal(r.after, '1 Dört Peynirli');
  r = run('1 tane 4 peynirli', { ops: 'add 1 Dört Peynirli' });
  assert.equal(r.after, '1 Dört Peynirli');
  r = run('2 tane 4 peynirli pizza', { ops: 'add 2 Dört Peynirli' });
  assert.equal(r.after, '2 Dört Peynirli');
  r = run('4 peynirli calzone', { ops: 'add 4 Peynirli Calzone' });
  assert.equal(r.after, '4 Peynirli Calzone');
  // the digit only as the first word of the name: in "peynirli 4 tane" (its description grounds
  // Dört Peynirli: "Peynir cenneti") the 4 after it is the quantity
  r = run('peynirli 4 tane', { ops: 'add 4 Dört Peynirli' });
  assert.equal(r.after, '4 Dört Peynirli');
  r = run('3 karışık 2 dört peynirli 4 ayran', { ops: 'add 3 Karışık;add 2 Dört Peynirli;add 4 Ayran' });
  assert.equal(r.after, sorted('3 Karışık;2 Dört Peynirli;4 Ayran'));
});

// ================================================================ R1: a bracketed name part is a synonym

test('R1: "2 tane meyve suyu" names Tropicana (M. Suyu) with its 2; "su" stays Su (TR-331)', () => {
  let r = run('bi de soğuk bi şeyler 2 tane meyve suyu gibi', {
    cart: '2 Acılı',
    ops: 'keep 2 Acılı;add 2 Tropicana (M. Suyu)',
    last: 'Acılı pizza sepetinizde 2 adet olarak duruyor, birim fiyatı 550 TL ve toplam 1100 TL. Sepetinizdeki notta sucuklu, jalapenolu ve acı olduğu belirtilmiş.',
  });
  assert.equal(r.after, sorted('2 Acılı;2 Tropicana (M. Suyu)'));
  assert.equal(r.ask, null);
  // the cart line alone (no menu row for it) gets the synonym too
  const cart = [
    { menuItemId: 'x-tro', name: 'Tropicana (M. Suyu)', qty: 1, category: 'İçecek' },
    { menuItemId: 'x-ayr', name: 'Ayran', qty: 1, category: 'İçecek' },
  ];
  const v = verifyCartChange({ cart, ops: [{ menuItemId: 'x-tro', qty: 2, action: 'set', optionSelections: [], extras: [], notes: null, itemConfidence: 0.9 }], message: 'meyve suyunu 2 yapın', lastBotText: null, menu: [] });
  assert.deepEqual(v.apply.map((o) => [o.action, o.qty]), [['set', 2]]);
  // only the whole bracket: "suyu" (the Su's accusative) is no juice
  r = run('suyu da ekleyin', { ops: 'add 1 Tropicana (M. Suyu)' });
  assert.equal(r.after, '');
  // "su" is the Su, not the juice
  r = run('1 su', { ops: 'add 1 Su' });
  assert.equal(r.after, '1 Su');
  r = run('1 su', { ops: 'add 1 Tropicana (M. Suyu)' });
  assert.equal(r.after, '');
});

// ================================================================ R1: the answer to our "X mı, Y mı?" by description

const MARG_Q = "Evet, Margherita demiştiniz. Hangisini istediğinizi seçebilir misiniz: Eko Pizzalar'daki Margherita (450 TL) mı, yoksa Gurme Pizzalar'daki Margherita Mantarlı (500 TL) mı?";

test('R1: "ee mantarlısından değil yok yok sade olanından" answers our "Margherita mı, Margherita Mantarlı mı?" — the model\'s 2 Margherita stay (TR-465)', () => {
  let r = run('ee mantarlısından değil yok yok sade olanından', { ops: 'add 2 Margherita', last: MARG_Q });
  assert.equal(r.after, '2 Margherita');
  assert.equal(r.ask, null);
  r = run('normal olanı', { ops: 'add 1 Margherita', last: MARG_Q });
  assert.equal(r.after, '1 Margherita');
  r = run('mantarlısı olsun', { ops: 'add 1 Margherita Mantarlı', last: MARG_Q });
  assert.equal(r.after, '1 Margherita Mantarlı');
});

test('R1: our choice question grounds only its own options, not a question back nor a refused option', () => {
  // a question back: "sade olan fesleğenli olan mı oluyormuş"
  let r = run('ee sade olan fesleğenli olan mı oluyormuş', { ops: 'add 2 Margherita', last: MARG_Q });
  assert.equal(r.after, '');
  // the option the customer refused, and the other option when he chose this one
  r = run('mantarlısından değil', { ops: 'add 1 Margherita Mantarlı', last: MARG_Q });
  assert.equal(r.after, '');
  r = run('mantarlısı olsun', { ops: 'add 1 Margherita', last: MARG_Q });
  assert.equal(r.after, '');
  // a question of ours that offers no choice
  r = run('sade olanından', { ops: 'add 1 Margherita', last: 'Margherita (450 TL) ve Margherita Mantarlı (500 TL) menümüzde var. Kaç adet istersiniz?' });
  assert.equal(r.after, '');
  // a product that is not one of the options, though it shares a word with one
  r = run('özel değil', { ops: 'add 1 Choco Five Tam', last: 'High Five Özel mi, yoksa High Five Cheddar mı?' });
  assert.equal(r.after, '');
  // the plain one is not grounded by "sade olan" when it is not one of the options
  r = run('sade olanından', { ops: 'add 1 Salamanca', last: MARG_Q });
  assert.equal(r.after, '');
  // no choice question: our statement does not ground a description
  r = run('sade olanından', { ops: 'add 1 Margherita', last: 'Margherita (450 TL) ve Margherita Mantarlı (500 TL) menümüzde var.' });
  assert.equal(r.after, '');
});

// ================================================================ R4: our plural swap is not added twice

test('R4: "pepsileri seven up yapın", "ayranları büyük ayran yap" — our plural swap\'s 2 stay 2, not 4 (TR-285, TR-293, TR-415, TR-496, TR-009)', () => {
  const cases: Array<[string, string, string, string]> = [
    ['pepsileri seven up yapın', '1 HİFAİİ;1 High Five Özel;2 Pepsi', 'keep 1 HİFAİİ;keep 1 High Five Özel;remove 2 Pepsi;add 2 Seven Up', '1 HİFAİİ;1 High Five Özel;2 Seven Up'],
    ['ayranları büyük ayran yap', '1 Meat Five;2 Ayran', 'keep 1 Meat Five;remove 2 Ayran;add 2 Büyük Ayran', '1 Meat Five;2 Büyük Ayran'],
    ['füme cheddar tamları yarım yapın', '2 Füme Cheddar Tam;1 Calzopeppe', 'keep 1 Calzopeppe;remove 2 Füme Cheddar Tam;add 2 Füme Cheddar Yarım', '1 Calzopeppe;2 Füme Cheddar Yarım'],
    ['eşim diyor ayranlar büyük ayran olsun', '1 Dört Peynirli;2 Ayran', 'keep 1 Dört Peynirli;remove 2 Ayran;add 2 Büyük Ayran', '1 Dört Peynirli;2 Büyük Ayran'],
    ['salamancaları mısır sosis olarak değiştir', '2 Salamanca;1 Margherita', 'keep 1 Margherita;remove 2 Salamanca;add 2 Mısır Sosis', '1 Margherita;2 Mısır Sosis'],
  ];
  for (const [msg, cart, ops, after] of cases) {
    const n = ops.split(';').length;
    const r = run(msg, { cart, ops, trusted: [n - 2, n - 1], last: 'Siparisiniz:\n\n  1x Meat Five - 750.00 TL\n\nAra Toplam: 750.00 TL' });
    assert.equal(r.after, sorted(after), msg);
    assert.equal(r.ask, null, msg);
  }
});

// ================================================================ D2: "hepsinden birer tane daha" — every cart line once more

test('D2: "hepsinden birer tane daha", "same again for everything", "hepsinden ikişer tane daha" add to every cart line', () => {
  const cart = '1 Pepperoni;1 Ayran';
  const last = 'Siparisiniz:\n\n  1x Pepperoni - 550.00 TL\n  1x Ayran - 45.00 TL\n\nAra Toplam: 595.00 TL';
  for (const ops of ['add 1 Pepperoni;add 1 Ayran', 'set 2 Pepperoni;set 2 Ayran', 'add 3 Pepperoni;add 1 Ayran', 'add 1 Pepperoni', '']) {
    const r = run('hepsinden birer tane daha', { cart, ops, last });
    assert.equal(r.after, sorted('2 Pepperoni;2 Ayran'), ops);
    assert.equal(r.ask, null, ops);
  }
  assert.equal(run('same again for everything', { cart, ops: 'add 1 Pepperoni;add 1 Ayran', last }).after, sorted('2 Pepperoni;2 Ayran'));
  assert.equal(run('birer tane daha', { cart, ops: 'add 1 Pepperoni;add 1 Ayran', last }).after, sorted('2 Pepperoni;2 Ayran'));
  assert.equal(run('hepsinden ikişer tane daha', { cart, ops: 'add 1 Pepperoni;add 1 Ayran', last }).after, sorted('3 Pepperoni;3 Ayran'));
  assert.equal(run('hepsinden 2 tane daha', { cart, ops: 'add 1 Pepperoni', last }).after, sorted('3 Pepperoni;3 Ayran'));
});

test('D2: a pack line is asked about, "aynısından bir tane daha" with several lines is asked — never dropped silently', () => {
  let r = run('hepsinden birer tane daha', { cart: "1 Pepperoni;1 2'li Makarna", ops: 'add 1 Pepperoni' });
  assert.equal(r.after, sorted("2 Pepperoni;1 2'li Makarna"));
  assert.equal(r.ask, "2'li Makarna için de bir tane daha ekleyeyim mi?");
  assert.equal(toEnglish(r.ask!), "Should I add one more of 2'li Makarna too?");
  r = run('aynısından bir tane daha', { cart: '1 Pepperoni;1 Ayran', ops: 'add 1 Pepperoni;add 1 Ayran' });
  assert.equal(r.after, sorted('1 Pepperoni;1 Ayran'));
  assert.equal(r.ask, 'Hangisinden bir tane daha ekleyeyim: Pepperoni veya Ayran?');
  assert.equal(toEnglish(r.ask!), 'Which one should I add one more of: Pepperoni or Ayran?');
  // one cart line: "bir tane daha aynısından" is +1 as before (TR-207)
  r = run('bir tane daha aynısından', { cart: '1 Füme Cheddar Tam', ops: 'add 1 Füme Cheddar Tam', last: 'Siparisiniz:\n\n  1x Füme Cheddar Tam - 550.00 TL\n\nAra Toplam: 550.00 TL' });
  assert.equal(r.after, '2 Füme Cheddar Tam');
});

test('D2: no repeat for "tüm siparişi tekrar söyler misin", "hepsi birlikte gelsin", "kaç tl tuttu hepsi", "hepsi bu kadar, başka yok"', () => {
  const cart = '1 Meat Five;2 Anadolu';
  for (const msg of ['tüm siparişi tekrar söyler misin', 'hepsini bir daha söyler misin', 'hepsi daha sıcak gelsin', 'hepsi birlikte gelsin', 'kaç tl tuttu hepsi', 'hepsi bu kadar, başka yok', 'ee bir daha söyle yazamadım']) {
    const r = run(msg, { cart, ops: 'keep 1 Meat Five;keep 2 Anadolu' });
    assert.equal(r.after, sorted(cart), msg);
    assert.equal(r.ask, null, msg);
  }
});

test('D2: "birer" is no typo of "biber" — "birer tane daha" names no Calzomix (its description: "… Kırmızı Biber")', () => {
  const r = run('birer tane daha', { ops: 'add 1 Calzomix' });
  assert.equal(r.after, '');
});

// ================================================================ R12: several products not applied — one joint question

test('R12: "Pesto, Napolitan ve Kremalı Mantarlı eklememi ister misiniz?" — one question for every product not applied (TR-052, TR-316)', () => {
  let r = run('ice tea limon', {
    ops: 'add 1 Pesto;add 1 Napolitan;add 1 Kremalı Mantarlı;add 1 İceTea Limon',
    last: "İceTea Limon'u içecek seçimlerinize ekleyeyim mi? Böylece makarnalarınız Napolitan, Pesto ve Kremalı Mantarlı olarak kalır ve içeceklerinize İceTea Limon eklenir.",
  });
  assert.equal(r.after, '1 İceTea Limon');
  assert.equal(r.ask, 'Pesto, Napolitan ve Kremalı Mantarlı eklememi ister misiniz?');
  assert.equal(toEnglish(r.ask!), 'Would you like me to add Pesto, Napolitan and Kremalı Mantarlı?');
  r = run('ayran', {
    cart: '2 Salamanca',
    ops: 'add 1 Anadolu;add 1 High Five Özel;add 1 Meat Five;add 1 Ayran',
    last: "Anlaşıldı, şu an 3 pizzanızdan biri Anadolu, biri High Five Özel ve biri Meat Five olarak kaydedildi. Meat Five'ı ekstra cheddarlı mı yoksa normal mi istersiniz?",
  });
  assert.equal(r.ask, 'Anadolu, High Five Özel ve Meat Five eklememi ister misiniz?');
  // one product: as before
  r = run("something small for my kid too, he's 5", { cart: '1 Meat Five', ops: 'add 1 Choco Five Yarım', last: 'Your current cart has 1x Meat Five at 750.00 TL. Would you like anything else added, such as a drink or a dessert?' });
  assert.equal(r.ask, 'Choco Five Yarım eklememi ister misiniz?');
  assert.equal(toEnglish(r.ask!), 'Would you like me to add Choco Five Yarım?');
  // two rows of one product: named once
  r = run('tamam', { ops: 'add 1 Pesto;add 1 Pesto', last: 'Merhaba, size nasıl yardımcı olabilirim?' });
  assert.equal(r.ask, 'Pesto eklememi ister misiniz?');
});
