/**
 * Pack change while its choices are asked (G3, 28.11.2026 copy-env: 17 scenarios).
 * Run: node scripts/test-api.mjs pack-switch
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findPackSwitch, parsePackName } from '../nlu/pack-switch';

const BASES = ['Eko Pizza', 'Gurme Pizza', 'Efsane Pizza', 'Makarna', 'Yarım Sandviç', 'Tam Sandviç'];
const PACKS = BASES.flatMap((b) =>
  ["2'li", "3'lü", "4'lü"].flatMap((n) => ['', ' + İçecek', ' + Tatlı', ' + İçecek + Tatlı'].map((x) => ({ name: `${n} ${b}${x}` }))),
);
const sw = (text: string, cur: string) => findPackSwitch(text, cur, PACKS)?.name ?? null;

test('parsePackName', () => {
  assert.deepEqual(parsePackName("3'lü Efsane Pizza + İçecek + Tatlı"), { n: 3, base: 'efsane pizza', drink: true, dessert: true });
  assert.deepEqual(parsePackName("2'li Yarım Sandviç"), { n: 2, base: 'yarim sandvic', drink: false, dessert: false });
  assert.equal(parsePackName('Margherita'), null);
});

test('size / drink / dessert / base changes (scenario sentences)', () => {
  assert.equal(sw('can we change it to the 3 pizza package?', "2'li Gurme Pizza"), "3'lü Gurme Pizza");
  assert.equal(sw("no wait, 3'lü Efsane Pizza + Tatlı", "2'li Efsane Pizza"), "3'lü Efsane Pizza + Tatlı");
  assert.equal(sw("change it to 2'li Eko Pizza + Tatlı", "3'lü Eko Pizza"), "2'li Eko Pizza + Tatlı");
  assert.equal(sw("with drinks. 2'li Efsane Pizza + İçecek", "2'li Efsane Pizza"), "2'li Efsane Pizza + İçecek");
  assert.equal(sw('make it the 3 pizza deal', "2'li Gurme Pizza + İçecek"), "3'lü Gurme Pizza + İçecek");
  assert.equal(sw('wait make it 3 pizzas instead', "2'li Gurme Pizza"), "3'lü Gurme Pizza");
  assert.equal(sw('wait no, full sandwiches', "2'li Yarım Sandviç"), "2'li Tam Sandviç");
  assert.equal(sw('yok yarım küçük kalır tam sandviçe çevirin', "2'li Yarım Sandviç + İçecek"), "2'li Tam Sandviç + İçecek");
  assert.equal(sw('hem içecek hem tatlı olsun ya', "3'lü Makarna + İçecek"), "3'lü Makarna + İçecek + Tatlı");
  assert.equal(sw('bir arkadaş gelmiyormuş 3lü yapın aslında', "4'lü Yarım Sandviç + İçecek"), "3'lü Yarım Sandviç + İçecek");
  assert.equal(sw('yok yok içeceksiz olsun 4lü yarım sandviç tatlılı olsun', "3'lü Yarım Sandviç + İçecek"), "4'lü Yarım Sandviç + Tatlı");
  assert.equal(sw('4 çok olacak 3lü olsun seçtiklerim kalsın', "4'lü Efsane Pizza"), "3'lü Efsane Pizza");
  assert.equal(sw('içecekli olsun makarnaya', "4'lü Makarna"), "4'lü Makarna + İçecek");
  assert.equal(sw('3lü olsun biz 3 kişiyiz', "2'li Gurme Pizza"), "3'lü Gurme Pizza");
  assert.equal(sw('aslında gurme olsun', "2'li Efsane Pizza"), "2'li Gurme Pizza");
});

test('no change: picks, questions without a change word, same pack', () => {
  for (const [t, cur] of [
    ['pepperoni olsun', "2'li Gurme Pizza + İçecek"],
    ['pepsi', "2'li Gurme Pizza + İçecek"],
    ['içecek olarak ayran', "2'li Gurme Pizza + İçecek"], // already has drinks
    ['tatlı ne var', "2'li Gurme Pizza"], // no change word
    ['2 pepperoni', "2'li Gurme Pizza"],
    ['3lü olsun', "3'lü Gurme Pizza"],
    ['5li olsun', "2'li Gurme Pizza"], // no such pack
    // review 28.11
    ['yanına bir dilim pasta olsun', "2'li Gurme Pizza"],
    ['bir de pasta istiyorum', "2'li Efsane Pizza"],
    ['içecek olarak ayran olsun', "2'li Gurme Pizza"],
    ['içecek pepsi olsun', "2'li Gurme Pizza"],
    ['pizzalardan biri eko pizza olsun', "2'li Gurme Pizza"],
  ] as const) {
    assert.equal(sw(t, cur), null, t);
  }
});
