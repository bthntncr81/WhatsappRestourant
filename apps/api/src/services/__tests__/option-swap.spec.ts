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
