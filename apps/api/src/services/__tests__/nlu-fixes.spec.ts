/**
 * NLU fixes from the 28.11.2026 classification (öbek A / D / E). Sentences are
 * from the copy-env runs (son6-tr / son6-en); each rule also has its
 * false-positive examples. Run: node scripts/test-api.mjs nlu-fixes
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveSpecialRequest, exclusionNamesProduct } from '../nlu/intent-analysis.service';
import {
  isInformationalQuestion,
  questionHasOrderQuantity,
  isEllipticPackPriceQuestion,
  hasPackMarker,
  planReplacement,
  pickPendingPack,
  foreignDishNextToProduct,
  fixUnspokenQuantities,
  inheritReplacedQuantity,
  planPluralSwap,
  unnamedCartReAdds,
} from '../nlu/orchestrator.service';
import { menuCandidateService } from '../nlu/menu-candidate.service';

// ---------------------------------------------------------------- A: REMOVE-GUARD / notes

test('A: removal of a 2-letter product and glue-only exclusions stay removals (TR-180, TR-094, TR-121)', () => {
  assert.equal(exclusionNamesProduct('suları da istemiyorum', ['Su', 'İçecek']), true);
  assert.equal(exclusionNamesProduct('su kalsın istemiyorum', ['Su']), true);
  assert.equal(exclusionNamesProduct('ya olsun ekleme', ['Choco Five Tam', 'Tatlı']), true);
  // still an ingredient note
  assert.equal(exclusionNamesProduct('sucuk istemiyorum', ['Su']), false);
  assert.equal(exclusionNamesProduct('soğan istemiyorum', ['Margarita Pizza', 'Pizzalar']), false);
  assert.equal(exclusionNamesProduct('çeri domates istemiyorum', ['Akdeniz', 'Gurme Pizzalar']), false);
});

test('A: glue words never become a kitchen note; a real ingredient still does', () => {
  assert.equal(deriveSpecialRequest('yok ya olsun ekleme', null, ['Choco Five Tam']), null);
  assert.equal(deriveSpecialRequest('ee yok ya su kalsın istemiyorum', null, ['Su']), null);
  assert.equal(deriveSpecialRequest('suları da istemiyorum', null, ['Su']), null);
  assert.deepEqual(deriveSpecialRequest('soğan da olmasın', null, []), { kind: 'exclude', note: 'soğan da olmasın' });
  assert.deepEqual(deriveSpecialRequest('pizzada soğan istemiyorum', null, ['Margarita Pizza']), { kind: 'exclude', note: 'soğan istemiyorum' });
});

test('A: a change / undo is not an "other" note (TR-406, EN-034, EN-359, EN-284, EN-484)', () => {
  assert.equal(deriveSpecialRequest('yarım değil tam olsun hepsi 🙏', 'yarım değil', ['İtaliano Yarım', 'İtaliano Tam']), null);
  assert.equal(deriveSpecialRequest('no no, keep the ayran, 2 ayran', 'no ayran removal; keep ayran', ['Ayran']), null);
  assert.equal(deriveSpecialRequest('no 2 pepperoni', 'no 2 pepperoni', ['Pepperoni']), null);
  assert.equal(deriveSpecialRequest('no italiano half', 'no italiano half', ['İtaliano Yarım']), null);
  assert.equal(deriveSpecialRequest('no ice tea lemon, final', 'no ice', ['İceTea Limon']), null);
  // a real request from the analysis model still becomes a note
  assert.deepEqual(deriveSpecialRequest('az pişmiş olsun lütfen', 'az pişmiş', ['Pepperoni']), { kind: 'other', note: 'az pişmiş' });
});

// ---------------------------------------------------------------- D: question vs order

test('D: a pack size, a comparison or "a / an" is not an order quantity (EN-423, EN-402, EN-436)', () => {
  for (const t of ['4 eko pizza deal price?', 'Query: price difference versus 4 individual pastas.', 'ok what about just a water and a juice? tropicana is fruit right']) {
    assert.ok(isInformationalQuestion(t), t);
    assert.equal(questionHasOrderQuantity(t), false, t);
  }
  // an order with a side question keeps its items
  assert.equal(questionHasOrderQuantity('2 pepperoni kaç para, 2 tane yapın'), true);
  assert.equal(questionHasOrderQuantity('two margherita please, is it spicy?'), true);
  assert.equal(questionHasOrderQuantity('a pepperoni please, is it spicy?'), true);
  assert.equal(isInformationalQuestion('can i get 2 pepperoni?'), false);
});

test('D: "4 lü makarna" after a pack price question is the next price question (TR-235)', () => {
  const h = [
    { role: 'user' as const, content: '3 lü makarna kaç para' },
    { role: 'assistant' as const, content: "3'lü Makarna 999.00 TL. İçecekli hali 1199.00 TL" },
    { role: 'user' as const, content: '4 lü makarna' },
  ];
  assert.equal(isEllipticPackPriceQuestion('4 lü makarna', h), true);
  // an order word, a product name only, or no price question before → not a question
  assert.equal(isEllipticPackPriceQuestion('tamam 4 lü makarna olsun', h), false);
  assert.equal(isEllipticPackPriceQuestion('napolitan', h), false);
  assert.equal(isEllipticPackPriceQuestion('4 lü makarna', [{ role: 'user', content: 'selam' }, { role: 'assistant', content: 'Merhaba' }]), false);
});

// ---------------------------------------------------------------- E: pack marker / quantities

test('E: a pack only with a pack marker (EN-215, TR-215, EN-271)', () => {
  for (const t of ["2'li efsane içecekli", '3lü eko pizza içecekli menü', '4 pizza deal with drinks', '2 pizza legendary combo', 'ikili makarna', 'the 3 pasta package please']) {
    assert.ok(hasPackMarker(t), t);
  }
  for (const t of ['2 pieces of sandwich half', 'makarna 3 olsun ayran da 3 olsun', '3 items please: a pepperoni, well done', 'paket servis', '2 pepperoni']) {
    assert.equal(hasPackMarker(t), false, t);
  }
});

test('E: an unspoken quantity is 1; "2 pizza … combo" is one pack (TR-218, TR-168, EN-277)', () => {
  const run = (text: string, items: Array<{ action: string; qty: number; packSize: number | null }>, names: string[] = []) => {
    fixUnspokenQuantities(text, items, names);
    return items.map((i) => i.qty).join(',');
  };
  assert.equal(run('bi de choco five yarım 🍫', [{ action: 'add', qty: 2, packSize: null }], ['Choco Five Yarım', 'Choco Five Tam']), '1');
  assert.equal(run('calzomixi de ekleyin ikisi olsun', [{ action: 'add', qty: 2, packSize: null }], ['Calzomix']), '1');
  assert.equal(run('2 pizza legendary combo with drinks and dessert', [{ action: 'add', qty: 2, packSize: 2 }]), '1');
  // said quantities stay
  assert.equal(run('2 tane choco five yarım', [{ action: 'add', qty: 2, packSize: null }], ['Choco Five Yarım']), '2');
  assert.equal(run('iki ayran', [{ action: 'add', qty: 2, packSize: null }], ['Ayran']), '2');
  assert.equal(run('herkese birer ayran', [{ action: 'add', qty: 4, packSize: null }], ['Ayran']), '4');
  assert.equal(run('2 of the 3 gurme packs', [{ action: 'add', qty: 2, packSize: 3 }]), '2');
  assert.equal(run('makarna 3 olsun', [{ action: 'set', qty: 3, packSize: null }]), '3');
});

// ---------------------------------------------------------------- A: change returned as add only

const cat = { pizza: 'Gurme Pizzalar', efsane: 'Efsane Pizzalar', drink: 'İçecek', sand: 'Sandviç', dessert: 'Tatlı', calzone: 'Calzone' };
const plan = (userText: string, items: Array<[string, string, string]>, cart: Array<[string, string]>, lastAssistant = 'Siparisiniz: ...', named: string[] = []) =>
  planReplacement({
    userText,
    lastAssistant,
    items: items.map(([menuItemId, action, category]) => ({ menuItemId, action, category, isPack: false })),
    cart: cart.map(([menuItemId, category]) => ({ menuItemId, category, isPack: false })),
    namedIds: new Set(named),
  })?.join(',') ?? null;

test('A: "instead / değil / final / make it / no X" replaces the one same-family line (EN-359, TR-406, EN-484, EN-034, EN-284)', () => {
  assert.equal(plan('make that 2 acili instead', [['acili', 'set', cat.pizza]], [['pepperoni', cat.pizza], ['acili', cat.pizza]]), 'pepperoni');
  assert.equal(plan('yarım değil tam olsun hepsi 🙏', [['itTam', 'add', cat.sand]], [['itYarim', cat.sand], ['pepsi', cat.drink]]), 'itYarim');
  assert.equal(plan('no ice tea lemon, final', [['limon', 'add', cat.drink]], [['marg', cat.pizza], ['mango', cat.drink]]), 'mango');
  assert.equal(plan("make it full, it's his birthday", [['chocoTam', 'add', cat.dessert]], [['marg', cat.pizza], ['chocoYarim', cat.dessert]]), 'chocoYarim');
  assert.equal(plan('no no, keep the ayran, 2 ayran', [['ayran', 'add', cat.drink]], [['calzone', cat.calzone], ['tropicana', cat.drink]]), 'tropicana');
  assert.equal(plan('no italiano half', [['itYarim', 'add', cat.sand]], [['fumeYarim', cat.sand]]), 'fumeYarim');
  // Gurme and Efsane pizzas are one family
  assert.equal(plan('no wait, high five ozel instead', [['hfo', 'add', cat.efsane]], [['pepperoni', cat.pizza]]), 'pepperoni');
});

test('A: not a replacement — an addition, an answer to our question, two candidates, a kept line', () => {
  // "no" answers our upsell question
  assert.equal(plan('hayır, bir kola', [['pepsi2', 'add', cat.drink]], [['pepsi', cat.drink]], 'Yanina bir tatli ister misiniz?'), null);
  // addition words
  assert.equal(plan('bir de ayran ekle yerine değil', [['ayran', 'add', cat.drink]], [['pepsi', cat.drink]]), null);
  assert.equal(plan('also a seven up instead of nothing', [['seven', 'add', cat.drink]], [['pepsi', cat.drink]]), null);
  // two possible lines (EN-459 "ice tea peach for 3 of them instead?")
  assert.equal(plan('ice tea peach for 3 of them instead?', [['peach', 'add', cat.drink]], [['ayran', cat.drink], ['pepsi', cat.drink]]), null);
  // a soft word for a product already in the cart is a quantity / keep ("ayranlar 3 kalsın")
  assert.equal(plan('ayranlar 3 kalsın', [['ayran', 'add', cat.drink]], [['ayran', cat.drink], ['su', cat.drink]]), null);
  // the model already removed something; other family; no cue
  assert.equal(plan('su yerine seven up', [['seven', 'add', cat.drink], ['su', 'remove', cat.drink]], [['su', cat.drink]]), null);
  assert.equal(plan('wait, make it pepsi zero instead', [['zero', 'add', cat.drink]], [['meat', cat.efsane]]), null);
  assert.equal(plan('yanına su', [['su', 'add', cat.drink]], [['ayran', cat.drink]]), null);
  assert.equal(plan('yok, bir ayran daha', [['ayran2', 'add', cat.drink]], [['pepsi', cat.drink]]), null);
  // "daha iyi" is "better", a change (TR-420: füme cheddar → italiano)
  assert.equal(plan('italiano tam daha iyi olur 🤔', [['itTam', 'add', cat.sand]], [['calzomix', cat.calzone], ['fumeTam', cat.sand]]), 'fumeTam');
  // "X yerine Y" with two lines: the named one
  assert.equal(plan('ayran yerine su', [['su', 'add', cat.drink]], [['ayran', cat.drink], ['pepsi', cat.drink]], 'x', ['ayran']), 'ayran');
});

// ---------------------------------------------------------------- D: pending pack

const ECO3T = {
  id: 'eco3t',
  name: "3'lü Eko Pizza + Tatlı",
  groups: [
    { name: 'Eko Pizza Seçimi', required: true, options: ['Salamanca', 'Margherita', 'Mısır Sosis', 'Cazip Pizza'] },
    { name: 'Tatlı Seçimi', required: true, options: ['Choco Five Yarım'] },
  ],
};
const EF2T = { id: 'ef2t', name: "2'li Efsane Pizza + Tatlı", groups: [{ name: 'Efsane Pizza Seçimi', required: true, options: ['High Five Özel', 'Meat Five', 'High Five Cheddar'] }] };
const EF2 = { id: 'ef2', name: "2'li Efsane Pizza", groups: [{ name: 'Efsane Pizza Seçimi', required: true, options: ['High Five Özel', 'Meat Five', 'High Five Cheddar'] }] };
const GU2I = { id: 'gu2i', name: "2'li Gurme Pizza + İçecek", groups: [{ name: 'Gurme Pizza Seçimi', required: true, options: ['Pepperoni', 'Acılı'] }, { name: 'İçecek', required: true, options: ['Pepsi', 'Ayran'] }] };
const pp = (userText: string, said: string[], adds: Array<[string, number]>, packs = [ECO3T, EF2T, EF2, GU2I], cart: string[] = []) => {
  const r = pickPendingPack({
    userText,
    recentAssistant: said,
    packs,
    adds: adds.map(([name, qty]) => ({ menuItemId: name, name, qty, isPack: false })),
    cartIds: new Set(cart),
  });
  return r ? `${r.packId}:${r.selections.map((s) => s.optionName).join('|')}` : null;
};

test('D: choices right after we priced one pack fill that pack (TR-382, TR-395, EN-235)', () => {
  assert.equal(pp('cazip pizza', ["3'lü Eko Pizza + Tatlı 1449.00 TL. Siparişinizi vermek ister misiniz?"], [['Cazip Pizza', 1]]), 'eco3t:Cazip Pizza');
  assert.equal(
    pp('tamam high five özel o zaman', ["Meat Five tek başına 750.00 TL, yani High Five Özel'den (600.00 TL) daha pahalı. Paketli bir seçenek istiyorsanız 2'li Efsane Pizza + Tatlı 1449.00 TL"], [['High Five Özel', 1]]),
    'ef2t:High Five Özel',
  );
  assert.equal(pp('ok no discount. give me 1 then. pepperoni', ["I'm sorry … The 2'li Gurme Pizza + İçecek is 1099 TL. If you'd like to order it, which two gourmet pizzas"], [['Pepperoni', 1]]), 'gu2i:Pepperoni');
});

test('D: no pending pack — a single on purpose, an addition, the pack already in the cart, two packs, a non-option', () => {
  const said = ["3'lü Eko Pizza + Tatlı 1449.00 TL."];
  assert.equal(pp('tek cazip pizza', said, [['Cazip Pizza', 1]]), null);
  assert.equal(pp('bir de cazip pizza', said, [['Cazip Pizza', 1]]), null);
  assert.equal(pp('cazip pizza', said, [['Cazip Pizza', 1]], undefined, ['eco3t']), null);
  assert.equal(pp('ayran', said, [['Ayran', 1]]), null); // not a choice of that pack
  assert.equal(pp('cazip pizza', ['Merhaba, ne istersiniz?'], [['Cazip Pizza', 1]]), null);
  // two different packs named: unclear
  assert.equal(pp('high five özel', ["2'li Efsane Pizza + Tatlı 1449 TL, 2'li Gurme Pizza + İçecek 1099 TL"], [['High Five Özel', 1]], [EF2T, { ...GU2I, groups: [...GU2I.groups, { name: 'Efsane', required: true, options: ['High Five Özel'] }] }]), null);
});

// ---------------------------------------------------------------- D: dish not on the menu

test('D: "karışık pide" is not the Karışık pizza; the menu\'s own dishes pass (TR-460)', () => {
  const menu = ['Karışık', 'Gurme Pizzalar', 'Domates sos, mozzarella, sucuk, mantar'];
  assert.equal(foreignDishNextToProduct('pide olur o zaman karışık pide', ['Karışık'], menu), 'pide');
  // the customer accepts the pizza; the dish word is not next to the product
  assert.equal(foreignDishNextToProduct('lahmacun yok mu o zaman karışık pizza', ['Karışık'], menu), null);
  // a menu that has pide
  assert.equal(foreignDishNextToProduct('karışık pide', ['Karışık Pide'], ['Karışık Pide', 'Pideler']), null);
  // "salata" is not hidden by "Salamanca"
  assert.equal(foreignDishNextToProduct('salamanca salata', ['Salamanca'], ['Salamanca', 'Eko Pizzalar']), 'salata');
});

test('D: a Turkish number word names an "N\'li" pack only next to a pack word (TR-128)', () => {
  assert.ok(menuCandidateService.nameFullyInText("2'li Tam Sandviç + İçecek", 'tam sandviçten iki tane içecekli menü') > 0);
  assert.equal(menuCandidateService.nameFullyInText("2'li Gurme Pizza", 'iki gurme pizza'), 0);
});

// ---------------------------------------------------------------- 28.11 tur 3 gerilemeleri

test('tur3: a changed line keeps the replaced quantity when none is said (TR-497, EN-162, EN-385)', () => {
  const run = (text: string, items: Array<[string, string, number, string]>, cart: Array<[string, number, string]>) => {
    const view = items.map(([menuItemId, action, qty, category]) => ({ menuItemId, action, qty, category, isPack: false }));
    inheritReplacedQuantity({ userText: text, items: view, cart: cart.map(([menuItemId, qty, category]) => ({ menuItemId, qty, category })), productNames: ['Seven Up', 'Pepsi Zero', 'Damla Su'] });
    return view.filter((v) => v.action === 'add').map((v) => v.qty).join(',');
  };
  assert.equal(run('arkadaş diyor pepsi değil seven up olsun', [['pepsi', 'remove', 2, 'İçecek'], ['seven', 'add', 1, 'İçecek']], [['napolitan', 2, 'Makarna'], ['pepsi', 2, 'İçecek']]), '2');
  assert.equal(run('wait, can I get the pepsi zero version instead?', [['pepsi', 'remove', 2, 'İçecek'], ['zero', 'add', 1, 'İçecek']], [['pepsi', 2, 'İçecek']]), '2');
  assert.equal(run('no, regular su is fine, switch back', [['damla', 'remove', 2, 'İçecek'], ['su', 'add', 1, 'İçecek']], [['damla', 2, 'İçecek']]), '2');
  // a said quantity, an addition, another family: unchanged
  assert.equal(run('pepsi değil 1 seven up olsun', [['pepsi', 'remove', 2, 'İçecek'], ['seven', 'add', 1, 'İçecek']], [['pepsi', 2, 'İçecek']]), '1');
  assert.equal(run('pepsiyi çıkar bir de ayran ekle', [['pepsi', 'remove', 2, 'İçecek'], ['ayran', 'add', 1, 'İçecek']], [['pepsi', 2, 'İçecek']]), '1');
  assert.equal(run('pepperoni yerine ayran', [['pep', 'remove', 2, 'Gurme Pizzalar'], ['ayran', 'add', 1, 'İçecek']], [['pep', 2, 'Gurme Pizzalar']]), '1');
});

test('tur3: a change message keeps the model qty for fixUnspokenQuantities (TR-497)', () => {
  const items = [{ action: 'add', qty: 2, packSize: null }];
  fixUnspokenQuantities('arkadaş diyor pepsi değil seven up olsun', items, ['Seven Up'], true);
  assert.equal(items[0].qty, 2);
});

const pl = (text: string, cart: Array<[string, string, number, string]>, fresh: Array<[string, string, string, boolean]>) =>
  planPluralSwap({
    userText: text,
    cart: cart.map(([menuItemId, name, qty, category]) => ({ menuItemId, name, qty, category, isPack: false })),
    fresh: fresh.map(([menuItemId, name, category, fullyNamed]) => ({ menuItemId, name, category, fullyNamed, isPack: false })),
  });

test('tur3: "ayranları büyük ayran yapın" changes every unit (TR-496, TR-488, TR-415)', () => {
  const cart: Array<[string, string, number, string]> = [['kar', 'Karışık', 2, 'Gurme Pizzalar'], ['ayran', 'Ayran', 2, 'İçecek']];
  const fresh: Array<[string, string, string, boolean]> = [['ayran', 'Ayran', 'İçecek', true], ['buyuk', 'Büyük Ayran', 'İçecek', true]];
  assert.deepEqual(pl('aslında ayranları büyük ayran yapın', cart, fresh), { removeId: 'ayran', addId: 'buyuk', qty: 2 });
  assert.deepEqual(pl('eşim diyor ayranlar büyük ayran olsun', cart, fresh), { removeId: 'ayran', addId: 'buyuk', qty: 2 });
  assert.deepEqual(
    pl('füme cheddar tamları yarım yapın', [['ft', 'Füme Cheddar Tam', 2, 'Sandviç'], ['cp', 'Calzopeppe', 1, 'Calzone']], [['fy', 'Füme Cheddar Yarım', 'Sandviç', true], ['ft', 'Füme Cheddar Tam', 'Sandviç', true]]),
    { removeId: 'ft', addId: 'fy', qty: 2 },
  );
  // not a plural swap: a question, an addition, a singular, nothing new named
  assert.equal(pl('ayranları büyük ayran yapar mısınız?', cart, fresh), null);
  assert.equal(pl('ayranlara bir de büyük ayran ekleyin', cart, fresh), null);
  assert.equal(pl('ayranı büyük ayran yapın', cart, fresh), null);
  assert.equal(pl('ayranlar soğuk olsun', cart, [['ayran', 'Ayran', 'İçecek', true]]), null);
});

test('tur3: an unnamed cart product is not added again (EN-228)', () => {
  const cart = new Set(['napolitan', 'ayran']);
  const named = (ids: string[]) => (id: string) => ids.includes(id);
  const items = [{ menuItemId: 'ayran', action: 'add' }, { menuItemId: 'su', action: 'add' }];
  assert.deepEqual(unnamedCartReAdds('hmm add a water too then. 440 ok', items, cart, named(['su'])), [0]);
  // named again, "one more", "bir tane daha", "aynısından": a real add
  assert.deepEqual(unnamedCartReAdds('1 ayran daha', items, cart, named(['ayran'])), []);
  assert.deepEqual(unnamedCartReAdds('one more please', [{ menuItemId: 'ayran', action: 'add' }], cart, named([])), []);
  assert.deepEqual(unnamedCartReAdds('aynısından bir tane', [{ menuItemId: 'ayran', action: 'add' }], cart, named([])), []);
  // not in the cart → untouched
  assert.deepEqual(unnamedCartReAdds('and a drink', [{ menuItemId: 'pepsi', action: 'add' }], cart, named([])), []);
});
