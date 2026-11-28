/**
 * Choice change inside a configured pack after the summary (G1, 28.11.2026
 * copy-env: 55 scenarios kept the old choice). Sentences from the runs.
 * Run: node scripts/test-api.mjs option-swap
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfiguredOptionSwap, type SwapLine } from '../nlu/option-swap';

const opt = (names: string[]) => names.map((name) => ({ name, priceDelta: 0 }));
const GURME = { name: 'Gurme Pizza Seçimi', options: opt(['Margherita Mantarlı', 'Pepperoni', 'Karışık', 'Akdeniz', 'Peynir Mantarlı', 'Dört Peynirli', 'Acılı']) };
const ICECEK = {
  name: 'İçecek',
  options: [...opt(['Pepsi', 'Pepsi Zero', 'Seven Up', 'Yedigün', 'Ayran', 'Su', 'Damla Su', 'İceTea Şeftali', 'İceTea Limon']), { name: 'Büyük Ayran', priceDelta: 20 }],
};
const EFSANE = { name: 'Efsane Pizza Seçimi', options: opt(['High Five Özel', 'Meat Five', 'High Five Cheddar', 'Anadolu', 'HİFAİİ']) };
const ECO = { name: 'Eko Pizza Seçimi', options: opt(['Salamanca', 'Margherita', 'Mısır Sosis', 'Cazip Pizza']) };
const SAND = { name: 'Sandviç Seçimi', options: opt(['Salamanca Yarım', 'Salamanca Tam', 'İtaliano Yarım', 'İtaliano Tam', 'Füme Cheddar Yarım', 'Füme Cheddar Tam']) };

const line = (groups: any[], picks: Array<[string, string]>): SwapLine => ({
  groups,
  options: picks.map(([groupName, optionName]) => ({ groupName, optionName, priceDelta: 0 })),
});
const gurme2 = (a: string, b: string, d1: string, d2: string) =>
  line([GURME, ICECEK], [['Gurme Pizza Seçimi', a], ['Gurme Pizza Seçimi', b], ['İçecek', d1], ['İçecek', d2]]);
const one = (r: ReturnType<typeof parseConfiguredOptionSwap>) => r?.map((s) => `${s.lineIdx}:${s.optionIdx}:${s.from}>${s.to.name}`).join(' ') ?? null;

test('old + new named (TR / EN word orders)', () => {
  const l = [gurme2('Pepperoni', 'Acılı', 'Pepsi', 'Su')];
  assert.equal(one(parseConfiguredOptionSwap('acılıyı karışık yapın', l)), '0:1:Acılı>Karışık');
  assert.equal(one(parseConfiguredOptionSwap('change the pepperoni to karisik', l)), '0:0:Pepperoni>Karışık');
  assert.equal(one(parseConfiguredOptionSwap('swap the acili to karisik', l)), '0:1:Acılı>Karışık');
  assert.equal(one(parseConfiguredOptionSwap('su yerine pepsi olsun', l)), '0:3:Su>Pepsi');
  assert.equal(one(parseConfiguredOptionSwap('pardon pepsi değil yedigün yazın', l)), '0:2:Pepsi>Yedigün');
  assert.equal(one(parseConfiguredOptionSwap('yok acılı olmasın dört peynirli olsun', l)), '0:1:Acılı>Dört Peynirli');
  assert.equal(one(parseConfiguredOptionSwap('change pepperoni to four cheese', l)), '0:0:Pepperoni>Dört Peynirli');
  assert.equal(one(parseConfiguredOptionSwap('Margherita Mantarlı instead of pepperoni please', l)), '0:0:Pepperoni>Margherita Mantarlı');
  assert.equal(one(parseConfiguredOptionSwap('Anadolu yerine HİFAİİ tercih etsem olur mu', [line([EFSANE], [['Efsane Pizza Seçimi', 'Anadolu']])])), '0:0:Anadolu>HİFAİİ');
});

test('a name inside a longer one ("su" in "damla su")', () => {
  const l = [gurme2('Pepperoni', 'Acılı', 'Su', 'Damla Su')];
  assert.equal(one(parseConfiguredOptionSwap('su yerine damla su olsun değiştirin', [gurme2('Pepperoni', 'Acılı', 'Ayran', 'Su')])), '0:3:Su>Damla Su');
  assert.equal(one(parseConfiguredOptionSwap('tamam damla su yerine su yazın', l)), '0:3:Damla Su>Su');
});

test('both / one of / position', () => {
  const l = [gurme2('Pepperoni', 'Acılı', 'Pepsi', 'Pepsi')];
  assert.equal(one(parseConfiguredOptionSwap('pepsiyi bırak soğuk ice tea limon yapalım ikisini de', l)), '0:2:Pepsi>İceTea Limon 0:3:Pepsi>İceTea Limon');
  assert.equal(one(parseConfiguredOptionSwap('wait swap one of the pepsi for a seven up', l)), '0:3:Pepsi>Seven Up');
  assert.equal(one(parseConfiguredOptionSwap('can the last pepsi be a seven up?', l)), '0:3:Pepsi>Seven Up');
  const ayr = [line([ICECEK], [['İçecek', 'Ayran'], ['İçecek', 'Ayran']])];
  assert.equal(one(parseConfiguredOptionSwap('ikinci ayranı büyük ayran yapalım', ayr)), '0:1:Ayran>Büyük Ayran');
  const four = [line([ICECEK], [['İçecek', 'Pepsi'], ['İçecek', 'Seven Up'], ['İçecek', 'Seven Up'], ['İçecek', 'Pepsi']])];
  assert.equal(one(parseConfiguredOptionSwap('the third drink make it ayran', four)), '0:2:Seven Up>Ayran');
  const pz = [line([GURME], [['Gurme Pizza Seçimi', 'Akdeniz'], ['Gurme Pizza Seçimi', 'Pepperoni'], ['Gurme Pizza Seçimi', 'Karışık']])];
  assert.equal(one(parseConfiguredOptionSwap('go back on the second pizza, make it dort peynirli', pz)), '0:1:Pepperoni>Dört Peynirli');
  const eco = [line([ECO], [['Eko Pizza Seçimi', 'Margherita'], ['Eko Pizza Seçimi', 'Salamanca'], ['Eko Pizza Seçimi', 'Cazip Pizza']])];
  assert.equal(one(parseConfiguredOptionSwap('go back to pizza 3, make the cazip a misir sosis', eco)), '0:2:Cazip Pizza>Mısır Sosis');
});

test('several packs: the ordinal picks the pack', () => {
  const l = [
    line([EFSANE], [['Efsane Pizza Seçimi', 'Meat Five'], ['Efsane Pizza Seçimi', 'Anadolu']]),
    line([EFSANE], [['Efsane Pizza Seçimi', 'Meat Five'], ['Efsane Pizza Seçimi', 'High Five Özel']]),
  ];
  assert.equal(one(parseConfiguredOptionSwap('ikinci menüde meat five yerine anadolu olsun', l)), '1:0:Meat Five>Anadolu');
  assert.equal(one(parseConfiguredOptionSwap('ikincide meat five yerine hifaii olsun', l)), '1:0:Meat Five>HİFAİİ');
  assert.equal(one(parseConfiguredOptionSwap('in the second set swap meat five for hifaii', l)), '1:0:Meat Five>HİFAİİ');
  // no ordinal: the first pack holding the old option, not both
  assert.equal(one(parseConfiguredOptionSwap('meat five yerine high five cheddar olsun', l)), '0:0:Meat Five>High Five Cheddar');
});

test('"a second X" means another X; partial sandwich names follow the old size', () => {
  const l = [line([SAND], [['Sandviç Seçimi', 'Füme Cheddar Tam'], ['Sandviç Seçimi', 'Salamanca Tam']])];
  assert.equal(one(parseConfiguredOptionSwap('CHANGE THE SALAMANCA TO A SECOND FUME CHEDDAR', l)), '0:1:Salamanca Tam>Füme Cheddar Tam');
  assert.equal(one(parseConfiguredOptionSwap('change the salamanca to a second italiano', l)), '0:1:Salamanca Tam>İtaliano Tam');
  assert.equal(one(parseConfiguredOptionSwap('unit 1 second selection Salamanca -> Italiano', l)), '0:1:Salamanca Tam>İtaliano Tam');
});

test('price delta of the new option is returned', () => {
  const r = parseConfiguredOptionSwap('ayran yerine büyük ayran olsun', [line([ICECEK], [['İçecek', 'Ayran']])]);
  assert.deepEqual(r?.[0].to, { name: 'Büyük Ayran', priceDelta: 20 });
});

test('not a change: additions, questions without a change word, unknown names', () => {
  const l = [gurme2('Pepperoni', 'Acılı', 'Pepsi', 'Su')];
  for (const t of [
    'bir de pepsi ekle',
    '1 margherita daha olsun',
    'pepperoni ne kadar?',
    'acılı çok acı mı',
    'make it hifaii', // nothing to point at
    'ikinci pizzaya ekstra cheddar ekle', // an addition
    'tamam onaylıyorum',
    'su ve pepsi kalsın, 2 kola ekle',
  ]) {
    assert.equal(parseConfiguredOptionSwap(t, l), null, t);
  }
  // nothing configured → nothing to swap
  assert.equal(parseConfiguredOptionSwap('su yerine pepsi olsun', [line([ICECEK], [])]), null);
});

import { parseOptionalToggle, type ToggleLine } from '../nlu/option-swap';

const extra = (pizza: string) => ({ name: `${pizza} Seçenekleri`, options: [{ name: 'ekstra cheddar', priceDelta: 60 }] });
const tl = (name: string, qty = 1, has = false): ToggleLine => ({
  name,
  qty,
  options: has ? [{ groupName: `${name} Seçenekleri`, optionName: 'ekstra cheddar', priceDelta: 60 }] : [],
  optionalGroups: [extra(name)],
});
const tg = (r: ReturnType<typeof parseOptionalToggle>) => (r ? `${r.lineIdx}:${r.mode}:${r.option.name}:${r.option.priceDelta}` : null);

test('optional extra: add / remove on the named line (G6)', () => {
  const cart = [tl('Acılı'), tl('Margherita Mantarlı'), tl('Margherita')];
  assert.equal(tg(parseOptionalToggle('add extra cheddar on the acili', cart)), '0:add:ekstra cheddar:60');
  assert.equal(tg(parseOptionalToggle('margherita mantarlıya ekstra cheddar koyun', cart)), '1:add:ekstra cheddar:60');
  assert.equal(tg(parseOptionalToggle('put extra cheddar on the margherita', cart)), '2:add:ekstra cheddar:60');
  assert.equal(tg(parseOptionalToggle('pizzaya ekstra cheddar da koyun', [tl('Karışık'), { name: 'Ayran', qty: 1, options: [], optionalGroups: [] }])), '0:add:ekstra cheddar:60');
  assert.equal(tg(parseOptionalToggle('hıfaiiye cheddar yok vazgeçtim', [tl('HİFAİİ', 1, true), tl('Pepperoni')])), '0:remove:ekstra cheddar:60');
  // unclear target / one of a 2x line → null (NLU)
  assert.equal(parseOptionalToggle('extra cheddar please', cart), null);
  assert.equal(parseOptionalToggle('ekstra cheddar koyun meat fivelardan birine', [tl('Meat Five', 2)]), null);
  assert.equal(parseOptionalToggle('2 pepperoni ekle', cart), null);
  // review 28.11: questions, product orders and "without" never add a paid extra
  const one1 = [tl('Karışık')];
  for (const t of ['ekstra cheddar ne kadar?', 'ekstra cheddar var mı', "cheddar'lı pizza var mı", 'high five cheddar ne kadar', '1 high five cheddar daha ekle', 'bir de füme cheddar sandviç ekleyin', 'extra cheddar olmadan', 'ekstra cheddar']) {
    const r = parseOptionalToggle(t, one1);
    assert.ok(r === null || r.mode === 'remove', `${t}: ${JSON.stringify(r)}`);
  }
  assert.equal(parseOptionalToggle('extra cheddar olmadan', one1), null); // nothing to remove
  assert.equal(tg(parseOptionalToggle('evet ekstra cheddar koyun', one1)), '0:add:ekstra cheddar:60');
});

// ---------------------------------------------------------------- 28.11 sınıflama, öbek A (değiştir / geri al)

const MAKARNA = { name: 'Makarna Seçimi', options: opt(['Arabiatta', 'Köri', 'Napolitan', 'Kremalı Mantarlı', 'Pesto']) };

test('A: the same old name twice is one mention (TR-010, EN-480)', () => {
  const g3 = line([GURME, ICECEK], [['Gurme Pizza Seçimi', 'Pepperoni'], ['Gurme Pizza Seçimi', 'Acılı'], ['Gurme Pizza Seçimi', 'Akdeniz'], ['İçecek', 'Pepsi'], ['İçecek', 'Pepsi'], ['İçecek', 'Pepsi']]);
  assert.equal(one(parseConfiguredOptionSwap('yok acılı fazla acı olur acılıyı karışık yapın', [g3])), '0:1:Acılı>Karışık');
  assert.equal(one(parseConfiguredOptionSwap('swap the acili to karisik, acili is too hot', [gurme2('Pepperoni', 'Acılı', 'Pepsi', 'Su')])), '0:1:Acılı>Karışık');
});

test('A: "ikincisi" is a position, "a second X" is another X (TR-383)', () => {
  const l = [gurme2('Akdeniz', 'Peynir Mantarlı', 'Ayran', 'Ayran')];
  assert.equal(one(parseConfiguredOptionSwap('hmm geçen hafta ayran idi ama bu sefer ikincisi su olsun', l)), '0:3:Ayran>Su');
});

test('A: no old name — "hepsi / ikisi de / içecekleri" take every slot of the group (TR-297, TR-010)', () => {
  const l = [line([EFSANE, ICECEK], [['Efsane Pizza Seçimi', 'High Five Özel'], ['Efsane Pizza Seçimi', 'Anadolu'], ['İçecek', 'Pepsi'], ['İçecek', 'Pepsi']])];
  assert.equal(one(parseConfiguredOptionSwap('içecekleri seven up yapın yerine', l)), '0:2:Pepsi>Seven Up 0:3:Pepsi>Seven Up');
  assert.equal(one(parseConfiguredOptionSwap('yok yok su olsun ikisi de', l)), '0:2:Pepsi>Su 0:3:Pepsi>Su');
  assert.equal(one(parseConfiguredOptionSwap('ya ayran daha iyi ikisi de ayran', l)), '0:2:Pepsi>Ayran 0:3:Pepsi>Ayran');
  const g3 = line([GURME, ICECEK], [['Gurme Pizza Seçimi', 'Pepperoni'], ['İçecek', 'Pepsi'], ['İçecek', 'Pepsi'], ['İçecek', 'Pepsi']]);
  assert.equal(one(parseConfiguredOptionSwap('içecekleri de ice tea limon yapalım hepsini', [g3])), '0:1:Pepsi>İceTea Limon 0:2:Pepsi>İceTea Limon 0:3:Pepsi>İceTea Limon');
  // not a change: a question, an addition, two packs with "both"
  assert.equal(parseConfiguredOptionSwap('ikisi de ayran mı?', l), null);
  assert.equal(parseConfiguredOptionSwap('ikisi de olsun bir de ayran ekle', l), null);
  assert.equal(parseConfiguredOptionSwap('hepsi bu kadar', l), null);
  const two = [l[0], line([EFSANE, ICECEK], [['Efsane Pizza Seçimi', 'Meat Five'], ['İçecek', 'Pepsi']])];
  assert.equal(parseConfiguredOptionSwap('ikisi de ayran olsun', two), null);
});

test('A: only the new option + the slot touched last (hint from the flow) (TR-060, EN-360)', () => {
  const l = [gurme2('Peynir Mantarlı', 'Akdeniz', 'Pepsi', 'Ayran')];
  assert.equal(parseConfiguredOptionSwap('ya tamam su olsun kesin karar', l), null); // no hint: unclear
  assert.equal(one(parseConfiguredOptionSwap('ya tamam su olsun kesin karar', l, { lineIdx: 0, optionIdx: 3 })), '0:3:Ayran>Su');
  const mk = [line([MAKARNA], [['Makarna Seçimi', 'Pesto'], ['Makarna Seçimi', 'Arabiatta']])];
  assert.equal(one(parseConfiguredOptionSwap('hayır köri olsun', mk, { lineIdx: 0, optionIdx: 1 })), '0:1:Arabiatta>Köri');
  // a hint in another group does not apply
  assert.equal(parseConfiguredOptionSwap('ya tamam su olsun', l, { lineIdx: 0, optionIdx: 0 }), null);
});

test('A: pack ordinal that contradicts the only pack holding the old option (TR-401)', () => {
  const l = [
    line([MAKARNA], [['Makarna Seçimi', 'Kremalı Mantarlı'], ['Makarna Seçimi', 'Napolitan']]),
    line([MAKARNA], [['Makarna Seçimi', 'Arabiatta'], ['Makarna Seçimi', 'Köri']]),
  ];
  assert.equal(one(parseConfiguredOptionSwap('ikinci menüde kremalı mantarlı yerine pesto olsun', l)), '0:0:Kremalı Mantarlı>Pesto');
  // the ordinal still picks the pack when both hold the old option
  const both = [line([MAKARNA], [['Makarna Seçimi', 'Köri']]), line([MAKARNA], [['Makarna Seçimi', 'Köri']])];
  assert.equal(one(parseConfiguredOptionSwap('ikinci menüde köri yerine pesto olsun', both)), '1:0:Köri>Pesto');
});

// ---------------------------------------------------------------- öbek E (seçenek)

test('E: a request with "?" is a request; price / "var mı" questions are not (EN-424, EN-475)', () => {
  const cart = [tl('Acılı'), tl('Pepperoni')];
  assert.equal(tg(parseOptionalToggle('can you add extra cheddar on my acili?', cart)), '0:add:ekstra cheddar:60');
  assert.equal(tg(parseOptionalToggle('acılıya ekstra cheddar koyar mısınız?', cart)), '0:add:ekstra cheddar:60');
  assert.equal(tg(parseOptionalToggle('extra cheddar on the cheddar one? 🧀 yes pls', [tl('High Five Cheddar'), tl('Meat Five')])), '0:add:ekstra cheddar:60');
  for (const t of ['acılıya ekstra cheddar ne kadar?', 'acılıda ekstra cheddar var mı?', 'how much is extra cheddar on the acili?', 'acılı ekstra cheddarlı mı']) {
    assert.equal(parseOptionalToggle(t, cart), null, t);
  }
});

test('E: one of a 2x line is split only when the flow asks for it (TR-370, EN-282)', () => {
  const r = parseOptionalToggle('benimkine ekstra cheddar koyun meat fivelardan birine', [tl('Meat Five', 2)], { allowSplit: true });
  assert.equal(tg(r), '0:add:ekstra cheddar:60');
  assert.equal(r?.split, true);
  const e = parseOptionalToggle('put extra cheddar on one of the misir sosis', [tl('Acılı'), tl('Mısır Sosis', 3)], { allowSplit: true });
  assert.equal(`${tg(e)}:${e?.split}`, '1:add:ekstra cheddar:60:true');
  // a 1x line is no split; without allowSplit the old answer (null) stays
  assert.equal(parseOptionalToggle('acılıya ekstra cheddar koyun', [tl('Acılı')], { allowSplit: true })?.split, undefined);
  assert.equal(parseOptionalToggle('put extra cheddar on one of the misir sosis', [tl('Mısır Sosis', 3)]), null);
});

test('E: "ekstra olmasın" removes the one extra the cart has; "-sız" words are removals (TR-412)', () => {
  const cart = [tl('Margherita', 1, true), tl('Pepperoni')];
  assert.equal(tg(parseOptionalToggle('yok fiyat artıyor ekstra olmasın', cart)), '0:remove:ekstra cheddar:60');
  assert.equal(tg(parseOptionalToggle('margherita cheddarsız olsun', cart)), '0:remove:ekstra cheddar:60');
  // "mısırsız" starts with "mis": still a removal word, never an add
  const r = parseOptionalToggle('mısırsız olsun ekstra cheddar', [tl('Margherita', 1, true)]);
  assert.equal(r?.mode, 'remove');
  // polite question forms are not removals
  assert.equal(parseOptionalToggle('margheritaya ekstra cheddar koyar mısınız', [tl('Margherita')])?.mode, 'add');
});

test('tur3: the extra goes on the named line only; a qty change goes to the NLU (TR-040)', () => {
  const cart = [tl('High Five Özel'), tl('Anadolu'), tl('Meat Five', 1, true)];
  assert.equal(parseOptionalToggle('meat fiveı 2 yapayım ikisine de ekstra cheddar', cart, { allowSplit: true }), null);
  assert.equal(parseOptionalToggle('ikisine de ekstra cheddar meat fivelara', cart, { allowSplit: true }), null);
  // a shared word ("five") does not name High Five Özel
  assert.equal(parseOptionalToggle('five olana ekstra cheddar koyun', [tl('High Five Özel'), tl('Meat Five')]), null);
  // a distinctive word still does (EN-475)
  assert.equal(tg(parseOptionalToggle('extra cheddar on the cheddar one? yes pls', [tl('High Five Cheddar'), tl('Meat Five')])), '0:add:ekstra cheddar:60');
});
